/**
 * 全公司：HR、ITSM、CSM、Calendar 四个系统的默认库是同一家公司。
 *
 * 四个默认种子库共享 100 名员工，而且是同一份身份（Karen Watkins 在 HR、ITSM、CSM 里都是 user_id 39、admin，
 * HR 和 ITSM 的 static_token 也一样）。所以任何一名员工都能用自己的身份登录四个系统，每个系统按他在那里的角色给权限：
 *   Karen Watkins   HR admin · ITSM admin · CSM admin
 *   Joanne Simpson  HR manager · ITSM manager · CSM manager
 *   Thomas Green    HR agent · ITSM agent · CSM agent（三个系统里都是停用账号）
 *
 * 这里提供：
 *   - roster()      员工名录：每人在各系统的角色、是否停用，以及各系统要的身份请求头
 *   - pool()        全公司题池 = 评测集：四个领域里用默认库、而且出题人是公司员工的原题（HR 90、ITSM 49、CSM 64、Calendar 1），
 *                   加上我们自己写的跨系统题（domain = hq，source = custom，见 cli/custom.ts）
 *   - hqTask()      把一道题放进全公司环境：四个系统的全部工具（308 个，工具名加系统前缀），出题人登录四个系统
 *   - envTask()     对话用的全公司环境
 */
import type { ServerConfig, Task, TaskBank, TaskUser } from "./tasks.js";

export const HQ = "hq";
export const HQ_DOMAINS = ["hr", "itsm", "csm", "calendar"] as const;

/**
 * 公司的“今天”：提示词里告诉模型的日期，也是 gym 容器的时钟起点（docker-compose.yml 的 FAKETIME，改日期两处一起改）。
 * 不固定的话 gym 按真实时钟写 updated / etag / 到期时间，模型拿它推日期就错（官方 bench 也有这个问题）。
 * 四个系统的容器是所有题共用的，只能有一个日期；题目写于 2025-11 到 2026-01，取 2025-12-01。
 */
export const COMPANY_TODAY = "2025-12-01";
export type HqSystem = (typeof HQ_DOMAINS)[number];

/** 服务名 → 系统（工具名前缀） */
export const SYSTEM_OF: Record<string, HqSystem> = {
  "sn-hr-internal": "hr", "gym-itsm-mcp": "itsm", "sn-csm-server": "csm", "gym-calendar": "calendar",
};
export const systemOf = (server: string): string => SYSTEM_OF[server] ?? server;

/** 每个系统的用户表、身份请求头怎么从这一行里取 */
const AUTH: Record<HqSystem, { table: string; header: string; value: (r: Record<string, string>) => string }> = {
  hr: { table: "user", header: "x-hr-user-token", value: (r) => r.static_token },
  itsm: { table: "users", header: "x-itsm-user-token", value: (r) => r.static_token },
  csm: { table: "user", header: "x-user-email", value: (r) => r.email },
  calendar: { table: "users", header: "x-access-token", value: (r) => r.static_token },
};

export interface Employee {
  email: string;
  name: string;
  /** 各系统里的角色；calendar 没有角色，在名录里就是 "user" */
  roles: Partial<Record<HqSystem, string>>;
  /** 在哪些系统里是停用账号 */
  inactive: HqSystem[];
  /** 各系统里的用户 id（HR 39、ITSM USER_039、CSM 39、Calendar karen_watkins） */
  ids: Partial<Record<HqSystem, string>>;
  /** 服务名 → 身份请求头 */
  contexts: Record<string, Record<string, string>>;
  /** 全公司题池里以他为出题人的题数 */
  tasks: number;
}

export interface HqInfo {
  servers: ServerConfig[];
  employees: Employee[];
  pool: Task[];
  system_prompt: string;
  tools_hint: string;
}

const truthy = (v: string | undefined) => !!v && !["0", "FALSE", "false", "NULL"].includes(v);
const cache = new WeakMap<TaskBank, HqInfo>();

/** 全公司的四个服务：各领域默认环境的服务和种子库（不带身份） */
function hqServers(bank: TaskBank): ServerConfig[] {
  const envs = bank.environments();
  return HQ_DOMAINS.flatMap((d) => (envs.get(d)?.servers ?? []).map((s) => ({
    mcp_server_name: s.server, mcp_server_url: s.url, seed_database_file: s.seed_database_file,
  })));
}

const seedKey = (c: { mcp_server_name: string; seed_database_file?: string }) => `${c.mcp_server_name}=${c.seed_database_file ?? ""}`;

export function hq(bank: TaskBank): HqInfo {
  const hit = cache.get(bank);
  if (hit) return hit;
  const servers = hqServers(bank);
  const bySystem = new Map(servers.map((c) => [SYSTEM_OF[c.mcp_server_name], c]));

  // 名录以 HR 的用户表为准（100 人），再到另外三个系统里按邮箱对上
  const people = new Map<string, Employee>();
  for (const sys of HQ_DOMAINS) {
    const c = bySystem.get(sys);
    if (!c) continue;
    const auth = AUTH[sys];
    for (const r of bank.seedRows(c.seed_database_file ?? "", auth.table)) {
      const email = (r.email ?? "").toLowerCase();
      if (!email) continue;
      let p = people.get(email);
      if (!p) {
        if (sys !== "hr") continue;
        p = { email, name: [r.first_name, r.last_name].filter(Boolean).join(" ") || email, roles: {}, ids: {}, inactive: [], contexts: {}, tasks: 0 };
        people.set(email, p);
      }
      p.roles[sys] = r.role ?? "user";
      if (r.user_id) p.ids[sys] = r.user_id;
      if (!truthy(r.active ?? r.is_active)) p.inactive.push(sys);
      const v = auth.value(r);
      if (v && v !== "NULL") p.contexts[c.mcp_server_name] = { [auth.header]: v };
    }
  }

  // 题池：四个领域里，服务和种子库都是全公司默认的那份，出题人是公司员工
  const home = new Set(servers.map(seedKey));
  const pool: Task[] = [];
  for (const t of bank.load().values()) {
    // 原题：四个领域之一；自己写的跨系统题：domain = hq
    if (!(t.domain === HQ || (HQ_DOMAINS as readonly string[]).includes(t.domain)) || !t.servers.every((c) => home.has(seedKey(c)))) continue;
    const who = people.get((bank.taskUser(t)?.email ?? "").toLowerCase());
    if (!who) continue;
    who.tasks++;
    pool.push(t);
  }
  const employees = [...people.values()].sort((a, b) => b.tasks - a.tasks || a.name.localeCompare(b.name));

  const envs = bank.environments();
  const policies = HQ_DOMAINS.filter((d) => d !== "calendar").map((d) => `# ${d.toUpperCase()} policy\n\n${envs.get(d)?.system_prompt ?? ""}`);
  const info: HqInfo = {
    servers, employees, pool, tools_hint: TOOLS_HINT,
    system_prompt: `${PREAMBLE}\n\n${policies.join("\n\n---\n\n")}`,
  };
  cache.set(bank, info);
  return info;
}

const TOOLS_HINT = "Tool names are prefixed with the system they belong to: hr__ (HR service delivery), itsm__ (IT service management), "
  + "csm__ (customer service management), calendar__ (calendar). Use the tools of the system the request is about.";

const PREAMBLE = `You are the internal assistant of the company. You act on behalf of the signed-in employee across four systems: HR, IT service management (ITSM), customer service management (CSM) and calendar.
${TOOLS_HINT}
Each system grants the employee only what their own role there allows (admin, manager, agent, or a basic role such as employee, reporter or customer); a request may be allowed in one system and refused in another. Follow each system's policy below.`;

/** 一名员工在全公司四个系统里的身份配置 */
function serversFor(info: HqInfo, email: string, keep: ServerConfig[] = []): ServerConfig[] {
  const who = info.employees.find((e) => e.email === email.toLowerCase());
  const own = new Map(keep.map((c) => [c.mcp_server_name, c]));
  return info.servers.map((c) => own.get(c.mcp_server_name) ?? { ...c, context: who?.contexts[c.mcp_server_name] ?? {} });
}

/**
 * 把题池里的一道题放进全公司环境。verifier 不变（只查题目自己的系统）。
 * 题目自己的系统保留原配置（种子库、身份），另外三个系统用全公司默认库、同一个人的身份；工具名加前缀，
 * system prompt 末尾补一句前缀的说明（只多这一句，其余和题目原样一致）。
 */
export function hqTask(bank: TaskBank, task: Task): Task {
  const info = hq(bank);
  if (!inPool(bank, task)) throw new Error(`${task.task_id} 不在全公司题池里`);
  const email = bank.taskUser(task)?.email ?? "";
  return {
    ...task, selected_tools: [], namespaced: true,
    servers: serversFor(info, email, task.servers),
    system_prompt: `${task.system_prompt}\n\n${info.tools_hint}`,
  };
}

/**
 * 对话用的全公司环境：某名员工登录四个系统，全部工具，没有 verifier。
 * system prompt 末尾写明登录的是谁、在各系统的用户 id 和角色（真实的企业助手也知道“我”是谁）。
 */
export function envTask(bank: TaskBank, email: string): Task | null {
  const info = hq(bank);
  const who = info.employees.find((e) => e.email === email.toLowerCase());
  if (!who) return null;
  const lines = HQ_DOMAINS.filter((s) => who.ids[s]).map((s) => `- ${s}: user_id ${who.ids[s]}, role ${who.roles[s]}`
    + (who.inactive.includes(s) ? " (inactive account)" : ""));
  const me = ["# Signed-in employee", "", `${who.name} <${who.email}>`, ...lines].join("\n");
  return {
    task_id: `env:${HQ}`, domain: HQ, system_prompt: `${info.system_prompt}\n\n---\n\n${me}`, user_prompt: "",
    selected_tools: [], restricted_tools: [], verifiers: [], namespaced: true,
    servers: serversFor(info, email),
  };
}

export const inPool = (bank: TaskBank, task: Task) => hq(bank).pool.some((t) => t.task_id === task.task_id);

/** 一道题在全公司里由谁来做：出题人（公司员工） */
export function taskEmployee(bank: TaskBank, task: Task): Employee | null {
  const email = (bank.taskUser(task)?.email ?? "").toLowerCase();
  return hq(bank).employees.find((e) => e.email === email) ?? null;
}

export const employeeUser = (e: Employee): TaskUser => ({ name: e.name, email: e.email });
