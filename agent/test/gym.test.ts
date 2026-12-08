/** 判分取值与比较：必须和官方 verifier 的口径一致，否则分数不可比。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { compare, contextHeaders, extractValue, GymServer, parseRpc } from "../src/sandbox/gym.js";
import { FakeGym } from "./fakes.js";

test("extractValue 按官方规则取值", () => {
  assert.equal(extractValue({ data: [{ count: 3 }] }), 3);                          // 单行单列 → 标量
  assert.deepEqual(extractValue({ data: [{ a: 1, b: 2 }] }), { a: 1, b: 2 });       // 单行多列 → 对象
  assert.deepEqual(extractValue({ data: [{ a: 1 }, { a: 2 }] }), [{ a: 1 }, { a: 2 }]);
  assert.equal(extractValue({ rows: [[7]] }), 7);
  assert.deepEqual(extractValue({ data: [] }), []);
  assert.equal(extractValue({ result: "x" }), "x");
  assert.deepEqual(extractValue({ data: [[7]] }), [7]);                             // 只有 rows 分支会拆 [[v]]
  assert.equal(extractValue({ content: [{ type: "text", text: "t" }] }), "t");
  assert.equal(extractValue(null), null);
});

test("compare 和官方一样严格", () => {
  assert.ok(compare(1, 1, "equals"));
  assert.ok(!compare(1, "1", "equals"));                 // 类型不同就不等
  assert.ok(compare(1, "1", "equals", true));            // 宽松比较只用来发现坏题
  assert.ok(compare(5, 3, "greater_than") && compare(2, 3, "less_than"));
  assert.ok(compare("ticket VPN down", "VPN", "contains"));
  assert.ok(!compare(12, 1, "contains"));                // 1 in "12" 在 Python 里是 TypeError → 不通过
  assert.ok(compare(12, "1", "contains"));
  assert.ok(compare({ a: null, b: "x" }, "{'a': None, 'b': 'x'}", "contains"));   // str(dict) 是 Python repr
  assert.ok(compare(true, 0, "greater_than"));          // True > 0
  assert.ok(compare("b", "a", "greater_than"));
  assert.ok(!compare(null, 3, "greater_than"));          // Python 里 None > 3 是 TypeError → False
  assert.ok(!compare("5", 3, "greater_than"));
  assert.ok(compare({ a: [1, 2] }, { a: [1, 2] }, "equals"));
  assert.ok(compare(true, 1, "equals"));                 // Python 里 True == 1
  assert.ok(!compare(1, 1, "weird"));
});

test("context 变成 x-* 请求头", () => {
  assert.deepEqual(contextHeaders({ hr_token_access: "t1", "x-custom": "v" }), { "x-hr-token-access": "t1", "x-custom": "v" });
});

test("parseRpc 认 JSON 和 SSE", () => {
  assert.equal(parseRpc('{"id": 1, "result": {}}').result !== undefined, true);
  assert.equal((parseRpc('event: message\ndata: {"id": 2, "result": {"x": 1}}\n\n').result as { x: number }).x, 1);
  assert.throws(() => parseRpc("<html>"));
});

for (const sse of [false, true]) {
  test(`GymServer 完整往返（${sse ? "SSE" : "JSON"}）`, async () => {
    const gym = new FakeGym(sse);
    const srv = new GymServer("gym-itsm-mcp", "http://fake", null, { itsm_token: "tok" }, gym.fetch);
    const db = await srv.seed();
    await srv.initialize();
    assert.deepEqual((await srv.listTools()).map((t) => t.name), ["create_ticket", "Delete-All"]);
    assert.ok((await srv.callTool("create_ticket", { title: "a" })).ok);
    const bad = await srv.callTool("create_ticket", {});
    assert.ok(!bad.ok && bad.text.includes("required"));
    assert.equal(await srv.sql("SELECT 1"), 1);
    await srv.drop();
    assert.deepEqual(gym.dropped, [db]);
    // 每个 MCP 请求都带上了库 id、用户上下文和会话 id
    const last = gym.headersSeen.at(-1)!;
    assert.equal(last["x-database-id"], db);
    assert.equal(last["x-itsm-token"], "tok");
    assert.equal(last["mcp-session-id"], "s1");
  });
}
