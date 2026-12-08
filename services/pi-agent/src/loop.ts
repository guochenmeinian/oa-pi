/**
 * Function-calling agent loop on pi (@earendil-works/pi-agent-core).
 *
 * One call = one turn: the user says something, the agent calls tools until it answers. The backend sends the
 * system prompt (the domain rules), the user prompt, the tool schemas and, in a chat, the full message history
 * returned by the previous turn (this service keeps no state). Executing a tool calls back the backend with
 * run_id; the backend forwards it to that run's MCP server and returns the text result.
 */
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import type { Config } from "./config.js";
import type { ModelRef, Runtime } from "./providers.js";
import { callTool } from "./backend.js";

/** OpenAI-style function definition sent by the backend. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LoopRequest {
  runId: string;
  systemPrompt: string;
  prompt: string;
  tools: ToolSpec[];
  maxSteps: number;
  model?: ModelRef | null;
  /** Messages returned by the previous turn of the same chat, passed back unchanged. */
  history?: unknown[];
}

/** Token usage of one model call. prompt = all input tokens; cacheRead = the part served from the prefix cache. */
export interface CallUsage { turn: number; prompt: number; cacheRead: number; output: number }

/** What the model saw and said, in order (the system prompt is sent separately). */
export interface TranscriptItem {
  role: string;
  text?: string;
  toolCalls?: Array<{ name: string; args: unknown }>;
  toolName?: string;
  isError?: boolean;
}

/** Live progress of one turn, streamed to the backend while the loop runs. step = 1-based model call. */
export type LoopEvent =
  | { type: "step_start"; step: number }
  | { type: "text"; step: number; delta: string }
  | { type: "step_end"; step: number; toolCalls: string[]; usage: CallUsage | null };

export interface LoopResult {
  output: string;
  model: string;
  steps: number;
  latencyMs: number;
  usage: CallUsage[];
  /** This turn only: the user prompt and what followed. */
  transcript: TranscriptItem[];
  /** Full context after this turn; the backend sends it back as `history` next turn. */
  messages: unknown[];
}

type AnyMsg = { role?: string; content?: unknown; usage?: Record<string, number>; toolName?: string; isError?: boolean };

/** Join text blocks. Some OpenAI-compatible gateways resend the whole text at the end of the stream
 *  ("AB" + "AB"): drop repeated blocks and a doubled whole. */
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

function usageOf(messages: AnyMsg[]): CallUsage[] {
  const out: CallUsage[] = [];
  for (const m of messages) {
    if (m.role !== "assistant" || !m.usage) continue;
    const u = m.usage;
    const cacheRead = u.cacheRead ?? 0;
    out.push({ turn: out.length + 1, prompt: (u.input ?? 0) + cacheRead + (u.cacheWrite ?? 0), cacheRead, output: u.output ?? 0 });
  }
  return out;
}

function transcriptOf(messages: AnyMsg[]): TranscriptItem[] {
  return messages.map((m) => {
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

function lastAssistantText(messages: AnyMsg[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && Array.isArray(m.content)) return textOf(m.content).trim();
  }
  return "";
}

function buildTools(config: Config, runId: string, specs: ToolSpec[], currentTurn: () => number): AgentTool[] {
  return specs.map((spec) => ({
    name: spec.name,
    label: spec.name,
    description: spec.description,
    // Plain JSON Schema: pi-ai validates non-TypeBox schemas with JSON-schema coercion.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    parameters: spec.parameters as any,
    execute: async (_id, params, signal) => {
      // Business errors come back as text starting with "ERROR: "; transport errors throw and pi shows them to the model.
      const text = await callTool(config, runId, spec.name, (params ?? {}) as Record<string, unknown>, currentTurn(), signal);
      return { content: [{ type: "text" as const, text }], details: {} };
    },
  }));
}

export async function runLoop(runtime: Runtime, config: Config, req: LoopRequest,
  onEvent?: (e: LoopEvent) => void): Promise<LoopResult> {
  const started = Date.now();
  const model = runtime.resolve(req.model);
  let turns = 0;
  let step = 0;
  const history = Array.isArray(req.history) ? req.history : [];
  const agent = new Agent({
    initialState: {
      systemPrompt: req.systemPrompt, model, tools: buildTools(config, req.runId, req.tools, () => step),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      messages: history as any,
    },
    streamFn: runtime.streamFn,
    prepareNextTurnWithContext: (ctx) => {
      turns += 1;
      // Step budget: on the last turn remove the tools so the model has to answer with what it has.
      return turns >= req.maxSteps - 1 ? { context: { ...ctx.context, tools: [] } } : undefined;
    },
  });
  if (onEvent) {
    agent.subscribe((e) => {
      if (e.type === "turn_start") onEvent({ type: "step_start", step: ++step });
      else if (e.type === "message_update" && e.assistantMessageEvent.type === "text_delta") {
        onEvent({ type: "text", step, delta: e.assistantMessageEvent.delta });
      } else if (e.type === "message_end" && (e.message as AnyMsg).role === "assistant") {
        const m = e.message as AnyMsg;
        const calls = Array.isArray(m.content)
          ? m.content.filter((c: { type?: string }) => c.type === "toolCall").map((c: { name?: string }) => c.name ?? "")
          : [];
        onEvent({ type: "step_end", step, toolCalls: calls, usage: usageOf([m])[0] ?? null });
      }
    });
  } else {
    agent.subscribe((e) => { if (e.type === "turn_start") step++; });
  }
  await agent.prompt(req.prompt);
  const messages = agent.state.messages as AnyMsg[];
  const fresh = messages.slice(history.length);
  const output = lastAssistantText(fresh);
  if (!output && agent.state.errorMessage) throw new Error(`agent error: ${agent.state.errorMessage}`);
  return { output, model: model.id, steps: step || turns + 1, latencyMs: Date.now() - started,
    usage: usageOf(fresh), transcript: transcriptOf(fresh), messages };
}
