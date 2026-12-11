/**
 * 调度和业务 agent 之间怎么传话。两边都是 pi Agent，彼此看不到对方的上下文，只通过两个工具交换结构化数据：
 *
 *   调度 → 业务 agent   delegate({agent, task, context})
 *       task     一条完整的指令（业务 agent 看得到它、context 和对话记录，看不到调度的分派过程和别的业务 agent 的结果）
 *       context  上游结果里的具体值，例如 {"account_id": "ACC0001042"}
 *
 *   业务 agent → 调度   report({status, summary, facts, question?})，调完这一轮就结束（terminate）
 *       status   done | blocked | needs_input | failed
 *       facts    下一步可能要用的 id、数值，例如 {"interaction_id": "IMS0001234"}
 *
 * 调度拿到的 delegate 结果就是这份 report（加上 agent 名），而不是业务 agent 调工具的原始输出：
 * 工具的原始输出（一次可能几万字符）只留在业务 agent 自己的上下文里，调度的上下文只增加几百字符。
 */
import type { ToolSpec } from "../sandbox/episode.js";
import type { TranscriptItem } from "../harness/loop.js";
import type { Usage } from "../models.js";
import type { Review } from "./review.js";

export const DELEGATE = "delegate";
export const REPORT = "report";

export const STATUSES = ["done", "blocked", "needs_input", "failed"] as const;
export type Status = (typeof STATUSES)[number];

/** 调度交给业务 agent 的 */
export interface Brief { agent: string; task: string; context: Record<string, unknown> }

/** 业务 agent 交回的 */
export interface Handoff { status: Status; summary: string; facts: Record<string, unknown>; question?: string }

/** 一次分派的完整记录（存进会话、发给前端、写进评测记录） */
export interface Delegation extends Brief, Handoff {
  id: string;                 // d1, d2 …（一轮里按发起顺序）
  step: number;               // 调度的第几步发起的：同一步的几次分派是并行的
  steps: number;              // 业务 agent 自己用了几次模型调用
  tool_calls: number;
  ms: number;
  usage: Usage[];
  /** 业务 agent 这次看到和说的全部内容（完整记录里看） */
  transcript: TranscriptItem[];
  /** 业务 agent 实际收到的系统提示词 */
  system_prompt?: string;
  /** 检查 agent 的每次检查（改过库又报 done 时才有） */
  reviews?: Review[];
  /** 业务 agent 没调 report 就结束了（被兜底成 done / failed） */
  unreported?: boolean;
  error?: string;
}

/** 公司上下文：登录的员工（调度和业务 agent 都要知道“我”是谁），以及每个系统的规则 */
export interface TeamContext {
  employee: string;
  /** 业务 agent → 它所在系统的 policy（题目 / 环境的 system prompt 里对应的那一段） */
  policies: Record<string, string>;
  /**
   * 入口：员工从哪个系统的工作台打开的助手（业务 agent 的 key）。
   * 官方题每道只针对一个系统，原本默认员工已经在那个系统的应用里；合成一家公司后这个信息丢了，入口把它还回去。
   * 只是默认值：员工明确提到别的系统时照样跨系统。没有就是全公司范围（自由对话、跨系统题）。
   */
  entry?: string;
}

export function delegateSpec(agents: Array<{ key: string; description: string }>): ToolSpec {
  return {
    name: DELEGATE, internal: true, parallel: true,
    description: "Give one sub-task to a specialist agent and get its report back. "
      + "Several delegate calls in the same step run in parallel; calls to the same agent run one after another.",
    parameters: {
      type: "object",
      properties: {
        agent: { type: "string", enum: agents.map((a) => a.key), description: "Which specialist: the system the sub-task belongs to." },
        task: { type: "string", description: "A complete, self-contained instruction with every concrete value the agent needs." },
        context: { type: "object", description: "Values from earlier reports the agent needs, e.g. {\"account_id\": \"ACC0001042\"}.",
          additionalProperties: true },
      },
      required: ["agent", "task"],
    },
  };
}

export const REPORT_SPEC: ToolSpec = {
  name: REPORT, internal: true, terminate: true,
  description: "Hand your result back to the coordinator. Call once, as your last action.",
  parameters: {
    type: "object",
    properties: {
      status: { type: "string", enum: [...STATUSES],
        description: "done means finished. blocked means not allowed, declined by the employee, or impossible. "
          + "needs_input means only the employee can decide. failed means an error you could not fix." },
      summary: { type: "string", description: "What you did and found, in one to three sentences." },
      facts: { type: "object", description: "Ids and values the coordinator may need next, e.g. {\"case_number\": \"CS0001234\"}.",
        additionalProperties: true },
      question: { type: "string", description: "Only with needs_input: the question for the employee." },
    },
    required: ["status", "summary"],
  },
};

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** 模型给的 delegate 参数 → Brief；agent 不在团队里返回错误文本（作为工具错误交还调度） */
export function parseBrief(args: Record<string, unknown>, agents: string[]): Brief | string {
  const agent = String(args.agent ?? "");
  if (!agents.includes(agent)) return `unknown agent "${agent}"; one of ${agents.join(", ")}`;
  const task = String(args.task ?? "").trim();
  if (!task) return "task is empty";
  return { agent, task, context: obj(args.context) };
}

/** 模型有时把整份报告当成一个 JSON 字符串塞进 summary、status 留空：拆出来 */
export function unwrap(args: Record<string, unknown>): Record<string, unknown> {
  if (isStatus(args.status) || typeof args.summary !== "string" || !args.summary.trim().startsWith("{")) return args;
  try {
    const inner = JSON.parse(args.summary) as Record<string, unknown>;
    return inner && typeof inner === "object" && isStatus(inner.status) ? { ...args, ...inner } : args;
  } catch {
    return args;
  }
}

export const isStatus = (v: unknown): v is Status => (STATUSES as readonly unknown[]).includes(v);

/** status 不合法时按 failed 算（不能默认 done：没说清楚做没做完，就当没做完） */
export function parseHandoff(raw: Record<string, unknown>): Handoff {
  const args = unwrap(raw);
  const status = isStatus(args.status) ? args.status : "failed";
  const question = typeof args.question === "string" && args.question.trim() ? args.question.trim() : undefined;
  return { status, summary: String(args.summary ?? "").trim(), facts: obj(args.facts), ...(question ? { question } : {}) };
}

/**
 * 发给业务 agent 的那句话：指令 + 上游的值 + 和员工的对话（参考）。
 * 对话只作参考：调度转述时会改掉标点、大小写，漏掉附带条件，而判分按原文逐字比较；多轮对话里最新一句可能只是“好的，就这么办”。
 */
export function briefText(b: Brief, conversation = ""): string {
  const parts = [`# Sub-task\n\n${b.task}`];
  if (Object.keys(b.context).length) {
    parts.push(`# Context from earlier steps\n\n\`\`\`json\n${JSON.stringify(b.context, null, 2)}\n\`\`\``);
  }
  const said = conversation.trim();
  if (said && said !== b.task.trim()) {
    parts.push("# Conversation with the employee\n\n"
      + "The conversation with the employee is here for reference. The last message is the current request. "
      + "Your sub-task above summarises it. Take names, quoted text, values, conditions and any parts of the request for your system that the summary left out from here, exactly as written.\n\n"
      + `"""\n${said}\n"""`);
  }
  // 只有指令时不加标题，原样给
  return parts.length === 1 ? b.task : parts.join("\n\n\n");
}
