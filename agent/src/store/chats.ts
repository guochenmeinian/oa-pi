/**
 * 对话：用一道 EnterpriseOps-Gym 题目的原样配置和 Agent 多轮对话。
 *
 * 一个会话 = 一道题（task_id + mode）+ 一个专属的库。开会话时按题目的 gym_servers_config 建库，
 * 工具 = 这个 mode 下的 selected_tools − restricted_tools，system prompt 用题目自带的；输入框预填 user_prompt。
 * 之后每说一句话就是一轮：Agent 带着之前的完整上下文（history）调工具、回答。随时可以跑题目的 verifiers。
 *
 * 会话存成 data/chats/<id>.json。会话的库登记在 Redis 的环境租约里（sandbox/leases.ts）：
 *   - 每次说话、检查都续期；闲置超过 ENV_TTL 租约过期，回收器删库，会话变成“环境已失效”，要继续得先重置；
 *   - 服务重启不删库：下次用到时按租约里的 database_id 接回（Episode.attach），对话接着进行；
 *   - 同一会话同一时间只跑一件事，靠 Redis 锁（SET NX PX），进程崩了锁也会自己过期。
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.js";
import { MODES } from "../config.js";
import { relay, sumTokens } from "../harness/run.js";
import type { TurnRunner } from "../harness/loop.js";
import { cost, type ModelOption } from "../models.js";
import { Episode, type Emit } from "../sandbox/episode.js";
import type { Fetch } from "../sandbox/gym.js";
import { errText, seedName, type Check, type Task, type TaskBank, type TaskUser } from "../sandbox/tasks.js";
import { HEX_ID } from "./runs.js";
import { withLock, type KV } from "./kv.js";
import type { Leases } from "../sandbox/leases.js";

export class ChatError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export interface Chat {
  id: string;
  domain: string;
  source: { task_id: string; mode: string };
  title: string;
  model: string;
  system_prompt: string;
  servers: Array<{ server: string; seed: string; user: TaskUser | null }>;
  tools: string[];
  draft: string;                                // 预填的 user_prompt
  messages: Array<Record<string, any>>;         // 界面显示的对话
  history: unknown[];                           // Agent 的完整上下文
  checks: { passed: boolean; checks: Check[]; at: string } | null;
  user: TaskUser | null;                        // 题目里的用户身份
  created_at: string;
  updated_at: string;
}

/** 带时区的时间（与旧数据格式一致：2026-12-08T08:35:15+00:00），浏览器按本地时区显示 */
export const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");

const GONE = "环境已失效（闲置太久已回收，或库已不在），先重置环境";
const BUSY = "上一句还在运行";

export class ChatManager {
  /** 进程内的 Episode 缓存（MCP 会话、工具绑定）。是否“活着”以租约为准，不以这里为准。 */
  private readonly envs = new Map<string, Episode>();

  constructor(private readonly root: string, private readonly config: Config, private readonly bank: TaskBank,
    private readonly runner: TurnRunner, private readonly kv: KV, private readonly leases: Leases,
    private readonly http: Fetch = fetch) {}

  // ---------------------------------------------------------------- 存取
  private path(id: string): string {
    if (!HEX_ID.test(id)) throw new ChatError(404, "chat not found");
    return join(this.root, `${id}.json`);
  }

  private load(p: string): Chat {
    const d = JSON.parse(readFileSync(p, "utf-8"));
    delete d.env_id;                                       // 旧版会话的字段
    if (!d.user) {
      const t = this.bank.get(d.source?.task_id ?? "");
      d.user = t ? this.bank.taskUser(t) : null;                     // 早于 user 字段的会话：从题目补上
    }
    return { tools: [], draft: "", messages: [], history: [], checks: null, updated_at: "", ...d };
  }

  get(id: string): Chat {
    const p = this.path(id);
    if (!existsSync(p)) throw new ChatError(404, "chat not found");
    return this.load(p);
  }

  save(chat: Chat): void {
    chat.updated_at = now();
    mkdirSync(this.root, { recursive: true });
    writeFileSync(this.path(chat.id), JSON.stringify(chat, null, 1));
  }

  async list() {
    const files = existsSync(this.root) ? readdirSync(this.root).filter((f) => f.endsWith(".json")) : [];
    const out = [];
    for (const f of files) {
      let c: Chat;
      try { c = this.load(join(this.root, f)); } catch { continue; }
      out.push({ id: c.id, title: c.title, domain: c.domain, source: c.source, model: c.model, user: c.user,
        turns: c.messages.filter((m) => m.role === "user").length, live: await this.leases.alive(c.id),
        created_at: c.created_at, updated_at: c.updated_at || c.created_at });
    }
    return out.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  async public(chat: Chat) {
    const { history: _h, ...rest } = chat;
    return { ...rest, live: await this.leases.alive(chat.id) };
  }

  // ---------------------------------------------------------------- 环境
  private taskFor(source: Chat["source"]): Task {
    const t = this.bank.get(source.task_id, source.mode || this.config.gymMode);
    if (!t) throw new ChatError(404, "task not found");
    return t;
  }

  private async startEnv(id: string, source: Chat["source"]): Promise<Episode> {
    const task = this.taskFor(source);
    const ep = new Episode(task, this.bank, id, this.http);
    try {
      await ep.setup();
    } catch (e) {
      await ep.teardown();
      throw new ChatError(502, `建库失败：${errText(e)}`.slice(0, 400));
    }
    await this.leases.put({ id, kind: "chat", task_id: task.task_id, mode: source.mode, databases: ep.databases(), created_at: now() });
    this.envs.set(id, ep);
    return ep;
  }

  private async stopEnv(id: string): Promise<void> {
    const ep = this.envs.get(id);
    this.envs.delete(id);
    const rec = await this.leases.get(id);
    try {
      if (ep) await ep.teardown();
      else if (rec) {
        // 本进程没接过这个环境（比如重启后还没用过）：按登记的库 id 删
        const old = new Episode(this.taskFor({ task_id: rec.task_id, mode: rec.mode }), this.bank, id, this.http);
        await old.attach(rec.databases).catch(() => undefined);
        await old.teardown();
      }
    } catch (e) {
      console.warn(`[chat] teardown ${id} failed:`, e);
    }
    await this.leases.remove(id);
  }

  /** 拿到会话的环境：租约有效才行；本进程没有就按租约接回（服务重启后的第一次使用）。 */
  private async env(id: string, chat: Chat): Promise<Episode> {
    if (!(await this.leases.alive(id))) {
      this.envs.delete(id);
      throw new ChatError(409, GONE);
    }
    const cached = this.envs.get(id);
    if (cached) return cached;
    const rec = await this.leases.get(id);
    const ep = new Episode(this.taskFor(chat.source), this.bank, id, this.http);
    try {
      if (!rec) throw new Error("lease without record");
      await ep.attach(rec.databases);
    } catch (e) {
      console.warn(`[chat] reattach ${id} failed: ${errText(e)}`);
      await this.leases.remove(id);   // 库已不在（比如 gym 容器重建过）：租约作废
      throw new ChatError(409, GONE);
    }
    console.log(`[chat] reattached ${id.slice(0, 8)} → ${Object.values(rec.databases).join(", ")}`);
    this.envs.set(id, ep);
    return ep;
  }

  /** 同一个会话同一时间只做一件事。锁的过期时间 = 单轮上限 + 1 分钟，进程崩了也不会一直锁着。 */
  private exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
    return withLock(this.kv, `oa:lock:chat:${id}`, this.config.timeoutMs + 60_000, () => new ChatError(409, BUSY), work);
  }

  async create(source: { task_id?: string; mode?: string }, model: ModelOption): Promise<Chat> {
    const src = { task_id: source.task_id ?? "", mode: source.mode || this.config.gymMode };
    if (!(MODES as readonly string[]).includes(src.mode)) throw new ChatError(400, `unknown mode ${src.mode}`);
    const task = this.taskFor(src);
    const id = randomUUID().replaceAll("-", "");
    const ep = await this.startEnv(id, src);
    const chat: Chat = {
      id, domain: task.domain, source: src, title: task.user_prompt.slice(0, 40), model: model.id,
      system_prompt: task.system_prompt,
      servers: task.servers.map((c) => ({ server: c.mcp_server_name, seed: seedName(c), user: this.bank.userOf(c) })),
      tools: ep.toolNames(), draft: task.user_prompt, messages: [], history: [], checks: null, user: this.bank.taskUser(task),
      created_at: now(), updated_at: "",
    };
    this.save(chat);
    return chat;
  }

  async reset(id: string): Promise<Chat> {
    const chat = this.get(id);
    return this.exclusive(id, async () => {
      await this.stopEnv(id);
      const ep = await this.startEnv(id, chat.source);
      Object.assign(chat, { tools: ep.toolNames(), history: [], checks: null });
      chat.messages.push({ role: "event", text: "已重置：重新建库，清空上下文", at: now() });
      this.save(chat);
      return chat;
    });
  }

  async delete(id: string): Promise<void> {
    const p = this.path(id);
    await this.exclusive(id, async () => {
      await this.stopEnv(id);
      if (existsSync(p)) unlinkSync(p);
    });
  }

  /** 服务退出时调用：只丢掉进程内的缓存，不删库（租约还在，重启后接回；过期了由回收器删）。 */
  close(): void {
    this.envs.clear();
  }

  // ---------------------------------------------------------------- 对话
  /** 发送前的检查，让 API 能在开 SSE 之前就返回 4xx（真正的互斥在 send 里的锁） */
  async assertCanSend(id: string): Promise<void> {
    await this.env(id, this.get(id));
  }

  /** 一轮：Agent 带上下文跑完，把用户这句和回答写进会话。emit 收到 step / tool 事件。 */
  async send(id: string, text: string, model: ModelOption, emit: Emit): Promise<Record<string, unknown>> {
    const chat = this.get(id);
    const ep = await this.env(id, chat);
    return this.exclusive(id, async () => {
      await this.leases.renew(id);
      chat.messages.push({ role: "user", text, at: now() });
      chat.draft = "";
      this.save(chat);
      ep.emit = emit;
      ep.started = Date.now();
      const before = ep.calls.length;
      try {
        const r = await this.runner({
          model, systemPrompt: chat.system_prompt, prompt: text, tools: ep.toolSpecs(),
          callTool: (name, args, turn) => ep.callTool(name, args, turn), history: chat.history,
          onRejected: (name, args, turn, reason) => ep.reject(name, args, turn, reason),
          maxSteps: this.config.maxSteps, timeoutMs: this.config.timeoutMs, onEvent: relay(ep),
        });
        // transcript / usage / context 给"完整记录"用：模型这一轮实际看到和说的全部内容
        const msg = {
          role: "assistant", text: r.answer, error: r.error, model: model.id, calls: ep.calls.slice(before),
          tokens: sumTokens(r.usage), cost: cost(model, r.usage), usage: r.usage, transcript: r.transcript,
          context: chat.history.length, ms: ep.elapsedMs, at: now(),
        };
        chat.messages.push(msg);
        chat.history = r.messages;
        chat.model = model.id;
        this.save(chat);
        await this.leases.renew(id);   // 从这一轮结束开始重新计闲置时间
        return msg;
      } finally {
        ep.emit = null;
      }
    });
  }

  /** 在当前库上跑这道题的 verifiers。 */
  async check(id: string): Promise<Chat["checks"]> {
    const chat = this.get(id);
    const ep = await this.env(id, chat);
    return this.exclusive(id, async () => {
      await this.leases.renew(id);
      const checks = await ep.verify();
      chat.checks = { passed: ep.passed, checks, at: now() };
      this.save(chat);
      return chat.checks;
    });
  }
}
