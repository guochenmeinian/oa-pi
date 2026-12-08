/**
 * 评测：完整跑一道题（建库 → 一轮 Agent → 判分 → 删库）并返回运行记录。API 的单题运行和评测脚本共用。
 */
import { randomUUID } from "node:crypto";
import type { Config } from "../config.js";
import { cost, type ModelOption, type Usage } from "../models.js";
import { Episode, type Emit } from "../sandbox/episode.js";
import type { Fetch } from "../sandbox/gym.js";
import { errText, type Task, type TaskBank } from "../sandbox/tasks.js";
import type { RunRecord, RunStore } from "../store/runs.js";
import type { Leases } from "../sandbox/leases.js";
import type { StepEvent, TurnResult, TurnRunner } from "./loop.js";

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
  leases?: Leases;
}

/** 异常不外抛，记在 record.error。 */
export async function runTask(deps: RunDeps, task: Task, model: ModelOption,
  opts: { emit?: Emit; tag?: string } = {}): Promise<RunRecord> {
  const ep = new Episode(task, deps.bank, randomUUID().replaceAll("-", ""), deps.http);
  ep.emit = opts.emit ?? null;
  let turn: TurnResult = { answer: "", error: "", steps: 0, usage: [], transcript: [], messages: [] };
  let error = "";
  try {
    await ep.setup();
    await deps.leases?.put({ id: ep.id, kind: "run", task_id: task.task_id, mode: deps.bank.defaultMode,
      databases: ep.databases(), created_at: new Date().toISOString() }, deps.config.timeoutMs + 300_000);
    turn = await deps.runner({
      model, systemPrompt: task.system_prompt, prompt: task.user_prompt, tools: ep.toolSpecs(),
      callTool: (name, args, t) => ep.callTool(name, args, t),
      onRejected: (name, args, t, reason) => ep.reject(name, args, t, reason),
      maxSteps: deps.config.maxSteps, timeoutMs: deps.config.timeoutMs, onEvent: relay(ep),
    });
    error = turn.error;
    await ep.verify();
  } catch (e) {
    console.error(`[run] ${ep.id} failed:`, e);
    error = error || errText(e).slice(0, 500);
  } finally {
    await ep.teardown();
    await deps.leases?.remove(ep.id);
  }
  if (error) ep.notify({ type: "error", message: error });
  const rec: RunRecord = {
    run_id: ep.id, task_id: task.task_id, domain: task.domain, task_flags: task.flags, user_prompt: task.user_prompt,
    passed: ep.passed, checks_passed: ep.checks.filter((c) => c.passed).length, checks_total: ep.checks.length,
    checks: ep.checks, answer: turn.answer, error,
    steps: Math.max(0, ...ep.calls.map((c) => c.turn)), tool_calls: ep.calls.length,
    tool_errors: ep.calls.filter((c) => !c.ok).length, calls: ep.calls,
    tokens: sumTokens(turn.usage), usage: turn.usage, transcript: turn.transcript, ms: ep.elapsedMs,
    model: model.id, cost: cost(model, turn.usage), tag: opts.tag ?? "",
    created_at: new Date().toISOString().slice(0, 19),
  };
  deps.store?.save(rec);
  const { transcript: _t, calls: _c, usage: _u, ...brief } = rec;
  ep.notify({ type: "result", record: brief });
  return rec;
}
