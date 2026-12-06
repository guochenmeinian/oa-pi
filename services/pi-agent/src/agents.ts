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
import type { Config } from "./config.js";
import { callTool } from "./backend.js";

export interface AgentRuntime {
  model: Model<"openai-completions">;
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

export interface ToolLoopResult {
  output: string;
  steps: number;
  toolCalls: Array<{ name: string; ok: boolean }>;
  latencyMs: number;
}

function lastAssistantText(agent: Agent): string {
  const messages = agent.state.messages;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; content?: unknown };
    if (m.role === "assistant" && Array.isArray(m.content)) {
      return m.content
        .filter((c: { type?: string }) => c.type === "text")
        .map((c: { text?: string }) => c.text ?? "")
        .join("")
        .trim();
    }
  }
  return "";
}

/** Single model call (no tools); returns the final text. */
export async function runAgent(runtime: AgentRuntime, systemPrompt: string, prompt: string): Promise<string> {
  const agent = new Agent({
    initialState: { systemPrompt, model: runtime.model, tools: [] },
    streamFn: runtime.streamFn,
  });
  await agent.prompt(prompt);
  const text = lastAssistantText(agent);
  if (!text && agent.state.errorMessage) throw new Error(`agent error: ${agent.state.errorMessage}`);
  return text;
}

function buildTools(config: Config, runId: string, specs: ToolSpec[], log: ToolLoopResult["toolCalls"]): AgentTool[] {
  return specs.map((spec) => ({
    name: spec.name,
    label: spec.name,
    description: spec.description,
    // Plain JSON Schema: pi-ai validates non-TypeBox schemas with JSON-schema coercion.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    parameters: spec.parameters as any,
    execute: async (_id, params, signal) => {
      try {
        const data = await callTool(config, runId, spec.name, (params ?? {}) as Record<string, unknown>, signal);
        log.push({ name: spec.name, ok: true });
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
  req: { runId: string; systemPrompt: string; messages: ChatTurn[]; tools: ToolSpec[]; maxSteps: number },
): Promise<ToolLoopResult> {
  const started = Date.now();
  const log: ToolLoopResult["toolCalls"] = [];
  let turns = 0;
  const agent = new Agent({
    initialState: {
      systemPrompt: req.systemPrompt,
      model: runtime.model,
      tools: buildTools(config, req.runId, req.tools, log),
    },
    streamFn: runtime.streamFn,
    // Step budget: on the last turn remove the tools so the model has to answer from what it has.
    prepareNextTurnWithContext: (ctx) => {
      turns += 1;
      return turns >= req.maxSteps - 1 ? { context: { ...ctx.context, tools: [] } } : undefined;
    },
  });
  await agent.prompt(renderPrompt(req.messages));
  const output = lastAssistantText(agent);
  if (!output && agent.state.errorMessage) throw new Error(`agent error: ${agent.state.errorMessage}`);
  return { output, steps: turns + 1, toolCalls: log, latencyMs: Date.now() - started };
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
