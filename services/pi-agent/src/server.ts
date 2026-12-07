/**
 * Fastify service used only by the Python backend (X-Internal-Token).
 *   POST /v1/agent/run   single-step structured agent (intent / rewrite / answer / verify)
 *   POST /v1/agent/loop  function-calling agent loop over the tools sent with the request
 */
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { timingSafeEqual } from "node:crypto";
import type { Config } from "./config.js";
import {
  extractJson, runAgent, runToolLoop, type AgentRuntime, type AgentType, type ChatTurn, type ToolSpec,
} from "./agents.js";
import type { ModelRef } from "./providers.js";

const AGENT_TYPES = new Set<AgentType>(["intent", "rewrite", "answer", "verify"]);
const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/;

function internalAuthorized(config: Config, header: string | string[] | undefined): boolean {
  if (!config.internalApiToken || typeof header !== "string") return false;
  const expected = Buffer.from(config.internalApiToken);
  const supplied = Buffer.from(header);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

function deny(config: Config, reply: FastifyReply) {
  return reply.code(config.internalApiToken ? 401 : 503).send({
    code: 1, message: config.internalApiToken ? "invalid internal token" : "internal token not configured",
  });
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    handle = setTimeout(() => reject(new Error(`pi agent timeout after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([work, timeout]).finally(() => handle && clearTimeout(handle));
}

const clampTimeout = (v: unknown) => Math.max(250, Math.min(Number(v ?? 30_000), 180_000));

export function buildApp(config: Config, runtime: AgentRuntime): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get("/health", async () => ({ status: "ok", service: "oa-pi-agent", model: runtime.model.id }));

  app.post("/v1/agent/run", async (req, reply) => {
    if (!internalAuthorized(config, req.headers["x-internal-token"])) return deny(config, reply);
    const body = (req.body ?? {}) as {
      agentType?: AgentType; systemPrompt?: string; prompt?: string; outputMode?: "text" | "json";
      timeoutMs?: number; traceId?: string; model?: ModelRef;
    };
    if (!body.agentType || !AGENT_TYPES.has(body.agentType)) return reply.code(400).send({ code: 1, message: "bad agentType" });
    if (!body.systemPrompt || !body.prompt) return reply.code(400).send({ code: 1, message: "systemPrompt and prompt are required" });
    if (body.systemPrompt.length > 32_000 || body.prompt.length > 128_000) {
      return reply.code(413).send({ code: 1, message: "prompt too large" });
    }
    const started = Date.now();
    try {
      const { text, usage, model } = await withTimeout(runAgent(runtime, body.systemPrompt, body.prompt, body.model),
        clampTimeout(body.timeoutMs));
      const output = body.outputMode === "text" ? text : extractJson(text);
      return { code: 0, message: "ok", data: { agentType: body.agentType, output, usage, model, latencyMs: Date.now() - started, traceId: body.traceId ?? "" } };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ code: 1, message: String(err) });
    }
  });

  app.post("/v1/agent/loop", async (req, reply) => {
    if (!internalAuthorized(config, req.headers["x-internal-token"])) return deny(config, reply);
    const body = (req.body ?? {}) as {
      runId?: string; systemPrompt?: string; messages?: ChatTurn[]; tools?: ToolSpec[]; maxSteps?: number; timeoutMs?: number;
      model?: ModelRef;
    };
    const messages = (body.messages ?? []).filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string");
    const tools = (body.tools ?? []).filter((t) => TOOL_NAME.test(t?.name ?? "") && typeof t.parameters === "object");
    if (!body.runId || !body.systemPrompt || !messages.length) {
      return reply.code(400).send({ code: 1, message: "runId, systemPrompt and messages are required" });
    }
    try {
      const result = await withTimeout(runToolLoop(runtime, config, {
        runId: body.runId, systemPrompt: body.systemPrompt, messages, tools,
        maxSteps: Math.max(2, Math.min(Number(body.maxSteps ?? 6), 12)), model: body.model,
      }), clampTimeout(body.timeoutMs));
      const prompt = result.usage.reduce((a, u) => a + u.prompt, 0);
      const hit = result.usage.reduce((a, u) => a + u.cacheRead, 0);
      console.log(`[pi-agent] loop ${body.runId.slice(0, 8)} ${result.model}: ${result.steps} steps, tools=${result.toolCalls.map((t) => t.name).join(",") || "-"}, ${result.latencyMs}ms, cache ${hit}/${prompt}`);
      return { code: 0, message: "ok", data: result };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ code: 1, message: String(err) });
    }
  });

  return app;
}
