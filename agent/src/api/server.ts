/**
 * HTTP API（给 web 用；路由和返回格式与原 Python 后端一致，成功是 {code: 0, message: "ok", data}，失败是 {detail}）。
 *
 *   GET  /health
 *   GET  /api/v1/models                     可选模型
 *   GET  /api/v1/gym/status                 各 gym 服务是否在线
 *   GET  /api/v1/tasks?domain=&clean=1&q=   题目列表（带最近一次运行结果）
 *   GET  /api/v1/tasks/:task_id?mode=       题目全部原始字段 + 种子库表行数 + 工具说明
 *   POST /api/v1/runs/stream                {task_id, model?, tag?} → SSE：status / step_* / tool_* / verify / result
 *   GET  /api/v1/runs?task_id=&tag=         运行记录摘要
 *   GET  /api/v1/runs/:run_id               一次运行的完整轨迹
 *   GET  /api/v1/chats                      会话列表
 *   POST /api/v1/chats                      {task_id, mode?, model?} → 按题目配置建库、发现工具，返回会话
 *   GET  /api/v1/chats/:id                  会话详情
 *   POST /api/v1/chats/:id/messages         {content, model?} → SSE：step_* / tool_* / message
 *   POST /api/v1/chats/:id/reset            删库重建，清空 Agent 上下文
 *   POST /api/v1/chats/:id/check            在当前库上跑题目的 verifiers
 *   DELETE /api/v1/chats/:id                删库、删会话
 */
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { MODES, type Config } from "../config.js";
import type { TurnRunner } from "../harness/loop.js";
import { runTask } from "../harness/run.js";
import { catalog, publicModel, resolveModel, type ModelOption } from "../models.js";
import type { Fetch } from "../sandbox/gym.js";
import { DOMAINS, errText, type Task, type TaskBank } from "../sandbox/tasks.js";
import { ChatError, ChatManager } from "../store/chats.js";
import type { RunStore } from "../store/runs.js";
import type { KV } from "../store/kv.js";
import type { Leases } from "../sandbox/leases.js";

export interface AppDeps {
  config: Config;
  bank: TaskBank;
  runs: RunStore;
  chats: ChatManager;
  runner: TurnRunner;
  kv: KV;
  leases: Leases;
  http?: Fetch;
}

const ok = (data: unknown) => ({ code: 0, message: "ok", data });

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

type Event = Record<string, unknown>;

/** 开一个 SSE 响应，返回写事件和结束的函数。客户端断开只是不再写，后台那一轮照样跑完并保存。 */
function sse(reply: FastifyReply) {
  reply.hijack();
  reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
  const alive = () => !reply.raw.writableEnded && !reply.raw.destroyed;
  return {
    send: (ev: Event) => { if (alive()) reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`); },
    end: () => { if (alive()) { reply.raw.write("data: [DONE]\n\n"); reply.raw.end(); } },
  };
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const { config, bank, runs, chats, kv, leases } = deps;
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024 * 1024 });
  const API = "/api/v1";

  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && config.corsOrigins.includes(origin)) {
      reply.header("Access-Control-Allow-Origin", origin).header("Access-Control-Allow-Headers", "*")
        .header("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    }
  });
  app.setErrorHandler((e, _req, reply) => {
    const err = e instanceof Error ? e : new Error(String(e));
    const status = err instanceof ChatError || err instanceof HttpError ? err.status : (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) console.error("[api]", err);
    reply.code(status).send({ detail: err.message });
  });

  const model = (id?: string | null): ModelOption => {
    const m = resolveModel(config, id ?? "");
    if (!m) throw new HttpError(id ? 400 : 503, id ? `未知模型 ${id}` : "未配置对话模型");
    return m;
  };
  const taskOr404 = (id: string, mode = ""): Task => {
    if (mode && !(MODES as readonly string[]).includes(mode)) throw new HttpError(400, `unknown mode ${mode}`);
    const t = bank.get(id, mode || config.gymMode);
    if (!t) throw new HttpError(404, "task not found");
    return t;
  };

  app.get("/health", async () => {
    let redis = config.redisUrl ? "up" : "memory";
    try { await kv.exists("oa:health"); } catch { redis = "down"; }
    return { status: "ok", llm: catalog(config).length > 0, tasks: bank.load().size, redis };
  });

  app.get(`${API}/models`, async () => {
    const def = resolveModel(config);
    return ok(catalog(config).map((m) => publicModel(m, m.id === def?.id)));
  });

  app.get(`${API}/gym/status`, async () => ok(await Promise.all(Object.entries(bank.knownServers()).map(async ([server, url]) => {
    let up = false;
    try { up = (await fetch(url + "/", { signal: AbortSignal.timeout(3000) })).status < 500; } catch { /* 离线 */ }
    return { server, url, up };
  }))));

  // ---------------------------------------------------------------- 题目
  app.get<{ Querystring: { domain?: string; clean?: string; q?: string } }>(`${API}/tasks`, async (req) => {
    const { domain = "", clean = "", q = "" } = req.query;
    const last = runs.latestByTask();
    const rows = [];
    for (const t of bank.load().values()) {
      if ((domain && t.domain !== domain) || (["1", "true"].includes(clean) && t.flags.length)
        || (q && !t.user_prompt.toLowerCase().includes(q.toLowerCase()))) continue;
      const lr = last.get(t.task_id);
      rows.push({
        task_id: t.task_id, domain: t.domain, prompt: t.user_prompt.slice(0, 240),
        servers: t.servers.map((c) => c.mcp_server_name), user: bank.taskUser(t), tools: t.selected_tools.length,
        checks: t.verifiers.length, flags: t.flags,
        last_run: lr ? { run_id: lr.run_id, passed: lr.passed, checks_passed: lr.checks_passed,
          checks_total: lr.checks_total, model: lr.model } : null,
      });
    }
    return ok({ domains: DOMAINS, mode: config.gymMode, modes: MODES, tasks: rows });
  });

  // 服务名 → 工具说明。tools/list 不需要建库，结果缓存在 Redis 里 1 小时（oa:tools:<服务名>），
  // 所有实例共用，重启也不用重新拉；gym 镜像更新后最多 1 小时自动刷新。
  const TOOLS_TTL = 3600_000;
  app.get<{ Params: { id: string }; Querystring: { mode?: string } }>(`${API}/tasks/:id`, async (req) => {
    const mode = req.query.mode ?? "";
    const t = taskOr404(req.params.id, mode);
    const described = new Map<string, string>();
    for (const s of bank.buildServers(t, deps.http)) {
      try {
        const key = `oa:tools:${s.name}`;
        let cached = await kv.get(key);
        if (!cached) {
          await s.initialize();
          cached = JSON.stringify(Object.fromEntries((await s.listTools()).map((x) => [x.name, (x.description ?? "").trim().slice(0, 600)])));
          await kv.set(key, cached, { px: TOOLS_TTL });
        }
        for (const [k, v] of Object.entries(JSON.parse(cached) as Record<string, string>)) described.set(k, v);
      } catch (e) {
        console.warn(`[api] tools/list ${s.name} failed: ${errText(e)}`);   // 服务离线时照样能看题目
      }
    }
    return ok({ ...bank.detail(t), mode: mode || config.gymMode,
      tools: t.selected_tools.filter((n) => !t.restricted_tools.includes(n)).map((name) => ({ name, description: described.get(name) ?? "" })) });
  });

  // ---------------------------------------------------------------- 评测
  app.post<{ Body: { task_id?: string; model?: string; tag?: string } }>(`${API}/runs/stream`, async (req, reply) => {
    const t = taskOr404(req.body?.task_id ?? "");
    const m = model(req.body?.model);
    const out = sse(reply);
    void runTask({ config, bank, runner: deps.runner, store: runs, http: deps.http, leases }, t, m,
      { emit: out.send, tag: req.body?.tag ?? "ui" }).finally(out.end);
  });

  app.get<{ Querystring: { task_id?: string; tag?: string; limit?: string } }>(`${API}/runs`, async (req) => {
    const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 500);
    return ok(runs.list(req.query.task_id ?? "", req.query.tag ?? "", limit));
  });

  app.get<{ Params: { id: string } }>(`${API}/runs/:id`, async (req) => {
    const r = runs.get(req.params.id);
    if (!r) throw new HttpError(404, "run not found");
    return ok(r);
  });

  // ---------------------------------------------------------------- 对话
  app.get(`${API}/chats`, async () => ok(await chats.list()));

  app.post<{ Body: { task_id?: string; mode?: string; model?: string } }>(`${API}/chats`, async (req) => {
    const m = model(req.body?.model);
    return ok(await chats.public(await chats.create({ task_id: req.body?.task_id, mode: req.body?.mode }, m)));
  });

  app.get<{ Params: { id: string } }>(`${API}/chats/:id`, async (req) => ok(await chats.public(chats.get(req.params.id))));

  app.post<{ Params: { id: string }; Body: { content?: string; model?: string } }>(`${API}/chats/:id/messages`, async (req, reply) => {
    const text = (req.body?.content ?? "").trim();
    if (!text) throw new HttpError(400, "content is empty");
    const m = model(req.body?.model);
    await chats.assertCanSend(req.params.id);
    const out = sse(reply);
    void chats.send(req.params.id, text, m, out.send)
      .then((message) => out.send({ type: "message", message }))
      .catch((e) => {
        if (!(e instanceof ChatError)) console.error(`[chat] ${req.params.id} turn failed:`, e);
        out.send({ type: "error", message: e instanceof ChatError ? e.message : errText(e).slice(0, 400) });
      })
      .finally(out.end);
  });

  app.post<{ Params: { id: string } }>(`${API}/chats/:id/reset`, async (req) => ok(await chats.public(await chats.reset(req.params.id))));
  app.post<{ Params: { id: string } }>(`${API}/chats/:id/check`, async (req) => ok(await chats.check(req.params.id)));
  app.delete<{ Params: { id: string } }>(`${API}/chats/:id`, async (req) => { await chats.delete(req.params.id); return ok(null); });

  return app;
}
