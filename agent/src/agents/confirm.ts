/**
 * 写操作确认：agent 要执行写工具时先停下来，等用户在界面上点“批准 / 拒绝”。
 *
 *   loop.ts   pi 的 beforeToolCall 钩子里调 confirm(...)，await 它；拒绝 → 工具不执行，原因作为错误结果交给模型
 *   这里      把“等用户”变成一个 Promise：发一个 confirm 事件给前端（SSE），用户点按钮 → POST /chats/:id/confirm → resolve
 *
 * 一轮对话在等确认时一直占着会话锁，SSE 连接也开着；超时（默认 5 分钟）算拒绝。
 * “本轮全部批准”：这一轮后面的写操作不再问。一轮结束时把没答复的都按拒绝收掉。
 * 只在一个进程里有效：确认请求必须打到正在跑这一轮的那个 agent 进程（单实例部署没问题）。
 */
import type { Actor, Confirm, ConfirmDecision } from "../harness/loop.js";

export const CONFIRM_TIMEOUT_MS = 5 * 60_000;

export interface ConfirmRecord {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  agent?: string;
  delegation?: string;
  approved: boolean;
  /** user = 用户点的；all = 之前点了“本轮全部批准”；timeout = 没人答复 */
  by: "user" | "all" | "timeout" | "ended";
  note?: string;
}

interface Waiting {
  resolve: (d: ConfirmDecision) => void;
  record: Omit<ConfirmRecord, "approved" | "by">;
  timer: ReturnType<typeof setTimeout>;
}

type Emit = (e: Record<string, unknown>) => void;

/** 一轮对话的确认：开一轮建一个，轮结束 close() */
export class ConfirmRound {
  private seq = 0;
  private all = false;
  private readonly waiting = new Map<string, Waiting>();
  readonly records: ConfirmRecord[] = [];

  constructor(private readonly emit: Emit, private readonly timeoutMs = CONFIRM_TIMEOUT_MS) {}

  /** 交给 TurnRequest.confirm 的函数 */
  readonly confirm: Confirm = ({ tool, args, actor }) => {
    const id = `c${++this.seq}`;
    const record = { id, tool, args, ...who(actor) };
    if (this.all) return Promise.resolve(this.settle({ ...record, approved: true, by: "all" }));
    return new Promise<ConfirmDecision>((resolve) => {
      const timer = setTimeout(() => this.finish(id, false, "timeout"), this.timeoutMs);
      this.waiting.set(id, { resolve, record, timer });
      this.emit({ type: "confirm", ...record });
    });
  };

  /** 用户的答复。返回 false = 这个确认已经不在等了（超时或轮已结束） */
  answer(id: string, approved: boolean, opts: { all?: boolean; note?: string } = {}): boolean {
    if (!this.waiting.has(id)) return false;
    if (approved && opts.all) this.all = true;
    this.finish(id, approved, "user", opts.note);
    if (this.all) for (const k of [...this.waiting.keys()]) this.finish(k, true, "all");   // 并行等着的也一起放行
    return true;
  }

  pending(): string[] { return [...this.waiting.keys()]; }

  /** 轮结束：还在等的一律按拒绝收掉（正常情况下轮结束时不会有） */
  close(): void {
    for (const k of [...this.waiting.keys()]) this.finish(k, false, "ended");
  }

  private finish(id: string, approved: boolean, by: ConfirmRecord["by"], note?: string): void {
    const w = this.waiting.get(id);
    if (!w) return;
    clearTimeout(w.timer);
    this.waiting.delete(id);
    w.resolve(this.settle({ ...w.record, approved, by, ...(note ? { note } : {}) }));
  }

  private settle(r: ConfirmRecord): ConfirmDecision {
    this.records.push(r);
    this.emit({ type: "confirm_end", id: r.id, approved: r.approved, by: r.by });
    if (r.approved) return { approved: true };
    const why = r.by === "timeout" ? "The employee did not respond to the approval request in time."
      : r.by === "ended" ? "The request ended before the employee approved this action."
      : `The employee declined this action${r.note ? `: ${r.note.replace(/[.。]$/, "")}` : ""}.`;
    return { approved: false, reason: `${why} Do not retry it.` };
  }
}

const who = (a?: Actor) => (a ? { agent: a.agent, delegation: a.id } : {});
