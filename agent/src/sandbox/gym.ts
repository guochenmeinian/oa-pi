/**
 * EnterpriseOps-Gym 服务客户端：每道题一个独立数据库，工具走 MCP，判分走 SQL。
 *
 * 一个 gym 服务（容器）= 一个领域的 MCP server，对外三类接口：
 *   POST /api/seed-database     用 SQL 快照建一个新库（database_id 由我们生成）
 *   POST /api/sql-runner        在某个库上执行 SQL（判分用，Agent 看不到）
 *   POST /mcp                   JSON-RPC：initialize / tools/list / tools/call；请求头 x-database-id 决定作用于哪个库
 *
 * 用户身份放在请求头里：gym_servers_config.context 的每个键都作为 x-* 头发出去，
 * 例如 x-hr-token-access: hr_token_sarah_chen_001。
 */
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

export type Fetch = typeof fetch;

export interface McpTool { name: string; description?: string; inputSchema?: Record<string, unknown> }
/** text：纯文本（记录、前端）；model：模型看到的内容（官方格式） */
export interface ToolResult { ok: boolean; text: string; model?: string }

/** MCP 回了 JSON-RPC error（区别于 HTTP 失败） */
export class RpcError extends Error {}

export function contextHeaders(context: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(context ?? {})) {
    const key = k.toLowerCase().startsWith("x-") ? k : `x-${k.toLowerCase().replaceAll("_", "-")}`;
    out[key] = String(v);
  }
  return out;
}

export function newDatabaseId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const tail = Array.from({ length: 9 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return `db_${Date.now()}_${tail}`;
}

async function post(http: Fetch, url: string, body: unknown, headers: Record<string, string> = {}, timeoutMs = 120_000,
  method = "POST"): Promise<Response> {
  const resp = await http(url, {
    method, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    headers: { "Content-Type": "application/json", ...headers },
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} ${method} ${url}: ${(await resp.text()).slice(0, 200)}`);
  return resp;
}

/** 一个领域的 gym 服务 + 本题的库。 */
export class GymServer {
  databaseId = "";
  private session = "";
  private rpcId = 0;

  constructor(
    readonly name: string,                       // mcp_server_name，例如 sn-hr-internal
    readonly url: string,                        // http://localhost:8008
    readonly seedFile: string | null = null,     // 种子 SQL 的绝对路径
    readonly context: Record<string, unknown> = {},
    private readonly http: Fetch = fetch,
  ) {}

  // ---------------------------------------------------------------- 库
  async seed(): Promise<string> {
    const sql = this.seedFile ? await readFile(this.seedFile, "utf-8") : "";
    this.databaseId = newDatabaseId();
    await post(this.http, `${this.url}/api/seed-database`, {
      database_id: this.databaseId, name: `oa-gym ${this.databaseId}`,
      description: `seeded from ${this.seedFile ? basename(this.seedFile) : "sample"}`, sql_content: sql,
    }, {}, 1_200_000);
    return this.databaseId;
  }

  async drop(): Promise<void> {
    if (!this.databaseId) return;
    try {
      await post(this.http, `${this.url}/api/delete-database`, { database_id: this.databaseId }, {}, 30_000, "DELETE");
    } catch { /* 删不掉就算了，不影响结果 */ }
  }

  /** 执行 SQL，按官方 verifier 的规则取值：单行单列 → 标量，单行 → 对象，多行 → 数组。 */
  async sql(query: string): Promise<unknown> {
    const resp = await post(this.http, `${this.url}/api/sql-runner`, { query, database_id: this.databaseId },
      { "x-database-id": this.databaseId, ...contextHeaders(this.context) }, 30_000);
    return extractValue(await resp.json());
  }

  /** 执行 SQL，原样返回所有行（看数据用，不套 verifier 的取值规则）。 */
  async rows(query: string): Promise<Array<Record<string, unknown>>> {
    const resp = await post(this.http, `${this.url}/api/sql-runner`, { query, database_id: this.databaseId },
      { "x-database-id": this.databaseId, ...contextHeaders(this.context) }, 60_000);
    const body = (await resp.json()) as Record<string, unknown>;
    const data = body.data ?? body.rows;
    return Array.isArray(data) ? data.filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r)) : [];
  }

  // ---------------------------------------------------------------- MCP
  private async rpc(method: string, params: Record<string, unknown> = {}, notify = false): Promise<any> {
    const payload: Record<string, unknown> = { jsonrpc: "2.0", method, params };
    if (!notify) payload.id = ++this.rpcId;
    const headers: Record<string, string> = {
      Accept: "application/json, text/event-stream", "x-database-id": this.databaseId, ...contextHeaders(this.context),
    };
    if (this.session) headers["mcp-session-id"] = this.session;
    const resp = await post(this.http, `${this.url}/mcp`, payload, headers);
    this.session = resp.headers.get("mcp-session-id") ?? this.session;
    if (notify) return null;
    const body = parseRpc(await resp.text());
    if (body.error) throw new RpcError(`MCP ${method} error: ${JSON.stringify(body.error)}`);
    return body.result;
  }

  async initialize(): Promise<void> {
    await this.rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {},
      clientInfo: { name: "oa-gym", version: "0.2" } });
    await this.rpc("notifications/initialized", {}, true);
  }

  async listTools(): Promise<McpTool[]> {
    return ((await this.rpc("tools/list")) ?? {}).tools ?? [];
  }

  /** 工具自身的业务错误（isError）不抛异常，交给模型处理。 */
  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const raw = await this.rpc("tools/call", { name, arguments: args ?? {} });
    const result = raw ?? {};
    const text = (result.content ?? []).filter((c: { type?: string }) => c.type === "text")
      .map((c: { text?: string }) => c.text ?? "").join("\n");
    return { ok: !result.isError, text, model: pyJsonDumps(raw) };
  }
}

/** MCP 的 Streamable HTTP 可能回 JSON，也可能回 SSE（data: {...}）。 */
export function parseRpc(text: string): { result?: any; error?: unknown } {
  const t = text.trim();
  if (t.startsWith("{")) return JSON.parse(t);
  const line = t.split("\n").reverse().find((l) => l.startsWith("data:"));
  if (line) return JSON.parse(line.slice(5).trim());
  throw new Error(`unexpected MCP response: ${t.slice(0, 200)}`);
}

/**
 * 与官方 benchmark/verifier.py::_extract_value_from_sql_result 一致的取值规则（输入是 sql-runner 返回的 JSON）：
 *   data: [{col: v}] → v；data: [row] → row；其余 → data 原样（含空列表）
 *   rows: 同上，另外 rows: [[v]] → v
 *   content: 第一个 type=text 的 text，没有就返回 content；result → result；都没有 → 整个对象
 */
export function extractValue(api: unknown): unknown {
  if (api === null || api === undefined) return null;
  if (typeof api !== "object" || Array.isArray(api)) return api;
  const obj = api as Record<string, any>;
  const single = (rows: unknown) => Array.isArray(rows) && rows.length === 1;
  if ("data" in obj) {
    const d = obj.data;
    if (single(d) && isDict(d[0]) && Object.keys(d[0]).length === 1) return Object.values(d[0])[0];
    return single(d) ? d[0] : d;
  }
  if ("rows" in obj) {
    const r = obj.rows;
    if (single(r) && isDict(r[0]) && Object.keys(r[0]).length === 1) return Object.values(r[0])[0];
    if (single(r) && Array.isArray(r[0]) && r[0].length === 1) return r[0][0];
    return single(r) ? r[0] : r;
  }
  if ("content" in obj) {
    const c = obj.content;
    // 官方：取第一个 type == "text" 的条目的 text（没有 text 字段时返回整个对象）；一个都没有就返回 content 本身
    const item = Array.isArray(c) ? c.find((x) => isDict(x) && x.type === "text") : undefined;
    return item ? ("text" in item ? item.text : obj) : c;
  }
  return "result" in obj ? obj.result : obj;
}

const isDict = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 与 Python 的 == 一致的深比较：1 和 1.0 相等，True == 1，1 和 "1" 不等。 */
function pyEquals(a: unknown, b: unknown): boolean {
  if (typeof a === "boolean" || typeof b === "boolean") {
    const n = (v: unknown) => (typeof v === "boolean" ? Number(v) : v);
    return n(a) === n(b);
  }
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => pyEquals(x, (b as unknown[])[i]));
  const ka = Object.keys(a), kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every((k) => k in (b as object) && pyEquals((a as any)[k], (b as any)[k]));
}

function asNum(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const n = Number(v);
  return v.trim() !== "" && Number.isFinite(n) ? n : v;
}

/**
 * 官方 verifier.py::_compare_values：
 *   equals        actual == expected
 *   greater_than  actual > expected   （类型不能比 → TypeError → 不通过）
 *   less_than     actual < expected
 *   contains      expected in str(actual)（expected 不是字符串 → TypeError → 不通过）
 * lenient=true 是我们加的诊断：把数字字符串当数字比，用来发现期望值类型写错的检查；不影响 passed。
 */
export function compare(actual: unknown, expected: unknown, how: string, lenient = false): boolean {
  if (lenient) [actual, expected] = [asNum(actual), asNum(expected)];
  switch (how) {
    case "equals": return pyEquals(actual, expected);
    case "greater_than":
    case "less_than": {
      const num = (v: unknown) => typeof v === "number" || typeof v === "boolean";
      let x: number | string, y: number | string;
      if (num(actual) && num(expected)) [x, y] = [Number(actual), Number(expected)];
      else if (typeof actual === "string" && typeof expected === "string") [x, y] = [actual, expected];
      else return false;
      return how === "greater_than" ? x > y : x < y;
    }
    case "contains":
      if (typeof expected !== "string") return lenient ? pyStr(actual).includes(pyStr(expected)) : false;
      return pyStr(actual).includes(expected);
    default: return false;
  }
}

/** Python str()：字符串原样，其余同 repr（None、True、单引号字符串、", " 分隔）。 */
export function pyStr(v: unknown): string {
  return typeof v === "string" ? v : pyRepr(v);
}

function pyRepr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : v > 0 ? "inf" : v < 0 ? "-inf" : "nan";
  if (typeof v === "string") {
    const q = v.includes("'") && !v.includes('"') ? '"' : "'";
    const body = v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
    return q + (q === "'" ? body.replace(/'/g, "\\'") : body) + q;
  }
  if (Array.isArray(v)) return "[" + v.map(pyRepr).join(", ") + "]";
  if (typeof v === "object") return "{" + Object.entries(v).map(([k, x]) => `${pyRepr(k)}: ${pyRepr(x)}`).join(", ") + "}";
  return String(v);
}

/** Python json.dumps 的默认输出：", " / ": " 分隔，非 ASCII 转成 \uXXXX。官方把工具结果这样序列化后给模型。 */
export function pyJsonDumps(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : v > 0 ? "Infinity" : v < 0 ? "-Infinity" : "NaN";
  if (typeof v === "string") {
    return JSON.stringify(v).replace(/[\u0080-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  }
  if (Array.isArray(v)) return "[" + v.map(pyJsonDumps).join(", ") + "]";
  if (typeof v === "object") {
    return "{" + Object.entries(v).map(([k, x]) => `${pyJsonDumps(k)}: ${pyJsonDumps(x)}`).join(", ") + "}";
  }
  return pyJsonDumps(String(v));
}
