/**
 * HTTP API（给 web 用；路由和返回格式与原 Python 后端一致，成功是 {code: 0, message: "ok", data}，失败是 {detail}）。
 *
 *   GET  /health
 *   GET  /api/v1/models                     可选模型
 *   GET  /api/v1/gym/status                 各 gym 服务是否在线
 *   GET  /api/v1/envs                       每个领域的默认环境：种子库、可选身份、题数；第一个是全公司（hq，四个系统）
 *   GET  /api/v1/tasks?domain=&clean=1&q=   题目列表（带最近一次运行结果）
 *   GET  /api/v1/tasks/:task_id             题目全部原始字段 + 种子库表行数 + 工具说明
 *   GET  /api/v1/batches                    评测批次（每个 tag 一份报告，含逐题结果和进度）+ 公司题池概况
 *   POST /api/v1/batches                    {model?, sample?, source?} 在后台开一批评测（和 npm run eval 同一套），返回 tag
 *   POST /api/v1/runs/stream                {task_id, model?, tag?, entry?} → SSE：status / step_* / tool_* / verify / result
 *   GET  /api/v1/runs?task_id=&tag=         运行记录摘要
 *   GET  /api/v1/runs/:run_id               一次运行的完整轨迹
 *   GET  /api/v1/runs/:run_id/chat          同一次运行，按会话的形状给（对话页只读回放）
 *   GET  /api/v1/chats                      会话列表
 *   POST /api/v1/chats                      {identity?} 开一个环境会话；或 {task_id} 直接进一道题
 *   GET  /api/v1/chats/:id                  会话详情
 *   POST /api/v1/chats/:id/messages         {content, model?} → SSE：step_* / tool_* / delegate_* / confirm* / message
 *   POST /api/v1/chats/:id/confirm          {confirm_id, approve, all?, note?} 答复一次写操作确认
 *   POST /api/v1/chats/:id/task             {task_id} 开始一道基准题：按题目重建库、清空上下文
 *   POST /api/v1/chats/:id/identity         {identity} 自由提问时换身份（库不动）
 *   GET  /api/v1/chats/:id/db               各服务的表和行数
 *   GET  /api/v1/chats/:id/db/:server/:table?offset=&rowids=   一张表的一页数据（100 行），rowids 给了只取这些行
 *   POST /api/v1/chats/:id/reset            删库重建，清空 Agent 上下文
 *   POST /api/v1/chats/:id/check            在当前库上跑题目的 verifiers（每轮结束也会自动跑）
 *   DELETE /api/v1/chats/:id                删库、删会话
 */
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { Config } from "../config.js";
import { langfuseProject } from "../obs/trace.js";
import type { TurnRunner } from "../harness/loop.js";
import { runTask } from "../harness/run.js";
import { batchTag, runBatch, STALE_MS, type Source } from "../harness/batch.js";
import { HQ, hq, inPool } from "../sandbox/hq.js";
import { catalog, publicModel, resolveModel, type ModelOption } from "../models.js";
import type { Fetch } from "../sandbox/gym.js";
import { DOMAINS, errText, type Task, type TaskBank } from "../sandbox/tasks.js";
import { ChatError, ChatManager } from "../store/chats.js";
import type { RunRecord, RunStore } from "../store/runs.js";
import type { KV } from "../store/kv.js";
import type { Envs } from "../sandbox/envs.js";
import type { Db } from "../store/db.js";

export interface AppDeps {
  config: Config;
  bank: TaskBank;
  runs: RunStore;
  chats: ChatManager;
  runner: TurnRunner;
  db: Db;
  kv: KV;
  envs: Envs;
  http?: Fetch;
}

const ok = (data: unknown) => ({ code: 0, message: "ok", data });

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

type Event = Record<string, unknown>;

/**
 * 评测批次：batches 表，一个 tag 一份报告（同 tag 重跑会覆盖），新的在前。
 * 每份带配置（模型、抽样、题源）、汇总指标，以及逐题结果（前端拿来做两批对比、点开看那次运行）。
 */
async function batches(db: Db) {
  const out = [];
  for (const r of await db.listBatches()) {
    const rows: Array<Record<string, any>> = r.tasks ?? [];
    const n = rows.length || 1;
    const avg = (k: string) => Math.round((rows.reduce((a, x) => a + (Number(x[k]) || 0), 0) / n) * 10) / 10;
    const all = r.summary?.overall ?? {};
    out.push({
      tag: r.tag, model: r.model, sample: r.sample ?? null, source: r.source ?? "official", created_at: r.created_at, n: rows.length, pass: all["pass@1"] ?? 0, check_rate: all.check_rate ?? 0,
      by_domain: Object.fromEntries(Object.entries(r.summary?.by_domain ?? {}).map(([d, b]: [string, any]) => [d, { n: b.n, pass: b["pass@1"] }])),
      avg_tools: avg("tools_offered"), avg_calls: avg("tool_calls"), avg_seconds: Math.round(avg("ms") / 100) / 10,
      avg_prompt: Math.round(rows.reduce((a, x) => a + (x.tokens?.prompt ?? 0), 0) / n),
      avg_delegations: all.avg_delegations ?? 0, parallel_rate: all.parallel_rate ?? 0,
      unreported_rate: all.unreported_rate ?? 0, failed_rate: all.failed_rate ?? 0,
      cost: all.cost ?? null, run_errors: all.run_errors ?? 0, wall_seconds: r.wall_seconds ?? null,
      // running：还在跑（total 是总题数，n 是已经跑完的）；stopped：报告停在 running 但很久没更新（进程没了）
      status: r.status !== "running" ? "done" : Date.now() - Date.parse(r.updated_at ?? r.created_at) > STALE_MS ? "stopped" : "running",
      total: r.total ?? rows.length,
      tasks: Object.fromEntries(rows.map((x) => [x.task_id, { passed: !!x.passed, run_id: x.run_id, error: !!x.error,
        checks: `${x.checks_passed ?? 0}/${x.checks_total ?? 0}`, delegations: x.delegation_count ?? 0, parallel: !!x.parallel,
        unreported: x.unreported ?? 0 }])),
    });
  }
  return out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

/** 一次评测运行按会话的形状给（对话页只读回放）：开始做题 → 题目指令 → Agent 的回答（工具调用、检查） */
function runAsChat(r: RunRecord, bank: TaskBank) {
  const t = bank.get(r.task_id);
  const at = String(r.created_at ?? "");
  const checks = r.checks ? { passed: !!r.passed, checks: r.checks, at } : null;
  const { run_id: _id, task_id: _t, user_prompt: _p, ...answer } = r;
  return {
    id: r.run_id, readonly: true, tag: r.tag || "", source: t?.source ?? "official", domain: HQ, task_id: r.task_id, title: String(r.user_prompt ?? "").slice(0, 40),
    model: r.model,
    identity: 0, user: t ? bank.taskUser(t) : null, prompt: r.user_prompt ?? "", draft: "",
    system_prompt: t?.system_prompt ?? "", tools: t?.selected_tools ?? [],
    servers: (t?.servers ?? []).map((c) => ({ server: c.mcp_server_name, seed: c.seed_database_file ?? "", user: bank.userOf(c) })),
    verifiers: (t?.verifiers ?? []).map((v) => ({ name: v.name ?? "", how: v.validation_config?.comparison_type ?? "equals",
      expected: v.validation_config?.expected_value ?? null, query: v.validation_config?.query ?? "", server: v.gym_name ?? "" })),
    checks, created_at: at, updated_at: at,
    messages: [
      { role: "event", kind: "task", task_id: r.task_id, text: "开始基准题", at },
      { role: "user", text: r.user_prompt ?? "", at },
      { ...answer, role: "assistant", text: r.answer ?? "", checks, at },
    ],
  };
}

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
  const { config, bank, runs, chats, db, kv, envs } = deps;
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
  const taskOr404 = (id: string): Task => {
    const t = bank.get(id);
    if (!t) throw new HttpError(404, "task not found");
    return t;
  };

  app.get("/health", async () => {
    let redis = config.redisUrl ? "up" : "memory", postgres = "up";
    try { await kv.exists("oa:health"); } catch { redis = "down"; }
    try { await envs.get("health"); } catch { postgres = "down"; }
    return { status: "ok", llm: catalog(config).length > 0, tasks: bank.load().size, postgres, redis };
  });

  app.get(`${API}/models`, async () => {
    const def = resolveModel(config);
    return ok(catalog(config).map((m) => publicModel(m, m.id === def?.id)));
  });

  /** Langfuse 会话页的前缀：网页拼上会话 id 就是这个会话所有轮次的追踪。没开追踪返回 null */
  app.get(`${API}/obs`, async () => {
    const pid = config.langfuse && config.langfuseUi ? await langfuseProject() : null;
    return ok({ sessions: pid ? `${config.langfuseUi.replace(/\/$/, "")}/project/${pid}/sessions/` : null });
  });

  app.get(`${API}/gym/status`, async () => ok(await Promise.all(Object.entries(bank.knownServers()).map(async ([server, url]) => {
    let up = false;
    try { up = (await fetch(url + "/", { signal: AbortSignal.timeout(3000) })).status < 500; } catch { /* 离线 */ }
    return { server, url, up };
  }))));

  // ---------------------------------------------------------------- 题目
  // 题目：只有公司题池（HR / ITSM / CSM / Calendar 用默认库、出题人是公司员工的原题 + 自编题）
  app.get<{ Querystring: { q?: string } }>(`${API}/tasks`, async (req) => {
    const { q = "" } = req.query;
    const last = await runs.latestByTask();
    const rows = [];
    for (const t of hq(bank).pool) {
      if (q && !t.user_prompt.toLowerCase().includes(q.toLowerCase())) continue;
      const lr = last.get(t.task_id);
      rows.push({
        task_id: t.task_id, domain: t.domain, prompt: t.user_prompt.slice(0, 240),
        servers: t.servers.map((c) => c.mcp_server_name), user: bank.taskUser(t), tools: t.selected_tools.length,
        checks: t.verifiers.length, source: t.source ?? "official",
        last_run: lr ? { run_id: lr.run_id, passed: lr.passed, checks_passed: lr.checks_passed,
          checks_total: lr.checks_total, model: lr.model } : null,
      });
    }
    return ok({ domains: DOMAINS, tasks: rows });
  });

  // 环境只有一个：公司（四个系统的默认库，100 名员工可选）
  app.get(`${API}/envs`, async () => {
    const h = hq(bank);
    const head = {
      domain: HQ, tasks: h.pool.length, total: h.pool.length,
      servers: h.servers.map((c) => ({ server: c.mcp_server_name, url: c.mcp_server_url, seed_database_file: c.seed_database_file ?? "" })),
      identities: h.employees.map((e, i) => ({ index: i, user: { name: e.name, email: e.email }, tasks: e.tasks, roles: e.roles, inactive: e.inactive })),
    };
    return ok([head]);
  });

  app.get(`${API}/batches`, async () => {
    const h = hq(bank);
    const byDomain: Record<string, number> = {};
    for (const t of h.pool) if (t.source !== "custom") byDomain[t.domain] = (byDomain[t.domain] ?? 0) + 1;
    const custom = h.pool.filter((t) => t.source === "custom").length;
    return ok({ hq: { n: h.pool.length - custom, custom, by_domain: byDomain, employees: h.employees.length }, batches: await batches(db) });
  });

  // 网页上开一批评测：公司题池，后台跑，进度看 GET /batches
  const live = new Set<string>();
  app.post<{ Body: { model?: string; sample?: number; source?: string } }>(`${API}/batches`, async (req) => {
    const b = req.body ?? {};
    const source = (b.source ?? "official") as Source;
    if (!["official", "custom", "all"].includes(source)) throw new HttpError(400, "source 只能是 official / custom / all");
    const opts = { model: model(b.model), source,
      sample: Math.max(0, Number(b.sample) || 0), limit: 0, concurrency: 2 };
    // 网页开的批次 tag 带上时间，不覆盖之前同样配置的那批
    const tag = `${batchTag(opts)}_${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "")}`;
    if (live.has(tag)) throw new HttpError(409, "这批已经在跑了");
    live.add(tag);
    void runBatch({ config, bank, runner: deps.runner, store: runs, envs, db, http: deps.http }, { ...opts, tag })
      .catch((e) => console.error(`[batch] ${tag} failed:`, e)).finally(() => live.delete(tag));
    return ok({ tag });
  });

  // 服务名 → 工具说明。tools/list 不需要建库，结果缓存在 Redis 里 1 小时（oa:tools:<服务名>），
  // 所有实例共用，重启也不用重新拉；gym 镜像更新后最多 1 小时自动刷新。
  const TOOLS_TTL = 3600_000;
  app.get<{ Params: { id: string } }>(`${API}/tasks/:id`, async (req) => {
    const t = taskOr404(req.params.id);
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
    return ok({ ...bank.detail(t),
      tools: t.selected_tools.filter((n) => !t.restricted_tools.includes(n)).map((name) => ({ name, description: described.get(name) ?? "" })) });
  });

  // ---------------------------------------------------------------- 评测
  app.post<{ Body: { task_id?: string; model?: string; tag?: string; entry?: boolean } }>(`${API}/runs/stream`, async (req, reply) => {
    const t = taskOr404(req.body?.task_id ?? "");
    const m = model(req.body?.model);
    if (!inPool(bank, t)) throw new HttpError(400, "这道题不在全公司题池里");
    const out = sse(reply);
    void runTask({ config, bank, runner: deps.runner, store: runs, http: deps.http, envs }, t, m,
      { emit: out.send, tag: req.body?.tag ?? "ui", entry: req.body?.entry }).finally(out.end);
  });

  app.get<{ Querystring: { task_id?: string; tag?: string; limit?: string } }>(`${API}/runs`, async (req) => {
    const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 500);
    return ok(await runs.list(req.query.task_id ?? "", req.query.tag ?? "", limit));
  });

  app.get<{ Params: { id: string } }>(`${API}/runs/:id`, async (req) => {
    const r = await runs.get(req.params.id);
    if (!r) throw new HttpError(404, "run not found");
    return ok(r);
  });

  app.get<{ Params: { id: string } }>(`${API}/runs/:id/chat`, async (req) => {
    const r = await runs.get(req.params.id);
    if (!r) throw new HttpError(404, "run not found");
    return ok(runAsChat(r, bank));
  });

  // ---------------------------------------------------------------- 对话
  // 网页上只有公司一个环境：会话只列公司的，新会话一律开在公司里（ChatManager 本身不限领域，测试和命令行照样能用别的）
  app.get(`${API}/chats`, async () => ok((await chats.list()).filter((c) => c.domain === HQ)));

  app.post<{ Body: { identity?: number; task_id?: string; model?: string } }>(
    `${API}/chats`, async (req) => {
    const m = model(req.body?.model);
    const { identity, task_id } = req.body ?? {};
    return ok(await chats.public(await chats.create({ domain: HQ, identity: Number(identity ?? 0) || 0, task_id }, m)));
  });

  app.get<{ Params: { id: string } }>(`${API}/chats/:id`, async (req) => ok(await chats.public(await chats.get(req.params.id))));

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

  // 写操作确认：这一轮在等用户点“批准 / 拒绝”（SSE 里的 confirm 事件），all = 本轮后面的写操作都批准
  app.post<{ Params: { id: string }; Body: { confirm_id?: string; approve?: boolean; all?: boolean; note?: string } }>(
    `${API}/chats/:id/confirm`, async (req) => {
      const b = req.body ?? {};
      if (!b.confirm_id || typeof b.approve !== "boolean") throw new HttpError(400, "confirm_id and approve are required");
      chats.confirm(req.params.id, b.confirm_id, b.approve, { all: !!b.all, note: typeof b.note === "string" ? b.note.slice(0, 500) : undefined });
      return ok(null);
    });
  app.post<{ Params: { id: string } }>(`${API}/chats/:id/reset`, async (req) => ok(await chats.public(await chats.reset(req.params.id))));
  app.post<{ Params: { id: string } }>(`${API}/chats/:id/check`, async (req) => ok(await chats.check(req.params.id)));
  app.post<{ Params: { id: string }; Body: { task_id?: string } }>(`${API}/chats/:id/task`, async (req) =>
    ok(await chats.public(await chats.startTask(req.params.id, req.body?.task_id ?? ""))));
  app.post<{ Params: { id: string }; Body: { identity?: number } }>(`${API}/chats/:id/identity`, async (req) =>
    ok(await chats.public(await chats.setIdentity(req.params.id, Number(req.body?.identity ?? 0) || 0))));
  app.get<{ Params: { id: string } }>(`${API}/chats/:id/db`, async (req) => ok(await chats.tables(req.params.id)));
  app.get<{ Params: { id: string; server: string; table: string }; Querystring: { offset?: string; rowids?: string } }>(
    `${API}/chats/:id/db/:server/:table`,
    async (req) => {
      const rowids = req.query.rowids ? req.query.rowids.split(",").map(Number).filter(Number.isFinite).slice(0, 500) : undefined;
      return ok(await chats.table(req.params.id, req.params.server, req.params.table, Number(req.query.offset ?? 0) || 0, rowids));
    });
  app.delete<{ Params: { id: string } }>(`${API}/chats/:id`, async (req) => { await chats.delete(req.params.id); return ok(null); });

  return app;
}
