/* eslint-disable @typescript-eslint/no-explicit-any */
/** team harness：调度 + 业务 agent。真实的 pi Agent，假模型按 system prompt 分流给每个 agent 一份剧本。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfirmRound } from "../src/agents/confirm.js";
import { briefText, parseBrief, parseHandoff } from "../src/agents/protocol.js";
import { teamOf } from "../src/agents/roster.js";
import { reviewText } from "../src/agents/review.js";
import { conversationText, looksEmpty, orchestratorPrompt, teamRunner } from "../src/agents/team.js";
import { piRunner, type CallTool, type TurnRequest } from "../src/harness/loop.js";
import { fill, promptNames, render } from "../src/prompts.js";
import type { ToolSpec } from "../src/sandbox/episode.js";
import { MODEL, routedRegistry, type Call } from "./fakes.js";

const tool = (name: string, server: string): ToolSpec =>
  ({ name, description: name, server, parameters: { type: "object", properties: { q: { type: "string" } } } });
const TOOLS = [
  tool("hr__get_user_using_email", "sn-hr-internal"), tool("hr__create_new_hr_case", "sn-hr-internal"),
  tool("hr__list_hr_cases", "sn-hr-internal"), tool("csm__find_account", "sn-csm-server"), tool("calendar__create_event", "gym-calendar"),
];
const TEAM = { employee: "Karen Watkins <karen@sn.com>", policies: { hr: "HR-POLICY", csm: "CSM-POLICY", calendar: "CAL-POLICY" } };

const ORCH = /You are the coordinator/, HR = /You are the HR agent/, CSM = /You are the CSM agent/, CAL = /You are the Calendar agent/;
const HR_CHECK = /You check the work of the HR agent/, CAL_CHECK = /You check the work of the Calendar agent/;
const verdict = (ok: boolean, ...problems: string[]): Call => ({ name: "verdict", arguments: { ok, problems } });
const delegate = (agent: string, task: string, context?: Record<string, unknown>): Call =>
  ({ name: "delegate", arguments: { agent, task, ...(context ? { context } : {}) } });
const report = (status: string, summary: string, facts: Record<string, unknown> = {}): Call =>
  ({ name: "report", arguments: { status, summary, facts } });
const call = (name: string, q = ""): Call => ({ name, arguments: { q } });
/** 业务 agent 一开始只有 report 和 load_tools：先加载再调用 */
const load = (...names: string[]): Call => ({ name: "load_tools", arguments: { names } });

/** 假的 gym：记下每次调用的起止时间，用来判断是不是并行 */
function gym(delayMs = 30) {
  const log: Array<{ name: string; agent?: string; start: number; end: number }> = [];
  const callTool: CallTool = async (name, _args, _turn, actor) => {
    const start = Date.now();
    await new Promise((r) => setTimeout(r, delayMs));
    log.push({ name, agent: actor?.agent, start, end: Date.now() });
    if (name === "csm__find_account") return { ok: true, text: JSON.stringify({ account_id: "ACC0001042", name: "Acme" }) };
    if (name === "hr__get_user_using_email") return { ok: true, text: JSON.stringify({ user_id: 39, name: "Karen Watkins" }) };
    return { ok: true, text: JSON.stringify({ success: true, id: "EVT001" }) };
  };
  return { log, callTool };
}

const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

function request(over: Partial<TurnRequest>): TurnRequest {
  return { mode: "chat", model: MODEL, systemPrompt: "ENV PROMPT", prompt: "帮我办", tools: TOOLS,
    callTool: async () => ({ ok: true, text: "{}" }), maxSteps: 50, timeoutMs: 5000, team: TEAM, ...over };
}

test("提示词：pi 的 loadPromptTemplates 加载 prompts/ 下的 .md；少给变量直接报错", () => {
  assert.deepEqual(promptNames(), {
    main: ["entry", "notes", "notes-chat", "orchestrator", "reviewer", "worker"],
    agents: ["calendar", "csm", "hr", "itsm"],
  });
  assert.throws(() => render("worker", { title: "HR" }), /prompt variable missing: system/);
  assert.equal(fill("a {{x}} b", { x: "1" }), "a 1 b");
});

test("入口：官方题默认告诉调度员工从哪个系统进来；不给入口时那一节整个去掉", () => {
  const team = teamOf([tool("hr__a", "sn-hr-internal"), tool("csm__b", "sn-csm-server")]);
  const withEntry = orchestratorPrompt(team, { employee: "E", policies: {}, entry: "csm" }, "task");
  assert.match(withEntry, /# Where the employee is\n\nThe employee opened the assistant from the CSM workspace\. .*the `csm` agent\./);
  const without = orchestratorPrompt(team, { employee: "E", policies: {} }, "task");
  assert.doesNotMatch(without, /Where the employee is/);
  assert.match(without, /# Signed-in employee\n\nE\n\n\n# Specialist agents/);
});

test("团队：工具按来源服务分给业务 agent，顺序按名录；调度的提示词列出每个 agent 的职责", () => {
  const team = teamOf(TOOLS);
  assert.deepEqual(team.map((m) => [m.key, m.tools.map((t) => t.name)]), [
    ["hr", ["hr__get_user_using_email", "hr__create_new_hr_case", "hr__list_hr_cases"]], ["csm", ["csm__find_account"]], ["calendar", ["calendar__create_event"]],
  ]);
  const p = orchestratorPrompt(team, TEAM, "task");
  assert.match(p, /- hr \(HR\): HR service delivery/);
  assert.match(p, /Karen Watkins <karen@sn.com>/);
  assert.match(p, /Never ask\. Decide with what you have\./);       // 做题模式：不向用户提问
  assert.doesNotMatch(p, /\{\{/);
});

test("传话：delegate 参数和 report 参数的解析", () => {
  assert.equal(parseBrief({ agent: "x", task: "t" }, ["hr"]), 'unknown agent "x"; one of hr');
  assert.deepEqual(parseBrief({ agent: "hr", task: " t ", context: [1] }, ["hr"]), { agent: "hr", task: "t", context: {} });
  assert.deepEqual(parseHandoff({ status: "weird", summary: "s" }), { status: "failed", summary: "s", facts: {} });   // 说不清就不算做完
  // 整份报告塞进了 summary：拆出来
  assert.deepEqual(parseHandoff({ summary: '{"status":"blocked","summary":"account inactive","facts":{"code":401}}' }),
    { status: "blocked", summary: "account inactive", facts: { code: 401 } });
  assert.deepEqual(parseHandoff({ status: "needs_input", summary: "s", question: "哪天？" }),
    { status: "needs_input", summary: "s", facts: {}, question: "哪天？" });
});

test("依赖与并行：同一步的 HR、CSM 并行；Calendar 等 CSM 的结果，值经 context 传过去；调度只看到 report", async () => {
  const seen: any[] = [];
  const registry = routedRegistry([
    [ORCH, [
      [delegate("hr", "Look up karen@sn.com"), delegate("csm", "Find the account named Acme")],
      [delegate("calendar", "Create a review meeting for the account", { account_id: "ACC0001042" })],
      "都办好了",
    ]],
    [HR, [[load("hr__get_user_using_email")], [call("hr__get_user_using_email", "karen@sn.com")], [report("done", "Karen is user 39", { user_id: 39 })]]],
    [CSM, [[load("csm__find_account")], [call("csm__find_account", "Acme")], [report("done", "Acme found", { account_id: "ACC0001042" })]]],
    // Calendar 改过库又报 done：检查 agent 查过，没问题
    [CAL, [[load("calendar__create_event")], [call("calendar__create_event", "review")], [report("done", "Event created", { event_id: "EVT001" })]]],
    [CAL_CHECK, [[verdict(true)]]],
  ], seen);
  const { log, callTool } = gym();
  const events: any[] = [];
  const r = await teamRunner(piRunner(registry))(request({ callTool, onEvent: (e) => events.push(e) }));

  assert.equal(r.error, "");
  assert.equal(r.answer, "都办好了");
  assert.deepEqual(r.delegations!.map((d) => [d.id, d.agent, d.step, d.status, d.facts]), [
    ["d1", "hr", 1, "done", { user_id: 39 }], ["d2", "csm", 1, "done", { account_id: "ACC0001042" }],
    ["d3", "calendar", 2, "done", { event_id: "EVT001" }],
  ]);
  assert.deepEqual(r.delegations!.map((d) => d.reviews?.map((x) => x.ok)), [undefined, undefined, [true]]);
  // HR 和 CSM 的工具调用时间重叠（并行）；Calendar 在两者都结束之后
  const at = (n: string) => log.find((x) => x.name === n)!;
  assert.ok(overlap(at("hr__get_user_using_email"), at("csm__find_account")));
  assert.ok(at("calendar__create_event").start >= at("csm__find_account").end);
  assert.deepEqual(log.map((x) => x.agent).sort(), ["calendar", "csm", "hr"]);

  // 业务 agent：只看到自己系统的工具 + report；system prompt 里是自己系统的 policy；brief 带上了上游的值
  // 按需加载：第一步只有 report、load_tools，system prompt 里有工具目录；加载后下一步起才有 calendar__create_event
  const cals = seen.filter((s) => s.route === CAL.source);
  const cal = cals[0];
  assert.deepEqual(cal.tools.map((t: any) => t.name), ["report", "load_tools"]);
  assert.deepEqual(cals[1].tools.map((t: any) => t.name), ["calendar__create_event", "report", "load_tools"]);
  assert.match(cal.systemPrompt, /- calendar__create_event: calendar__create_event/);
  assert.match(cal.systemPrompt, /CAL-POLICY/);
  assert.doesNotMatch(cal.systemPrompt, /HR-POLICY|ENV PROMPT/);
  assert.match(cal.messages[0].content[0].text ?? cal.messages[0].content, /"account_id": "ACC0001042"/);
  // 调度：工具只有 delegate；它拿到的工具结果是 report，不是业务系统的原始输出
  const last = seen.filter((s) => s.route === ORCH.source).at(-1);
  assert.deepEqual(last.tools.map((t: any) => t.name), ["delegate"]);
  const results = last.messages.filter((m: any) => m.role === "toolResult").map((m: any) => JSON.parse(m.content[0].text));
  assert.deepEqual(results.map((x: any) => [x.agent, x.status]), [["hr", "done"], ["csm", "done"], ["calendar", "done"]]);
  assert.ok(!JSON.stringify(results).includes("Karen Watkins\""));   // HR 的原始结果没有进调度的上下文

  // 事件：每个 step 事件都标明是谁；分派有开始、结束
  assert.deepEqual(events.filter((e) => e.type === "delegate_start").map((e) => [e.id, e.agent, e.step]),
    [["d1", "hr", 1], ["d2", "csm", 1], ["d3", "calendar", 2]]);
  assert.ok(events.filter((e) => e.type === "step_start").every((e) => e.agent));
  // 用量：调度 3 步 + HR、CSM、Calendar 各 3 步（加载、查或写、报）+ 检查 1 步（只有改过库的 Calendar 要检查）
  assert.equal(r.usage.length, 3 + 10);
  assert.equal(r.steps, 3);
});

test("业务 agent 看得到对话记录（员工的话 + 助手的回复，不含分派过程）；转述和原话一样时不重复", () => {
  const history = [
    { role: "user", content: "帮我给 Acme 开个案件" },
    { role: "assistant", content: [{ type: "toolCall", name: "delegate" }] },
    { role: "toolResult", content: [{ type: "text", text: "{\"status\":\"done\"}" }] },
    { role: "assistant", content: [{ type: "text", text: "要用哪个优先级？" }] },
  ];
  assert.equal(conversationText(history, "high"), "Employee: 帮我给 Acme 开个案件\n\nAssistant: 要用哪个优先级？\n\nEmployee: high");
  assert.equal(conversationText([], " 只有一句 "), "只有一句");
  const b = { agent: "hr", task: "Create the group 'A, B'", context: {} };
  assert.match(briefText(b, "建组，名字叫 'A, B'"), /The conversation with the employee[\s\S]*"""\n建组，名字叫 'A, B'\n"""$/);
  assert.equal(briefText(b, "Create the group 'A, B'"), "Create the group 'A, B'");
  assert.equal(briefText(b), "Create the group 'A, B'");
});

test("检查 agent：改过库报 done → 只读查库；有问题退回业务 agent 改，改完再查，通过才交给调度", async () => {
  const seen: any[] = [];
  const registry = routedRegistry([
    [ORCH, [[delegate("hr", "Open a case for Karen")], "ok"]],
    [HR, [
      [load("hr__create_new_hr_case", "hr__get_user_using_email")],
      [call("hr__create_new_hr_case", "for someone")], [report("done", "Case opened for Karen")],
      [call("hr__create_new_hr_case", "for Karen")], [report("done", "Case opened for Karen, fixed")],
    ]],
    [HR_CHECK, [
      [load("hr__get_user_using_email", "hr__create_new_hr_case")],   // 写工具不在检查 agent 的目录里
      [call("hr__get_user_using_email", "karen")], [verdict(false, "Case 1: opened_for is user 12, should be Karen (user 39).")],
      [verdict(true)],
    ]],
  ], seen);
  const { log, callTool } = gym(1);
  const r = await teamRunner(piRunner(registry))(request({ callTool }));
  const d = r.delegations![0];
  assert.equal(d.status, "done");
  assert.equal(d.summary, "Case opened for Karen, fixed");
  assert.deepEqual(d.reviews!.map((x) => [x.ok, x.problems.length]), [[false, 1], [true, 0]]);
  assert.deepEqual(log.map((x) => [x.name, x.agent]), [
    ["hr__create_new_hr_case", "hr"], ["hr__get_user_using_email", "hr"], ["hr__create_new_hr_case", "hr"]]);
  // 检查 agent：只有只读工具；看得到子任务和写操作清单，看不到业务 agent 的 summary
  const checks = seen.filter((x) => x.route === HR_CHECK.source);
  // 常用查询（hr__get_user_using_email）一开始就能调
  assert.deepEqual(checks[0].tools.map((t: any) => t.name), ["hr__get_user_using_email", "verdict", "load_tools"]);
  assert.match(checks[0].systemPrompt, /HR-POLICY/);
  assert.doesNotMatch(checks[0].systemPrompt, /hr__create_new_hr_case/);
  const asked = checks[0].messages[0].content[0].text ?? checks[0].messages[0].content;
  assert.match(asked, /Open a case for Karen[\s\S]*1\. hr__create_new_hr_case \{"q":"for someone"\}/);
  assert.doesNotMatch(asked, /Case opened for Karen/);
  // 业务 agent 收到的退回：具体问题
  const back = seen.filter((x) => x.route === HR.source)[3].messages.filter((m: any) => m.role === "toolResult").at(-1);
  assert.match(back.content[0].text, /independent check of the records found these problems:\n- Case 1: opened_for is user 12/);
  // 第二次检查看到的是两次写操作
  assert.match(checks.at(-1).messages[0].content[0].text, /2\. hr__create_new_hr_case \{"q":"for Karen"\}/);
});

test("检查 agent：两次都没通过就照收，问题写进交给调度的 summary；只读的分派不检查", async () => {
  const seen: any[] = [];
  const registry = routedRegistry([
    [ORCH, [[delegate("hr", "open a case")], [delegate("hr", "who is karen")], "ok"]],
    [HR, [
      [load("hr__create_new_hr_case")], [call("hr__create_new_hr_case")], [report("done", "Case opened.")],
      [report("done", "Case opened.")],
      [load("hr__get_user_using_email")], [call("hr__get_user_using_email", "karen")], [report("done", "Karen is user 39")],
    ]],
    [HR_CHECK, [[verdict(false, "Priority is low, should be high.")], [verdict(false, "Priority is low, should be high.")]]],
  ], seen);
  const { callTool } = gym(1);
  const r = await teamRunner(piRunner(registry))(request({ callTool }));
  const [d1, d2] = r.delegations!;
  assert.equal(d1.reviews!.length, 2);
  assert.equal(d1.summary, "Case opened. A check of the records still found: Priority is low, should be high.");
  assert.equal(d2.reviews, undefined);
  assert.equal(seen.filter((x) => x.route === HR_CHECK.source).length, 2);
  const orch = seen.filter((x) => x.route === ORCH.source)[1];
  assert.match(orch.messages.find((m: any) => m.role === "toolResult").content[0].text, /still found: Priority is low/);
  assert.match(reviewText({ agent: "hr", task: "T", context: {} }, "C", [{ tool: "x", args: {}, ok: false, result: "bad" }]), /1\. x \{\}\n   → failed: bad/);
});

test("调度只有 delegate 一个工具", async () => {
  const seen: any[] = [];
  await teamRunner(piRunner(routedRegistry([[ORCH, ["hi"]]], seen)))(request({}));
  assert.deepEqual(seen[0].tools.map((t: any) => t.name), ["delegate"]);
});

test("按需加载：常用查询一开始就能调；没加载的工具不执行，给定义并加载；参数名不在定义里也不执行", async () => {
  const seen: any[] = [];
  const registry = routedRegistry([
    [ORCH, [[delegate("hr", "find karen's cases")], "ok"]],
    [HR, [
      [load("hr__nope")],                                                   // 名字不在目录里
      [call("hr__list_hr_cases", "karen")],                                 // 没加载就调：不执行，给定义
      [{ name: "hr__list_hr_cases", arguments: { opened_for: "Karen" } }],  // 定义里没有 opened_for
      [call("hr__list_hr_cases", "karen"), call("hr__get_user_using_email", "karen")],
      [report("done", "found")],
    ]],
  ], seen);
  const { log, callTool } = gym(1);
  const rejected: string[] = [];
  const r = await teamRunner(piRunner(registry))(request({ callTool, onRejected: (n) => rejected.push(n) }));
  assert.deepEqual(rejected, ["hr__list_hr_cases", "hr__list_hr_cases"]);
  assert.deepEqual(log.map((x) => x.name), ["hr__list_hr_cases", "hr__get_user_using_email"]);
  assert.equal(r.delegations![0].status, "done");
  assert.equal(r.delegations![0].tool_calls, 2);
  const hr = seen.filter((x) => x.route === HR.source);
  assert.deepEqual(hr.map((x) => x.tools.length), [3, 3, 4, 4, 4]);
  const results = hr.at(-1).messages.filter((m: any) => m.role === "toolResult").map((m: any) => m.content[0].text);
  assert.match(results[0], /No tool loaded\. Unknown, not loaded: hr__nope/);
  assert.match(results[1], /^ERROR: Not run: hr__list_hr_cases was not loaded[\s\S]*"parameters":\{"type":"object","properties":\{"q"/);
  assert.equal(results[2], 'ERROR: Not run: hr__list_hr_cases has no parameter "opened_for". Its parameters are: q.');
});

test("查询为空：工具结果后面接一句换个查法的提示（pi 的 afterToolCall），写工具和有结果的不加", async () => {
  assert.ok(looksEmpty("[]") && looksEmpty("{}") && looksEmpty('{ "success": true, "skills": [], "count": 0, "limit": 50 }'));
  assert.ok(looksEmpty('{"exists": false, "member_id": null}') && looksEmpty("{ \"detail\": \"Group with name 'X' not found\" }"));
  assert.ok(!looksEmpty('{"user_id": 39}') && !looksEmpty('{ "total_count": 2, "users": [1, 2] }'));
  const seen: any[] = [];
  const registry = routedRegistry([
    [ORCH, [[delegate("hr", "find")], "ok"]],
    [HR, [[load("hr__list_hr_cases")], [call("hr__list_hr_cases", "nobody")], [call("hr__list_hr_cases", "karen")], [report("done", "found")]]],
  ], seen);
  let n = 0;
  const callTool: CallTool = async () => ({ ok: true, text: n++ === 0 ? "[]" : '{"user_id": 39}' });
  await teamRunner(piRunner(registry))(request({ callTool }));
  const results = seen.filter((x) => x.route === HR.source).at(-1).messages.filter((m: any) => m.role === "toolResult").map((m: any) => m.content[0].text);
  assert.match(results[0], /^Loaded, callable from your next step: hr__list_hr_cases\.$/);
  assert.match(results[1], /^\S+\n\n\[note\] Nothing matched/);
  assert.doesNotMatch(results[2], /\[note\]/);
});

test("同一个业务 agent 的两次分派排队执行（同一个库，不并发写）", async () => {
  const registry = routedRegistry([
    [ORCH, [[delegate("hr", "first"), delegate("hr", "second")], "ok"]],
    [HR, [[load("hr__get_user_using_email")], [call("hr__get_user_using_email", "a")], [report("done", "1")],
      [load("hr__get_user_using_email")], [call("hr__get_user_using_email", "b")], [report("done", "2")]]],
  ]);
  const { log, callTool } = gym();
  const r = await teamRunner(piRunner(registry))(request({ callTool }));
  assert.equal(r.delegations!.length, 2);
  assert.ok(!overlap(log[0], log[1]));
});

test("写操作确认：拒绝 → 工具不执行，业务 agent 收到原因；读工具不问；“本轮全部批准”放行后面的", async () => {
  const events: any[] = [];
  const round = new ConfirmRound((e) => events.push(e));
  const asked: string[] = [];
  const confirm: TurnRequest["confirm"] = (q) => {
    asked.push(q.tool);
    const p = round.confirm(q);
    const id = events.at(-1).id;
    // 第一个写操作拒绝，第二个批准并勾“本轮全部批准”
    queueMicrotask(() => round.answer(id, asked.length > 1, { all: asked.length > 1, note: asked.length > 1 ? undefined : "先别建" }));
    return p;
  };
  const seen: any[] = [];
  const registry = routedRegistry([
    [ORCH, [[delegate("hr", "open a case")], [delegate("hr", "open a case, approved now")], "ok"]],
    [HR, [
      [load("hr__get_user_using_email", "hr__create_new_hr_case")],
      [call("hr__get_user_using_email"), call("hr__create_new_hr_case")], [report("blocked", "declined")],
      [load("hr__create_new_hr_case")],
      [call("hr__create_new_hr_case")], [call("hr__create_new_hr_case")], [report("done", "case created")],
    ]],
    [HR_CHECK, [[verdict(true)]]],
  ], seen);
  const { log, callTool } = gym(1);
  const rejected: string[] = [];
  const r = await teamRunner(piRunner(registry))(request({ callTool, confirm, onRejected: (n, _a, _t, why, a) => rejected.push(`${a?.agent}:${n}:${why}`) }));

  assert.equal(asked.length, 3);                                                   // 读工具不进确认，三次写都进
  assert.equal(events.filter((e) => e.type === "confirm").length, 2);              // 第三次已“全部批准”，不再问用户
  assert.deepEqual(log.map((x) => x.name), ["hr__get_user_using_email", "hr__create_new_hr_case", "hr__create_new_hr_case"]);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0], /^hr:hr__create_new_hr_case:The employee declined this action: 先别建\. Do not retry it\.$/);
  assert.deepEqual(round.records.map((x) => [x.tool, x.approved, x.by, x.agent]), [
    ["hr__create_new_hr_case", false, "user", "hr"], ["hr__create_new_hr_case", true, "user", "hr"],
    ["hr__create_new_hr_case", true, "all", "hr"],
  ]);
  assert.deepEqual(r.delegations!.map((d) => d.status), ["blocked", "done"]);
  // 业务 agent 看到了拒绝原因（作为工具错误结果）
  const hrSaw = seen.filter((s) => s.route === HR.source)[2].messages.filter((m: any) => m.role === "toolResult");
  assert.ok(hrSaw.some((m: any) => m.isError && /declined/.test(m.content[0].text)));
});

test("确认超时算拒绝；轮结束时没答复的一律收掉；答复已不在等的确认返回 false", async () => {
  const events: any[] = [];
  const round = new ConfirmRound((e) => events.push(e), 20);
  const d = await round.confirm({ tool: "hr__create_new_hr_case", args: {} });
  assert.equal(d.approved, false);
  assert.match(d.reason!, /did not respond/);
  assert.equal(round.answer("c1", true), false);
  const r2 = new ConfirmRound(() => undefined);
  const q = r2.confirm({ tool: "y", args: {} });
  r2.close();
  assert.equal((await q).approved, false);
  assert.deepEqual(events.map((e) => e.type), ["confirm", "confirm_end"]);
});

test("业务 agent 提醒后还是不调 report：用它的回答兜底成 done，记 unreported", async () => {
  const registry = routedRegistry([
    [ORCH, [[delegate("csm", "find Acme")], "ok"]],
    [CSM, ["Acme?", "Acme is ACC0001042"]],
  ]);
  const r = await teamRunner(piRunner(registry))(request({}));
  assert.deepEqual(r.delegations!.map((d) => [d.status, d.summary, d.unreported]), [["done", "Acme is ACC0001042", true]]);
});

test("业务 agent 没调 report：接着它的上下文提醒一次，补交的 report 照常收下", async () => {
  const seen: any[] = [];
  const registry = routedRegistry([
    [ORCH, [[delegate("csm", "find Acme")], "ok"]],
    [CSM, ["Acme is ACC0001042", [report("done", "Found Acme.", { account_id: "ACC0001042" })]]],
  ], seen);
  const r = await teamRunner(piRunner(registry))(request({}));
  assert.deepEqual(r.delegations!.map((d) => [d.status, d.facts, d.unreported]), [["done", { account_id: "ACC0001042" }, undefined]]);
  // 第二次调用带着第一次的上下文和提醒
  const csm = seen.filter((s) => CSM.test(s.systemPrompt ?? ""));
  const last = csm.at(-1)!.messages;
  assert.ok(last.some((m: any) => m.role === "user" && /stopped without calling `report`/.test(JSON.stringify(m.content))));
  assert.ok(last.some((m: any) => m.role === "assistant" && /ACC0001042/.test(JSON.stringify(m.content))));
});

test("不认识的业务 agent：作为工具错误交还调度，不跑任何业务 agent", async () => {
  const seen: any[] = [];
  const registry = routedRegistry([[ORCH, [[delegate("finance", "pay")], "没有财务系统"]]], seen);
  const r = await teamRunner(piRunner(registry))(request({}));
  assert.equal(r.delegations!.length, 0);
  const res = seen[1].messages.find((m: any) => m.role === "toolResult");
  assert.match(res.content[0].text, /agent: must be equal to one of the allowed values/);   // pi 先按 schema 的 enum 拦下
});


test("skill：按系统前缀分给业务 agent；load_tools 的 skills 参数返回全文，不认识的名字照实说", async () => {
  const { readSkills, skillList, skillsOf } = await import("../src/agents/skills.js");
  const all = [
    { name: "csm-knowledge", description: "Knowledge articles.", content: "# Knowledge\n\nLink as suggested.", filePath: "x" },
    { name: "hr-case-lifecycle", description: "HR cases.", content: "# HR\n\n## Procedure\nFind it with `hr__list_hr_cases`, then `hr__create_new_hr_case`. Set `status`. Use `hr__list_hr_cases` again.", filePath: "y" },
  ];
  const csm = skillsOf("csm", all);
  assert.deepEqual(csm.map((s) => s.name), ["csm-knowledge"]);
  assert.equal(skillList(csm), "- csm-knowledge: Knowledge articles.");
  assert.equal(skillList(skillsOf("payroll", all)), "None for this system.");
  const r = readSkills(csm, ["csm-knowledge", "csm-nope"]);
  assert.ok(r.ok);
  assert.match(r.text, /^<skill name="csm-knowledge">\n# Knowledge\n\nLink as suggested\.\n<\/skill>\n\nUnknown, not loaded: csm-nope\.$/);
  assert.equal(readSkills(csm, ["x"]).ok, false);
  // 正文里提到的工具跟着加载：只认带系统前缀的名字（`status` 是字段），按出现顺序去重
  assert.deepEqual(r.tools, []);
  assert.deepEqual(readSkills(skillsOf("hr", all), ["hr-case-lifecycle"]).tools, ["hr__list_hr_cases", "hr__create_new_hr_case"]);
});
