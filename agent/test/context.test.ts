/** 上下文（context.ts）：工具结果压紧 + 预算、更早轮次的工具结果折叠、说明提示词；在 pi Agent 里的效果。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { piRunner, type CallTool } from "../src/harness/loop.js";
import { compactHistory, notesPrompt, prune, TOOL_BUDGET, toolView } from "../src/harness/context.js";
import { fakeRegistry, MODEL } from "./fakes.js";

/** 一个很长的列表：19 项，每项 76 个字段，大半是空值 */
function driveFiles(n = 19) {
  const files = Array.from({ length: n }, (_, i) => {
    const f: Record<string, unknown> = { id: `01JBQM3K8TGHZX9RNVQM5Y2P${String(i).padStart(2, "0")}`, name: `File ${i}.pdf`,
      mimeType: "application/pdf", owners: [{ displayName: "Sarah Johnson", emailAddress: "sarah@company.com" }],
      properties: { edition: "2024" }, capabilities: { canEdit: true, canComment: true, canShare: true, canDownload: true },
      webViewLink: `https://drive.google.com/file/d/${i}/view`, description: "Quarterly planning notes. ".repeat(40) };
    for (let k = 0; k < 66; k++) f[`emptyField${k}`] = k % 3 === 0 ? null : k % 3 === 1 ? "" : [];
    f.exportLinks = {};
    return f;
  });
  return JSON.stringify({ files }, null, 2);
}

test("prune：删 null / 空串 / 空数组 / 空对象，保留 0 和 false", () => {
  assert.deepEqual(prune({ a: null, b: "", c: [], d: {}, e: 0, f: false, g: { h: null, i: 1 }, j: [null, 2] }),
    { e: 0, f: false, g: { i: 1 }, j: [2] });
});

test("toolView：小结果去缩进去空字段，放得下就给全量", () => {
  assert.equal(toolView({ ok: true, text: '{\n  "id": 1,\n  "note": null\n}' }), '{"id":1}');
  const view = JSON.parse(toolView({ ok: true, text: driveFiles(2) }));
  assert.equal(view.files[1].owners[0].displayName, "Sarah Johnson");   // 两个文件放得下：嵌套字段都在
  assert.ok(!("emptyField0" in view.files[0]) && !view._note);
});

test("toolView：列表太长时一项不少，每项缩成摘要字段", () => {
  const raw = driveFiles();
  assert.ok(raw.length > 40_000);
  const view = toolView({ ok: true, text: raw });
  assert.ok(view.length <= TOOL_BUDGET, `${view.length}`);
  const parsed = JSON.parse(view);
  assert.equal(parsed.files.length, 19);
  assert.deepEqual(Object.keys(parsed.files[0]), ["id", "name", "mimeType"]);   // 嵌套对象、长描述、链接去掉
  assert.match(parsed._note, /^all 19 items in files are listed with summary fields only/);
});

test("toolView：摘要也放不下才按条截断，并说明共几条", () => {
  const parsed = JSON.parse(toolView({ ok: true, text: driveFiles(200) }));
  assert.ok(parsed.files.length > 1 && parsed.files.length < 200);
  assert.match(parsed._truncated, new RegExp(`^showing ${parsed.files.length} of 200 items in files`));
});

test("toolView：出错加 ERROR 前缀；不是 JSON 的长文本直接截断并注明总长", () => {
  assert.equal(toolView({ ok: false, text: '{"detail": "not found"}' }), 'ERROR: {"detail":"not found"}');
  const v = toolView({ ok: true, text: "x".repeat(20_000) }, 100);
  assert.equal(v, `${"x".repeat(100)}… [truncated: 20000 chars total]`);
});

// ------------------------------------------------------------------ 上下文折叠
const big = (name: string) => ({ role: "toolResult", toolName: name, content: [{ type: "text", text: "y".repeat(5000) }] });
const user = (t: string) => ({ role: "user", content: t });
const asst = (t: string) => ({ role: "assistant", content: [{ type: "text", text: t }] });

test("compactHistory：只折叠上一轮之前的大工具结果，入参不变", () => {
  const msgs = [user("u1"), big("list_files"), asst("a1"), user("u2"), big("get_files"), asst("a2"), user("u3")];
  const out = compactHistory(msgs);
  assert.match((out[1].content as Array<{ text: string }>)[0].text, /^\[elided: list_files result from an earlier turn \(5000 chars\)/);
  assert.equal(out[4], msgs[4]);                               // 上一轮（u2）的保留
  assert.equal((msgs[1].content as Array<{ text: string }>)[0].text.length, 5000);   // 没改入参
  const two = msgs.slice(0, 4);
  assert.equal(compactHistory(two), two);                      // 不到 3 轮：原样返回
});

test("compactHistory：多一轮时，已经折叠的前缀不变（前缀缓存还能命中）", () => {
  const t3 = [user("u1"), big("a"), asst("a1"), user("u2"), big("b"), asst("a2"), user("u3")];
  const t4 = [...t3, big("c"), asst("a3"), user("u4")];
  const before = compactHistory(t3), after = compactHistory(t4);
  assert.deepEqual(after.slice(0, 4), before.slice(0, 4));    // 第 1 轮的部分完全一样
  assert.match((after[4].content as Array<{ text: string }>)[0].text, /^\[elided: b/);   // 只有第 2 轮新折叠
});

test("notesPrompt：对话模式多几条（先查再答、元数据不等于内容），做题模式只有通用说明", () => {
  assert.ok(notesPrompt("chat").includes("Metadata is not content"));
  assert.ok(!notesPrompt("task").includes("Metadata is not content"));
  assert.ok(notesPrompt("task").includes("_truncated"));
});

// ------------------------------------------------------------------ 在 pi Agent 里
const TOOLS = [{ name: "list_files", description: "list", parameters: { type: "object", properties: {} } }];
const listFiles: CallTool = async () => ({ ok: true, text: driveFiles() });

test("pi 循环：模型看到压紧并截断的结果，system prompt 后面接说明；存下来的上下文也是压紧后的", async () => {
  const seen: any[] = [];
  const r = await piRunner(fakeRegistry([[{ name: "list_files", arguments: {} }], "done"], seen))({
    mode: "chat", model: MODEL, systemPrompt: "SYS", prompt: "有哪些文件", tools: TOOLS, callTool: listFiles,
    maxSteps: 50, timeoutMs: 5000 });
  const system = seen[1].systemPrompt as string;
  const toolText = seen[1].messages.find((m: { role: string }) => m.role === "toolResult").content[0].text as string;
  assert.ok(system.startsWith("SYS\n\n\n# Tool results") && system.includes("Metadata is not content"));
  assert.ok(toolText.length <= TOOL_BUDGET && JSON.parse(toolText).files.length === 19);
  assert.equal(r.transcript.find((t) => t.role === "tool")?.text, toolText);
});
