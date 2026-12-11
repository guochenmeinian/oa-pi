/**
 * Agent 一“轮”：用户说一句话，模型调若干次工具直到给出回答。基于 pi（@earendil-works/pi-agent-core）的 Agent。
 *
 * 输入：system prompt（题目自带的领域规则）、这句话、工具（来自沙盒层的 Episode）、上一轮结束时的完整上下文。
 * 评测时一道题一轮；对话时一个会话多轮，messages 存在会话里，下一轮作为 history 原样传回。
 *
 * 最多 maxSteps 次模型调用，每次都给全部工具；第 maxSteps 次调用如果还要调工具，执行完就停。
 * 采样、重试、schema 见 tools.ts；工具结果压紧、旧结果折叠、追加的说明见 context.ts。
 * 同一步里全是只读工具时并行执行；工具参数先按 schema 校验。
 *
 * 调度和每个业务 agent（agents/team.ts）都用这里的 piRunner 跑，只是传进来的东西不同：
 *   actor    这一轮是谁在跑（调度 / 某个业务 agent 的第几次分派）：事件、工具调用记录、trace 都带上它
 *   confirm  写操作执行前问一下用户（pi 的 beforeToolCall 钩子）；不给就不问（评测）
 */
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { context, trace, type Context, type Span } from "@opentelemetry/api";
import { attrs, child, fail, json } from "../obs/trace.js";
import { compactHistory, notesPrompt, toolView } from "./context.js";
import { cleanJsonSchema, isReadOnlyTool, modelStream } from "./tools.js";
import type { ModelOption, ModelRegistry, Usage } from "../models.js";
import type { ToolSpec } from "../sandbox/episode.js";
import type { Delegation, TeamContext } from "../agents/protocol.js";

/** 谁在跑这一轮：调度（agent = "orchestrator"）或业务 agent（agent = "hr"，id = 第几次分派 "d2"） */
export interface Actor { agent: string; id: string }

/** 执行一次工具调用；turn 是第几次模型调用（1 起） */
export type CallTool = (name: string, args: Record<string, unknown>, turn: number, actor?: Actor)
  => Promise<{ ok: boolean; text: string; model?: string }>;

/** 写操作确认：approved = false 时工具不执行，reason 作为工具结果交给模型 */
export interface ConfirmDecision { approved: boolean; reason?: string }
export type Confirm = (req: { tool: string; args: Record<string, unknown>; actor?: Actor }) => Promise<ConfirmDecision>;

/** 模型这一轮看到和说的全部内容（system prompt 单独存） */
export interface TranscriptItem {
  role: string;
  text?: string;
  toolCalls?: Array<{ name: string; args: unknown }>;
  toolName?: string;
  isError?: boolean;
}

/** 跑的过程中推给前端的事件；step = 第几次模型调用（1 起） */
export type StepEvent = (
  | { type: "step_start"; step: number }
  | { type: "text"; step: number; delta: string }
  | { type: "step_end"; step: number; toolCalls: string[]; usage: Usage | null }
) & { agent?: string; delegation?: string };

export interface TurnRequest {
  /** 这一轮是哪个 agent 在跑 */
  actor?: Actor;
  /** 写操作执行前的确认；不给就直接执行 */
  confirm?: Confirm;
  /** 公司上下文（登录的员工、各系统的规则），调度和业务 agent 的提示词用 */
  team?: TeamContext;
  /** 告诉模型的“今天”（YYYY-MM-DD）：环境里的时间戳是真实时钟，不能拿来推日期 */
  today?: string;
  /** task = 做一道题；chat = 自由提问（多加几条对话用的说明） */
  mode?: "task" | "chat";
  model: ModelOption;
  systemPrompt: string;
  prompt: string;
  tools: ToolSpec[];
  callTool: CallTool;
  /** 没到 callTool 就被 pi 拦下的调用（工具不存在、参数校验失败）：记下来，前端和记录里才看得到 */
  onRejected?: (name: string, args: Record<string, unknown>, turn: number, reason: string, actor?: Actor) => void;
  history?: unknown[];
  maxSteps: number;
  timeoutMs: number;
  onEvent?: (e: StepEvent) => void;
  /**
   * 按需加载：每一步实际发给模型的工具名（不给 = tools 全部）。每步开始前调一次（pi 的 prepareNextTurn），
   * 上一步 load 进来的工具下一步就能用。tools 是全集，用来执行和校验。
   */
  activeTools?: () => ReadonlySet<string>;
  /** 工具执行完、结果交给模型之前（pi 的 afterToolCall）：返回 note 就把它接在工具结果后面 */
  afterTool?: (call: { name: string; args: Record<string, unknown>; text: string }) => string | undefined;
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
  /** 这一轮的每次分派（给谁、交代了什么、交回了什么） */
  delegations?: Delegation[];
  /** 这个 agent 实际收到的系统提示词（完整记录里看） */
  system_prompt?: string;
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

/** 模型这一步看到的上下文，转成 Langfuse 能渲染的 [{role, content}]；每条截断，免得 trace 过大 */
function chatOf(systemPrompt: string, messages: AnyMsg[]): Array<Record<string, unknown>> {
  const cut = (t = "") => (t.length > 4000 ? `${t.slice(0, 4000)}…` : t);
  return [{ role: "system", content: cut(systemPrompt) }, ...transcriptOf(messages).map((m) => m.role === "tool"
    ? { role: "tool", name: m.toolName, content: cut(m.text) }
    : { role: m.role, content: cut(m.text), ...(m.toolCalls ? { tool_calls: m.toolCalls } : {}) })];
}

/** 一次模型调用的用量 → span 属性：pi 的字段名、OTel GenAI 约定、Langfuse 用量与费用明细 */
function usageAttrs(model: ModelOption, u: Usage) {
  const fresh = u.prompt - u.cache_read;
  const p = model.price;
  const costs = p ? { input: (fresh * p[0]) / 1e6, input_cached_tokens: (u.cache_read * p[1]) / 1e6, output: (u.output * p[2]) / 1e6 } : null;
  return attrs({
    "pi.ai.usage.input_tokens": fresh, "pi.ai.usage.cache_read_tokens": u.cache_read, "pi.ai.usage.output_tokens": u.output,
    "gen_ai.usage.input_tokens": u.prompt, "gen_ai.usage.output_tokens": u.output,
    "langfuse.observation.usage_details": { input: fresh, input_cached_tokens: u.cache_read, output: u.output },
    "langfuse.observation.cost_details": costs && { ...costs, total: costs.input + costs.input_cached_tokens + costs.output },
  });
}

/**
 * 工具调用包一层 span（挂在 agent span 下）。callTool 在这个 span 的上下文里执行：
 * 如果工具本身又跑了一个 agent（team 的 delegate），那个 agent 的 span 就挂在这次工具调用下面，trace 里是一棵完整的树。
 */
async function tracedCall(parent: Context, step: number, name: string, args: Record<string, unknown>, callTool: CallTool, actor?: Actor) {
  const span = child(parent, `tool ${name}`, attrs({
    "langfuse.observation.type": "tool", "gen_ai.tool.name": name, "oa.step": step,
    "langfuse.observation.input": json(args),
  }));
  try {
    const r = await context.with(trace.setSpan(parent, span), () => callTool(name, args, step, actor));
    span.setAttribute("langfuse.observation.output", json(r.text, 8000));
    if (!r.ok) fail(span, r.text.slice(0, 300));
    return r;
  } catch (e) {
    fail(span, e);
    throw e;
  } finally {
    span.end();
  }
}

function buildTools(specs: ToolSpec[], callTool: CallTool, step: () => number, executed: Set<string>, parent: Context,
  actor?: Actor): AgentTool[] {
  return specs.map((spec) => ({
    name: spec.name,
    label: spec.name,
    description: spec.description,
    // pi 按 tool.parameters 校验参数（不合格直接把错误回给模型，不调 gym），并做类型转换（"1" → 1）。
    // 校验用 gym 的原始 schema（服务端真正接受的）；发给模型的是清洗后的版本，见 tools.ts。
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    parameters: spec.parameters as any,
    // 一批调用里只要有一个 sequential，pi 就整批按顺序执行；全是 parallel 才并发。
    // 工具可以自己声明（delegate：不同业务 agent 可以并行）；否则按名字判断读写
    executionMode: (spec.parallel ?? isReadOnlyTool(spec.name)) ? "parallel" as const : "sequential" as const,
    execute: async (id, params) => {
      executed.add(id);
      const r = await tracedCall(parent, step(), spec.name, (params ?? {}) as Record<string, unknown>, callTool, actor);
      // terminate：这个工具调完就结束本轮（业务 agent 的 report），不再调一次模型；被退回（ok = false）就不结束，让模型改了再交
      return { content: [{ type: "text" as const, text: toolView(r) }], details: {}, ...(spec.terminate && r.ok ? { terminate: true } : {}) };
    },
  }));
}

/** 哪些调用要确认：发到系统里的写工具。读工具和 harness 自己的工具（report、delegate）不用。 */
export function needsConfirm(spec: ToolSpec | undefined): boolean {
  return !!spec && !spec.internal && !isReadOnlyTool(spec.name);
}

export const todayNote = (d: string) =>
  `# Today\n\nToday is ${d}. Resolve relative dates ("this year", "next week", "from September 1") against it.`;

/** 真实实现：pi Agent 跑一轮。 */
export function piRunner(registry: ModelRegistry): TurnRunner {
  return async (req) => {
    const history = Array.isArray(req.history) ? req.history : [];
    let step = 0;
    let turns = 0;
    const executed = new Set<string>();   // 真正进了 execute 的 toolCallId
    // 发给模型的 schema：官方清洗过的版本（深拷贝，cleanJsonSchema 会原地改）
    const schemas = new Map(req.tools.map((t) => [t.name, cleanJsonSchema(structuredClone(t.parameters))]));
    const systemPrompt = [req.systemPrompt, notesPrompt(req.mode ?? "task"), req.today ? todayNote(req.today) : ""]
      .map((x) => x.trim()).filter(Boolean).join("\n\n\n");
    const actor = req.actor;
    const stamp = actor ? { agent: actor.agent, delegation: actor.id } : {};   // 事件上标明是谁
    const agentSpan = child(context.active(), actor ? `agent ${actor.agent}` : "agent", attrs({
      "langfuse.observation.type": "agent", "gen_ai.request.model": req.model.id,
      "oa.agent": actor?.agent, "oa.delegation": actor?.id,
      "langfuse.observation.input": req.prompt, "oa.history_messages": history.length,
      "oa.tools": req.tools.map((t) => t.name), "oa.max_steps": req.maxSteps,
    }));
    // 可观测：这一轮一个 agent span，挂在调用方的活动 span（chat / eval / 上一级的 delegate）下；没开追踪时全是空操作
    const agentCtx = trace.setSpan(context.active(), agentSpan);
    let gen: Span | null = null;          // 当前这次模型调用的 span
    let firstChunk = false;
    const tools = buildTools(req.tools, req.callTool, () => step, executed, agentCtx, actor);
    const specs = new Map(req.tools.map((t) => [t.name, t]));
    // 按需加载：pi 拿到全部工具，目录里的工具都能执行；发给模型的定义只有已激活的那些。
    // 模型照目录直接调了没加载的工具也照常执行（callTool 里顺手加载），不会被当成“工具不存在”。
    const visible = <T extends { name: string }>(ts: T[] | undefined) => (req.activeTools ? ts?.filter((t) => req.activeTools!().has(t.name)) : ts);
    const stream = modelStream(registry.streamFn, schemas);
    const agent = new Agent({
      initialState: {
        systemPrompt, model: registry.resolve(req.model),
        tools,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        messages: history as any,
      },
      streamFn: (model, c, o) => stream(model, { ...c, tools: visible(c.tools) }, o),
      // 发给模型前折叠更早轮次的工具结果（agent.state.messages 不变，存下来的 history 仍完整）
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      transformContext: async (msgs: any[]) => compactHistory(msgs),
      // 写操作确认：pi 在参数校验之后、执行之前调这个钩子；返回 block 就不执行，reason 作为错误结果交给模型
      ...(req.confirm ? { beforeToolCall: async ({ toolCall, args }: { toolCall: { name: string }; args: unknown }) => {
        if (!needsConfirm(specs.get(toolCall.name))) return undefined;
        const d = await req.confirm!({ tool: toolCall.name, args: (args ?? {}) as Record<string, unknown>, actor });
        return d.approved ? undefined : { block: true, reason: d.reason ?? "The employee declined this action." };
      } } : {}),
      // 工具结果的补充说明（例如查询为空时提示换个查法）：接在结果后面，模型看得到，记录里也看得到
      ...(req.afterTool ? { afterToolCall: async ({ toolCall, args, result }: { toolCall: { name: string }; args: unknown; result: { content?: unknown } }) => {
        const text = textOf(result.content);
        const note = req.afterTool!({ name: toolCall.name, args: (args ?? {}) as Record<string, unknown>, text });
        return note ? { content: [{ type: "text" as const, text: `${text}\n\n${note}` }] } : undefined;
      } } : {}),
      // 每次模型调用（连同它的工具执行）算一步；到 maxSteps 就停
      shouldStopAfterTurn: () => ++turns >= req.maxSteps,
    });
    agent.subscribe((e) => {
      if (e.type === "turn_start") {
        step += 1;       // 不能写在 onEvent?.(...) 的参数里：没有 onEvent 时整个调用连同参数都会被跳过
        req.onEvent?.({ type: "step_start", step, ...stamp });
        gen?.end();
        firstChunk = false;
        gen = child(agentCtx, "generation", attrs({
          "langfuse.observation.type": "generation", "oa.step": step,
          "gen_ai.system": req.model.provider, "gen_ai.request.model": req.model.id, "pi.ai.model": req.model.id,
          "langfuse.observation.model.name": req.model.id,
        }));
      }
      if (e.type === "message_update" && !firstChunk && gen) {
        // 首 token 时间（TTFT）：第一个输出块，文字或工具调用都算（只调工具的步没有文字）
        firstChunk = true;
        gen.setAttribute("langfuse.observation.completion_start_time", new Date().toISOString());
      }
      if (e.type === "message_start" && (e.message as AnyMsg).role === "assistant" && gen) {
        // 这时上下文已包含本轮用户输入和上一步的工具结果 = 模型这次请求实际看到的内容
        gen.setAttribute("langfuse.observation.input", json(chatOf(systemPrompt, compactHistory(agent.state.messages as AnyMsg[])), 60_000));
      }
      else if (e.type === "message_update" && e.assistantMessageEvent.type === "text_delta") {
        req.onEvent?.({ type: "text", step, delta: e.assistantMessageEvent.delta, ...stamp });
      } else if (e.type === "tool_execution_end" && !executed.has(e.toolCallId)) {
        const args = (e as unknown as { args?: Record<string, unknown> }).args ?? argsOf(agent.state.messages as AnyMsg[], e.toolCallId);
        const reason = textOf((e.result as { content?: unknown })?.content);
        req.onRejected?.(e.toolName, args, step, reason, actor);
        const s = child(agentCtx, `rejected ${e.toolName}`, attrs({
          "langfuse.observation.type": "event", "oa.step": step, "langfuse.observation.input": json(args),
          "langfuse.observation.output": reason }));
        fail(s, reason);
        s.end();
      } else if (e.type === "message_end" && (e.message as AnyMsg).role === "assistant") {
        const m = e.message as AnyMsg;
        const usage = usageOf(m);
        const calls = toolCallsOf(m);
        req.onEvent?.({ type: "step_end", step, toolCalls: calls.map((c) => c.name ?? ""), usage, ...stamp });
        if (gen) {
          gen.setAttributes(attrs({
            "langfuse.observation.output": json({ role: "assistant", content: textOf(m.content),
              ...(calls.length ? { tool_calls: calls.map((c) => ({ name: c.name, arguments: c.arguments })) } : {}) }),
            "pi.ai.response.stop_reason": (m as { stopReason?: string }).stopReason,
          }));
          if (usage) gen.setAttributes(usageAttrs(req.model, usage));
          const err = (m as { errorMessage?: string }).errorMessage;
          if (err) fail(gen, err);
          gen.end();
          gen = null;
        }
      }
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((res) => { timer = setTimeout(() => res("timeout"), req.timeoutMs); });
    const failed = (error: string, messages: AnyMsg[] = []): TurnResult => ({
      answer: "", error, steps: step, usage: messages.map(usageOf).filter((u): u is Usage => !!u), transcript: [], messages: history,
    });
    const finish = (r: TurnResult): TurnResult => {
      gen?.end();
      const t = r.usage.reduce((a, u) => ({ prompt: a.prompt + u.prompt, cache_read: a.cache_read + u.cache_read, output: a.output + u.output }),
        { prompt: 0, cache_read: 0, output: 0 });
      agentSpan.setAttributes(attrs({ "langfuse.observation.output": r.answer, "oa.steps": r.steps,
        "oa.tokens.prompt": t.prompt, "oa.tokens.cache_read": t.cache_read, "oa.tokens.output": t.output }));
      if (r.error) fail(agentSpan, r.error);
      agentSpan.end();
      return { ...r, system_prompt: systemPrompt };
    };
    try {
      const outcome = await Promise.race([agent.prompt(req.prompt).then(() => "done" as const), timeout]);
      if (outcome === "timeout") {
        agent.abort();
        return finish(failed(`agent timeout after ${req.timeoutMs}ms`, (agent.state.messages as AnyMsg[]).slice(history.length)));
      }
    } catch (e) {
      return finish(failed(`agent error: ${e instanceof Error ? e.message : String(e)}`));
    } finally {
      clearTimeout(timer);
    }
    const messages = agent.state.messages as AnyMsg[];
    const fresh = messages.slice(history.length);
    const answer = lastAssistantText(fresh);
    if (!answer && agent.state.errorMessage) return finish(failed(`agent error: ${agent.state.errorMessage}`, fresh));
    const last = fresh.at(-1) as { role?: string; stopReason?: string } | undefined;
    if (!answer && last?.role === "assistant" && last.stopReason === "length") {
      return finish(failed("output truncated: hit max_tokens", fresh));
    }
    return finish({ answer, error: "", steps: step, usage: fresh.map(usageOf).filter((u): u is Usage => !!u),
      transcript: transcriptOf(fresh), messages });
  };
}
