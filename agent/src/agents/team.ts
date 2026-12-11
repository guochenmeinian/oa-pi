/**
 * 调度 agent + 若干业务 agent，全部是 pi Agent，用 loop.ts 的 piRunner 跑，区别只在每个 agent 拿到的 system prompt 和工具：
 *
 *   调度       prompts/orchestrator.md；工具只有一个 delegate（见 protocol.ts）；上下文 = 整个对话（多轮）
 *   业务 agent prompts/worker.md + prompts/agents/<key>.md + 自己系统的 policy；
 *              工具 = 自己系统的工具 + report；每次分派都是全新的上下文（不带对话、不带别的 agent 的结果）
 *
 * “agent 作为工具”：delegate 的执行函数就是“跑一个业务 agent 直到它 report”。所以：
 *   - 并行：调度在同一步里发几个 delegate，pi 并发执行它们（delegate 声明了 parallel）；
 *           同一个业务 agent 的几次分派排队执行（同一个库，避免并发写）
 *   - 依赖：要用上一步结果的分派，调度只能等 report 回来、在下一步把值写进 context 再发 —— 这是由消息顺序保证的
 *   - 确认：业务 agent 的写工具执行前经过 confirm（pi 的 beforeToolCall），调度本身不碰系统、不需要确认
 *   - 追踪：delegate 的工具 span 下面挂着业务 agent 的 agent span，Langfuse 里是一棵树
 *
 * 检查：业务 agent 改过库又报 done 时，review.ts 的检查 agent 只读查库，有问题退回去改（见 review.ts）。
 *
 * 会话里只存调度的上下文（history）。业务 agent 的上下文随分派结束丢掉，只留下 Delegation 记录（含它的 transcript）。
 */
import type { Actor, CallTool, StepEvent, TurnRequest, TurnResult, TurnRunner } from "../harness/loop.js";
import { isReadOnlyTool } from "../harness/tools.js";
import type { Usage } from "../models.js";
import { render } from "../prompts.js";
import {
  briefText, delegateSpec, DELEGATE, isStatus, parseBrief, parseHandoff, REPORT, REPORT_SPEC, STATUSES, unwrap,
  type Brief, type Delegation, type Handoff, type TeamContext,
} from "./protocol.js";
import { catalog, commonLookups, commonText, LOAD_TOOLS, loadTools, loadToolsSpec, Toolbox } from "./toolbox.js";
import { skillList, skillsOf } from "./skills.js";
import { MAX_REVIEWS, review, sendBack, type Change, type Review } from "./review.js";
import { teamOf, type Member } from "./roster.js";

/** 调度最多几步（每步一次模型调用，可以并发分派多个） */
export const ORCHESTRATOR_MAX_STEPS = 12;
/** 一个业务 agent 一次分派最多几步 */
export const WORKER_MAX_STEPS = 20;

/** 在 step / tool 事件之外，多了分派的开始和结束 */
export type TeamEvent =
  | { type: "delegate_start"; id: string; agent: string; label: string; step: number; task: string; context: Record<string, unknown> }
  | ({ type: "delegate_end"; id: string; agent: string; step: number; steps: number; ms: number } & Handoff);

const ORCHESTRATOR: Actor = { agent: "orchestrator", id: "main" };

export function orchestratorPrompt(team: Member[], ctx: TeamContext | undefined, mode: "task" | "chat"): string {
  const chat = mode === "chat";
  const entry = ctx?.entry ? team.find((m) => m.key === ctx.entry) : undefined;
  return render("orchestrator", {
    employee: ctx?.employee ?? "Unknown employee.",
    entry: entry ? render("entry", { system: entry.name, key: entry.key }).trim() : "",
    agents: team.map((m) => `- ${m.key} (${m.name}): ${m.description}`).join("\n"),
    interaction: chat
      ? "If an essential detail is missing and you cannot look it up, ask the employee one short question. Do not guess."
      : "The employee will not answer questions during this request. Never ask. Decide with what you have.",
    unsure: chat
      ? "Ask the employee which system or record they mean, in one short question."
      : "Nobody can answer questions, so delegate to the most likely system. If it is the wrong one, the specialist will say so.",
    needs_input: chat
      ? "Ask the employee, and continue after they answer."
      : "Nobody can answer. Take the most reasonable option, or leave it undone and say why.",
  }).replace(/\n{4,}/g, "\n\n\n");   // 没有入口时那一节整个去掉
}

export function workerPrompt(m: Member, ctx: TeamContext | undefined): string {
  return render("worker", {
    title: m.name, system: m.name, scope: m.scope || m.description, catalog: catalog(m.tools), common: commonText(m.key, m.tools),
    skills: skillList(skillsOf(m.key)),
    employee: ctx?.employee ?? "Unknown employee.",
    policy: ctx?.policies[m.key] || "No system-specific policy.",
  });
}

/** 业务 agent 没调 report 就停了（步数用完、超时、直接用文字回答）：用它的回答兜底 */
const NO_REPORT = "You stopped without calling `report`, so the coordinator has nothing yet. "
  + "Re-read the sub-task and the employee's request. If any part is not done yet, do it now. Then call `report`.";

function fallback(r: TurnResult): Handoff {
  if (r.error) return { status: "failed", summary: r.error, facts: {} };
  return { status: "done", summary: r.answer || "(the agent finished without a report)", facts: {} };
}

type Msg = { role?: string; content?: unknown };
const textBlocks = (c: unknown): string => (typeof c === "string" ? c
  : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join("") : "");
const hasToolCall = (c: unknown) => Array.isArray(c) && c.some((b) => b?.type === "toolCall");

/**
 * 对话记录（给业务 agent 参考）：员工的每句话和助手的最终回复，最近 12 条，每条最多 1500 字符。
 * 只有这一句（评测题、对话第一句）时就是这一句。
 */
export function conversationText(history: unknown[], latest: string): string {
  const lines: string[] = [];
  for (const m of history as Msg[]) {
    const text = textBlocks(m.content).trim();
    if (!text) continue;
    if (m.role === "user") lines.push(`Employee: ${text.slice(0, 1500)}`);
    else if (m.role === "assistant" && !hasToolCall(m.content)) lines.push(`Assistant: ${text.slice(0, 1500)}`);
  }
  if (!lines.length) return latest.trim();
  return [...lines.slice(-11), `Employee: ${latest.trim()}`].join("\n\n");
}

/** 查询类工具的结果是不是“什么都没查到”：空数组、空对象、count 为 0、exists 为 false、not found */
export function looksEmpty(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/not found|does not exist|no (?:matching )?records? found/i.test(t)) return true;
  try {
    const v = JSON.parse(t);
    if (Array.isArray(v)) return v.length === 0;
    if (!v || typeof v !== "object") return false;
    const o = v as Record<string, unknown>;
    if (Object.keys(o).length === 0 || o.exists === false) return true;
    const counts = ["count", "total_count", "returned_count"].filter((k) => k in o);
    return counts.length > 0 && counts.every((k) => o[k] === 0);
  } catch {
    return false;
  }
}

const EMPTY_HINT = "[note] Nothing matched. Do not conclude yet that it does not exist. Try another lookup first. "
  + "You can search with a shorter or partial name, such as 'HR Service Desk' for 'HR Service Desk Group'. "
  + "You can also search by email or number, or use a list tool with a broader filter. "
  + "A name in the request may also be a group, a category or a service rather than a person. "
  + "If the record clearly belongs to another system, say so in your report.";

/** 同一个业务 agent 的分派排队：key → 上一个的完成 */
class Lanes {
  private tail = new Map<string, Promise<unknown>>();
  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const prev = this.tail.get(key) ?? Promise.resolve();
    const next = prev.then(work, work);
    this.tail.set(key, next.catch(() => undefined));
    return next;
  }
}

/** single：跑一个 pi Agent 的 runner（piRunner）。返回的 runner 跑一整轮：调度 + 它分派的业务 agent。 */
export function teamRunner(single: TurnRunner): TurnRunner {
  return async (req: TurnRequest): Promise<TurnResult> => {
    const team = teamOf(req.tools);
    const mode = req.mode ?? "task";
    const deadline = Date.now() + req.timeoutMs;
    const emit = (e: TeamEvent) => req.onEvent?.(e as unknown as StepEvent);
    const delegations: Delegation[] = [];
    const workerUsage: Usage[] = [];
    const lanes = new Lanes();
    let n = 0;
    // 业务 agent 看得到的对话：员工说的每句话 + 助手给员工的回复（不含分派和工具调用）
    const conversation = conversationText(req.history ?? [], req.prompt);

    const runWorker = async (m: Member, brief: Brief, step: number): Promise<Delegation> => {
      const id = `d${++n}`;   // 在排队之前编号：编号 = 调度发起的顺序
      return lanes.run(m.key, async () => {
        const t0 = Date.now();
        emit({ type: "delegate_start", id, agent: m.key, label: m.label, step, task: brief.task, context: brief.context });
        let handoff: Handoff | null = null;
        let calls = 0;
        let pushedBack = false;
        let hints = 0;
        const changes: Change[] = [];    // 这次分派做过的写操作，交给检查 agent
        const reviews: Review[] = [];
        const actor: Actor = { agent: m.key, id };
        const skills = skillsOf(m.key);
        const box = new Toolbox(m.tools, [REPORT, LOAD_TOOLS, ...commonLookups(m.key, m.tools)]);
        const callTool: CallTool = async (name, args, turn, a) => {
          if (name === LOAD_TOOLS) return loadTools(box, skills, args);
          if (name === REPORT) {
            if (!pushedBack && !isStatus(unwrap(args).status)) {
              pushedBack = true;
              return { ok: false, text: `Not accepted: status must be one of ${STATUSES.join(", ")}, given as its own field. Report again.` };
            }
            let h = parseHandoff(args);
            // 改过库又报 done：另起一个只读的检查 agent 查库。有问题退回去改（最多 MAX_REVIEWS 次检查），
            // 最后一次还有问题就照收，但把问题写进交给调度的 summary
            if (h.status === "done" && changes.some((c) => c.ok) && reviews.length < MAX_REVIEWS) {
              const rv = await review(single, {
                member: m, brief, conversation, changes, actor: { agent: m.key, id: `${id}.check` },
                req, deadline,
              });
              reviews.push(rv);
              workerUsage.push(...rv.usage);
              if (!rv.ok && reviews.length < MAX_REVIEWS) return { ok: false, text: sendBack(rv.problems) };
              if (!rv.ok) h = { ...h, summary: `${h.summary} A check of the records still found: ${rv.problems.join(" ")}` };
            }
            handoff = h;
            return { ok: true, text: "Reported to the coordinator." };
          }
          const blocked = box.guard(name, args);
          if (blocked) { req.onRejected?.(name, args, turn, blocked, a); return { ok: false, text: blocked }; }
          calls += 1;
          const r = await req.callTool(name, args, turn, a);
          if (!isReadOnlyTool(name)) changes.push({ tool: name, args, ok: r.ok, result: r.text });
          return r;
        };
        // 查询为空：提示换个查法再下结论（每次分派最多提示 3 次）
        const afterTool = ({ name, text }: { name: string; text: string }) => {
          if (name === REPORT || name === LOAD_TOOLS || hints >= 3 || !isReadOnlyTool(name) || !looksEmpty(text)) return undefined;
          hints += 1;
          return EMPTY_HINT;
        };
        const turn = (prompt: string, history: unknown[]) => single({
          mode: "task", actor, confirm: req.confirm, today: req.today,
          model: req.model, systemPrompt: workerPrompt(m, req.team), prompt,
          tools: [...m.tools, REPORT_SPEC, loadToolsSpec(skills.length > 0)], activeTools: () => box.active, callTool, afterTool, history,
          onRejected: req.onRejected,
          onEvent: req.onEvent,
          maxSteps: WORKER_MAX_STEPS, timeoutMs: Math.max(1000, deadline - Date.now()),
        });
        let r = await turn(briefText(brief, conversation), []);
        // 没调 report 就用文字收尾：接着它的上下文提醒一次，把剩下的做完再交回
        if (!handoff && !r.error && deadline - Date.now() > 1000) {
          const more = await turn(NO_REPORT, r.messages);
          r = { ...more, steps: r.steps + more.steps, usage: [...r.usage, ...more.usage], transcript: [...r.transcript, ...more.transcript],
            answer: more.answer || r.answer };
        }
        workerUsage.push(...r.usage);
        const result: Handoff = handoff ?? fallback(r);
        const d: Delegation = {
          id, step, ...brief, ...result, steps: r.steps, tool_calls: calls, ms: Date.now() - t0, usage: r.usage,
          transcript: r.transcript, system_prompt: r.system_prompt, ...(reviews.length ? { reviews } : {}),
          ...(handoff ? {} : { unreported: true }), ...(r.error ? { error: r.error } : {}),
        };
        delegations.push(d);
        emit({ type: "delegate_end", id, agent: m.key, step, steps: r.steps, ms: d.ms, ...result });
        return d;
      });
    };

    // 调度的 delegate：解析参数 → 跑业务 agent → 把它的 report 作为工具结果交回调度
    const delegate: CallTool = async (name, args, step) => {
      if (name !== DELEGATE) return { ok: false, text: `unknown tool: ${name}` };
      const brief = parseBrief(args, team.map((m) => m.key));
      if (typeof brief === "string") return { ok: false, text: brief };
      const d = await runWorker(team.find((m) => m.key === brief.agent)!, brief, step);
      const report = { agent: d.agent, status: d.status, summary: d.summary, facts: d.facts, ...(d.question ? { question: d.question } : {}) };
      return { ok: d.status !== "failed", text: JSON.stringify(report) };
    };

    const r = await single({
      ...req, actor: ORCHESTRATOR, confirm: undefined,
      systemPrompt: orchestratorPrompt(team, req.team, mode),
      tools: [delegateSpec(team)], callTool: delegate,
      onRejected: req.onRejected,
      maxSteps: ORCHESTRATOR_MAX_STEPS,
    });
    delegations.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
    // usage：调度的在前（和它的步一一对应，前端按下标取），业务 agent 的接在后面，合计算费用
    return { ...r, usage: [...r.usage, ...workerUsage], delegations };
  };
}
