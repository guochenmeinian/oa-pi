/**
 * 测试替身：一个内存里的假 gym 服务（当作 fetch 注入）和一个按剧本跑的假 Agent。
 */
import type { Config } from "../src/config.js";
import type { TurnRequest, TurnResult, TurnRunner } from "../src/harness/loop.js";
import type { ModelOption, Usage } from "../src/models.js";
import type { Task } from "../src/sandbox/tasks.js";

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
    flags: [], ...over,
  };
}

export const MODEL: ModelOption = { id: "fake-model", provider: "main", baseUrl: "http://fake-llm", apiKey: "sk-test", price: [1, 0.1, 2] };
export const USAGE: Usage = { prompt: 1000, cache_read: 400, output: 50 };

export function makeConfig(over: Partial<Config> = {}): Config {
  return { port: 0, host: "127.0.0.1", corsOrigins: [], dataDir: "/nonexistent", main: null, relay: null, defaultChatModel: "",
    modelPrices: {}, maxSteps: 50, timeoutMs: 5000, gymMode: "oracle", redisUrl: "", envTtlMs: 60_000, ...over };
}

/** 可以快进的时钟：测试里让租约“过期” */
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
  seen: Array<{ systemPrompt: string; prompt: string; tools: string[]; history: unknown[]; model: string }> = [];
  constructor(public script: Step[][]) {}

  runner: TurnRunner = async (req: TurnRequest): Promise<TurnResult> => {
    const history = req.history ?? [];
    this.seen.push({ systemPrompt: req.systemPrompt, prompt: req.prompt, tools: req.tools.map((t) => t.name),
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
