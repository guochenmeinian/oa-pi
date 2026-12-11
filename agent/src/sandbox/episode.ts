/**
 * 一个环境（episode）：建库 → 发现并过滤工具 → 执行工具调用 → 判分 → 删库，并记下全部工具调用。
 *
 * 这是沙盒层和 Agent 之间唯一的接口：harness 只拿到 `tools`（名字 + JSON Schema）和 `callTool`，
 * 不知道背后是哪个 gym 服务、哪个库。评测（一道题一个 episode）和对话（一个会话一个 episode）共用。
 */
import type { Fetch } from "./gym.js";
import { GymServer, RpcError, type ToolResult } from "./gym.js";
import { systemOf } from "./hq.js";
import type { Snapshot } from "./snapshot.js";
import { errText, runVerifiers, type Check, type Task, type TaskBank } from "./tasks.js";

/** 单次工具结果存进记录的上限（gym 的查询结果可能很长）。只截记录，模型看到的是完整结果，与官方一致。 */
export const MAX_RESULT_CHARS = 12000;

export type Emit = (event: Record<string, unknown>) => void;

/** 给模型的工具定义（OpenAI function 格式），外加 harness 用的几个标记（不发给模型） */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** 来自哪个 gym 服务（按它把工具分给业务 agent） */
  server?: string;
  /** harness 自己的工具（delegate、report），不到 gym，不需要写操作确认 */
  internal?: boolean;
  /** 调完就结束这一轮（业务 agent 的 report） */
  terminate?: boolean;
  /** 显式声明能否和同一步的其他调用并行；不写就按名字判断读写 */
  parallel?: boolean;
}

/** 多 agent 时这次调用是谁发起的（见 harness/loop.ts 的 Actor） */
export interface CallActor { agent: string; id: string }

export interface ToolCall {
  seq: number; turn: number; tool: string; args: Record<string, unknown>; ok: boolean; ms: number; result: string;
  /** true = 没发到 gym，被 harness 拦下 */
  rejected?: boolean;
  /** 哪个业务 agent、第几次分派 */
  agent?: string;
  delegation?: string;
}

interface Binding { spec: ToolSpec; mcpName: string; server: GymServer }

/** 记录和事件里的发起者字段；单 agent 时为空 */
const by = (a?: CallActor) => (a ? { agent: a.agent, delegation: a.id } : {});

/** 工具名原样给模型（官方也不改名）；只有不符合 OpenAI 的 ^[a-zA-Z0-9_-]{1,64}$ 时才替换非法字符。 */
export function safeToolName(name: string): string {
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(name)) return name;
  return (name.replace(/[^a-zA-Z0-9_-]/g, "_") || "tool").slice(0, 64);
}

export class Episode {
  servers: GymServer[] = [];
  readonly tools = new Map<string, Binding>();
  readonly calls: ToolCall[] = [];
  private seq = 0;
  checks: Check[] = [];
  emit: Emit | null = null;
  /** 库的最近一次快照（对话用来比对每轮改动；评测不用） */
  snapshot: Snapshot | null = null;
  started = Date.now();

  constructor(readonly task: Task, private readonly bank: TaskBank, readonly id: string, private readonly http: Fetch = fetch) {}

  get elapsedMs(): number { return Date.now() - this.started; }

  notify(event: Record<string, unknown>): void {
    try {
      this.emit?.({ run_id: this.id, ms: this.elapsedMs, ...event });
    } catch { /* 前端断开不影响运行 */ }
  }

  // ---------------------------------------------------------------- 环境
  /** 新建：按题目的种子 SQL 给每个服务建一个新库，再发现工具。 */
  async setup(): Promise<void> {
    this.servers = this.bank.buildServers(this.task, this.http);
    for (const s of this.servers) {
      this.notify({ type: "status", stage: "seed", server: s.name });
      await s.seed();
    }
    await this.connect();
  }

  /**
   * 接回：服务重启后，用 envs 表里登记的 database_id 接回已有的库，不重新建。
   * 先用 SQL 确认库还在：gym 的 MCP 接口遇到不存在的库会悄悄建一个空库，直接调工具就会在空库上操作且没有任何报错；
   * sql-runner 则会明确返回 400。
   */
  async attach(databases: Record<string, string>): Promise<void> {
    this.servers = this.bank.buildServers(this.task, this.http);
    for (const s of this.servers) {
      const id = databases[s.name];
      if (!id) throw new Error(`no database recorded for ${s.name}`);
      s.databaseId = id;
      await s.sql("SELECT 1");
    }
    await this.connect();
  }

  /** 每个服务的库 id，存进 envs 表 */
  databases(): Record<string, string> {
    return Object.fromEntries(this.servers.map((s) => [s.name, s.databaseId]));
  }

  private async connect(): Promise<void> {
    for (const s of this.servers) await s.initialize();
    const wanted = new Set(this.task.selected_tools), blocked = new Set(this.task.restricted_tools);
    const offered = new Set<string>();
    for (const s of this.servers) {
      for (const t of await s.listTools()) {
        offered.add(t.name);
        if ((wanted.size && !wanted.has(t.name)) || blocked.has(t.name)) continue;
        // 全公司档几个系统一起给，36 个工具重名，加系统前缀：hr__list_users / itsm__list_users
        const name = safeToolName(this.task.namespaced ? `${systemOf(s.name)}__${t.name}` : t.name);
        if (this.tools.has(name)) continue;   // 混合领域里重名时保留第一个
        this.tools.set(name, { mcpName: t.name, server: s, spec: {
          name, description: t.description ?? "", server: s.name,
          parameters: t.inputSchema ?? { type: "object", properties: {}, required: [] } } });
      }
    }
    const missing = [...wanted].filter((t) => !offered.has(t));
    if (missing.length) console.warn(`[episode] ${this.task.task_id}: tools not offered by server: ${missing.join(", ")}`);
    this.notify({ type: "status", stage: "ready", tools: this.toolNames() });
  }

  async teardown(): Promise<void> {
    for (const s of this.servers) await s.drop();
  }

  toolNames(): string[] { return [...this.tools.keys()].sort(); }
  toolSpecs(): ToolSpec[] { return [...this.tools.values()].map((b) => b.spec); }

  // ---------------------------------------------------------------- 工具
  /**
   * 业务错误和传输错误都不抛，交给模型看到（ok=false）。
   * text 是给人看的纯文本；model 是给模型看的官方格式：
   *   正常/业务错误  json.dumps(MCP result)，即 {"content": [...], "isError": ...}
   *   JSON-RPC 错误  "null"（官方取 data["result"]，此时为 None）
   *   传输失败       "{}"（官方取 tool_result.get("result", {})）
   */
  async callTool(name: string, args: Record<string, unknown>, turn = 0, actor?: CallActor): Promise<ToolResult> {
    const seq = ++this.seq;     // 并行调用时也唯一：在 await 之前同步分配
    const binding = this.tools.get(name);
    const who = by(actor);
    this.notify({ type: "tool_start", seq, tool: name, args, turn, ...who });
    const t0 = Date.now();
    let result: ToolResult;
    if (!binding) result = { ok: false, text: `unknown tool: ${name}`, model: "{}" };
    else {
      try {
        result = await binding.server.callTool(binding.mcpName, args);
      } catch (e) {
        result = { ok: false, text: errText(e), model: e instanceof RpcError ? "null" : "{}" };
      }
    }
    const ms = Date.now() - t0;
    this.calls.push({ seq, turn, tool: name, args, ok: result.ok, ms, result: result.text.slice(0, MAX_RESULT_CHARS), ...who });
    this.calls.sort((a, b) => a.seq - b.seq);     // 并行时按完成顺序到达，记录里按发起顺序
    this.notify({ type: "tool_end", seq, tool: name, ok: result.ok, ms, turn, preview: result.text.slice(0, 300), ...who });
    return result;
  }

  /** 被 harness 拦下、没发到 gym 的调用（工具不存在、参数校验失败）：照样记一条失败的调用 */
  reject(name: string, args: Record<string, unknown>, turn: number, reason: string, actor?: CallActor): void {
    this.record(name, args, turn, false, reason, { rejected: true }, actor);
  }

  /** 没经过 gym 的调用也照样记一条、发一对 tool_start / tool_end */
  private record(name: string, args: Record<string, unknown>, turn: number, ok: boolean, text: string,
    kind: { meta?: true; rejected?: true }, actor?: CallActor): void {
    const seq = ++this.seq;
    const who = by(actor);
    this.notify({ type: "tool_start", seq, tool: name, args, turn, ...who });
    this.calls.push({ seq, turn, tool: name, args, ok, ms: 0, result: text.slice(0, MAX_RESULT_CHARS), ...kind, ...who });
    this.calls.sort((a, b) => a.seq - b.seq);
    this.notify({ type: "tool_end", seq, tool: name, ok, ms: 0, turn, preview: text.slice(0, 300), ...who });
  }

  // ---------------------------------------------------------------- 判分
  async verify(): Promise<Check[]> {
    this.notify({ type: "status", stage: "verify" });
    this.checks = await runVerifiers(this.task, this.servers);
    this.notify({ type: "verify", checks: this.checks, passed: this.passed });
    return this.checks;
  }

  get passed(): boolean {
    return this.checks.length > 0 && this.checks.every((c) => c.passed);
  }
}
