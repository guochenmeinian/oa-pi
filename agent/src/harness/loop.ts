/**
 * Agent 一“轮”：用户说一句话，模型调若干次工具直到给出回答。基于 pi（@earendil-works/pi-agent-core）的 Agent。
 *
 * 输入：system prompt（题目自带的领域规则）、这句话、工具（来自沙盒层的 Episode）、上一轮结束时的完整上下文。
 * 评测时一道题一轮；对话时一个会话多轮，messages 存在会话里，下一轮作为 history 原样传回。
 *
 * 与官方 ReAct 基线（benchmark/orchestrators/react.py）一致：最多 maxSteps 次模型调用，每次都给全部工具；
 * 第 maxSteps 次调用如果还要调工具，执行完就停。采样、重试、schema、工具结果格式见 bench.ts。
 * 与官方不同：同一步里全是只读工具时并行执行；工具参数先按 schema 校验。
 */
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { benchStream, cleanJsonSchema, isReadOnlyTool } from "./bench.js";
import type { ModelOption, ModelRegistry, Usage } from "../models.js";
import type { ToolSpec } from "../sandbox/episode.js";

/** 执行一次工具调用；turn 是第几次模型调用（1 起） */
export type CallTool = (name: string, args: Record<string, unknown>, turn: number) => Promise<{ ok: boolean; text: string; model?: string }>;

/** 模型这一轮看到和说的全部内容（system prompt 单独存） */
export interface TranscriptItem {
  role: string;
  text?: string;
  toolCalls?: Array<{ name: string; args: unknown }>;
  toolName?: string;
  isError?: boolean;
}

/** 跑的过程中推给前端的事件；step = 第几次模型调用（1 起） */
export type StepEvent =
  | { type: "step_start"; step: number }
  | { type: "text"; step: number; delta: string }
  | { type: "step_end"; step: number; toolCalls: string[]; usage: Usage | null };

export interface TurnRequest {
  model: ModelOption;
  systemPrompt: string;
  prompt: string;
  tools: ToolSpec[];
  callTool: CallTool;
  /** 没到 callTool 就被 pi 拦下的调用（工具不存在、参数校验失败）：记下来，前端和记录里才看得到 */
  onRejected?: (name: string, args: Record<string, unknown>, turn: number, reason: string) => void;
  history?: unknown[];
  maxSteps: number;
  timeoutMs: number;
  onEvent?: (e: StepEvent) => void;
}

export interface TurnResult {
  answer: string;
  error: string;
  steps: number;
  usage: Usage[];
  /** 只含本轮：用户这句和之后的模型、工具消息 */
  transcript: TranscriptItem[];
  /** 本轮结束时的完整上下文；出错时原样是 history（库可能已被改过，不在同一个库上重跑） */
  messages: unknown[];
}

/** 可替换的“跑一轮”：真实实现用 pi，测试用剧本 */
export type TurnRunner = (req: TurnRequest) => Promise<TurnResult>;

type AnyMsg = { role?: string; content?: unknown; usage?: Record<string, number>; toolName?: string; isError?: boolean };

/** 拼接文本块。有些 OpenAI 兼容网关在流末尾把整段文本再发一遍（"AB" + "AB"）：去掉重复块和整体重复。 */
function joinText(parts: string[]): string {
  const seen = new Set<string>();
  const kept = parts.filter((p) => { const k = p.trim(); if (!k) return true; if (seen.has(k)) return false; seen.add(k); return true; });
  const s = kept.join("");
  const t = s.trim();
  const half = t.length / 2;
  return Number.isInteger(half) && half > 0 && t.slice(0, half) === t.slice(half) ? t.slice(0, half) : s;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return joinText(content.filter((c: { type?: string }) => c.type === "text").map((c: { text?: string }) => c.text ?? ""));
}

function usageOf(m: AnyMsg): Usage | null {
  if (m.role !== "assistant" || !m.usage) return null;
  const u = m.usage;
  const cacheRead = u.cacheRead ?? 0;
  return { prompt: (u.input ?? 0) + cacheRead + (u.cacheWrite ?? 0), cache_read: cacheRead, output: u.output ?? 0 };
}

const toolCallsOf = (m: AnyMsg) => (Array.isArray(m.content)
  ? m.content.filter((c: { type?: string }) => c.type === "toolCall") as Array<{ name?: string; arguments?: unknown }>
  : []);

/** 按 toolCallId 找模型给的参数 */
function argsOf(messages: AnyMsg[], id: string): Record<string, unknown> {
  for (let i = messages.length - 1; i >= 0; i--) {
    const c = toolCallsOf(messages[i]).find((x) => (x as { id?: string }).id === id);
    if (c) return (c.arguments ?? {}) as Record<string, unknown>;
  }
  return {};
}

function transcriptOf(messages: AnyMsg[]): TranscriptItem[] {
  return messages.map((m) => {
    if (m.role === "assistant") {
      const calls = toolCallsOf(m).map((c) => ({ name: c.name ?? "", args: c.arguments ?? {} }));
      return { role: "assistant", text: textOf(m.content), ...(calls.length ? { toolCalls: calls } : {}) };
    }
    if (m.role === "toolResult") return { role: "tool", toolName: m.toolName, text: textOf(m.content), isError: !!m.isError };
    return { role: m.role ?? "unknown", text: textOf(m.content) };
  });
}

function lastAssistantText(messages: AnyMsg[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && Array.isArray(m.content)) return textOf(m.content).trim();
  }
  return "";
}

function buildTools(specs: ToolSpec[], callTool: CallTool, step: () => number, executed: Set<string>): AgentTool[] {
  return specs.map((spec) => ({
    name: spec.name,
    label: spec.name,
    description: spec.description,
    // pi 按 tool.parameters 校验参数（不合格直接把错误回给模型，不调 gym），并做类型转换（"1" → 1）。
    // 校验用 gym 的原始 schema（服务端真正接受的）；发给模型的是清洗后的版本，见 bench.ts。
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    parameters: spec.parameters as any,
    // 一批调用里只要有一个 sequential，pi 就整批按顺序执行；全是 parallel 才并发
    executionMode: isReadOnlyTool(spec.name) ? "parallel" as const : "sequential" as const,
    execute: async (id, params) => {
      executed.add(id);
      // 模型看到的是官方格式（json.dumps 的 MCP 结果，错误也在里面）；没有就退回纯文本
      const r = await callTool(spec.name, (params ?? {}) as Record<string, unknown>, step());
      return { content: [{ type: "text" as const, text: r.model ?? r.text }], details: {} };
    },
  }));
}

/** 真实实现：pi Agent 跑一轮。 */
export function piRunner(registry: ModelRegistry): TurnRunner {
  return async (req) => {
    const history = Array.isArray(req.history) ? req.history : [];
    let step = 0;
    let turns = 0;
    const executed = new Set<string>();   // 真正进了 execute 的 toolCallId
    // 发给模型的 schema：官方清洗过的版本（深拷贝，cleanJsonSchema 会原地改）
    const schemas = new Map(req.tools.map((t) => [t.name, cleanJsonSchema(structuredClone(t.parameters))]));
    const agent = new Agent({
      initialState: {
        systemPrompt: req.systemPrompt, model: registry.resolve(req.model),
        tools: buildTools(req.tools, req.callTool, () => step, executed),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        messages: history as any,
      },
      streamFn: benchStream(registry.streamFn, schemas),
      // 每次模型调用（连同它的工具执行）算一步；到 maxSteps 就停
      shouldStopAfterTurn: () => ++turns >= req.maxSteps,
    });
    agent.subscribe((e) => {
      if (e.type === "turn_start") {
        step += 1;       // 不能写在 onEvent?.(...) 的参数里：没有 onEvent 时整个调用连同参数都会被跳过
        req.onEvent?.({ type: "step_start", step });
      }
      else if (e.type === "message_update" && e.assistantMessageEvent.type === "text_delta") {
        req.onEvent?.({ type: "text", step, delta: e.assistantMessageEvent.delta });
      } else if (e.type === "tool_execution_end" && !executed.has(e.toolCallId)) {
        const args = (e as unknown as { args?: Record<string, unknown> }).args ?? argsOf(agent.state.messages as AnyMsg[], e.toolCallId);
        req.onRejected?.(e.toolName, args, step, textOf((e.result as { content?: unknown })?.content));
      } else if (e.type === "message_end" && (e.message as AnyMsg).role === "assistant") {
        const m = e.message as AnyMsg;
        req.onEvent?.({ type: "step_end", step, toolCalls: toolCallsOf(m).map((c) => c.name ?? ""), usage: usageOf(m) });
      }
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((res) => { timer = setTimeout(() => res("timeout"), req.timeoutMs); });
    const failed = (error: string, messages: AnyMsg[] = []): TurnResult => ({
      answer: "", error, steps: step, usage: messages.map(usageOf).filter((u): u is Usage => !!u), transcript: [], messages: history,
    });
    try {
      const outcome = await Promise.race([agent.prompt(req.prompt).then(() => "done" as const), timeout]);
      if (outcome === "timeout") {
        agent.abort();
        return failed(`agent timeout after ${req.timeoutMs}ms`, (agent.state.messages as AnyMsg[]).slice(history.length));
      }
    } catch (e) {
      return failed(`agent error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(timer);
    }
    const messages = agent.state.messages as AnyMsg[];
    const fresh = messages.slice(history.length);
    const answer = lastAssistantText(fresh);
    if (!answer && agent.state.errorMessage) return failed(`agent error: ${agent.state.errorMessage}`, fresh);
    return { answer, error: "", steps: step, usage: fresh.map(usageOf).filter((u): u is Usage => !!u),
      transcript: transcriptOf(fresh), messages };
  };
}
