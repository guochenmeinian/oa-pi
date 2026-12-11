/**
 * 对话 = 一个环境会话。
 *
 * 开会话时选一个领域，得到这个领域的默认环境（sandbox/tasks.ts 的 environments()）：
 *   被最多题目共用的种子库、一个身份（可切换）、服务的全部工具、最常见的 system prompt。
 * 或者选“全公司”（domain = hq，见 sandbox/hq.ts）：一名员工登录 HR / ITSM / CSM / Calendar 四个系统，308 个工具；
 * 在全公司会话里做全公司题池的题，按 hq 档配置（四个系统的工具都在，题目自己的系统用题目的库和身份）。
 * 在里面可以随便问，也可以“选一道基准题”：按题目的原样配置重建库（种子库、身份、selected_tools、system_prompt），
 * 清空上下文，预填 user_prompt；之后每轮结束自动跑这道题的 verifiers。
 *
 * 每轮结束时，如果调用过写工具，就对库取一次快照、和上一次比对，把这一轮新增 / 修改 / 删除的行记在回答里。
 *
 * 会话存在 Postgres（store/db.ts 的 sessions / messages，kind = chat），生效的配置（spec，形状和题目一样）也存在里面。
 * 会话的库登记在 envs 表（sandbox/envs.ts），一直保留，删会话时一起删：
 *   - 服务重启不删库：下次用到时按登记的 database_id 接回（Episode.attach）；
 *   - 库已经不在了：按种子库重建，再按会话记录把之前成功的写操作按顺序重放一遍（replay），数据回到原来的样子；
 *   - 同一会话同一时间只跑一件事，靠 Redis 锁（SET NX PX），进程崩了锁也会自己过期。
 */
import { randomUUID } from "node:crypto";
import type { Config } from "../config.js";
import { isReadOnlyTool } from "../harness/tools.js";
import { relay, sumTokens } from "../harness/run.js";
import type { TurnRunner } from "../harness/loop.js";
import { cost, type ModelOption } from "../models.js";
import { Episode, type Emit } from "../sandbox/episode.js";
import type { Fetch } from "../sandbox/gym.js";
import { countRows, diff, listTables, readTable, snapshot, type TableChange } from "../sandbox/snapshot.js";
import { errText, seedName, type Check, type Task, type TaskBank, type TaskUser } from "../sandbox/tasks.js";
import { HEX_ID } from "./runs.js";
import { withLock, type KV } from "./kv.js";
import type { Envs } from "../sandbox/envs.js";
import { stamp, type Db, type Session } from "./db.js";
import { attrs, currentTraceId, fail, inSpan, scoreChecks, traceAttrs } from "../obs/trace.js";
import { envTask as hqEnvTask, hq, HQ, hqTask, inPool, COMPANY_TODAY } from "../sandbox/hq.js";
import { ConfirmRound } from "../agents/confirm.js";
import { teamContext } from "../agents/roster.js";

export class ChatError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export interface Chat {
  id: string;
  domain: string;
  title: string;
  model: string;
  spec: Task;                                   // 生效的配置：环境（task_id = env:<领域>）或一道题
  task_id: string | null;                       // 当前在做的基准题；null = 自由提问
  identity: number;                             // 自由提问时用的是环境里第几个身份
  system_prompt: string;
  servers: Array<{ server: string; seed: string; user: TaskUser | null }>;
  tools: string[];
  draft: string;                                // 预填的 user_prompt
  messages: Array<Record<string, any>>;         // 界面显示的对话
  history: unknown[];                           // Agent 的完整上下文
  checks: { passed: boolean; checks: Check[]; at: string } | null;
  user: TaskUser | null;                        // 以谁的身份操作
  created_at: string;
  updated_at: string;
}

/** 带时区的时间：2026-12-08T08:35:15+00:00，浏览器按本地时区显示 */
export const now = () => stamp();

const BUSY = "上一句还在运行";
const TABLE_PAGE = 100;

/**
 * 会话自上一次建库以来成功执行过的写操作（按顺序，带当时的身份）。
 * 建库点：开始做题（task）、手动重置（reset）；库丢了之后的重建（rebuild）不算，重建本身就是要恢复它之前的数据。
 */
export function writesSinceReset(messages: Chat["messages"], identity: number) {
  let start = 0;
  messages.forEach((m, i) => { if (m.role === "event" && (m.kind === "task" || m.kind === "reset")) start = i + 1; });
  const out: Array<{ tool: string; args: Record<string, unknown>; identity: number }> = [];
  for (const m of messages.slice(start)) {
    if (m.role !== "assistant") continue;
    for (const c of m.calls ?? []) {
      if (c.ok && !c.rejected && !isReadOnlyTool(c.tool)) out.push({ tool: c.tool, args: c.args ?? {}, identity: m.identity ?? identity });
    }
  }
  return out;
}

/**
 * 这一句是不是开始做题之后的第一句（题目指令）：只有这一句自动跑 verifiers。
 * 之后接着聊、重置后再问，都不自动判分（要看的话检查页可以手动跑）。
 */
export function isTaskAttempt(messages: Chat["messages"]): boolean {
  let start = -1;
  messages.forEach((m, i) => { if (m.role === "event" && m.kind === "task") start = i; });
  return start >= 0 && messages.slice(start + 1).filter((m) => m.role === "user").length === 1;
}

export class ChatManager {
  /** 进程内的 Episode 缓存（MCP 会话、工具绑定、库快照）。库在不在以 envs 表的登记为准，不以这里为准。 */
  private readonly envs = new Map<string, Episode>();
  /** 正在跑的一轮里等用户确认的写操作：会话 id → 这一轮的确认 */
  private readonly rounds = new Map<string, ConfirmRound>();
  /** 正在跑的轮次：服务停机时把它们存成“中断”记录（见 interrupt） */
  private readonly inflight = new Map<string, Inflight>();
  /** 正在接回或重建的库，同一个会话只做一次 */
  private readonly opening = new Map<string, Promise<Episode>>();

  constructor(private readonly db: Db, private readonly config: Config, private readonly bank: TaskBank,
    private readonly runner: TurnRunner, private readonly kv: KV, private readonly registry: Envs,
    private readonly http: Fetch = fetch) {}

  // ---------------------------------------------------------------- 存取
  /** sessions 表的头部列 + summary 之外的字段都放 state */
  private static fromSession(s: Session): Chat {
    const h = s.head;
    return { ...(s.state as unknown as Chat), id: h.id, domain: h.domain, task_id: h.task_id, model: h.model,
      title: h.title, created_at: h.created_at, updated_at: h.updated_at, messages: s.messages };
  }

  async get(id: string): Promise<Chat> {
    const s = HEX_ID.test(id) ? await this.db.getSession(id) : null;
    if (!s || s.head.kind !== "chat") throw new ChatError(404, "chat not found");
    return ChatManager.fromSession(s);
  }

  /** 头部和 state 覆盖写，新消息追加；一个事务 */
  async save(chat: Chat): Promise<void> {
    chat.updated_at = now();
    const { id, domain, task_id, model, title, created_at, updated_at, messages, ...state } = chat;
    await this.db.saveSession(
      { id, kind: "chat", domain, task_id, model, tag: null, title, created_at, updated_at,
        turns: messages.filter((m) => m.role === "user").length, passed: chat.checks ? chat.checks.passed : null },
      { user: chat.user, identity: chat.identity }, state as Record<string, unknown>, messages);
  }

  async list() {
    const rows = await this.db.listSessions({ kind: "chat" });
    return rows.map((r) => ({ id: r.id, title: r.title, domain: r.domain, task_id: r.task_id, model: r.model, user: r.summary.user ?? null,
      turns: r.turns, created_at: r.created_at, updated_at: r.updated_at }))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  async public(chat: Chat) {
    const { history: _h, spec, ...rest } = chat;
    // verifiers 只给定义（名字、比较方式、期望值），还没跑过时检查页也能先列出来
    const verifiers = spec.verifiers.map((v) => ({ name: v.name ?? "", how: v.validation_config?.comparison_type ?? "equals",
      expected: v.validation_config?.expected_value ?? null, query: v.validation_config?.query ?? "", server: v.gym_name ?? "" }));
    return { ...rest, verifiers, prompt: spec.user_prompt, source: spec.source ?? "official" };
  }

  // ---------------------------------------------------------------- 环境
  private async startEnv(id: string, spec: Task, baseline = true): Promise<Episode> {
    const ep = new Episode(spec, this.bank, id, this.http);
    try {
      await ep.setup();
    } catch (e) {
      await ep.teardown();
      throw new ChatError(502, `建库失败：${errText(e)}`.slice(0, 400));
    }
    await this.registry.put({ id, kind: "chat", task_id: spec.task_id, databases: ep.databases(), created_at: now() });
    this.envs.set(id, ep);
    if (baseline) await this.baseline(ep);
    return ep;
  }

  /** 记下库当前的样子，作为下一轮比对的基准。取不到（比如测试里的假服务）就不比对，不影响对话。 */
  private async baseline(ep: Episode): Promise<void> {
    try { ep.snapshot = await snapshot(ep.servers); } catch (e) {
      ep.snapshot = null;
      console.warn(`[chat] snapshot ${ep.id.slice(0, 8)} failed: ${errText(e)}`);
    }
  }

  private async stopEnv(id: string, spec: Task): Promise<void> {
    const ep = this.envs.get(id);
    this.envs.delete(id);
    const rec = await this.registry.get(id);
    try {
      if (ep) await ep.teardown();
      else if (rec) {
        // 本进程没接过这个环境（比如重启后还没用过）：按登记的库 id 删
        const old = new Episode(spec, this.bank, id, this.http);
        await old.attach(rec.databases).catch(() => undefined);
        await old.teardown();
      }
    } catch (e) {
      console.warn(`[chat] teardown ${id} failed:`, e);
    }
    await this.registry.remove(id);
  }

  /**
   * 拿到会话的库：本进程有就用；没有就按登记接回（服务重启后的第一次使用）；
   * 库已经不在了（gym 容器重建过）就按种子库重建，会话里记一条。同一个会话同时只打开一次。
   */
  private env(id: string, chat: Chat): Promise<Episode> {
    const cached = this.envs.get(id);
    if (cached) return Promise.resolve(cached);
    let p = this.opening.get(id);
    if (!p) {
      p = this.open(id, chat).finally(() => this.opening.delete(id));
      this.opening.set(id, p);
    }
    return p;
  }

  private async open(id: string, chat: Chat): Promise<Episode> {
    try {
      const ep = await this.reattach(id, chat.spec);
      console.log(`[chat] reattached ${id.slice(0, 8)} → ${Object.values(ep.databases()).join(", ")}`);
      return ep;
    } catch (e) {
      console.warn(`[chat] reattach ${id.slice(0, 8)} failed, rebuilding: ${errText(e)}`);
      await this.registry.remove(id);
    }
    let ep = await this.startEnv(id, chat.spec, false);
    const r = await this.replay(id, chat, ep);
    ep = r.ep;
    await this.baseline(ep);
    chat.tools = ep.toolNames();
    chat.checks = null;
    chat.messages.push({ role: "event", kind: "rebuild", at: now(),
      text: r.total ? `库已重建，重放写操作 ${r.ok}/${r.total}` : "库已重建" });
    await this.save(chat);
    console.log(`[chat] rebuilt ${id.slice(0, 8)}, replayed ${r.ok}/${r.total} writes`);
    return ep;
  }

  /**
   * 在刚建好的种子库上，把会话自上次建库以来成功执行过的写操作按原来的顺序、原来的身份再执行一遍。
   * 种子相同、顺序相同，自增编号（INC-000101 这种）也会相同；个别随机 id 对不上的，后面引用它的调用会失败，计入 total - ok。
   */
  private async replay(id: string, chat: Chat, ep: Episode): Promise<{ ep: Episode; ok: number; total: number }> {
    const writes = writesSinceReset(chat.messages, chat.identity);
    let cur = ep, who = chat.identity, ok = 0;
    for (const w of writes) {
      if (w.identity !== who && !chat.task_id) {            // 自由对话中途换过身份：换回当时的身份再执行
        this.envs.delete(id);
        cur = await this.reattach(id, this.envOr404(chat.domain, w.identity));
        who = w.identity;
      }
      const r = await cur.callTool(w.tool, w.args, 0).catch(() => ({ ok: false }));
      if (r.ok) ok++;
    }
    if (who !== chat.identity) { this.envs.delete(id); cur = await this.reattach(id, chat.spec); }
    cur.calls.splice(0);                                    // 重放的调用不算进下一轮
    return { ep: cur, ok, total: writes.length };
  }

  /** 按登记的 database_id 接回；库不在了就抛错（不在空库上继续：MCP 遇到不存在的库会悄悄建一个空的） */
  private async reattach(id: string, spec: Task): Promise<Episode> {
    const rec = await this.registry.get(id);
    if (!rec) throw new Error("no record");
    const ep = new Episode(spec, this.bank, id, this.http);
    await ep.attach(rec.databases);
    this.envs.set(id, ep);
    return ep;
  }

  /** 同一个会话同一时间只做一件事。锁的过期时间 = 单轮上限 + 1 分钟，进程崩了也不会一直锁着。 */
  private exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
    return withLock(this.kv, `oa:lock:chat:${id}`, this.config.timeoutMs + 60_000, () => new ChatError(409, BUSY), work);
  }

  /** 把生效配置的派生字段（身份、服务、工具、system prompt）写回会话 */
  private apply(chat: Chat, spec: Task, ep: Episode): void {
    chat.spec = spec;
    chat.system_prompt = spec.system_prompt;
    chat.servers = spec.servers.map((c) => ({ server: c.mcp_server_name, seed: seedName(c), user: this.bank.userOf(c) }));
    chat.user = this.bank.taskUser(spec);
    chat.tools = ep.toolNames();
  }

  private taskOr404(taskId: string): Task {
    const t = this.bank.get(taskId);
    if (!t) throw new ChatError(404, "task not found");
    return t;
  }

  private envOr404(domain: string, identity: number): Task {
    const t = domain === HQ ? hqEnvTask(this.bank, hq(this.bank).employees[identity]?.email ?? "") : this.bank.envTask(domain, identity);
    if (!t) throw new ChatError(404, `no environment for ${domain} / identity ${identity}`);
    return t;
  }

  /** 开一个会话：给 domain 就是这个领域的环境；给 task_id 就直接进这道题（领域取题目的）。 */
  async create(opts: { domain?: string; identity?: number; task_id?: string },
    model: ModelOption): Promise<Chat> {
    // 全公司里直接开一道题：按 hq 档（四个系统的工具都在），会话仍是全公司的
    const original = opts.task_id ? this.taskOr404(opts.task_id) : null;
    const inHq = opts.domain === HQ && !!original;
    if (inHq && !inPool(this.bank, original)) throw new ChatError(409, "这道题不在题库里");
    const task = inHq ? hqTask(this.bank, original) : original;
    const domain = inHq ? HQ : task?.domain ?? opts.domain ?? "";
    const identity = opts.identity ?? 0;
    const spec = task ?? this.envOr404(domain, identity);
    const id = randomUUID().replaceAll("-", "");
    const ep = await this.startEnv(id, spec);
    const chat = {
      id, domain, title: task ? task.user_prompt.slice(0, 40) : "", model: model.id,
      task_id: task?.task_id ?? null, identity,
      draft: task?.user_prompt ?? "", messages: [], history: [], checks: null, created_at: now(), updated_at: "",
    } as unknown as Chat;
    this.apply(chat, spec, ep);
    if (task) chat.messages.push({ role: "event", kind: "task", task_id: task.task_id, text: "开始基准题", at: now() });
    await this.save(chat);
    return chat;
  }

  /** 在会话里开始一道基准题：按题目重建库、换成题目的配置、清空上下文。 */
  async startTask(id: string, taskId: string): Promise<Chat> {
    const chat = await this.get(id);
    const original = this.taskOr404(taskId);
    // 全公司会话里只能做全公司题池的题，按 hq 档：四个系统的工具都在
    if (chat.domain === HQ && !inPool(this.bank, original)) throw new ChatError(409, "这道题不在全公司题池里");
    const task = chat.domain === HQ ? hqTask(this.bank, original) : original;
    return this.exclusive(id, async () => {
      await this.stopEnv(id, chat.spec);
      const ep = await this.startEnv(id, task);
      this.apply(chat, task, ep);
      Object.assign(chat, { task_id: task.task_id, history: [], checks: null, draft: task.user_prompt,
        domain: chat.domain === HQ ? HQ : task.domain });
      if (!chat.title || !chat.messages.some((m) => m.role === "user")) chat.title = task.user_prompt.slice(0, 40);
      chat.messages.push({ role: "event", kind: "task", task_id: task.task_id, text: "开始基准题：已按题目重建库，清空上下文", at: now() });
      await this.save(chat);
      return chat;
    });
  }

  /**
   * 自由提问时换身份：库不动（同一个公司），只换请求头。
   * 模型上下文清空：换了人就是另一段对话，新身份的调度和业务 agent 看不到上一个人说过什么。
   * 界面上之前的消息还在，中间插一条“切换身份”分隔。
   */
  async setIdentity(id: string, identity: number): Promise<Chat> {
    const chat = await this.get(id);
    if (chat.task_id) throw new ChatError(409, "做题时身份由题目决定");
    const spec = this.envOr404(chat.domain, identity);
    await this.env(id, chat);   // 确认库还在
    return this.exclusive(id, async () => {
      const old = this.envs.get(id);
      this.envs.delete(id);
      const ep = await this.reattach(id, spec);
      ep.snapshot = old?.snapshot ?? null;
      this.apply(chat, spec, ep);
      chat.identity = identity;
      chat.history = [];
      const who = chat.user?.name || chat.user?.email || "未知用户";
      chat.messages.push({ role: "event", kind: "identity", identity, text: `切换身份：${who}`, at: now() });
      await this.save(chat);
      return chat;
    });
  }

  async reset(id: string): Promise<Chat> {
    const chat = await this.get(id);
    return this.exclusive(id, async () => {
      await this.stopEnv(id, chat.spec);
      const ep = await this.startEnv(id, chat.spec);
      Object.assign(chat, { tools: ep.toolNames(), history: [], checks: null, draft: chat.task_id ? chat.spec.user_prompt : "" });
      chat.messages.push({ role: "event", kind: "reset", text: "已重置：重新建库，清空上下文", at: now() });
      await this.save(chat);
      return chat;
    });
  }

  async delete(id: string): Promise<void> {
    const chat = await this.get(id);
    await this.exclusive(id, async () => {
      await this.stopEnv(id, chat.spec);
      await this.db.deleteSession(id);
    });
  }

  /** 服务退出时调用：只丢掉进程内的缓存，不删库（登记还在，重启后接回）。 */
  close(): void {
    this.envs.clear();
  }

  /**
   * 服务停机（SIGTERM）时调用：正在跑的轮次来不及跑完，把已经发生的存下来——
   * 调过的工具、已开始的分派、这一轮对库的改动。不存的话重启后这一轮像没发生过，库却已经改了。
   */
  async interrupt(): Promise<void> {
    await Promise.allSettled([...this.inflight.values()].filter((t) => !t.done).map(async (t) => {
      t.done = true;
      const calls = t.ep.calls.slice(t.before);
      const changes = await this.changes(t.ep, calls);
      const dels = [...t.dels.values()];
      const steps = [...new Set(dels.map((d) => d.step))].sort((a, b) => a - b);
      t.chat.messages.push({
        role: "assistant", text: "", error: INTERRUPTED, model: t.model, identity: t.chat.identity, calls,
        tokens: { prompt: 0, cache_read: 0, output: 0 }, cost: null, usage: [], context: t.chat.history.length,
        ms: t.ep.elapsedMs, at: now(), changes, checks: null,
        // 调度的每一步只知道它分派了谁；业务 agent 的步骤由带 delegation 标记的工具调用还原
        transcript: steps.map((n) => ({ role: "assistant", text: "",
          toolCalls: dels.filter((d) => d.step === n).map((d) => ({ name: "delegate", args: { agent: d.agent, task: d.task } })) })),
        delegations: dels.map((d) => ({ ...d, ...(d.status ? {} : { status: "failed", summary: INTERRUPTED }),
          ...(calls.some((c) => c.delegation === `${d.id}.check`) ? { reviews: [] } : {}) })),
      });
      await this.save(t.chat);
      console.warn(`[chat] ${t.chat.id.slice(0, 8)} interrupted: ${calls.length} calls, ${changes?.length ?? 0} tables changed`);
    }));
  }

  // ---------------------------------------------------------------- 对话
  /** 发送前的检查，让 API 能在开 SSE 之前就返回 4xx（真正的互斥在 send 里的锁） */
  async assertCanSend(id: string): Promise<void> {
    const chat = await this.get(id);
    await this.env(id, chat);
  }

  /**
   * 一轮：Agent 带上下文跑完，把用户这句和回答写进会话。emit 收到 step / tool 事件。
   * 调用过写工具时比对库快照，得出这一轮的改动；开始做题后的第一句（题目指令）跑完自动跑 verifiers。
   */
  async send(id: string, text: string, model: ModelOption, emit: Emit): Promise<Record<string, unknown>> {
    const chat = await this.get(id);
    const ep = await this.env(id, chat);
    return this.exclusive(id, () => inSpan("chat", this.traceOf(chat, "chat", text, model.id), async (span) => {
      chat.messages.push({ role: "user", text, at: now() });
      chat.draft = "";
      if (!chat.title) chat.title = text.slice(0, 40);
      await this.save(chat);
      ep.emit = emit;
      ep.started = Date.now();
      if (!ep.snapshot) await this.baseline(ep);    // 重启后接回的环境：先补一份基准
      const before = ep.calls.length;
      const live: Inflight = { chat, ep, before, model: model.id, dels: new Map(), done: false };
      this.inflight.set(id, live);
      // 自由对话时写操作先问用户；做基准题时不问（题目是一句话做完，verifiers 按做完的库判分）
      const round = chat.task_id ? null : new ConfirmRound((e) => ep.notify(e));
      if (round) this.rounds.set(id, round);
      try {
        const r = await this.runner({
          mode: chat.task_id ? "task" : "chat",
          model, systemPrompt: chat.system_prompt, prompt: text, tools: ep.toolSpecs(),
          today: COMPANY_TODAY,
          callTool: (name, args, turn, a) => ep.callTool(name, args, turn, a), history: chat.history,
          onRejected: (name, args, turn, reason, a) => ep.reject(name, args, turn, reason, a),
          maxSteps: this.config.maxSteps, timeoutMs: this.config.timeoutMs, onEvent: (e) => { track(live, e); relay(ep)(e); },
          ...(round ? { confirm: round.confirm } : {}),
          team: teamContext(this.bank, chat.spec),
        });
        if (live.done) return { role: "assistant", text: "", error: INTERRUPTED };   // 停机时已经存成中断记录
        live.done = true;
        const calls = ep.calls.slice(before);
        const changes = await this.changes(ep, calls);
        let checks: Chat["checks"] = null;
        if (chat.spec.verifiers.length && isTaskAttempt(chat.messages)) {
          try {
            checks = { passed: false, checks: await ep.verify(), at: now() };
            checks.passed = ep.passed;
            chat.checks = checks;
          } catch (e) { console.warn(`[chat] verify ${id.slice(0, 8)} failed: ${errText(e)}`); }
        }
        // transcript / usage / context 给"完整记录"用：模型这一轮实际看到和说的全部内容
        const msg = {
          role: "assistant", text: r.answer, error: r.error, model: model.id, identity: chat.identity, calls,
          tokens: sumTokens(r.usage), cost: cost(model, r.usage), usage: r.usage, transcript: r.transcript,
          context: chat.history.length, ms: ep.elapsedMs, at: now(), changes, checks,
          ...(r.delegations ? { delegations: r.delegations } : {}),
          ...(r.system_prompt ? { system_prompt: r.system_prompt } : {}),
          ...(round?.records.length ? { confirmations: round.records } : {}),
        };
        chat.messages.push(msg);
        chat.history = r.messages;
        chat.model = model.id;
        await this.save(chat);
        span.setAttribute("langfuse.trace.output", r.answer || r.error);
        if (r.error) fail(span, r.error);
        return msg;
      } finally {
        round?.close();
        this.rounds.delete(id);
        this.inflight.delete(id);
        ep.emit = null;
      }
    }));
  }

  /**
   * 用户对一次写操作的答复（界面上的“批准 / 拒绝”）。这一轮正在 send 里等着（见 agents/confirm.ts）。
   * 不在等（已超时、轮已结束、或这一轮跑在别的进程里）就 409。
   */
  confirm(id: string, confirmId: string, approved: boolean, opts: { all?: boolean; note?: string } = {}): void {
    const round = this.rounds.get(id);
    if (!round || !round.answer(confirmId, approved, opts)) throw new ChatError(409, "这个操作已经不在等确认了");
  }

  /** 这一轮调过写工具才重新取快照比对；只读的一轮库不会变，省掉一次全表读取。 */
  private async changes(ep: Episode, calls: Episode["calls"]): Promise<TableChange[] | null> {
    if (!ep.snapshot) return null;
    if (!calls.some((c) => !c.rejected && !isReadOnlyTool(c.tool))) return [];
    try {
      const next = await snapshot(ep.servers);
      const out = diff(ep.snapshot, next);
      ep.snapshot = next;
      if (out.length) ep.notify({ type: "changes", changes: out });
      return out;
    } catch (e) {
      console.warn(`[chat] diff ${ep.id.slice(0, 8)} failed: ${errText(e)}`);
      return null;
    }
  }

  /** trace 级信息：同一个会话的每一轮、每次检查都挂在 Langfuse 的同一个 session 下 */
  private traceOf(chat: Chat, name: string, input: string, model: string) {
    return traceAttrs({
      name, sessionId: chat.id, userId: chat.user?.email || undefined, tags: ["chat", chat.domain, model], input,
      metadata: { task_id: chat.task_id ?? chat.spec.task_id, turn: chat.messages.filter((m) => m.role === "user").length + 1 },
    });
  }

  /** 在当前库上跑这道题的 verifiers（每轮结束会自动跑，这里是手动刷新）。 */
  async check(id: string): Promise<Chat["checks"]> {
    const chat = await this.get(id);
    if (!chat.spec.verifiers.length) throw new ChatError(409, "还没有选基准题，没有 verifier");
    const ep = await this.env(id, chat);
    return this.exclusive(id, () => inSpan("check", this.traceOf(chat, "check", "verifiers", chat.model), async (span) => {
      const checks = await ep.verify();
      chat.checks = { passed: ep.passed, checks, at: now() };
      await this.save(chat);
      span.setAttributes(attrs({ "langfuse.trace.output": checks, "oa.passed": ep.passed }));
      void scoreChecks(currentTraceId(), ep.passed, checks);
      return chat.checks;
    }));
  }

  // ---------------------------------------------------------------- 看数据
  /** 每个服务的库里有哪些表、各多少行 */
  async tables(id: string): Promise<Array<{ server: string; tables: Array<{ table: string; rows: number }> }>> {
    const chat = await this.get(id);
    const ep = await this.env(id, chat);
    const out = [];
    for (const s of ep.servers) {
      const snap = ep.snapshot?.get(s.name);
      const names = snap ? [...snap.keys()] : await listTables(s);
      const tables = [];
      for (const t of names) tables.push({ table: t, rows: snap?.get(t)?.size ?? await countRows(s, t) });
      out.push({ server: s.name, tables });
    }
    return out;
  }

  /** 一张表的一页数据（实时查，不用快照） */
  async table(id: string, server: string, table: string, offset = 0, rowids?: number[]) {
    const chat = await this.get(id);
    const ep = await this.env(id, chat);
    const s = ep.servers.find((x) => x.name === server);
    if (!s) throw new ChatError(404, `no server ${server}`);
    if (!(await listTables(s)).includes(table)) throw new ChatError(404, `no table ${table}`);
    const rows = await readTable(s, table, TABLE_PAGE, Math.max(0, offset), rowids);
    return { server, table, offset, total: rowids ? rows.length : await countRows(s, table), rows };
  }
}

const INTERRUPTED = "服务重启，这一轮没跑完。下面是中断前已经做了的操作和对库的改动。";

/** 一次分派到中断为止知道的东西（来自 delegate_start / delegate_end 事件） */
type SoFar = { id: string; agent: string; step: number; task: string; context: Record<string, unknown>;
  status?: string; summary?: string; facts?: Record<string, unknown>; ms?: number };
type Inflight = { chat: Chat; ep: Episode; before: number; model: string; dels: Map<string, SoFar>; done: boolean };

function track(t: Inflight, e: { type: string } & Record<string, any>): void {
  if (e.type === "delegate_start") t.dels.set(e.id, { id: e.id, agent: e.agent, step: e.step, task: e.task, context: e.context ?? {} });
  else if (e.type === "delegate_end") {
    const d = t.dels.get(e.id);
    if (d) Object.assign(d, { status: e.status, summary: e.summary, facts: e.facts, ms: e.ms });
  }
}
