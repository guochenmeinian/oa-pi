/**
 * EnterpriseOps-Gym 题目：加载、构造环境、判分。
 *
 * 题目由 `npm run gym:import` 从 HF parquet 转成 data/gym/tasks/<mode>/<domain>.jsonl；
 * 种子库在 data/gym/dbs/<domain>/dbs/*.sql。字段与官方数据集一致：
 *   task_id, domain, system_prompt, user_prompt, selected_tools, restricted_tools,
 *   gym_servers_config[{mcp_server_name, mcp_server_url, seed_database_file, context}], verifiers[...]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MODES } from "../config.js";
import { compare, GymServer, type Fetch } from "./gym.js";

const INSERT = /^INSERT\s+INTO\s+[`"]?(\w+)[`"]?/i;

export const DOMAINS = ["hr", "itsm", "csm", "email", "calendar", "drive", "teams", "hybrid"];
export { MODES };

export interface ServerConfig {
  mcp_server_name: string;
  mcp_server_url: string;
  seed_database_file?: string;
  context?: Record<string, unknown>;
  user_info?: Record<string, unknown>;
}

export interface Verifier {
  name?: string;
  verifier_type?: string;
  gym_name?: string;
  validation_config?: { query?: string; expected_value?: unknown; comparison_type?: string };
}

export interface Task {
  task_id: string;
  domain: string;
  system_prompt: string;
  user_prompt: string;
  selected_tools: string[];
  restricted_tools: string[];
  servers: ServerConfig[];
  verifiers: Verifier[];
  flags: string[];          // 质检标记，见 cli/preflight.ts
}

export interface Check {
  name: string;
  passed: boolean;
  expected: unknown;
  actual: unknown;
  how: string;
  lenient_passed: boolean;  // 把 "1" 当 1 比较时是否通过（官方严格比较）
  error: string;
}

const parse = <T>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : (v ?? [])) as T;

function fromRow(r: Record<string, unknown>): Task {
  return {
    task_id: String(r.task_id), domain: String(r.domain), system_prompt: String(r.system_prompt),
    user_prompt: String(r.user_prompt), selected_tools: parse(r.selected_tools), restricted_tools: parse(r.restricted_tools),
    servers: parse(r.gym_servers_config), verifiers: parse(r.verifiers), flags: (r.flags as string[]) ?? [],
  };
}

/** 题库：按 mode 懒加载并缓存。dataDir 下是 gym/tasks、gym/dbs、gym/task_flags.json。 */
export class TaskBank {
  private cache = new Map<string, Map<string, Task>>();
  private tables = new Map<string, Array<[string, number]>>();
  readonly gymDir: string;

  constructor(dataDir: string, readonly defaultMode = "oracle") {
    this.gymDir = join(dataDir, "gym");
  }

  load(mode = this.defaultMode): Map<string, Task> {
    let out = this.cache.get(mode);
    if (out) return out;
    out = new Map();
    const dir = join(this.gymDir, "tasks", mode);
    for (const f of existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort() : []) {
      for (const line of readFileSync(join(dir, f), "utf-8").split("\n")) {
        if (!line.trim()) continue;
        const t = fromRow(JSON.parse(line));
        out.set(t.task_id, t);
      }
    }
    const flagsPath = join(this.gymDir, "task_flags.json");
    if (existsSync(flagsPath)) {
      for (const [id, fl] of Object.entries(JSON.parse(readFileSync(flagsPath, "utf-8")) as Record<string, string[]>)) {
        const t = out.get(id);
        if (t) t.flags = fl;
      }
    }
    this.cache.set(mode, out);
    return out;
  }

  /** preflight 改了 task_flags.json 之后调用 */
  reload(): void { this.cache.clear(); }

  get(taskId: string, mode = this.defaultMode): Task | undefined {
    return this.load(mode).get(taskId);
  }

  seedPath(c: ServerConfig): string | null {
    return c.seed_database_file ? join(this.gymDir, "dbs", c.seed_database_file) : null;
  }

  buildServers(task: Task, http: Fetch = fetch): GymServer[] {
    return task.servers.map((c) => new GymServer(c.mcp_server_name, serverUrl(c.mcp_server_name, c.mcp_server_url),
      this.seedPath(c), c.context ?? {}, http));
  }

  /** 题目里出现过的所有 gym 服务：名字 → 地址（已应用 GYM_URL_* / GYM_HOST 覆盖）。 */
  knownServers(mode = this.defaultMode): Record<string, string> {
    const out: Record<string, string> = {};
    for (const t of this.load(mode).values()) {
      for (const c of t.servers) out[c.mcp_server_name] ??= serverUrl(c.mcp_server_name, c.mcp_server_url);
    }
    return Object.fromEntries(Object.entries(out).sort());
  }

  /** 种子 SQL 里每张表插了多少行（多行 INSERT：每行以 "(" 开头），按行数从多到少。 */
  seedTables(seedFile: string): Array<[string, number]> {
    const hit = this.tables.get(seedFile);
    if (hit) return hit;
    const path = seedFile ? join(this.gymDir, "dbs", seedFile) : "";
    const rows = new Map<string, number>();
    if (path && existsSync(path)) {
      let table = "";
      for (const raw of readFileSync(path, "utf-8").split("\n")) {
        const line = raw.trim();
        const m = line.match(INSERT);
        if (m) {
          table = m[1];
          rows.set(table, rows.get(table) ?? 0);
          const at = line.toUpperCase().indexOf("VALUES");
          if (at >= 0 && line.slice(at + 6).trim().startsWith("(")) rows.set(table, rows.get(table)! + 1);
        } else if (table && raw.trimStart().startsWith("(")) {
          rows.set(table, rows.get(table)! + 1);
        }
      }
    }
    const out = [...rows.entries()].sort((a, b) => b[1] - a[1]);
    this.tables.set(seedFile, out);
    return out;
  }

  private users = new Map<string, TaskUser | null>();

  /** 在种子库里找存着这个 token 的那一行（用户表的 static_token 等），取出姓名和邮箱。 */
  seedUser = (seedFile: string, token: string): TaskUser | null => {
    const key = `${seedFile}\0${token}`;
    if (this.users.has(key)) return this.users.get(key)!;
    const path = seedFile ? join(this.gymDir, "dbs", seedFile) : "";
    let found: TaskUser | null = null;
    if (path && existsSync(path) && token.length >= 8) {
      const lines = readFileSync(path, "utf-8").split("\n");
      const needle = `'${token}'`;
      for (let i = 0; i < lines.length && !found; i++) {
        const line = lines[i];
        if (!line.includes(needle)) continue;
        let head = "";
        for (let j = i; j >= 0; j--) if (INSERT.test(lines[j].trim())) { head = lines[j]; break; }
        const m = head.match(/\(([^)]*)\)\s*VALUES/i);
        if (!m) continue;
        const cols = m[1].split(",").map((c) => c.trim().replace(/^[`"]|[`"]$/g, "").toLowerCase());
        let vals: string[];
        try {
          vals = sqlValues(INSERT.test(line.trim()) ? line.split(/VALUES/i).slice(1).join("VALUES") : line.slice(line.indexOf("(")));
        } catch { continue; }
        const row: Record<string, string> = Object.fromEntries(cols.map((c, k) => [c, vals[k] ?? ""]));
        const email = cols.map((c) => (c.includes("email") && (row[c] ?? "").includes("@") ? row[c] : "")).find(Boolean) ?? "";
        const name = row.name || row.display_name || row.full_name
          || [row.first_name || row.given_name, row.last_name || row.family_name].filter(Boolean).join(" ");
        if (name || email) found = { name, email };
      }
    }
    this.users.set(key, found);
    return found;
  };

  userOf(c: ServerConfig): TaskUser | null { return userOf(c, this.seedUser); }
  taskUser(t: Task): TaskUser | null { return t.servers.map((c) => this.userOf(c)).find(Boolean) ?? null; }

  /** 题目的全部原始字段，外加每个服务种子库的表和行数、各 mode 下给模型的工具数。 */
  detail(t: Task) {
    return {
      task_id: t.task_id, domain: t.domain, system_prompt: t.system_prompt, user_prompt: t.user_prompt,
      selected_tools: t.selected_tools, restricted_tools: t.restricted_tools, flags: t.flags,
      servers: t.servers.map((c) => ({
        server: c.mcp_server_name, url: c.mcp_server_url ?? "", seed_database_file: c.seed_database_file ?? "",
        context: c.context ?? {}, user_info: c.user_info ?? null, user: this.userOf(c),
        table_rows: this.seedTables(c.seed_database_file ?? "").map(([table, rows]) => ({ table, rows })),
      })),
      verifiers: t.verifiers.map((v) => ({
        name: v.name, server: v.gym_name ?? "", type: v.verifier_type, query: v.validation_config?.query,
        expected: v.validation_config?.expected_value, how: v.validation_config?.comparison_type,
      })),
      modes: Object.fromEntries(MODES.flatMap((m) => {
        const mt = this.get(t.task_id, m);
        return mt ? [[m, mt.selected_tools.length]] : [];
      })),
    };
  }
}

/** 题目里写的是 localhost:<port>。跑在容器里时用 GYM_HOST 换成宿主机地址，GYM_URL_<NAME> 可单独覆盖。 */
export function serverUrl(name: string, configured: string): string {
  const env = process.env[`GYM_URL_${name.toUpperCase().replaceAll("-", "_")}`];
  if (env) return env.replace(/\/+$/, "");
  const host = process.env.GYM_HOST;
  if (!host) return configured.replace(/\/+$/, "");
  const u = new URL(configured);
  return `${u.protocol}//${host}:${u.port}`;
}

export async function runVerifiers(task: Task, servers: GymServer[]): Promise<Check[]> {
  const byName = new Map(servers.map((s) => [s.name, s]));
  const out: Check[] = [];
  for (const v of task.verifiers) {
    const cfg = v.validation_config ?? {};
    const name = v.name ?? "";
    const base = { name, lenient_passed: false, error: "" };
    if (v.verifier_type !== "database_state") {
      out.push({ ...base, passed: false, expected: null, actual: null, how: "", error: `unsupported ${v.verifier_type}` });
      continue;
    }
    const srv = byName.get(v.gym_name ?? "") ?? servers[0];
    const how = cfg.comparison_type ?? "equals";
    const exp = cfg.expected_value;
    try {
      const actual = await srv.sql(cfg.query ?? "");
      out.push({ ...base, passed: compare(actual, exp, how), expected: exp, actual, how,
        lenient_passed: compare(actual, exp, how, true) });
    } catch (e) {
      out.push({ ...base, passed: false, expected: exp, actual: null, how, error: errText(e).slice(0, 300) });
    }
  }
  return out;
}

export const errText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

const EMAIL_KEYS = ["x-user-email", "primary_email", "email"];
export interface TaskUser { name: string; email: string }

/** 只有 token 时，在种子库里按 token 找人 */
export type SeedUserLookup = (seedFile: string, token: string) => TaskUser | null;

/** 题目里这个服务以谁的身份操作：优先 user_info（name / email），其次 context 里的邮箱，再其次 JWT 载荷，
 *  最后（只有不透明 token）像服务端一样去种子库的用户表里按 token 查。都查不到返回 null，不去猜。 */
export function userOf(c: ServerConfig, lookup?: SeedUserLookup): TaskUser | null {
  const info = (c.user_info && typeof c.user_info === "object" ? c.user_info : {}) as Record<string, unknown>;
  const ctx = Object.fromEntries(Object.entries(c.context ?? {}).map(([k, v]) => [k.trim().toLowerCase(), v]));
  let name = String(info.name ?? ""), email = String(info.email ?? "");
  if (!email) email = String(EMAIL_KEYS.map((k) => ctx[k]).find(Boolean) ?? "");
  if (!(name || email)) {
    for (const v of Object.values(ctx)) {
      const parts = String(v).split(".");
      if (parts.length !== 3 || !parts[0].startsWith("eyJ")) continue;
      try {
        const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf-8"));
        name = String(claims.name ?? ""); email = String(claims.email ?? "");
      } catch { continue; }
      if (name || email) break;
    }
  }
  if (!(name || email) && lookup) {
    for (const v of Object.values(ctx)) {
      const u = lookup(c.seed_database_file ?? "", String(v));
      if (u) return u;
    }
  }
  return name || email ? { name, email } : null;
}

/** 一行 VALUES 元组 → 各字段的原始文本（去引号）。只处理种子文件里出现的简单形式。 */
export function sqlValues(row: string): string[] {
  const start = row.indexOf("("), end = row.lastIndexOf(")");
  if (start < 0 || end <= start) throw new Error("not a tuple");
  const body = row.slice(start + 1, end);
  const out: string[] = [];
  let cur = "", quoted = false, depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === "'" && body[i + 1] === "'") { cur += "'"; i++; }
      else if (ch === "'") quoted = false;
      else cur += ch;
    } else if (ch === "'") quoted = true;
    else if (ch === "(") { depth++; cur += ch; }
    else if (ch === ")") { depth--; cur += ch; }
    else if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export const seedName = (c: ServerConfig) => (c.seed_database_file ?? "").split("/").pop()!.replace(/\.sql$/, "");
