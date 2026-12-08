/** 与官方对齐的细节（bench.ts）+ 用假模型驱动真实 pi Agent 的一轮。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { benchStream, cleanJsonSchema, isReadOnlyTool } from "../src/harness/bench.js";
import { piRunner, type CallTool } from "../src/harness/loop.js";
import type { ModelRegistry } from "../src/models.js";
import { pyJsonDumps } from "../src/sandbox/gym.js";
import { MODEL } from "./fakes.js";

test("读写分类：按动词，email_ 看第二个词，没见过的动词当写", () => {
  for (const n of ["get_incident", "list_users", "find_records", "count_open_tickets", "avg_resolution_time",
    "retrieve_kb_article", "check_user_membership", "installed_product_warranties_ended_count", "email_get_delegate",
    "email_list_cse_keypairs"]) assert.ok(isReadOnlyTool(n), n);
  for (const n of ["update_incident", "create_event", "delete_user", "send_message", "register_hr_criteria",
    "email_create_delegate", "quick_add_event", "download_files", "generate_files_Ids", "frobnicate"]) {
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

// ------------------------------------------------------------------ 假模型
type Call = { name: string; arguments: Record<string, unknown> };
const usage = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function reply(model: any, text: string, calls: Call[] = []) {
  const content = [...(text ? [{ type: "text", text }] : []),
    ...calls.map((c, i) => ({ type: "toolCall", id: `call_${Math.random().toString(36).slice(2)}_${i}`, ...c }))];
  return { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, usage,
    stopReason: calls.length ? "toolUse" : "stop", timestamp: Date.now() };
}

/** 每次被调用按剧本给一条回复；"fail" 表示这次调用在出内容之前就报错 */
function fakeRegistry(script: Array<Call[] | string | "fail">, seen: any[] = []): ModelRegistry {
  const model = { id: "fake", name: "fake", api: "openai-completions", provider: "main", baseUrl: "http://x",
    reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000, maxTokens: 4096 };
  const streamFn = (m: any, context: any, options: any) => {
    seen.push({ tools: context.tools, options });
    const s = createAssistantMessageEventStream();
    const step = script.shift() ?? "done";
    queueMicrotask(() => {
      if (step === "fail") {
        s.push({ type: "error", reason: "error", error: { ...reply(m, ""), stopReason: "error", errorMessage: "502" } } as any);
        return;
      }
      const msg = typeof step === "string" ? reply(m, step) : reply(m, "", step);
      s.push({ type: "start", partial: { ...msg, content: [] } } as any);
      s.push({ type: "done", reason: msg.stopReason, message: msg } as any);
    });
    return s;
  };
  return { resolve: () => model, streamFn } as unknown as ModelRegistry;
}

const TOOLS = ["get_user", "list_groups", "update_user"].map((name) => ({ name, description: name,
  parameters: { type: "object", properties: { id: { type: ["integer", "null"] } }, required: ["id"] } }));

/** 记录每个工具调用的开始/结束，用来判断是否并发 */
function tracingTool(log: string[]): CallTool {
  return async (name, args) => {
    log.push(`start ${name}`);
    await new Promise((r) => setTimeout(r, 20));
    log.push(`end ${name}`);
    return { ok: true, text: "ok", model: pyJsonDumps({ content: [{ type: "text", text: `${name} ${JSON.stringify(args)}` }], isError: false }) };
  };
}

test("全是读工具的一批并发执行；有写工具的一批按顺序串行", async () => {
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
  // 参数按 schema 校验并转换："1" → 1；模型看到的是 json.dumps 格式
  const toolTexts = r.transcript.filter((t) => t.role === "tool").map((t) => t.text);
  assert.ok(toolTexts.includes('{"content": [{"type": "text", "text": "update_user {\\"id\\":1}"}], "isError": false}'));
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
    callTool: async (n) => { calls.push(n); return { ok: true, text: "ok" }; }, maxSteps: 3, timeoutMs: 5000 });
  assert.equal(r.error, "");
  assert.equal(seen.length, 3);
  assert.equal(calls.length, 3);
  assert.equal(r.steps, 3);
  for (const s of seen) {
    assert.equal(s.options.temperature, 0);
    assert.equal(s.options.maxTokens, 4096);
    assert.equal(s.tools.length, 3);
  }
  assert.deepEqual(seen[0].tools[0].parameters, { type: "object", properties: { id: { type: "integer" } }, required: [] });
  assert.deepEqual(TOOLS[0].parameters.required, ["id"]);     // 原 schema 没被改
});

test("模型调用失败：出内容前报错最多试 3 次", async () => {
  const seen: any[] = [];
  const stream = benchStream(fakeRegistry(["fail", "fail", "ok"], seen).streamFn, new Map(), () => 0);
  const m = { api: "openai-completions", provider: "main", id: "fake" };
  const ok = await stream(m, { tools: [] }, {}).result();
  assert.equal(seen.length, 3);
  assert.equal(ok.stopReason, "stop");

  const seen2: any[] = [];
  const bad = await benchStream(fakeRegistry(["fail", "fail", "fail", "ok"], seen2).streamFn, new Map(), () => 0)(m, { tools: [] }, {}).result();
  assert.equal(seen2.length, 3);
  assert.equal(bad.stopReason, "error");
});
