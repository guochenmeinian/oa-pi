/**
 * EnterpriseOps-Gym 批量评测：每题新建库 → Agent 跑 → 官方 SQL 检查判分 → 汇总 pass@1。
 *
 * 口径与官方 ReAct 基线一致：一道题所有检查都通过才算通过。默认剔除 preflight 标记过的坏题，
 * 报告里同时给出含坏题的分数。题目直接在本进程里跑（沙盒层和 harness 在同一个包里），不需要先起服务。
 *
 * 用法：npm run eval -- --domain hr --limit 20
 *       npm run eval -- --domain all --model deepseek-v4-pro --tag v4pro --resume
 * 输出：每题一条运行记录 data/runs/<run_id>.json；汇总 data/reports/gym_<tag>.json
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, loadDotenv, MODES } from "../config.js";
import { piRunner } from "../harness/loop.js";
import { runTask } from "../harness/run.js";
import { catalog, label, ModelRegistry, resolveModel } from "../models.js";
import { DOMAINS, TaskBank } from "../sandbox/tasks.js";
import { RunStore, summary, type RunRecord } from "../store/runs.js";
import { Leases } from "../sandbox/leases.js";
import { RedisKV } from "../store/kv.js";

type Row = ReturnType<typeof summary>;

export function aggregate(rows: Row[]) {
  const n = rows.length;
  if (!n) return { n: 0 } as const;
  const sum = (f: (r: Row) => number) => rows.reduce((a, r) => a + f(r), 0);
  const calls = sum((r) => r.tool_calls);
  const costs = rows.map((r) => r.cost).filter((c): c is number => typeof c === "number");
  const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
  return {
    n,
    "pass@1": round(sum((r) => (r.passed ? 1 : 0)) / n, 4),
    check_rate: round(sum((r) => r.checks_passed) / Math.max(1, sum((r) => r.checks_total)), 4),
    avg_tool_calls: round(calls / n, 2),
    tool_error_rate: round(sum((r) => r.tool_errors) / Math.max(1, calls), 4),
    run_errors: rows.filter((r) => r.error).length,
    avg_seconds: round(sum((r) => r.ms) / n / 1000, 1),
    tokens: Object.fromEntries(["prompt", "cache_read", "output"].map((k) => [k, sum((r) => r.tokens?.[k] ?? 0)])),
    cost: costs.length ? round(costs.reduce((a, c) => a + c, 0), 4) : null,
  };
}

export function summarize(rows: Row[]) {
  const block = (rs: Row[]) => ({ clean: aggregate(rs.filter((r) => !r.task_flags?.length)), all: aggregate(rs) });
  const byDomain = new Map<string, Row[]>();
  for (const r of rows) byDomain.set(r.domain, [...(byDomain.get(r.domain) ?? []), r]);
  return { overall: block(rows), by_domain: Object.fromEntries([...byDomain].sort().map(([d, rs]) => [d, block(rs)])) };
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

function printTable(s: ReturnType<typeof summarize>): void {
  console.log(`\n${"domain".padEnd(10)} ${"n".padStart(4)} ${"pass@1".padStart(7)} ${"checks".padStart(7)} ${"calls".padStart(6)} ${"err%".padStart(6)} ${"sec".padStart(6)}   含坏题 n / pass@1`);
  for (const [name, b] of [...Object.entries(s.by_domain), ["ALL", s.overall] as const]) {
    const c = b.clean as any, a = b.all as any;
    const head = c.n ? `${String(c.n).padStart(4)} ${pct(c["pass@1"]).padStart(7)} ${pct(c.check_rate).padStart(7)} `
      + `${c.avg_tool_calls.toFixed(1).padStart(6)} ${pct(c.tool_error_rate).padStart(6)} ${c.avg_seconds.toFixed(1).padStart(6)}`
      : `${"0".padStart(4)}${" ".repeat(36)}`;
    console.log(`${name.padEnd(10)} ${head}   ${a.n} / ${pct(a["pass@1"])}`);
  }
  const o = s.overall.all as any;
  console.log(`tokens ${JSON.stringify(o.tokens)}${o.cost != null ? `  cost ${o.cost}` : ""}`);
}

/** 简单的并发池 */
async function pool<T>(items: T[], size: number, work: (t: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    for (let t = queue.shift(); t !== undefined; t = queue.shift()) await work(t);
  }));
}

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  const { values: a } = parseArgs({ options: {
    domain: { type: "string", default: "hr" }, mode: { type: "string", default: config.gymMode },
    limit: { type: "string", default: "0" }, concurrency: { type: "string", default: "2" },
    model: { type: "string", default: "" }, tag: { type: "string", default: "" },
    resume: { type: "boolean", default: false }, "include-flagged": { type: "boolean", default: false },
  } });
  if (![...DOMAINS, "all"].includes(a.domain!)) throw new Error(`--domain 只能是 ${[...DOMAINS, "all"].join(" / ")}`);
  if (!(MODES as readonly string[]).includes(a.mode!)) throw new Error(`--mode 只能是 ${MODES.join(" / ")}`);
  const model = resolveModel(config, a.model);
  if (!model) throw new Error(`模型 ${a.model || "(默认)"} 不可用；已配置：${catalog(config).map((m) => m.id).join(", ")}`);
  const tag = a.tag || `${a.domain}_${label(model)}_${a.mode}`;
  const bank = new TaskBank(config.dataDir, a.mode);
  const store = new RunStore(join(config.dataDir, "runs"));

  let tasks = [...bank.load(a.mode).values()].filter((t) => a.domain === "all" || t.domain === a.domain)
    .sort((x, y) => x.domain.localeCompare(y.domain) || x.task_id.localeCompare(y.task_id));
  if (!a["include-flagged"]) tasks = tasks.filter((t) => !t.flags.length);
  if (Number(a.limit)) tasks = tasks.slice(0, Number(a.limit));
  const done = new Map(a.resume ? [...store.latestByTask(tag)].filter(([, r]) => !r.error) : []);
  const todo = tasks.filter((t) => !done.has(t.task_id));
  console.log(`tag=${tag} model=${model.id} mode=${a.mode}  ${tasks.length} 题（已完成 ${tasks.length - todo.length}，待跑 ${todo.length}），并发 ${a.concurrency}`);

  const runner = piRunner(new ModelRegistry());
  // 配了 Redis 就登记每道题的库：脚本中途被杀，agent 服务的回收器会把这些库删掉
  const kv = config.redisUrl ? new RedisKV(config.redisUrl) : null;
  const leases = kv ? new Leases(kv, config.envTtlMs) : undefined;
  const fresh: Row[] = [];
  const t0 = Date.now();
  await pool(todo, Number(a.concurrency) || 1, async (t) => {
    const rec: RunRecord = await runTask({ config, bank, runner, store, leases }, t, model, { tag });
    fresh.push(summary(rec));
    console.log(`[${String(fresh.length).padStart(3)}/${todo.length}] ${rec.passed ? "PASS" : "fail"} ${t.domain.padEnd(8)} ${t.task_id.slice(-17)}  `
      + `checks ${rec.checks_passed}/${rec.checks_total}  calls ${String(rec.tool_calls).padStart(2)}  ${(rec.ms / 1000).toFixed(1).padStart(5)}s`
      + (rec.error ? `  ERR ${String(rec.error).slice(0, 80)}` : ""));
  });

  await kv?.close();
  const wanted = new Set(tasks.map((t) => t.task_id));
  const latest = new Map<string, Row>([...[...done].filter(([id]) => wanted.has(id)).map(([id, r]) => [id, summary(r)] as const),
    ...fresh.map((r) => [r.task_id as string, r] as const)]);
  const rows = [...latest.values()].sort((x, y) => x.domain.localeCompare(y.domain) || x.task_id.localeCompare(y.task_id));
  const result = summarize(rows);
  printTable(result);

  const out = join(config.dataDir, "reports", `gym_${tag}.json`);
  mkdirSync(join(config.dataDir, "reports"), { recursive: true });
  writeFileSync(out, JSON.stringify({ tag, model: model.id, mode: a.mode, domain: a.domain, include_flagged: a["include-flagged"],
    wall_seconds: Math.round((Date.now() - t0) / 100) / 10, created_at: new Date().toISOString().slice(0, 19),
    summary: result, tasks: rows }, null, 1));
  console.log(`\n报告 ${out}`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
