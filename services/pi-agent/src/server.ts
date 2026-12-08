/**
 * Fastify service used only by the Python backend (X-Internal-Token).
 *   GET  /health
 *   POST /v1/agent/loop  {runId, systemPrompt, prompt, tools, maxSteps, timeoutMs, model?, history?}
 *                        → {output, usage, transcript, messages, ...}
 *                        With stream: true the reply is NDJSON: step_start / text / step_end lines while the loop
 *                        runs, then {type: "result", data} or {type: "error", message}.
 */
import Fastify, { type FastifyInstance } from "fastify";
import { timingSafeEqual } from "node:crypto";
import type { Config } from "./config.js";
import type { ModelRef, Runtime } from "./providers.js";
import { runLoop, type LoopEvent, type ToolSpec } from "./loop.js";

const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/;

function authorized(config: Config, header: string | string[] | undefined): boolean {
  if (!config.internalApiToken || typeof header !== "string") return false;
  const expected = Buffer.from(config.internalApiToken);
  const supplied = Buffer.from(header);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    handle = setTimeout(() => reject(new Error(`pi agent timeout after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([work, timeout]).finally(() => handle && clearTimeout(handle));
}

const clamp = (v: unknown, lo: number, hi: number, fallback: number) => {
  const n = Number(v ?? fallback);
  return Math.max(lo, Math.min(Number.isFinite(n) ? n : fallback, hi));
};

export function buildApp(config: Config, runtime: Runtime): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024 * 1024 });

  app.get("/health", async () => ({ status: "ok", service: "oa-gym-pi-agent", model: runtime.model.id }));

  app.post("/v1/agent/loop", async (req, reply) => {
    if (!authorized(config, req.headers["x-internal-token"])) {
      return reply.code(config.internalApiToken ? 401 : 503).send({
        code: 1, message: config.internalApiToken ? "invalid internal token" : "internal token not configured" });
    }
    const body = (req.body ?? {}) as {
      runId?: string; systemPrompt?: string; prompt?: string; tools?: ToolSpec[]; maxSteps?: number; timeoutMs?: number;
      model?: ModelRef; history?: unknown[]; stream?: boolean;
    };
    if (!body.runId || !body.systemPrompt || !body.prompt) {
      return reply.code(400).send({ code: 1, message: "runId, systemPrompt and prompt are required" });
    }
    const tools = (body.tools ?? []).filter((t) => TOOL_NAME.test(t?.name ?? "") && typeof t.parameters === "object");
    const run = (onEvent?: (e: LoopEvent) => void) => withTimeout(runLoop(runtime, config, {
      runId: body.runId!, systemPrompt: body.systemPrompt!, prompt: body.prompt!, tools,
      maxSteps: clamp(body.maxSteps, 2, 60, 50), model: body.model,
      history: Array.isArray(body.history) ? body.history : undefined,
    }, onEvent), clamp(body.timeoutMs, 1_000, 1_800_000, 900_000));
    if (body.stream) {
      reply.hijack();
      reply.raw.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" });
      const line = (o: unknown) => { if (!reply.raw.writableEnded) reply.raw.write(JSON.stringify(o) + "\n"); };
      try {
        const result = await run(line);
        console.log(`[pi-agent] ${body.runId.slice(0, 8)} ${result.model}: ${result.steps} steps, ${result.latencyMs}ms (stream)`);
        line({ type: "result", data: result });
      } catch (err) {
        console.error(`[pi-agent] ${body.runId.slice(0, 8)} failed:`, err);
        line({ type: "error", message: String(err) });
      }
      reply.raw.end();
      return reply;
    }
    try {
      const result = await run();
      const prompt = result.usage.reduce((a, u) => a + u.prompt, 0);
      const hit = result.usage.reduce((a, u) => a + u.cacheRead, 0);
      console.log(`[pi-agent] ${body.runId.slice(0, 8)} ${result.model}: ${result.steps} steps, ${result.latencyMs}ms, cache ${hit}/${prompt}`);
      return { code: 0, message: "ok", data: result };
    } catch (err) {
      console.error(`[pi-agent] ${body.runId.slice(0, 8)} failed:`, err);
      return reply.code(502).send({ code: 1, message: String(err) });
    }
  });

  return app;
}
