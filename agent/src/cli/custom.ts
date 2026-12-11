/**
 * 自己写的题：data/custom/hq.json → data/gym/tasks/custom.jsonl（官方格式，source = custom）。
 *
 * 和原题分开：原题来自 EnterpriseOps-Gym，custom 是我们为全公司场景写的跨系统题，评测默认只跑原题（--source 选），
 * 界面上标“自编”。写进 jsonl 之前在真实 gym 上校验每道题，相当于自己的 preflight：
 *   1. 种子库上 verifier 必须不通过（否则什么都不做也能过）
 *   2. 按 reference 的调用做一遍，verifier 必须全部通过（题能做、SQL 写对了）
 * 任何一道不过就不写文件。
 *
 * 用法：npm run custom            生成并校验
 *       npm run custom -- --dry   只校验
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, loadDotenv } from "../config.js";
import { Episode } from "../sandbox/episode.js";
import { envTask, hq, HQ, SYSTEM_OF, type HqSystem } from "../sandbox/hq.js";
import { fromRow, runVerifiers, TaskBank, type Task } from "../sandbox/tasks.js";

interface Spec {
  id: string;
  user: string;
  systems: HqSystem[];
  prompt: string;
  tools: string[];
  verifiers: Array<{ name: string; system: HqSystem; query: string; expected: unknown; how?: string }>;
  reference: Array<{ tool: string; args: Record<string, unknown> }>;
}

const SERVER_OF = Object.fromEntries(Object.entries(SYSTEM_OF).map(([s, sys]) => [sys, s])) as Record<HqSystem, string>;

/** 生成官方格式的一行。system prompt 和全公司对话环境一样（四个系统的规则 + 登录的是谁）。 */
export function buildRow(bank: TaskBank, spec: Spec): Record<string, unknown> {
  const env = envTask(bank, spec.user);
  if (!env) throw new Error(`${spec.id}: ${spec.user} 不是公司员工`);
  const servers = env.servers.filter((c) => spec.systems.includes(SYSTEM_OF[c.mcp_server_name]));
  if (servers.length !== spec.systems.length) throw new Error(`${spec.id}: 系统 ${spec.systems.join(",")} 有不认识的`);
  return {
    task_id: `custom_hq_${spec.id}`, domain: HQ, source: "custom", namespaced: true,
    system_prompt: env.system_prompt, user_prompt: spec.prompt,
    selected_tools: JSON.stringify([...new Set(spec.tools.map((t) => t.replace(/^[a-z]+__/, "")))]), restricted_tools: "[]",
    gym_servers_config: JSON.stringify(servers),
    verifiers: JSON.stringify(spec.verifiers.map((v) => ({
      name: v.name, verifier_type: "database_state", gym_name: SERVER_OF[v.system],
      validation_config: { query: v.query, expected_value: v.expected, comparison_type: v.how ?? "equals" },
    }))),
  };
}

/** ${k.field}：第 k 次调用（1 起）结果文本里 "field": "值" 的值 */
export function fill(args: unknown, results: string[]): unknown {
  if (typeof args === "string") {
    return args.replace(/\$\{(\d+)\.(\w+)\}/g, (_, k, f) => {
      const m = (results[Number(k) - 1] ?? "").match(new RegExp(`"${f}"\\s*:\\s*"?([^",}]+)`));
      if (!m) throw new Error(`reference: 第 ${k} 次调用的结果里没有 ${f}`);
      return m[1];
    });
  }
  if (Array.isArray(args)) return args.map((a) => fill(a, results));
  if (args && typeof args === "object") return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, fill(v, results)]));
  return args;
}

async function check(bank: TaskBank, task: Task, spec: Spec): Promise<string[]> {
  const problems: string[] = [];
  const ep = new Episode(task, bank, `custom-${spec.id}`);
  try {
    await ep.setup();
    const missing = spec.tools.filter((t) => !ep.tools.has(t));
    if (missing.length) problems.push(`服务没有这些工具：${missing.join(", ")}`);
    const seed = await runVerifiers(task, ep.servers);
    if (seed.every((c) => c.passed)) problems.push("种子库上就全部通过");
    const results: string[] = [];
    for (const step of spec.reference) {
      const r = await ep.callTool(step.tool, fill(step.args, results) as Record<string, unknown>);
      results.push(r.text);
      if (!r.ok) problems.push(`reference ${step.tool} 失败：${r.text.slice(0, 200)}`);
    }
    for (const c of await ep.verify()) {
      if (!c.passed) problems.push(`reference 做完后 “${c.name}” 不过：actual=${JSON.stringify(c.actual)}${c.error ? ` ${c.error}` : ""}`);
    }
  } catch (e) {
    problems.push(String(e instanceof Error ? e.message : e));
  } finally {
    await ep.teardown();
  }
  return problems;
}

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  const { values: a } = parseArgs({ options: { dry: { type: "boolean", default: false } } });
  const bank = new TaskBank(config.dataDir);
  hq(bank);    // 名录要在读 custom 之前建好（只依赖原题）
  const specs: Spec[] = JSON.parse(readFileSync(join(config.dataDir, "custom", "hq.json"), "utf-8")).tasks;
  const rows = specs.map((s) => buildRow(bank, s));
  let bad = 0;
  for (const [i, spec] of specs.entries()) {
    const task = fromRow(rows[i]);     // 和 TaskBank 加载时同样的解析
    const problems = await check(bank, task, spec);
    console.log(`${problems.length ? "FAIL" : "ok  "} ${task.task_id}  ${spec.systems.join(" + ")}  ${task.verifiers.length} 个 verifier`);
    for (const p of problems) console.log(`     ${p}`);
    bad += problems.length ? 1 : 0;
  }
  if (bad) { console.error(`${bad} 道题没过校验，不写文件`); process.exit(1); }
  if (a.dry) return;
  const out = join(config.dataDir, "gym", "tasks", "custom.jsonl");
  mkdirSync(join(config.dataDir, "gym", "tasks"), { recursive: true });
  writeFileSync(out, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  console.log(`写入 ${out}（${rows.length} 道）`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
