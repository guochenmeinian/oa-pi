// 演示身份与数据集说明（首页和聊天页共用）。
// 员工账号由 `make seed` 按 data/org 创建，口令统一为 seed_company.DEMO_PASSWORD（仅限本地演示）。
const EMPLOYEE_PASS = "oa-demo-2026";

export interface Persona {
  user: string;
  pass: string;
  name: string;
  role: string;
  detail: string;
  initials: string;
  can: string[];
  cannot: string[];
  admin?: boolean;
}

export const PERSONAS: Persona[] = [
  {
    user: "diego.rossi", pass: EMPLOYEE_PASS, name: "Diego Rossi", role: "普通员工",
    detail: "IT 系统工程师 · 英国 · GitLab Ltd", initials: "DR",
    can: ["本人工资条", "本人休假", "全员可见的制度"], cannot: ["他人工资条", "团队数据"],
  },
  {
    user: "grace.patel", pass: EMPLOYEE_PASS, name: "Grace Patel", role: "部门经理",
    detail: "Finance 经理 · 印度 · 8 名下属", initials: "GP",
    can: ["本人工资条", "下属名单与休假", "Finance 内部手册"], cannot: ["下属工资条"],
  },
  {
    user: "zara.singh", pass: EMPLOYEE_PASS, name: "Zara Singh", role: "People Ops",
    detail: "People 团队 · 新西兰", initials: "ZS",
    can: ["任何人的工资条", "任何人的休假", "People 内部手册"], cannot: [],
  },
  {
    user: "finance_admin", pass: "admin123", name: "Finance 管理员", role: "部门管理员",
    detail: "管理 Finance 文档与审核", initials: "FA", admin: true,
    can: ["上传与下线文档", "审核工单"], cannot: ["个人人事数据"],
  },
  {
    user: "admin", pass: "admin123", name: "系统管理员", role: "系统管理员",
    detail: "全局配置、评测与自我改进闭环", initials: "SA", admin: true,
    can: ["全部部门文档", "trace 与坏案例", "规则 / Skill 审批"], cannot: ["个人人事数据"],
  },
];

/** data/README.md「当前规模」，2026-12-04 快照，--scope core。 */
export const CORPUS = {
  snapshot: "2026-12-04",
  docs: 1081,
  words: "152 万",
  restricted: 85,
  depts: [
    { id: "dept_company", name: "Company", docs: 287, mb: 2.4 },
    { id: "dept_security", name: "Security", docs: 279, mb: 1.8 },
    { id: "dept_it", name: "IT", docs: 243, mb: 1.6 },
    { id: "dept_legal", name: "Legal", docs: 105, mb: 1.6 },
    { id: "dept_people", name: "People", docs: 90, mb: 1.3 },
    { id: "dept_finance", name: "Finance", docs: 52, mb: 0.5 },
    { id: "dept_total_rewards", name: "Total Rewards", docs: 25, mb: 0.4 },
  ],
};

export const ORG = { employees: 399, countries: 16, payslips: 4788, timeOff: 1581 };
export const EVAL = { candidates: 1277, toolCases: 135 };

export const DEPT_NAMES: Record<string, string> = Object.fromEntries(CORPUS.depts.map(d => [d.id, d.name]));
