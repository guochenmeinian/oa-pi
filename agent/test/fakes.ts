/**
 * 测试替身：一个内存里的假 gym 服务（当作 fetch 注入）和一个按剧本跑的假 Agent。
 */
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Config } from "../src/config.js";
import type { TurnRequest, TurnResult, TurnRunner } from "../src/harness/loop.js";
import type { ModelOption, ModelRegistry, Usage } from "../src/models.js";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskBank, type Task } from "../src/sandbox/tasks.js";

/**
 * 模拟一个领域服务：建库、MCP（initialize / tools/list / tools/call）、SQL runner、删库。
 * 每个库只有一个计数器 tickets；工具 create_ticket 让它 +1，判分 SQL 读它。
 */
export class FakeGym {
  static TOOLS = [
    { name: "create_ticket", description: "Create a ticket", inputSchema: {
      type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
    { name: "Delete-All", description: "Dangerous", inputSchema: { type: "object", properties: {} } },
  ];
  dbs = new Map<string, { tickets: number; titles: string[] }>();
  dropped: string[] = [];
  headersSeen: Array<Record<string, string>> = [];

  constructor(private readonly sse = false) {}

  fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1" && url.port === "9") throw new TypeError("fetch failed");   // 没有服务
    const body = JSON.parse(String(init?.body ?? "{}"));
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const json = (o: unknown, extra: Record<string, string> = {}) =>
      new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json", ...extra } });
    switch (url.pathname) {
      case "/api/seed-database":
        this.dbs.set(body.database_id, { tickets: 0, titles: [] });
        return json({ ok: true });
      case "/api/delete-database":
        this.dropped.push(body.database_id);
        this.dbs.delete(body.database_id);
        return json({ ok: true });
      case "/api/sql-runner":
        if (!this.dbs.has(body.database_id)) {
          return new Response(`{"detail":"Database '${body.database_id}' does not exist."}`, { status: 400 });
        }
        if (String(body.query).includes("bad_column")) return new Response('{"detail":"no such column"}', { status: 500 });
        return json({ data: [{ count: this.dbs.get(body.database_id)!.tickets }] });
      case "/mcp": {
        this.headersSeen.push(headers);
        if (body.id === undefined) return new Response(null, { status: 202 });
        const msg = { jsonrpc: "2.0", id: body.id, result: this.rpc(headers["x-database-id"] ?? "", body.method, body.params ?? {}) };
        if (this.sse) {
          return new Response(`event: message\ndata: ${JSON.stringify(msg)}\n\n`,
            { headers: { "content-type": "text/event-stream", "mcp-session-id": "s1" } });
        }
        return json(msg, { "mcp-session-id": "s1" });
      }
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  private rpc(db: string, method: string, params: Record<string, any>): unknown {
    if (method === "initialize") return { protocolVersion: "2024-11-05", capabilities: {} };
    if (method === "tools/list") return { tools: FakeGym.TOOLS };
    if (method === "tools/call") {
      if (params.name !== "create_ticket") return { isError: true, content: [{ type: "text", text: "not allowed" }] };
      if (!params.arguments?.title) return { isError: true, content: [{ type: "text", text: "title is required" }] };
      // 和真实 gym 一样：MCP 遇到不存在的库会悄悄建一个空库
      if (!this.dbs.has(db)) this.dbs.set(db, { tickets: 0, titles: [] });
      const d = this.dbs.get(db)!;
      d.tickets += 1;
      d.titles.push(params.arguments.title);
      return { content: [{ type: "text", text: JSON.stringify({ success: true, id: d.tickets }) }] };
    }
    throw new Error(method);
  }
}

export function makeTask(over: Partial<Task> = {}, expected: unknown = 1): Task {
  return {
    task_id: "task_fake_1", domain: "itsm", system_prompt: "You are an ITSM agent.",
    user_prompt: "Create a ticket titled 'VPN down'.",
    selected_tools: ["create_ticket", "Delete-All"], restricted_tools: ["Delete-All"],
    servers: [{ mcp_server_name: "gym-itsm-mcp", mcp_server_url: "http://fake-itsm:8006", seed_database_file: "",
      context: { itsm_token: "tok_1" } }],
    verifiers: [{ name: "ticket created", verifier_type: "database_state", gym_name: "gym-itsm-mcp",
      validation_config: { query: "SELECT COUNT(*) AS count FROM tickets", expected_value: expected, comparison_type: "equals" } }],
    ...over,
  };
}

export const T1 = "eyJ.karen.hr", T2 = "eyJ.tom.hr";

/**
 * 一家公司：四个系统各一个默认库，两名员工；Karen 出两道 HR 题、一道 ITSM 题，外部人员出一道 Calendar 题。
 * hr1 可以换掉 selected_tools / verifiers（API 测试要一道能做、能判分的题）。
 */
export function hqBank(hr1: { selected_tools?: string[]; verifiers?: unknown[] } = {}): TaskBank {
  const dir = mkdtempSync(join(tmpdir(), "oa-hq-"));
  const seed = (d: string, sql: string) => {
    mkdirSync(join(dir, "gym", "dbs", d), { recursive: true });
    writeFileSync(join(dir, "gym", "dbs", d, "s.sql"), sql);
  };
  seed("hr", "INSERT INTO user (user_id, first_name, last_name, email, role, active, static_token) VALUES\n"
    + `-- 1. Karen\n(39, 'Karen', 'Watkins', 'karen@sn.com', 'admin', TRUE, '${T1}'),\n`
    + `(1, 'Tom', 'Green', 'tom@sn.com', 'agent', FALSE, '${T2}');\n`);
  seed("itsm", "INSERT INTO users (user_id, email, role, active, static_token) VALUES\n"
    + `('USER_039', 'karen@sn.com', 'admin', TRUE, '${T1}'),\n('USER_001', 'tom@sn.com', 'agent', FALSE, '${T2}');\n`);
  seed("csm", "INSERT INTO user (user_id, email, role, active) VALUES (39, 'karen@sn.com', 'admin', 1);\n"
    + "INSERT INTO user (user_id, email, role, active) VALUES (1, 'tom@sn.com', 'agent', 0);\n");
  seed("calendar", "INSERT INTO users (user_id, email, name, static_token, is_active) VALUES\n"
    + "('karen', 'karen@sn.com', 'Karen Watkins', 'tok_karen', 1),\n('ext', 'ext@acme.com', 'Ext', 'ya29.ext', 1);\n");
  const SERVER = { hr: "sn-hr-internal", itsm: "gym-itsm-mcp", csm: "sn-csm-server", calendar: "gym-calendar" } as const;
  const row = (id: string, d: keyof typeof SERVER, context: Record<string, string>) => JSON.stringify({
    task_id: id, domain: d, system_prompt: `${d} policy`, user_prompt: `do ${id}`,
    selected_tools: JSON.stringify(id === "hr1" ? hr1.selected_tools ?? ["a"] : ["a"]),
    restricted_tools: "[]", verifiers: JSON.stringify(id === "hr1" ? hr1.verifiers ?? [] : []),
    gym_servers_config: JSON.stringify([{ mcp_server_name: SERVER[d], mcp_server_url: "http://x", seed_database_file: `${d}/s.sql`, context }]),
  });
  mkdirSync(join(dir, "gym", "tasks"), { recursive: true });
  writeFileSync(join(dir, "gym", "tasks", "all.jsonl"), [
    row("hr1", "hr", { "x-hr-user-token": T1 }), row("hr2", "hr", { "x-hr-user-token": T1 }),
    row("it1", "itsm", { "x-itsm-user-token": T1 }), row("csm1", "csm", { "x-user-email": "tom@sn.com" }),
    row("cal1", "calendar", { "x-access-token": "ya29.ext" }),
  ].join("\n"));
  return new TaskBank(dir);
}

export const MODEL: ModelOption = { id: "fake-model", provider: "main", baseUrl: "http://fake-llm", apiKey: "sk-test", price: [1, 0.1, 2] };
export const USAGE: Usage = { prompt: 1000, cache_read: 400, output: 50 };

export function makeConfig(over: Partial<Config> = {}): Config {
  return { port: 0, host: "127.0.0.1", corsOrigins: [], dataDir: "/nonexistent", main: null, relay: null, defaultChatModel: "",
    modelPrices: {}, maxSteps: 50, timeoutMs: 5000, databaseUrl: "", redisUrl: "", langfuse: null, langfuseUi: "", ...over };
}

/** 可以快进的时钟：测试里让登记“过期” */
export class Clock {
  t = 1_000_000;
  now = () => this.t;
  advance(ms: number) { this.t += ms; }
}

type Step = ["tool", string, Record<string, unknown>] | ["answer", string] | ["fail", string];

/**
 * 按剧本跑一轮：剧本里的工具调用像真 Agent 一样经 callTool 落到 Episode，最后给出回答。
 * messages 用简化格式 {role, text}，只为验证多轮时 history 原样传回。
 */
export class FakeAgent {
  seen: Array<{ systemPrompt: string; prompt: string; tools: string[]; history: unknown[]; model: string; mode?: string }> = [];
  constructor(public script: Step[][]) {}

  runner: TurnRunner = async (req: TurnRequest): Promise<TurnResult> => {
    const history = req.history ?? [];
    this.seen.push({ mode: req.mode, systemPrompt: req.systemPrompt, prompt: req.prompt, tools: req.tools.map((t) => t.name),
      history: [...history], model: req.model.id });
    const fresh: Array<{ role: string; text: string }> = [{ role: "user", text: req.prompt }];
    let answer = "";
    req.onEvent?.({ type: "step_start", step: 1 });
    for (const step of this.script.shift() ?? [["answer", "done"]]) {
      if (step[0] === "fail") return { answer: "", error: step[1], steps: 1, usage: [], transcript: [], messages: history };
      if (step[0] === "tool") {
        const r = await req.callTool(step[1], step[2], 1);
        fresh.push({ role: "tool", text: r.ok ? r.text : `ERROR: ${r.text}` });
      } else {
        answer = step[1];
        fresh.push({ role: "assistant", text: answer });
        req.onEvent?.({ type: "text", step: 1, delta: answer });
      }
    }
    req.onEvent?.({ type: "step_end", step: 1, toolCalls: [], usage: USAGE });
    return { answer, error: "", steps: 1, usage: [USAGE], transcript: fresh, messages: [...history, ...fresh] };
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
// ------------------------------------------------------------------ 假模型（驱动真实的 pi Agent）
export type Call = { name: string; arguments: Record<string, unknown> };
const usage = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function reply(model: any, text: string, calls: Call[] = []) {
  const content = [...(text ? [{ type: "text", text }] : []),
    ...calls.map((c, i) => ({ type: "toolCall", id: `call_${Math.random().toString(36).slice(2)}_${i}`, ...c }))];
  return { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, usage,
    stopReason: calls.length ? "toolUse" : "stop", timestamp: Date.now() };
}

/** 每次被调用按剧本给一条回复；"fail" 表示这次调用在出内容之前就报错 */
export function fakeRegistry(script: Array<Call[] | string | "fail">, seen: any[] = []): ModelRegistry {
  const model = { id: "fake", name: "fake", api: "openai-completions", provider: "main", baseUrl: "http://x",
    reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000, maxTokens: 4096 };
  const streamFn = (m: any, context: any, options: any) => {
    seen.push({ tools: context.tools, options, messages: context.messages, systemPrompt: context.systemPrompt });
    const s = createAssistantMessageEventStream();
    const step = script.shift() ?? "done";
    queueMicrotask(() => {
      if (step === "fail") {
        s.push({ type: "error", reason: "error", error: { ...reply(m, ""), stopReason: "error", errorMessage: "502" } } as any);
        return;
      }
      const msg = typeof step === "string" ? reply(m, step) : reply(m, "", step);
      s.push({ type: "start", partial: { ...msg, content: [] } } as any);
      s.push({ type: "done", reason: msg.stopReason, message: msg } as any);
    });
    return s;
  };
  return { resolve: () => model, streamFn } as unknown as ModelRegistry;
}

/**
 * 多 agent 用：按 system prompt 分流，每个 agent 一份剧本。并行的业务 agent 交错调模型，单一剧本的顺序就不确定了。
 * routes: [[正则, 剧本], ...]，取第一个匹配 system prompt 的。
 */
export function routedRegistry(routes: Array<[RegExp, Array<Call[] | string>]>, seen: any[] = []): ModelRegistry {
  const base = fakeRegistry([]) as any;
  const streamFn = (m: any, context: any, options: any) => {
    const route = routes.find(([re]) => re.test(context.systemPrompt ?? ""));
    seen.push({ route: route?.[0].source, tools: context.tools, messages: context.messages, systemPrompt: context.systemPrompt });
    const s = createAssistantMessageEventStream();
    const step = route?.[1].shift() ?? "done";
    queueMicrotask(() => {
      const msg = typeof step === "string" ? reply(m, step) : reply(m, "", step);
      s.push({ type: "start", partial: { ...msg, content: [] } } as any);
      s.push({ type: "done", reason: msg.stopReason, message: msg } as any);
    });
    return s;
  };
  return { resolve: base.resolve, streamFn } as unknown as ModelRegistry;
}
