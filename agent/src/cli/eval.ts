/**
 * 批量评测：全公司题池（sandbox/hq.ts），每题新建库 → 调度 + 业务 agent 跑 → 官方 SQL 检查判分 → 汇总 pass@1。
 * 一道题所有检查都通过才算通过。题目直接在本进程里跑，不需要先起服务。
 *
 * 用法：npm run eval -- --sample 20                 # 按 task_id 哈希抽 20 道（各领域按比例），同样的 N 每次是同一批
 *       npm run eval -- --model turing/gpt-5.6-terra --tag terra --resume
 *       npm run eval -- --source custom              # 只跑我们自己写的题
 *       npm run eval -- --sample 40 --no-entry       # 不告诉调度员工从哪个系统进来（量路由的损失）
 * 输出：每题一条运行记录（Postgres sessions 表，kind = eval）；汇总一份批次报告（batches 表，按 tag）。
 * 选题、并发、存报告都在 harness/batch.ts，网页上的“新评测”用的是同一套。
 */
import { parseArgs } from "node:util";
import { loadConfig, loadDotenv } from "../config.js";
import { piRunner } from "../harness/loop.js";
import { teamRunner } from "../agents/team.js";
import { initTracing, shutdownTracing } from "../obs/trace.js";
import { batchTag, batchTasks, runBatch, SOURCES, type Source, type summarize } from "../harness/batch.js";
import { catalog, ModelRegistry, resolveModel } from "../models.js";
import { TaskBank } from "../sandbox/tasks.js";
import { RunStore } from "../store/runs.js";
import { Envs } from "../sandbox/envs.js";
import { PgDb } from "../store/db.js";

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

function printTable(s: ReturnType<typeof summarize>): void {
  console.log(`\n${"domain".padEnd(10)} ${"n".padStart(4)} ${"pass@1".padStart(7)} ${"checks".padStart(7)} ${"calls".padStart(6)} ${"err%".padStart(6)} `
    + `${"deleg".padStart(6)} ${"para%".padStart(6)} ${"unrep%".padStart(7)} ${"sec".padStart(6)}`);
  for (const [name, b] of [...Object.entries(s.by_domain), ["ALL", s.overall] as const]) {
    const a = b as any;
    console.log(`${name.padEnd(10)} ${a.n ? `${String(a.n).padStart(4)} ${pct(a["pass@1"]).padStart(7)} ${pct(a.check_rate).padStart(7)} `
      + `${a.avg_tool_calls.toFixed(1).padStart(6)} ${pct(a.tool_error_rate).padStart(6)} ${a.avg_delegations.toFixed(1).padStart(6)} `
      + `${pct(a.parallel_rate).padStart(6)} ${pct(a.unreported_rate).padStart(7)} ${a.avg_seconds.toFixed(1).padStart(6)}` : "   0"}`);
  }
  const o = s.overall as any;
  console.log(`tokens ${JSON.stringify(o.tokens)}${o.cost != null ? `  cost ${o.cost}` : ""}`);
}

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  initTracing(config.langfuse);
  const { values: a } = parseArgs({ options: {
    limit: { type: "string", default: "0" }, concurrency: { type: "string", default: "2" },
    model: { type: "string", default: "" }, tag: { type: "string", default: "" },
    sample: { type: "string", default: "0" }, source: { type: "string", default: "official" },
    resume: { type: "boolean", default: false }, "no-entry": { type: "boolean", default: false },
  } });
  if (!(SOURCES as readonly string[]).includes(a.source!)) throw new Error(`--source 只能是 ${SOURCES.join(" / ")}`);
  const model = resolveModel(config, a.model);
  if (!model) throw new Error(`模型 ${a.model || "(默认)"} 不可用；已配置：${catalog(config).map((m) => m.id).join(", ")}`);
  if (!config.databaseUrl) throw new Error("DATABASE_URL 未配置：评测记录存在 Postgres 里");

  const opts = { model, source: a.source as Source, sample: Number(a.sample) || 0, limit: Number(a.limit) || 0, concurrency: Number(a.concurrency) || 1,
    tag: a.tag || undefined, resume: a.resume, entry: !a["no-entry"] };
  const bank = new TaskBank(config.dataDir);
  const db = await new PgDb(config.databaseUrl).init();
  const store = new RunStore(db);
  const tasks = batchTasks(bank, opts);
  console.log(`tag=${batchTag(opts)} model=${model.id}  ${tasks.length} 题，并发 ${opts.concurrency}`);

  // 登记每道题的库：脚本中途被杀，agent 服务的回收器会把这些库删掉
  const runner = teamRunner(piRunner(new ModelRegistry()));
  const out = await runBatch({ config, bank, runner, store, envs: new Envs(db), db }, opts, tasks, (rec, n, todo) => {
    console.log(`[${String(n).padStart(3)}/${todo}] ${rec.passed ? "PASS" : "fail"} ${rec.domain.padEnd(8)} ${rec.task_id.slice(-17)}  `
      + `checks ${rec.checks_passed}/${rec.checks_total}  calls ${String(rec.tool_calls).padStart(2)}  deleg ${rec.delegation_count}${rec.parallel ? "∥" : " "}  ${(rec.ms / 1000).toFixed(1).padStart(5)}s`
      + (rec.error ? `  ERR ${String(rec.error).slice(0, 80)}` : ""));
  });
  await shutdownTracing();
  printTable(out.summary);
  await db.close();
  console.log(`\n批次 ${out.tag} 已保存`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
