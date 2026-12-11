/**
 * 评测：完整跑一道题（建库 → 调度 + 业务 agent 跑一轮 → 判分 → 删库）并返回运行记录。API 的单题运行和批量评测共用。
 * 题目都来自全公司题池，放进全公司环境里跑（hq.ts 的 hqTask），和对话页里做题是同一套配置。
 */
import { randomUUID } from "node:crypto";
import type { Config } from "../config.js";
import { cost, type ModelOption, type Usage } from "../models.js";
import { Episode, type Emit } from "../sandbox/episode.js";
import type { Fetch } from "../sandbox/gym.js";
import { errText, type Task, type TaskBank } from "../sandbox/tasks.js";
import type { RunRecord, RunStore } from "../store/runs.js";
import type { Envs } from "../sandbox/envs.js";
import type { StepEvent, TurnResult, TurnRunner } from "./loop.js";
import { hqTask, inPool, COMPANY_TODAY } from "../sandbox/hq.js";
import { teamContext } from "../agents/roster.js";
import type { Delegation } from "../agents/protocol.js";

export interface RunOpts {
  emit?: Emit;
  tag?: string;
  /** false = 不给入口（默认给：官方题用题目所在的系统） */
  entry?: boolean;
}
import { attrs, currentTraceId, fail, inSpan, scoreChecks, traceAttrs } from "../obs/trace.js";

export const sumTokens = (usage: Usage[]) => ({
  prompt: usage.reduce((a, u) => a + u.prompt, 0),
  cache_read: usage.reduce((a, u) => a + u.cache_read, 0),
  output: usage.reduce((a, u) => a + u.output, 0),
});

/** 模型调用事件转给前端：直接透传（字段名已经是 prompt / cache_read / output） */
export const relay = (ep: Episode) => (e: StepEvent) => ep.notify(e as unknown as Record<string, unknown>);

export interface RunDeps {
  config: Config;
  bank: TaskBank;
  runner: TurnRunner;
  store?: RunStore;
  http?: Fetch;
  /** 登记评测用的库：进程中途崩了，回收器会把这些库删掉 */
  envs?: Envs;
}

/** 异常不外抛，记在 record.error。一道题一条 trace（名字 eval，标签是领域、模型、评测批次）。 */
export function runTask(deps: RunDeps, task: Task, model: ModelOption, opts: RunOpts = {}): Promise<RunRecord> {
  return inSpan("eval", traceAttrs({
    // 一个评测批次（tag）在 Langfuse 里是一个 session，批次里每道题一条 trace；单题运行（网页上点“运行”）没有 tag 就不分组
    name: "eval", sessionId: opts.tag ? `eval:${opts.tag}` : undefined, userId: deps.bank.taskUser(task)?.email || undefined,
    tags: ["eval", task.domain, model.id, opts.tag ?? ""], input: task.user_prompt,
    metadata: { task_id: task.task_id, domain: task.domain },
  }), async (span) => {
    const rec = await runTaskInner(deps, task, model, opts);
    span.setAttributes(attrs({ "langfuse.trace.output": rec.answer || rec.error, "langfuse.trace.metadata.run_id": rec.run_id,
      "oa.passed": rec.passed, "oa.checks_passed": rec.checks_passed, "oa.checks_total": rec.checks_total }));
    if (rec.error) fail(span, rec.error);
    void scoreChecks(currentTraceId(), rec.passed, rec.checks);
    return rec;
  });
}

async function runTaskInner(deps: RunDeps, original: Task, model: ModelOption, opts: RunOpts): Promise<RunRecord> {
  // 题池外的题（只有测试里的单系统假题）原样跑
  const task = inPool(deps.bank, original) ? hqTask(deps.bank, original) : original;
  const ep = new Episode(task, deps.bank, randomUUID().replaceAll("-", ""), deps.http);
  ep.emit = opts.emit ?? null;
  let turn: TurnResult = { answer: "", error: "", steps: 0, usage: [], transcript: [], messages: [] };
  let error = "";
  try {
    await ep.setup();
    await deps.envs?.put({ id: ep.id, kind: "run", task_id: task.task_id,
      databases: ep.databases(), created_at: new Date().toISOString() }, deps.config.timeoutMs + 300_000);
    turn = await deps.runner({
      mode: "task", model, systemPrompt: task.system_prompt, prompt: task.user_prompt, tools: ep.toolSpecs(),
      today: COMPANY_TODAY,
      callTool: (name, args, t, a) => ep.callTool(name, args, t, a),
      onRejected: (name, args, t, reason, a) => ep.reject(name, args, t, reason, a),
      // 调度和业务 agent 要知道员工是谁、每个系统的规则；评测不做写操作确认
      team: teamContext(deps.bank, task, { entry: opts.entry }),
      maxSteps: deps.config.maxSteps, timeoutMs: deps.config.timeoutMs, onEvent: relay(ep),
    });
    error = turn.error;
    await ep.verify();
  } catch (e) {
    console.error(`[run] ${ep.id} failed:`, e);
    error = error || errText(e).slice(0, 500);
  } finally {
    await ep.teardown();
    await deps.envs?.remove(ep.id);
  }
  if (error) ep.notify({ type: "error", message: error });
  const rec: RunRecord = {
    run_id: ep.id, task_id: task.task_id, domain: task.domain, user_prompt: task.user_prompt,
    passed: ep.passed, checks_passed: ep.checks.filter((c) => c.passed).length, checks_total: ep.checks.length,
    checks: ep.checks, answer: turn.answer, error,
    steps: turn.steps, tool_calls: ep.calls.length,
    tool_errors: ep.calls.filter((c) => !c.ok).length, tools_offered: ep.tools.size, calls: ep.calls,
    ...teamStats(turn.delegations ?? []),
    tokens: sumTokens(turn.usage), usage: turn.usage, transcript: turn.transcript, ms: ep.elapsedMs,
    ...(turn.delegations ? { delegations: turn.delegations } : {}),
    ...(turn.system_prompt ? { system_prompt: turn.system_prompt } : {}),
    model: model.id, cost: cost(model, turn.usage), tag: opts.tag ?? "", entry: opts.entry !== false,
    created_at: new Date().toISOString().slice(0, 19),
  };
  // 存不进去不让整批评测停下，但要喊出来
  await deps.store?.save(rec).catch((e) => console.error(`[run] ${ep.id} 记录保存失败:`, e));
  const { transcript: _t, calls: _c, usage: _u, delegations: _d, system_prompt: _s, ...brief } = rec;
  ep.notify({ type: "result", record: brief });
  return rec;
}

/**
 * 一道题里调度和业务 agent 配合得怎么样：
 *   delegation_count  分派了几次（delegations 是每次分派的完整记录）
 *   parallel     有没有在同一步里同时分派两个以上（并行）
 *   unreported   几次业务 agent 没调 report 就结束了
 *   failed       几次交回的是 failed / blocked
 */
export function teamStats(ds: Delegation[]) {
  const perStep = new Map<number, number>();
  for (const d of ds) perStep.set(d.step, (perStep.get(d.step) ?? 0) + 1);
  return {
    delegation_count: ds.length,
    parallel: [...perStep.values()].some((n) => n > 1),
    unreported: ds.filter((d) => d.unreported).length,
    failed: ds.filter((d) => d.status === "failed" || d.status === "blocked").length,
  };
}
