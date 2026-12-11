/**
 * 检查 agent：业务 agent 改过库并报 done 时，另起一个只读的 agent 去查库，判断改得对不对、全不全。
 *
 *   看到的   子任务、和员工的对话、业务 agent 做过的写操作（工具名、参数、结果）、本系统的 policy 和 skill
 *            看不到业务 agent 的思考和 summary，免得被它的说法带着走
 *   能做的   本系统的只读工具（按需加载）+ verdict；不能改库
 *   交回的   verdict({ok, problems})：problems 是查库确认过的具体问题（记录、字段、现在是什么、应该是什么）
 *
 * 有问题就把 problems 退回给业务 agent 去改，改完再报 done 会再查一次；最多退回 MAX_REVIEWS 次，
 * 之后照收，但没解决的问题写进交给调度的 summary。只读的分派不检查（没改库，判分也只看库）。
 */
import type { Actor, CallTool, TranscriptItem, TurnRequest, TurnRunner } from "../harness/loop.js";
import { isReadOnlyTool } from "../harness/tools.js";
import type { Usage } from "../models.js";
import { render } from "../prompts.js";
import type { ToolSpec } from "../sandbox/episode.js";
import type { Brief, TeamContext } from "./protocol.js";
import type { Member } from "./roster.js";
import { skillList, skillsOf } from "./skills.js";
import { catalog, commonLookups, commonText, LOAD_TOOLS, loadTools, loadToolsSpec, Toolbox } from "./toolbox.js";

export const VERDICT = "verdict";
/** 一次分派最多退回几次 */
export const MAX_REVIEWS = 2;
/** 检查 agent 最多几步 */
export const REVIEWER_MAX_STEPS = 10;

export const VERDICT_SPEC: ToolSpec = {
  name: VERDICT, internal: true, terminate: true,
  description: "Give your verdict on the agent's work. Call once, as your last action.",
  parameters: {
    type: "object",
    properties: {
      ok: { type: "boolean", description: "true when the records match what was asked." },
      problems: { type: "array", items: { type: "string" },
        description: "Each confirmed problem: the record, the field, what it is now and what it should be." },
    },
    required: ["ok"],
  },
};

/** 业务 agent 做过的一次写操作 */
export interface Change { tool: string; args: Record<string, unknown>; ok: boolean; result: string }

/** 一次检查的记录（存在分派记录里，前端显示） */
export interface Review {
  ok: boolean;
  problems: string[];
  steps: number;
  ms: number;
  usage: Usage[];
  transcript: TranscriptItem[];
  /** 检查 agent 没给 verdict（步数用完、出错）：当作通过，不拦业务 agent */
  unreported?: boolean;
  error?: string;
}

export function reviewerPrompt(m: Member, ctx: TeamContext | undefined): string {
  return render("reviewer", {
    system: m.name, scope: m.scope || m.description,
    catalog: catalog(m.tools.filter((t) => isReadOnlyTool(t.name))),
    common: commonText(m.key, m.tools.filter((t) => isReadOnlyTool(t.name))),
    skills: skillList(skillsOf(m.key)),
    employee: ctx?.employee ?? "Unknown employee.",
    policy: ctx?.policies[m.key] || "No system-specific policy.",
  });
}

/** 发给检查 agent 的那句话：子任务 + 对话 + 写操作清单 */
export function reviewText(brief: Brief, conversation: string, changes: Change[]): string {
  const ctx = Object.keys(brief.context).length ? `\n\nValues given with it:\n${JSON.stringify(brief.context, null, 1)}` : "";
  const list = changes.map((c, i) => `${i + 1}. ${c.tool} ${JSON.stringify(c.args)}\n   ${c.ok ? "→" : "→ failed:"} ${c.result.slice(0, 600)}`).join("\n");
  return `The sub-task the agent was given:\n"""\n${brief.task}\n"""${ctx}\n\n`
    + `The conversation with the employee (the last message is the current request):\n"""\n${conversation.trim()}\n"""\n\n`
    + `Changes the agent made, in order:\n${list}\n\nCheck the records now, then give your verdict.`;
}

/** 退回给业务 agent 的话 */
export function sendBack(problems: string[]): string {
  return "Not accepted yet: an independent check of the records found these problems:\n"
    + problems.map((p) => `- ${p}`).join("\n")
    + "\nThe checker can be wrong. For each one, read the quoted words again. If it is right, fix it and look the record up again. "
    + "If the record is already what the request and the policy ask for, leave it as it is and explain why in your summary. "
    + "Then report again. If something cannot be fixed, report blocked or failed and name it.";
}

/** 跑一次检查 */
export async function review(single: TurnRunner, opts: {
  member: Member; brief: Brief; conversation: string; changes: Change[]; actor: Actor;
  req: Pick<TurnRequest, "model" | "team" | "today" | "callTool" | "onEvent" | "onRejected">; deadline: number;
}): Promise<Review> {
  const { member: m, req } = opts;
  const t0 = Date.now();
  const lookups = m.tools.filter((t) => isReadOnlyTool(t.name));
  const skills = skillsOf(m.key);
  const box = new Toolbox(lookups, [VERDICT, LOAD_TOOLS, ...commonLookups(m.key, lookups)]);
  let verdict: { ok: boolean; problems: string[] } | null = null;
  const callTool: CallTool = async (name, args, turn, a) => {
    if (name === LOAD_TOOLS) return loadTools(box, skills, args);
    if (name === VERDICT) {
      const problems = Array.isArray(args.problems) ? args.problems.map(String).filter((p) => p.trim()) : [];
      verdict = { ok: args.ok === true || (args.ok !== false && !problems.length), problems };
      return { ok: true, text: "Verdict recorded." };
    }
    if (!isReadOnlyTool(name)) return { ok: false, text: "You can only look things up." };
    const blocked = box.guard(name, args);
    if (blocked) { req.onRejected?.(name, args, turn, blocked, a); return { ok: false, text: blocked }; }
    return req.callTool(name, args, turn, a);
  };
  const r = await single({
    mode: "task", actor: opts.actor, today: req.today, model: req.model,
    systemPrompt: reviewerPrompt(m, req.team), prompt: reviewText(opts.brief, opts.conversation, opts.changes),
    tools: [...lookups, VERDICT_SPEC, loadToolsSpec(skills.length > 0)], activeTools: () => box.active, callTool, history: [],
    onRejected: req.onRejected,
    onEvent: req.onEvent,
    maxSteps: REVIEWER_MAX_STEPS, timeoutMs: Math.max(1000, opts.deadline - Date.now()),
  });
  const v = verdict as { ok: boolean; problems: string[] } | null;
  return {
    ok: v ? v.ok || !v.problems.length : true, problems: v && !v.ok ? v.problems : [],
    steps: r.steps, ms: Date.now() - t0, usage: r.usage, transcript: r.transcript,
    ...(v ? {} : { unreported: true }), ...(r.error ? { error: r.error } : {}),
  };
}
