/** 全公司：名录、题池、把题放进全公司环境；按领域比例抽样。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isReadOnlyTool } from "../src/harness/tools.js";
import { envTask, hq, hqTask } from "../src/sandbox/hq.js";
import { sample, TaskBank } from "../src/sandbox/tasks.js";
import { hqBank, T1 } from "./fakes.js";

const fixture = () => hqBank();

test("名录：以 HR 用户表为准按邮箱对上四个系统，角色、停用、身份请求头；种子里的注释行跳过", () => {
  const h = hq(fixture());
  assert.deepEqual(h.employees.map((e) => [e.name, e.tasks]), [["Karen Watkins", 3], ["Tom Green", 1]]);
  const [karen, tom] = h.employees;
  assert.deepEqual(karen.roles, { hr: "admin", itsm: "admin", csm: "admin", calendar: "user" });
  assert.deepEqual(tom.inactive, ["hr", "itsm", "csm"]);
  assert.deepEqual(karen.contexts, {
    "sn-hr-internal": { "x-hr-user-token": T1 }, "gym-itsm-mcp": { "x-itsm-user-token": T1 },
    "sn-csm-server": { "x-user-email": "karen@sn.com" }, "gym-calendar": { "x-access-token": "tok_karen" },
  });
  assert.equal(tom.contexts["gym-calendar"], undefined);         // 日历里没有他
  // 题池：外部人员出的 Calendar 题不在内
  assert.deepEqual(h.pool.map((t) => t.task_id).sort(), ["csm1", "hr1", "hr2", "it1"]);
  assert.match(h.system_prompt, /# HR policy\n\nhr policy/);
});

test("hqTask：四个系统的全部工具、同一个人登录，判分不变", () => {
  const bank = fixture();
  const t = bank.get("hr1")!;
  const h = hqTask(bank, t);
  assert.ok(h.namespaced);
  assert.deepEqual(h.selected_tools, []);
  assert.deepEqual(h.servers.map((c) => [c.mcp_server_name, c.context]), [
    ["sn-hr-internal", { "x-hr-user-token": T1 }], ["gym-itsm-mcp", { "x-itsm-user-token": T1 }],
    ["sn-csm-server", { "x-user-email": "karen@sn.com" }], ["gym-calendar", { "x-access-token": "tok_karen" }],
  ]);
  assert.equal(h.verifiers, t.verifiers);
  assert.match(h.system_prompt, /^hr policy\n\nTool names are prefixed/);
  assert.throws(() => hqTask(bank, bank.get("cal1")!), /不在全公司题池/);
  assert.equal(envTask(bank, "nobody@x.com"), null);
  assert.equal(envTask(bank, "TOM@sn.com")!.servers.length, 4);
  assert.match(envTask(bank, "karen@sn.com")!.system_prompt, /# Signed-in employee\n\nKaren Watkins <karen@sn.com>\n- hr: user_id 39, role admin\n- itsm: user_id USER_039/);
});

test("带前缀的工具名照样判断只读", () => {
  assert.ok(isReadOnlyTool("hr__list_users"));
  assert.ok(!isReadOnlyTool("itsm__create_incident"));
});

test("sample：各领域按比例、结果确定", () => {
  const tasks = [...Array.from({ length: 60 }, (_, i) => ({ task_id: `h${i}`, domain: "hr" })),
    ...Array.from({ length: 30 }, (_, i) => ({ task_id: `i${i}`, domain: "itsm" })),
    ...Array.from({ length: 10 }, (_, i) => ({ task_id: `c${i}`, domain: "csm" }))];
  const a = sample(tasks, 10);
  assert.equal(a.length, 10);
  assert.deepEqual(["hr", "itsm", "csm"].map((d) => a.filter((t) => t.domain === d).length), [6, 3, 1]);
  assert.deepEqual(sample(tasks, 10), a);
  assert.equal(sample(tasks, 500).length, 100);
});

test("公司上下文：每个业务 agent 只拿自己系统的 policy；题池里的题，题目所属系统用题目自己的 policy", async () => {
  const { teamContext } = await import("../src/agents/roster.js");
  const bank = fixture();
  const env = teamContext(bank, envTask(bank, "karen@sn.com")!);
  assert.deepEqual(Object.keys(env.policies), ["hr", "itsm", "csm", "calendar"]);
  assert.equal(env.policies.hr, "hr policy");
  assert.equal(env.policies.csm, "csm policy");
  assert.match(env.employee, /^Karen Watkins <karen@sn.com>\n- hr: user_id 39, role admin\n- itsm: user_id USER_039, role admin/);
  const one = teamContext(bank, hqTask(bank, bank.get("hr1")!));
  assert.equal(one.policies.hr, bank.get("hr1")!.system_prompt);   // 不带 hqTask 加的工具前缀说明
  assert.equal(one.policies.itsm, "itsm policy");
  assert.match(one.employee, /^Karen Watkins/);
});

