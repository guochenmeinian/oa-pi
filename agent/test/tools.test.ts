/** 工具和模型调用的细节（tools.ts）+ 用假模型驱动真实 pi Agent 的一轮。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanJsonSchema, isReadOnlyTool, modelStream, thinkingOff } from "../src/harness/tools.js";
import { piRunner, type CallTool } from "../src/harness/loop.js";
import { pyJsonDumps } from "../src/sandbox/gym.js";
import { fakeRegistry, MODEL } from "./fakes.js";

test("读写分类：按动词，带系统前缀的去掉前缀再看，没见过的动词当写", () => {
  for (const n of ["get_incident", "list_users", "find_records", "count_open_tickets", "avg_resolution_time",
    "retrieve_kb_article", "check_user_membership", "installed_product_warranties_ended_count", "hr__list_users",
    "itsm__find_service_by_name"]) assert.ok(isReadOnlyTool(n), n);
  for (const n of ["update_incident", "create_event", "delete_user", "send_message", "register_hr_criteria",
    "itsm__update_service", "quick_add_event", "frobnicate"]) {
    assert.ok(!isReadOnlyTool(n), n);
  }
});

test("cleanJsonSchema：可空类型取第一个非 null 并移出 required，anyOf 取 object 分支", () => {
  const s = cleanJsonSchema({ type: "object", required: ["a", "b"], properties: {
    a: { type: ["string", "null"] }, b: { type: "integer" },
    c: { type: "array", items: { type: "object", properties: { d: { type: ["null"] } } } } } });
  assert.deepEqual(s.required, ["b"]);
  assert.equal(s.properties.a.type, "string");
  assert.equal(s.properties.c.items.properties.d.type, "string");
  assert.deepEqual(cleanJsonSchema({ anyOf: [{ type: "string" }, { type: "object", properties: { x: {} } }] }),
    { type: "object", properties: { x: {} } });
  assert.deepEqual(cleanJsonSchema({ oneOf: [{ type: "string" }] }), { type: "object", properties: {}, required: [] });
  assert.deepEqual(cleanJsonSchema(null), { type: "object", properties: {}, required: [] });
  assert.deepEqual(cleanJsonSchema({}), { type: "object", properties: {} });
});

test("pyJsonDumps 与 Python json.dumps 默认输出一致", () => {
  assert.equal(pyJsonDumps({ content: [{ type: "text", text: "café ✓" }], isError: false }),
    '{"content": [{"type": "text", "text": "caf\\u00e9 \\u2713"}], "isError": false}');
  assert.equal(pyJsonDumps(null), "null");
  assert.equal(pyJsonDumps("😀"), '"\\ud83d\\ude00"');
});

const TOOLS = ["get_user", "list_groups", "update_user"].map((name) => ({ name, description: name,
  parameters: { type: "object", properties: { id: { type: ["integer", "null"] } }, required: ["id"] } }));

/** 记录每个工具调用的开始/结束，用来判断是否并发 */
function tracingTool(log: string[]): CallTool {
  return async (name, args) => {
    log.push(`start ${name}`);
    await new Promise((r) => setTimeout(r, 20));
    log.push(`end ${name}`);
    return { ok: true, text: `${name} ${JSON.stringify(args)}` };
  };
}

test("全是读工具的一批并发执行；有写工具的一批按顺序串行；模型看到的是压紧后的结果", async () => {
  const log: string[] = [];
  const reg = fakeRegistry([
    [{ name: "get_user", arguments: { id: 1 } }, { name: "list_groups", arguments: { id: 2 } }],
    [{ name: "get_user", arguments: { id: 1 } }, { name: "update_user", arguments: { id: "1" } }],
    "done",
  ]);
  const r = await piRunner(reg)({ model: MODEL, systemPrompt: "s", prompt: "p", tools: TOOLS, callTool: tracingTool(log),
    maxSteps: 50, timeoutMs: 5000 });
  assert.equal(r.error, "");
  assert.deepEqual(log.slice(0, 4), ["start get_user", "start list_groups", "end get_user", "end list_groups"]);
  assert.deepEqual(log.slice(4), ["start get_user", "end get_user", "start update_user", "end update_user"]);
  // 参数按 schema 校验并转换："1" → 1
  const toolTexts = r.transcript.filter((t) => t.role === "tool").map((t) => t.text);
  assert.ok(toolTexts.includes('update_user {"id":1}'), JSON.stringify(toolTexts));
});

test("参数校验：缺必填参数时不调 gym，把错误回给模型", async () => {
  const log: string[] = [];
  const rejected: Array<[string, unknown, number, string]> = [];
  const reg = fakeRegistry([[{ name: "update_user", arguments: {} }, { name: "no_such_tool", arguments: { x: 1 } }], "done"]);
  const r = await piRunner(reg)({ model: MODEL, systemPrompt: "s", prompt: "p", tools: TOOLS, callTool: tracingTool(log),
    onRejected: (n, a, t, why) => rejected.push([n, a, t, why]), maxSteps: 50, timeoutMs: 5000 });
  // 被拦下的调用也报出来，过程里能看到
  assert.deepEqual(rejected.map(([n, a, t]) => [n, a, t]), [["update_user", {}, 1], ["no_such_tool", { x: 1 }, 1]]);
  assert.ok(rejected[0][3].includes("Validation failed") && rejected[1][3].includes("not found"));
  assert.deepEqual(log, []);
  const tool = r.transcript.find((t) => t.role === "tool")!;
  assert.ok(tool.isError && tool.text!.includes("Validation failed"), tool.text);
});

test("采样参数、清洗后的 schema、步数上限（每步都有工具，第 maxSteps 步执行完就停）", async () => {
  const seen: any[] = [];
  const calls: string[] = [];
  const loop = Array.from({ length: 10 }, () => [{ name: "get_user", arguments: { id: 1 } }]);
  const r = await piRunner(fakeRegistry(loop, seen))({ model: MODEL, systemPrompt: "s", prompt: "p", tools: TOOLS,
    today: "2025-12-01",
    callTool: async (n) => { calls.push(n); return { ok: true, text: "ok" }; }, maxSteps: 3, timeoutMs: 5000 });
  assert.equal(r.error, "");
  assert.match(seen[0].systemPrompt ?? "", /# Today\n\nToday is 2025-12-01/);
  assert.equal(seen.length, 3);
  assert.equal(calls.length, 3);
  assert.equal(r.steps, 3);
  for (const s of seen) {
    assert.equal(s.options.temperature, 0);
    assert.equal(s.options.maxTokens, 16384);
    assert.equal((await s.options.onPayload({ model: "dashscope-intl/deepseek-v4.1-flash" })).enable_thinking, false);
    assert.deepEqual(thinkingOff("turing/gpt-5.4-mini"), { reasoning_effort: "none" });
    assert.equal(s.tools.length, 3);
  }
  assert.deepEqual(seen[0].tools[0].parameters, { type: "object", properties: { id: { type: "integer" } }, required: [] });
  assert.deepEqual(TOOLS[0].parameters.required, ["id"]);     // 原 schema 没被改
});

test("模型调用失败：出内容前报错最多试 3 次", async () => {
  const seen: any[] = [];
  const stream = modelStream(fakeRegistry(["fail", "fail", "ok"], seen).streamFn, new Map(), () => 0);
  const m = { api: "openai-completions", provider: "main", id: "fake" };
  const ok = await stream(m, { tools: [] }, {}).result();
  assert.equal(seen.length, 3);
  assert.equal(ok.stopReason, "stop");

  const seen2: any[] = [];
  const bad = await modelStream(fakeRegistry(["fail", "fail", "fail", "ok"], seen2).streamFn, new Map(), () => 0)(m, { tools: [] }, {}).result();
  assert.equal(seen2.length, 3);
  assert.equal(bad.stopReason, "error");
});
