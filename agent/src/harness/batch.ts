/**
 * 一批评测：从全公司题池选题 → 逐题跑（runTask）→ 汇总 → 存成一份批次报告（batches 表，一个 tag 一份）。
 * 命令行（cli/eval.ts）和网页上的“新评测”（POST /api/v1/batches）共用。
 *
 * 跑的过程中每做完一道题就把报告存一次（status = running，带 total），网页上的卡片据此显示进度；
 * 跑完 status = done。进程中途没了，报告停在 running，updated_at 不再动，读的时候超过 STALE_MS 就当作中断。
 */
import type { Config } from "../config.js";
import { label, type ModelOption } from "../models.js";
import { hq } from "../sandbox/hq.js";
import { sample, type Task, type TaskBank } from "../sandbox/tasks.js";
import { summary, type RunRecord, type RunStore } from "../store/runs.js";
import type { Envs } from "../sandbox/envs.js";
import type { Db } from "../store/db.js";
import type { Fetch } from "../sandbox/gym.js";
import type { TurnRunner } from "./loop.js";
import { runTask } from "./run.js";

export const STALE_MS = 30 * 60_000;
export type Source = "official" | "custom" | "all";
export const SOURCES: readonly Source[] = ["official", "custom", "all"];

export interface BatchOpts {
  model: ModelOption;
  source: Source;          // official = 原题；custom = 我们自己写的题；all = 都跑
  sample: number;          // 按 task_id 哈希抽 N 道，同样的 N 每次是同一批
  limit: number;
  concurrency: number;
  tag?: string;
  resume?: boolean;        // 同一个 tag 下已经跑完（没出错）的题跳过
  entry?: boolean;         // false = 不给入口，调度只能自己判断系统（量路由的损失）
}

export interface BatchDeps {
  config: Config;
  bank: TaskBank;
  runner: TurnRunner;
  store: RunStore;
  envs?: Envs;
  db: Db;
  http?: Fetch;
}

type Row = ReturnType<typeof summary>;

export function batchTag(o: BatchOpts): string {
  return o.tag || [label(o.model), o.source === "official" ? "" : o.source, o.sample ? `s${o.sample}` : "", o.entry === false ? "noentry" : ""].filter(Boolean).join("_");
}

export function batchTasks(bank: TaskBank, o: BatchOpts): Task[] {
  let tasks = hq(bank).pool
    .filter((t) => o.source === "all" || (t.source ?? "official") === o.source)
    .sort((x, y) => x.domain.localeCompare(y.domain) || x.task_id.localeCompare(y.task_id));
  if (o.sample) tasks = sample(tasks, o.sample);
  if (o.limit) tasks = tasks.slice(0, o.limit);
  return tasks;
}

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
    // 调度和业务 agent 的配合：平均分派几次、多少道题用上了并行、多少次分派没交回 / 交回失败
    avg_delegations: round(sum((r) => r.delegation_count ?? 0) / n, 2),
    parallel_rate: round(sum((r) => (r.parallel ? 1 : 0)) / n, 4),
    unreported_rate: round(sum((r) => r.unreported ?? 0) / Math.max(1, sum((r) => r.delegation_count ?? 0)), 4),
    failed_rate: round(sum((r) => r.failed ?? 0) / Math.max(1, sum((r) => r.delegation_count ?? 0)), 4),
    run_errors: rows.filter((r) => r.error).length,
    avg_seconds: round(sum((r) => r.ms) / n / 1000, 1),
    tokens: Object.fromEntries(["prompt", "cache_read", "output"].map((k) => [k, sum((r) => r.tokens?.[k] ?? 0)])),
    cost: costs.length ? round(costs.reduce((a, c) => a + c, 0), 4) : null,
  };
}

/** 质检标出的坏题在加载题库时就剔除了（tasks.ts 的 badTasks），这里不用再分 */
export function summarize(rows: Row[]) {
  const byDomain = new Map<string, Row[]>();
  for (const r of rows) byDomain.set(r.domain, [...(byDomain.get(r.domain) ?? []), r]);
  return { overall: aggregate(rows), by_domain: Object.fromEntries([...byDomain].sort().map(([d, rs]) => [d, aggregate(rs)])) };
}

/** 简单的并发池 */
async function pool<T>(items: T[], size: number, work: (t: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    for (let t = queue.shift(); t !== undefined; t = queue.shift()) await work(t);
  }));
}

/** 跑一批。onTask 每做完一道题调一次（命令行打印进度用）。返回汇总。 */
export async function runBatch(deps: BatchDeps, o: BatchOpts, tasks = batchTasks(deps.bank, o),
  onTask?: (rec: RunRecord, done: number, todo: number) => void) {
  const tag = batchTag(o);
  const done = new Map(o.resume ? [...await deps.store.latestByTask(tag)].filter(([, r]) => !r.error) : []);
  const todo = tasks.filter((t) => !done.has(t.task_id));
  const wanted = new Set(tasks.map((t) => t.task_id));
  const latest = new Map<string, Row>([...done].filter(([id]) => wanted.has(id)).map(([id, r]) => [id, summary(r)] as const));
  const t0 = Date.now();
  const createdAt = new Date().toISOString().slice(0, 19);

  // 存一次报告：配置 + 进度 + 到目前为止的结果
  let saving = Promise.resolve();
  const save = (status: "running" | "done") => {
    const rows = [...latest.values()].sort((x, y) => x.domain.localeCompare(y.domain) || x.task_id.localeCompare(y.task_id));
    const report = { tag, model: o.model.id, sample: o.sample || null, source: o.source, entry: o.entry !== false, status, total: tasks.length, updated_at: new Date().toISOString(),
      wall_seconds: Math.round((Date.now() - t0) / 100) / 10, created_at: createdAt, summary: summarize(rows), tasks: rows };
    saving = saving.then(() => deps.db.saveBatch(tag, report)).catch((e) => console.error(`[batch] ${tag} 报告保存失败:`, e));
    return saving;
  };

  await save("running");
  let n = 0;
  await pool(todo, o.concurrency || 1, async (t) => {
    const rec = await runTask({ config: deps.config, bank: deps.bank, runner: deps.runner, store: deps.store, envs: deps.envs, http: deps.http },
      t, o.model, { tag, entry: o.entry });
    latest.set(t.task_id, summary(rec));
    n++;
    onTask?.(rec, n, todo.length);
    await save("running");
  });
  await save("done");
  const rows = [...latest.values()];
  return { tag, total: tasks.length, todo: todo.length, summary: summarize(rows) };
}
