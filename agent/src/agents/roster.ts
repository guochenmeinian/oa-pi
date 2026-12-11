/**
 * 业务 agent 名录：一个 gym 服务（业务系统）一个 agent。
 * 四个系统：HR、ITSM、CSM、Calendar。
 *
 * 一个环境里有哪些业务 agent，由它实际提供的工具决定：工具的 server 字段对上名录，就归那个 agent。
 * 每个 agent 的系统说明在 prompts/agents/<key>.md（description 给调度看，正文给 agent 自己看）。
 */
import { agentDoc } from "../prompts.js";
import type { ToolSpec } from "../sandbox/episode.js";
import { hq, HQ, HQ_DOMAINS, taskEmployee } from "../sandbox/hq.js";
import type { Task, TaskBank } from "../sandbox/tasks.js";
import type { TeamContext } from "./protocol.js";

export interface WorkerProfile {
  key: string;        // 工具名前缀、prompts/agents/<key>.md、delegate 的 agent 参数
  name: string;       // 给模型看的系统名
  label: string;      // 给界面看的中文名
  server: string;     // gym 服务名
}

export const WORKERS: WorkerProfile[] = [
  { key: "hr", name: "HR", label: "人事", server: "sn-hr-internal" },
  { key: "itsm", name: "ITSM", label: "IT 服务", server: "gym-itsm-mcp" },
  { key: "csm", name: "CSM", label: "客户服务", server: "sn-csm-server" },
  { key: "calendar", name: "Calendar", label: "日历", server: "gym-calendar" },
];

export interface Member extends WorkerProfile {
  description: string;
  scope: string;
  tools: ToolSpec[];
}

/** 按工具的来源服务分组成团队；名录里没有的服务（不应该出现）归到以服务名为 key 的通用 agent */
export function teamOf(tools: ToolSpec[]): Member[] {
  const out = new Map<string, Member>();
  for (const t of tools) {
    if (!t.server) continue;
    const p = WORKERS.find((w) => w.server === t.server) ?? { key: t.server, name: t.server, label: t.server, server: t.server };
    let m = out.get(p.key);
    if (!m) {
      const doc = agentDoc(p.key);
      m = { ...p, description: doc?.description ?? `Tools of the ${t.server} service.`, scope: doc?.scope ?? "", tools: [] };
      out.set(p.key, m);
    }
    m.tools.push(t);
  }
  // 按名录顺序，调度的 prompt 里也是这个顺序
  return [...out.values()].sort((a, b) => order(a.key) - order(b.key));
}

const order = (key: string) => { const i = WORKERS.findIndex((w) => w.key === key); return i < 0 ? WORKERS.length : i; };

/**
 * 一个环境（题目 / 对话环境）的公司上下文。每个业务 agent 只拿自己系统的 policy：
 *   全公司对话环境、自己写的跨系统题：各系统都用该领域默认环境的 system prompt。
 *   题池里的原题：题目所属系统用题目自己的 system prompt，其余系统用默认的。
 *   其他（测试里的单系统题）：只有一份 system prompt，所有业务 agent 共用。
 */
/** opts.entry = false：不给入口（评测里量路由的损失用） */
export function teamContext(bank: TaskBank, task: Task, opts: { entry?: boolean } = {}): TeamContext {
  const employee = employeeText(bank, task);
  const own = (HQ_DOMAINS as readonly string[]).includes(task.domain);
  if (task.task_id === `env:${HQ}` || task.domain === HQ || own) {
    const envs = bank.environments();
    const policies: Record<string, string> = Object.fromEntries(HQ_DOMAINS.map((d) => [d, envs.get(d)?.system_prompt || "No system-specific policy."]));
    // hqTask 在题目 system prompt 末尾加了工具前缀的说明：业务 agent 只有自己系统的工具，用不着
    if (own) policies[task.domain] = task.system_prompt.replace(`\n\n${hq(bank).tools_hint}`, "");
    return { employee, policies, ...(own && opts.entry !== false ? { entry: task.domain } : {}) };
  }
  return { employee, policies: Object.fromEntries(WORKERS.map((w) => [w.key, task.system_prompt])) };
}

function employeeText(bank: TaskBank, task: Task): string {
  const e = taskEmployee(bank, task) ?? hq(bank).employees.find((x) => x.email === bank.taskUser(task)?.email?.toLowerCase());
  if (e) {
    const roles = HQ_DOMAINS.filter((s) => e.ids[s])
      .map((s) => `- ${s}: user_id ${e.ids[s]}, role ${e.roles[s]}${e.inactive.includes(s) ? " (inactive account)" : ""}`);
    return [`${e.name} <${e.email}>`, ...roles].join("\n");
  }
  const u = bank.taskUser(task);
  return u ? [u.name, u.email ? `<${u.email}>` : ""].filter(Boolean).join(" ") : "Unknown employee (act within what the system allows).";
}
