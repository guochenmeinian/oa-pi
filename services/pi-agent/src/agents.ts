/**
 * Agent execution on pi (@earendil-works/pi-agent-core).
 *
 * - runAgent:     one model call for structured single-step agents (intent / rewrite / answer / verify).
 * - runToolLoop:  function-calling loop. Tool definitions arrive with each request from the Python control plane
 *                 (already filtered by the user's permissions); executing a tool calls back the backend with run_id.
 *                 System prompts live in Python (app/harness/agent_prompt.py), not here.
 */
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import type { ModelRef } from "./providers.js";
import type { Config } from "./config.js";
import { callTool } from "./backend.js";

export interface AgentRuntime {
  /** Default model; a request may ask for another one via resolve(). */
  model: Model<"openai-completions">;
  resolve: (ref?: ModelRef | null) => Model<"openai-completions">;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  streamFn: any; // models.streamSimple.bind(models): third-party type boundary
}

export type AgentType = "intent" | "rewrite" | "answer" | "verify";

/** OpenAI-style function definition sent by the backend (GET /internal/tools has the same shape). */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/** Token usage of one model call. prompt = all input tokens; cacheRead = the part served from the provider's prefix cache. */
export interface CallUsage { turn: number; prompt: number; cacheRead: number; output: number }

/** What the model saw and said, in order (system prompt is sent separately). */
export interface TranscriptItem {
  role: string;
  text?: string;
  toolCalls?: Array<{ name: string; args: unknown }>;
  toolName?: string;
  isError?: boolean;
}

export interface ToolLoopResult {
  output: string;
  model: string;
  steps: number;
  toolCalls: Array<{ name: string; ok: boolean }>;
  latencyMs: number;
  usage: CallUsage[];
  transcript: TranscriptItem[];
}

type AnyMsg = { role?: string; content?: unknown; usage?: Record<string, number>; toolName?: string; isError?: boolean };

/** 拼接文本块。部分 OpenAI 兼容网关在流结束时会把整段文字再发一遍，
 * 结果变成 "AB" + "AB"：重复的文本块和整段重复都去掉。 */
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

/** Per-call usage from the agent's assistant messages (pi-ai fills usage from the provider response). */
export function usageOf(agent: Agent): CallUsage[] {
  const out: CallUsage[] = [];
  for (const m of agent.state.messages as AnyMsg[]) {
    if (m.role !== "assistant" || !m.usage) continue;
    const u = m.usage;
    const cacheRead = u.cacheRead ?? 0;
    out.push({ turn: out.length + 1, prompt: (u.input ?? 0) + cacheRead + (u.cacheWrite ?? 0), cacheRead, output: u.output ?? 0 });
  }
  return out;
}

export function transcriptOf(agent: Agent): TranscriptItem[] {
  return (agent.state.messages as AnyMsg[]).map((m) => {
    if (m.role === "assistant") {
      const calls = Array.isArray(m.content)
        ? m.content.filter((c: { type?: string }) => c.type === "toolCall")
          .map((c: { name?: string; arguments?: unknown }) => ({ name: c.name ?? "", args: c.arguments ?? {} }))
        : [];
      return { role: "assistant", text: textOf(m.content), ...(calls.length ? { toolCalls: calls } : {}) };
    }
    if (m.role === "toolResult") return { role: "tool", toolName: m.toolName, text: textOf(m.content), isError: !!m.isError };
    return { role: m.role ?? "unknown", text: textOf(m.content) };
  });
}

function lastAssistantText(agent: Agent): string {
  const messages = agent.state.messages;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; content?: unknown };
    if (m.role === "assistant" && Array.isArray(m.content)) {
      return textOf(m.content).trim();
    }
  }
  return "";
}

/** Single model call (no tools); returns the final text and its token usage. */
export async function runAgent(runtime: AgentRuntime, systemPrompt: string, prompt: string, ref?: ModelRef | null):
  Promise<{ text: string; usage: CallUsage[]; model: string }> {
  const model = runtime.resolve(ref);
  const agent = new Agent({
    initialState: { systemPrompt, model, tools: [] },
    streamFn: runtime.streamFn,
  });
  await agent.prompt(prompt);
  const text = lastAssistantText(agent);
  if (!text && agent.state.errorMessage) throw new Error(`agent error: ${agent.state.errorMessage}`);
  return { text, usage: usageOf(agent), model: model.id };
}

function buildTools(
  config: Config,
  runId: string,
  specs: ToolSpec[],
  log: ToolLoopResult["toolCalls"],
  onUnlock?: (specs: ToolSpec[]) => void,
  currentTurn: () => number = () => 0,
): AgentTool[] {
  return specs.map((spec) => ({
    name: spec.name,
    label: spec.name,
    description: spec.description,
    // Plain JSON Schema: pi-ai validates non-TypeBox schemas with JSON-schema coercion.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    parameters: spec.parameters as any,
    execute: async (_id, params, signal) => {
      try {
        const raw = await callTool(config, runId, spec.name, (params ?? {}) as Record<string, unknown>, signal,
          currentTurn());
        log.push({ name: spec.name, ok: true });
        // load_skill returns the schemas of the tools it unlocks; they join the tool list from the next turn.
        // Fields starting with "_" are internal and are not shown to the model.
        let data = raw;
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          const obj = raw as Record<string, unknown>;
          if (Array.isArray(obj._tool_schemas) && onUnlock) onUnlock(obj._tool_schemas as ToolSpec[]);
          data = Object.fromEntries(Object.entries(obj).filter(([k]) => !k.startsWith("_")));
        }
        return { content: [{ type: "text" as const, text: JSON.stringify(data) }], details: {} };
      } catch (err) {
        log.push({ name: spec.name, ok: false });
        throw err; // pi turns a thrown error into an error tool result for the model
      }
    },
  }));
}

/** Prior turns are rendered into the prompt so the loop starts from a single user message. */
function renderPrompt(messages: ChatTurn[]): string {
  const current = messages[messages.length - 1];
  const history = messages.slice(0, -1);
  if (!history.length) return current?.content ?? "";
  const transcript = history.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`).join("\n");
  return `Conversation so far:\n${transcript}\n\nCurrent message:\n${current?.content ?? ""}`;
}

export async function runToolLoop(
  runtime: AgentRuntime,
  config: Config,
  req: { runId: string; systemPrompt: string; messages: ChatTurn[]; tools: ToolSpec[]; maxSteps: number; model?: ModelRef | null },
): Promise<ToolLoopResult> {
  const started = Date.now();
  const model = runtime.resolve(req.model);
  const log: ToolLoopResult["toolCalls"] = [];
  let turns = 0;
  // Progressive disclosure: the request carries the base tools; load_skill adds business tools at runtime.
  const known = new Set(req.tools.map((t) => t.name));
  let unlocked: AgentTool[] = [];
  const onUnlock = (specs: ToolSpec[]) => {
    const fresh = specs.filter((s) => !known.has(s.name));
    fresh.forEach((s) => known.add(s.name));
    unlocked = unlocked.concat(buildTools(config, req.runId, fresh, log, onUnlock, () => turns + 1));
  };
  const agent = new Agent({
    initialState: {
      systemPrompt: req.systemPrompt,
      model,
      tools: buildTools(config, req.runId, req.tools, log, onUnlock, () => turns + 1),
    },
    streamFn: runtime.streamFn,
    prepareNextTurnWithContext: (ctx) => {
      turns += 1;
      // Step budget: on the last turn remove the tools so the model has to answer from what it has.
      if (turns >= req.maxSteps - 1) return { context: { ...ctx.context, tools: [] } };
      if (!unlocked.length) return undefined;
      const tools = [...(ctx.context.tools ?? []), ...unlocked];
      unlocked = [];
      return { context: { ...ctx.context, tools } };
    },
  });
  await agent.prompt(renderPrompt(req.messages));
  const output = lastAssistantText(agent);
  if (!output && agent.state.errorMessage) throw new Error(`agent error: ${agent.state.errorMessage}`);
  return { output, model: model.id, steps: turns + 1, toolCalls: log, latencyMs: Date.now() - started,
    usage: usageOf(agent), transcript: transcriptOf(agent) };
}

export function extractJson(text: string): unknown {
  let s = text.trim();
  if (s.startsWith("```")) s = s.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "");
  const starts = [s.indexOf("{"), s.indexOf("[")].filter((i) => i >= 0);
  const start = starts.length ? Math.min(...starts) : -1;
  const end = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (start < 0 || end <= start) throw new Error(`no JSON in model output: ${s.slice(0, 200)}`);
  return JSON.parse(s.slice(start, end + 1));
}
