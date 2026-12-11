/**
 * EnterpriseOps-Gym 题目：加载、构造环境、判分。
 *
 * 题目由 `npm run gym:import` 从 HF parquet（oracle 档）转成 data/gym/tasks/<domain>.jsonl；
 * 种子库在 data/gym/dbs/<domain>/dbs/*.sql。字段与官方数据集一致：
 *   task_id, domain, system_prompt, user_prompt, selected_tools, restricted_tools,
 *   gym_servers_config[{mcp_server_name, mcp_server_url, seed_database_file, context}], verifiers[...]
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compare, GymServer, type Fetch } from "./gym.js";

const INSERT = /^INSERT\s+INTO\s+[`"]?(\w+)[`"]?/i;

export const DOMAINS = ["hr", "itsm", "csm", "calendar"];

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
  /** official = EnterpriseOps-Gym 原题；custom = 我们自己写的题（data/custom/，见 cli/custom.ts），评测默认不混在一起 */
  source?: "official" | "custom";
  /** 工具名加系统前缀（hr__list_users）：全公司档几个系统一起给工具时才用，36 个工具在系统之间重名 */
  namespaced?: boolean;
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

/**
 * 和官方 executor 一致：结果按 verifier 名字存进 dict，同名的后一条覆盖前一条（位置留在第一次出现处）。
 * 题库里 101 道题有同名 verifier（多是同一组复制了几遍），其中 34 道同名的定义还不一样，
 * 例如 itsm …6413728a：3 条复制成 18 条，最后一组把 priority 'critical' 改成 'high'、type 'other' 改成 'reminder'。
 * 全部照跑会要求互相矛盾的条件同时成立，永远过不了。
 */
export function effectiveVerifiers(list: Verifier[], servers?: string[]): Verifier[] {
  const byName = new Map<string, Verifier>();
  list.forEach((v, i) => {
    if (servers && v.gym_name && !servers.includes(v.gym_name)) return;   // 官方：gym_name 不在配置里的直接跳过，不计入
    byName.set(v.name || `verifier_${i + 1}`, v);
  });
  return [...byName.values()];
}

export function fromRow(r: Record<string, unknown>): Task {
  const servers = parse<ServerConfig[]>(r.gym_servers_config);
  return {
    task_id: String(r.task_id), domain: String(r.domain), system_prompt: String(r.system_prompt),
    user_prompt: String(r.user_prompt), selected_tools: parse(r.selected_tools), restricted_tools: parse(r.restricted_tools),
    servers, verifiers: effectiveVerifiers(parse(r.verifiers), servers.map((c) => c.mcp_server_name)),
    source: r.source === "custom" ? "custom" : "official", ...(r.namespaced ? { namespaced: true } : {}),
  };
}

/**
 * 题库：懒加载并缓存。dataDir 下是 gym/tasks、gym/dbs、gym/task_flags.json。
 * 质检（cli/preflight.ts）标出有问题的题默认直接剔除：界面、环境统计、评测都看不到。preflight 自己要看全量。
 */
export class TaskBank {
  private cache: Map<string, Task> | null = null;
  private tables = new Map<string, Array<[string, number]>>();
  readonly gymDir: string;

  constructor(dataDir: string) {
    this.gymDir = join(dataDir, "gym");
  }

  load(): Map<string, Task> {
    if (this.cache) return this.cache;
    const out = new Map<string, Task>();
    const dir = join(this.gymDir, "tasks");
    for (const f of existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort() : []) {
      for (const line of readFileSync(join(dir, f), "utf-8").split("\n")) {
        if (!line.trim()) continue;
        const t = fromRow(JSON.parse(line));
        out.set(t.task_id, t);
      }
    }
    // 质检判为坏题的（data/gym/task_flags.json）不要。导入时已经删掉，这里再挡一次：preflight 新标出来的题不用重新导入也生效
    for (const id of badTasks(this.gymDir)) out.delete(id);
    this.cache = out;
    return out;
  }

  /** preflight 改了 task_flags.json 之后调用 */
  reload(): void { this.cache = null; this.envCache = null; }

  get(taskId: string): Task | undefined {
    return this.load().get(taskId);
  }

  seedPath(c: ServerConfig): string | null {
    return c.seed_database_file ? join(this.gymDir, "dbs", c.seed_database_file) : null;
  }

  buildServers(task: Task, http: Fetch = fetch): GymServer[] {
    return task.servers.map((c) => new GymServer(c.mcp_server_name, serverUrl(c.mcp_server_name, c.mcp_server_url),
      this.seedPath(c), c.context ?? {}, http));
  }

  /** 题目里出现过的所有 gym 服务：名字 → 地址（已应用 GYM_URL_* / GYM_HOST 覆盖）。 */
  knownServers(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const t of this.load().values()) {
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

  private rowsCache = new Map<string, Array<Record<string, string>>>();

  /**
   * 种子 SQL 里某张表的全部行（只解析 INSERT，值一律是字符串，NULL 是 "NULL"）。
   * 种子里一个 INSERT 块的元组之间可能夹着 "-- 1. Thomas Green" 这样的注释行，跳过。
   */
  seedRows(seedFile: string, table: string): Array<Record<string, string>> {
    const key = `${seedFile}\0${table}`;
    const hit = this.rowsCache.get(key);
    if (hit) return hit;
    const path = seedFile ? join(this.gymDir, "dbs", seedFile) : "";
    const out: Array<Record<string, string>> = [];
    if (path && existsSync(path)) {
      let cols: string[] | null = null;
      for (const raw of readFileSync(path, "utf-8").split("\n")) {
        const line = raw.trim();
        const m = line.match(INSERT);
        if (m) {
          const head = line.match(/\(([^)]*)\)\s*VALUES/i);
          cols = m[1] === table && head ? head[1].split(",").map((c) => c.trim().replace(/^[`"]|[`"]$/g, "")) : null;
          const rest = head ? line.slice(line.toUpperCase().indexOf("VALUES") + 6).trim() : "";
          if (cols && rest.startsWith("(")) out.push(rowOf(cols, rest));
        } else if (cols && line.startsWith("(")) {
          out.push(rowOf(cols, line));
        }
        if (cols && line.endsWith(";")) cols = null;
      }
    }
    this.rowsCache.set(key, out);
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

  private envCache: Map<string, EnvInfo> | null = null;

  /**
   * 每个领域的默认环境：这个领域里被最多题目共用的那组“服务 + 种子库”。
   * 身份是这些题目里出现过的 context（按题数排序）；system prompt 取其中最常见的一份。
   * 例如 HR：90 道题共用 hr/dbs/db_1765227945688_occ0a7ed3.sql，里面出现过 8 个身份。
   */
  environments(): Map<string, EnvInfo> {
    if (this.envCache) return this.envCache;
    const groups = new Map<string, Task[]>();
    for (const t of this.load().values()) {
      const key = `${t.domain}\0${t.servers.map((c) => `${c.mcp_server_name}=${c.seed_database_file ?? ""}`).join("|")}`;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    const total = new Map<string, number>();
    for (const t of this.load().values()) total.set(t.domain, (total.get(t.domain) ?? 0) + 1);
    const best = new Map<string, Task[]>();
    for (const ts of groups.values()) {
      const d = ts[0].domain;
      if (ts.length > (best.get(d)?.length ?? 0)) best.set(d, ts);
    }
    const out = new Map<string, EnvInfo>();
    for (const d of DOMAINS) {
      const ts = best.get(d);
      if (!ts) continue;
      const ids = new Map<string, EnvIdentity>();
      const prompts = new Map<string, number>();
      for (const t of ts) {
        prompts.set(t.system_prompt, (prompts.get(t.system_prompt) ?? 0) + 1);
        // 同一个人的请求头写法可能不同（x-auth-token / x_auth_token），查得出是谁就按人合并，保留最先出现的那份请求头
        const u = this.taskUser(t);
        const key = u ? `user:${(u.email || u.name).toLowerCase()}` : JSON.stringify(t.servers.map((c) => c.context ?? {}));
        const hit = ids.get(key);
        if (hit) {
          hit.tasks++;
          if (u?.name && !hit.user?.name) hit.user = u;      // 有名字的那份更好认
          continue;
        }
        ids.set(key, {
          user: u, tasks: 1,
          contexts: Object.fromEntries(t.servers.map((c) => [c.mcp_server_name, c.context ?? {}])),
          user_info: Object.fromEntries(t.servers.flatMap((c) => (c.user_info ? [[c.mcp_server_name, c.user_info]] : []))),
        });
      }
      out.set(d, {
        domain: d, tasks: ts.length, total: total.get(d) ?? 0,
        servers: ts[0].servers.map((c) => ({ server: c.mcp_server_name, url: c.mcp_server_url, seed_database_file: c.seed_database_file ?? "" })),
        identities: [...ids.values()].sort((a, b) => b.tasks - a.tasks),
        system_prompt: [...prompts.entries()].sort((a, b) => b[1] - a[1])[0][0],
      });
    }
    this.envCache = out;
    return out;
  }

  /** 一个环境的配置，形状和题目一样（这样 Episode 不用区分）：全部工具、没有 verifier、没有预填指令。 */
  envTask(domain: string, identity = 0): Task | null {
    const env = this.environments().get(domain);
    const who = env?.identities[identity];
    if (!env || !who) return null;
    return {
      task_id: `env:${domain}`, domain, system_prompt: env.system_prompt, user_prompt: "",
      selected_tools: [], restricted_tools: [], verifiers: [],
      servers: env.servers.map((s) => ({
        mcp_server_name: s.server, mcp_server_url: s.url, seed_database_file: s.seed_database_file,
        context: who.contexts[s.server] ?? {}, ...(who.user_info[s.server] ? { user_info: who.user_info[s.server] } : {}),
      })),
    };
  }

  userOf(c: ServerConfig): TaskUser | null { return userOf(c, this.seedUser); }
  taskUser(t: Task): TaskUser | null { return t.servers.map((c) => this.userOf(c)).find(Boolean) ?? null; }

  /** 题目的全部原始字段，外加每个服务种子库的表和行数、各 mode 下给模型的工具数。 */
  detail(t: Task) {
    return {
      task_id: t.task_id, domain: t.domain, source: t.source ?? "official", system_prompt: t.system_prompt, user_prompt: t.user_prompt,
      selected_tools: t.selected_tools, restricted_tools: t.restricted_tools,
      servers: t.servers.map((c) => ({
        server: c.mcp_server_name, url: c.mcp_server_url ?? "", seed_database_file: c.seed_database_file ?? "",
        context: c.context ?? {}, user_info: c.user_info ?? null, user: this.userOf(c),
        table_rows: this.seedTables(c.seed_database_file ?? "").map(([table, rows]) => ({ table, rows })),
      })),
      verifiers: t.verifiers.map((v) => ({
        name: v.name, server: v.gym_name ?? "", type: v.verifier_type, query: v.validation_config?.query,
        expected: v.validation_config?.expected_value, how: v.validation_config?.comparison_type,
      })),
    };
  }
}

/** task_flags.json 里有标记的题号（质检判为坏题，见 cli/preflight.ts） */
export function badTasks(gymDir: string): Set<string> {
  const p = join(gymDir, "task_flags.json");
  if (!existsSync(p)) return new Set();
  return new Set(Object.entries(JSON.parse(readFileSync(p, "utf-8")) as Record<string, string[]>).filter(([, f]) => f.length).map(([id]) => id));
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

/** 环境里可选的一个身份：一组 context 请求头（每个服务一份），以及这个身份出现在多少道题里 */
export interface EnvIdentity {
  user: TaskUser | null;
  tasks: number;
  contexts: Record<string, Record<string, unknown>>;
  user_info: Record<string, Record<string, unknown>>;
}

export interface EnvInfo {
  domain: string;
  tasks: number;            // 用这个种子库的题数
  total: number;            // 这个领域的总题数
  servers: Array<{ server: string; url: string; seed_database_file: string }>;
  identities: EnvIdentity[];
  system_prompt: string;
}

const EMAIL_KEYS =["x-user-email", "primary_email", "email"];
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

function rowOf(cols: string[], tuple: string): Record<string, string> {
  const vals = sqlValues(tuple.replace(/[,;]\s*$/, ""));
  return Object.fromEntries(cols.map((c, i) => [c, vals[i] ?? ""]));
}

export const seedName = (c: ServerConfig) => (c.seed_database_file ?? "").split("/").pop()!.replace(/\.sql$/, "");

/** 各领域按比例抽 n 道：每个领域内按 sha1(task_id) 排序取前若干道，结果确定 */
export function sample<T extends { task_id: string; domain: string }>(tasks: T[], n: number): T[] {
  if (n >= tasks.length) return tasks;
  const h = (id: string) => createHash("sha1").update(id).digest("hex");
  const byDomain = new Map<string, T[]>();
  for (const t of tasks) byDomain.set(t.domain, [...(byDomain.get(t.domain) ?? []), t]);
  const groups = [...byDomain.values()].map((g) => g.sort((x, y) => h(x.task_id).localeCompare(h(y.task_id))));
  // 最大余数法分配名额
  const quota = groups.map((g) => (g.length * n) / tasks.length);
  const take = quota.map(Math.floor);
  const order = quota.map((q, i) => [q - Math.floor(q), i] as const).sort((x, y) => y[0] - x[0]);
  for (let k = 0; take.reduce((a, b) => a + b, 0) < n; k++) take[order[k][1]]++;
  const picked = new Set(groups.flatMap((g, i) => g.slice(0, take[i])));
  return tasks.filter((t) => picked.has(t));
}
