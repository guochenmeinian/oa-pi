/**
 * 持久存储（Postgres）。会话和评测是同一种东西：在一个环境里跑若干轮 agent。
 *
 *   sessions    一个会话或一次评测。kind = chat | eval
 *                 头部列（领域、题目、模型、批次 tag、轮数、是否通过）用来列表和筛选；
 *                 summary：列表要显示的少量字段（对话的身份、评测的指标）；state：其余全部（环境配置、agent 上下文…）
 *   messages    会话里的每一条：user / assistant / event，按 seq 只追加
 *   tool_calls  assistant 消息里的每次工具调用拆成一行，方便统计（哪个工具出错最多、team 比 oa 多调几次…）
 *   batches     一批评测的报告（配置 + 汇总 + 逐题结果），一个 tag 一份
 *   envs        环境登记：会话 / 评测 → 它在各 gym 服务里的库 id。会话的不过期，评测的带过期时间（进程崩了由回收器删库）
 *
 * 一次保存在一个事务里：头部和 state 覆盖写，新消息追加。服务中途崩了，要么整次保存生效，要么都不生效。
 * 测试用 MemoryDb（同一个接口，数据过一遍 JSON，和存进 jsonb 再读出来一样）。
 */
import pg from "pg";

export type Kind = "chat" | "eval";
export type Message = Record<string, any>;

export interface SessionHead {
  id: string;
  kind: Kind;
  domain: string;
  task_id: string | null;
  model: string;
  tag: string | null;
  title: string;
  turns: number;
  passed: boolean | null;
  created_at: string;
  updated_at: string;
}

export interface Session {
  head: SessionHead;
  summary: Record<string, unknown>;
  state: Record<string, unknown>;
  messages: Message[];
}

export interface EnvRow {
  id: string;
  kind: "chat" | "run";
  task_id: string;
  databases: Record<string, string>;   // 服务名 → database_id
  created_at: string;
}

export interface SessionQuery { kind: Kind; taskId?: string; tag?: string; limit?: number }

export interface Db {
  saveSession(head: SessionHead, summary: Record<string, unknown>, state: Record<string, unknown>, messages: Message[]): Promise<void>;
  getSession(id: string): Promise<Session | null>;
  /** 新的在前；limit 0 = 不限。不带 state 和 messages */
  listSessions(q: SessionQuery): Promise<Array<SessionHead & { summary: Record<string, unknown> }>>;
  deleteSession(id: string): Promise<void>;

  saveBatch(tag: string, report: Record<string, unknown>): Promise<void>;
  listBatches(): Promise<Array<Record<string, any>>>;

  putEnv(rec: EnvRow, expiresAt: number | null): Promise<void>;
  getEnv(id: string): Promise<EnvRow | null>;
  removeEnv(id: string): Promise<void>;
  /** 过期时间早于 now 的登记 */
  expiredEnvs(now: number): Promise<EnvRow[]>;

  close(): Promise<void>;
}

/** 带时区、到秒的时间：2026-12-08T08:35:15+00:00 */
export const stamp = (d: Date | string | number = new Date()) => new Date(d).toISOString().replace(/\.\d{3}Z$/, "+00:00");

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** assistant 消息里的工具调用 → tool_calls 行 */
function callRows(messages: Message[], from: number) {
  const rows: Array<{ seq: number; n: number; c: Record<string, any> }> = [];
  messages.forEach((m, seq) => {
    if (seq < from || m.role !== "assistant") return;
    (m.calls ?? []).forEach((c: Record<string, any>, n: number) => rows.push({ seq, n, c }));
  });
  return rows;
}

// ------------------------------------------------------------------ Postgres
const SCHEMA = `
create table if not exists sessions (
  id text primary key,
  kind text not null,
  domain text not null default '',
  task_id text,
  model text not null default '',
  tag text,
  title text not null default '',
  turns int not null default 0,
  passed boolean,
  summary jsonb not null default '{}',
  state jsonb not null default '{}',
  created_at timestamptz not null,
  updated_at timestamptz not null
);
alter table sessions drop column if exists harness;
create index if not exists sessions_kind_created on sessions (kind, created_at desc);
create index if not exists sessions_task on sessions (task_id);
create index if not exists sessions_tag on sessions (tag);

create table if not exists messages (
  session_id text not null references sessions (id) on delete cascade,
  seq int not null,
  role text not null,
  body jsonb not null,
  created_at timestamptz not null default now(),
  primary key (session_id, seq)
);

create table if not exists tool_calls (
  session_id text not null references sessions (id) on delete cascade,
  message_seq int not null,
  n int not null,
  agent text,
  tool text not null,
  ok boolean not null,
  rejected boolean not null default false,
  ms int not null default 0,
  args jsonb,
  result text,
  primary key (session_id, message_seq, n)
);
create index if not exists tool_calls_tool on tool_calls (tool);

create table if not exists batches (
  tag text primary key,
  report jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists envs (
  id text primary key,
  kind text not null,
  task_id text not null,
  databases jsonb not null,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
alter table envs drop column if exists mode;
`;

const HEAD_COLS = "id, kind, domain, task_id, model, tag, title, turns, passed, created_at, updated_at";

function headOf(r: Record<string, any>): SessionHead {
  return { id: r.id, kind: r.kind, domain: r.domain, task_id: r.task_id, model: r.model, tag: r.tag,
    title: r.title, turns: r.turns, passed: r.passed, created_at: stamp(r.created_at), updated_at: stamp(r.updated_at) };
}

const envOf = (r: Record<string, any>): EnvRow =>
  ({ id: r.id, kind: r.kind, task_id: r.task_id, databases: r.databases, created_at: stamp(r.created_at) });

export class PgDb implements Db {
  private readonly pool: pg.Pool;
  constructor(url: string) { this.pool = new pg.Pool({ connectionString: url, max: 10 }); }

  /** 建表（幂等）。连不上就抛错：别悄悄退回内存，重启就丢数据 */
  async init(): Promise<this> {
    await this.pool.query(SCHEMA);
    return this;
  }

  async saveSession(head: SessionHead, summary: Record<string, unknown>, state: Record<string, unknown>, messages: Message[]) {
    const c = await this.pool.connect();
    try {
      await c.query("begin");
      await c.query(
        `insert into sessions (${HEAD_COLS}, summary, state) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         on conflict (id) do update set domain = excluded.domain, task_id = excluded.task_id, model = excluded.model,
           tag = excluded.tag, title = excluded.title, turns = excluded.turns, passed = excluded.passed,
           summary = excluded.summary, state = excluded.state, updated_at = excluded.updated_at`,
        [head.id, head.kind, head.domain, head.task_id, head.model, head.tag, head.title, head.turns, head.passed,
          head.created_at, head.updated_at, JSON.stringify(summary), JSON.stringify(state)]);
      // 消息只追加：库里已有 n 条，就从第 n 条开始写
      const { rows } = await c.query("select count(*)::int as n from messages where session_id = $1", [head.id]);
      const from = rows[0].n as number;
      for (let seq = from; seq < messages.length; seq++) {
        const m = messages[seq];
        await c.query("insert into messages (session_id, seq, role, body, created_at) values ($1,$2,$3,$4,$5)",
          [head.id, seq, m.role ?? "", JSON.stringify(m), m.at ?? head.updated_at]);
      }
      for (const { seq, n, c: call } of callRows(messages, from)) {
        await c.query(`insert into tool_calls (session_id, message_seq, n, agent, tool, ok, rejected, ms, args, result)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [head.id, seq, n, call.agent ?? null, call.tool, !!call.ok, !!call.rejected, Math.round(call.ms ?? 0),
            JSON.stringify(call.args ?? {}), call.result ?? null]);
      }
      await c.query("commit");
    } catch (e) {
      await c.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  async getSession(id: string): Promise<Session | null> {
    const s = await this.pool.query(`select ${HEAD_COLS}, summary, state from sessions where id = $1`, [id]);
    if (!s.rows.length) return null;
    const m = await this.pool.query("select body from messages where session_id = $1 order by seq", [id]);
    return { head: headOf(s.rows[0]), summary: s.rows[0].summary, state: s.rows[0].state, messages: m.rows.map((r) => r.body) };
  }

  async listSessions(q: SessionQuery) {
    const where = ["kind = $1"];
    const args: unknown[] = [q.kind];
    if (q.taskId) { args.push(q.taskId); where.push(`task_id = $${args.length}`); }
    if (q.tag) { args.push(q.tag); where.push(`tag = $${args.length}`); }
    const limit = q.limit ? ` limit ${Math.max(1, Math.floor(q.limit))}` : "";
    const { rows } = await this.pool.query(
      `select ${HEAD_COLS}, summary from sessions where ${where.join(" and ")} order by created_at desc, id${limit}`, args);
    return rows.map((r) => ({ ...headOf(r), summary: r.summary }));
  }

  async deleteSession(id: string) { await this.pool.query("delete from sessions where id = $1", [id]); }

  async saveBatch(tag: string, report: Record<string, unknown>) {
    await this.pool.query(`insert into batches (tag, report, created_at) values ($1, $2, now())
      on conflict (tag) do update set report = excluded.report, created_at = excluded.created_at`, [tag, JSON.stringify(report)]);
  }

  async listBatches() {
    const { rows } = await this.pool.query("select report from batches order by created_at desc");
    return rows.map((r) => r.report);
  }

  async putEnv(rec: EnvRow, expiresAt: number | null) {
    await this.pool.query(`insert into envs (id, kind, task_id, databases, expires_at, created_at) values ($1,$2,$3,$4,$5,$6)
      on conflict (id) do update set databases = excluded.databases, expires_at = excluded.expires_at, task_id = excluded.task_id`,
      [rec.id, rec.kind, rec.task_id, JSON.stringify(rec.databases), expiresAt ? new Date(expiresAt) : null,
        rec.created_at || stamp()]);
  }

  async getEnv(id: string) {
    const { rows } = await this.pool.query("select * from envs where id = $1", [id]);
    return rows.length ? envOf(rows[0]) : null;
  }

  async removeEnv(id: string) { await this.pool.query("delete from envs where id = $1", [id]); }

  async expiredEnvs(now: number) {
    const { rows } = await this.pool.query("select * from envs where expires_at is not null and expires_at < $1", [new Date(now)]);
    return rows.map(envOf);
  }

  async close() { await this.pool.end(); }
}

// ------------------------------------------------------------------ 内存（测试）
export class MemoryDb implements Db {
  private readonly sessions = new Map<string, Session>();
  private readonly batches = new Map<string, { report: Record<string, unknown>; at: number }>();
  private readonly envs = new Map<string, { rec: EnvRow; expiresAt: number | null }>();
  /** 拆出来的工具调用（和 Postgres 的 tool_calls 表一样），测试可以查 */
  readonly toolCalls: Array<{ session_id: string; message_seq: number; n: number; tool: string; ok: boolean; agent: string | null }> = [];
  private n = 0;

  async saveSession(head: SessionHead, summary: Record<string, unknown>, state: Record<string, unknown>, messages: Message[]) {
    const old = this.sessions.get(head.id);
    const from = old?.messages.length ?? 0;
    const kept = old ? old.messages : [];
    this.sessions.set(head.id, { head: clone(head), summary: clone(summary), state: clone(state),
      messages: [...kept, ...clone(messages.slice(from))] });
    for (const { seq, n, c } of callRows(messages, from)) {
      this.toolCalls.push({ session_id: head.id, message_seq: seq, n, tool: c.tool, ok: !!c.ok, agent: c.agent ?? null });
    }
  }

  async getSession(id: string) { const s = this.sessions.get(id); return s ? clone(s) : null; }

  async listSessions(q: SessionQuery) {
    const out = [...this.sessions.values()]
      .filter((s) => s.head.kind === q.kind && (!q.taskId || s.head.task_id === q.taskId) && (!q.tag || s.head.tag === q.tag))
      .sort((a, b) => b.head.created_at.localeCompare(a.head.created_at))
      .map((s) => clone({ ...s.head, summary: s.summary }));
    return q.limit ? out.slice(0, q.limit) : out;
  }

  async deleteSession(id: string) {
    this.sessions.delete(id);
    for (let i = this.toolCalls.length - 1; i >= 0; i--) if (this.toolCalls[i].session_id === id) this.toolCalls.splice(i, 1);
  }

  async saveBatch(tag: string, report: Record<string, unknown>) { this.batches.set(tag, { report: clone(report), at: ++this.n }); }
  async listBatches() { return [...this.batches.values()].sort((a, b) => b.at - a.at).map((b) => clone(b.report)); }

  async putEnv(rec: EnvRow, expiresAt: number | null) { this.envs.set(rec.id, { rec: clone(rec), expiresAt }); }
  async getEnv(id: string) { const e = this.envs.get(id); return e ? clone(e.rec) : null; }
  async removeEnv(id: string) { this.envs.delete(id); }
  async expiredEnvs(now: number) {
    return [...this.envs.values()].filter((e) => e.expiresAt !== null && e.expiresAt < now).map((e) => clone(e.rec));
  }

  async close() { /* 无 */ }
}
