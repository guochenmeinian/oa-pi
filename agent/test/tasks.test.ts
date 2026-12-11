/** 题目详情里种子库的表和行数、题目里的用户身份。 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TaskBank, userOf } from "../src/sandbox/tasks.js";

test("seedTables 数多行 INSERT", () => {
  const dir = mkdtempSync(join(tmpdir(), "oa-gym-"));
  mkdirSync(join(dir, "gym", "dbs", "hr"), { recursive: true });
  writeFileSync(join(dir, "gym", "dbs", "hr", "s.sql"),
    "-- header\nINSERT INTO user (id, name) VALUES\n(1, 'a'),\n(2, 'b');\n"
    + 'INSERT INTO "groups" ("id") VALUES (1);\nINSERT INTO empty_table (id) VALUES\n;\n');
  const bank = new TaskBank(dir);
  assert.deepEqual(bank.seedTables("hr/s.sql"), [["user", 2], ["groups", 1], ["empty_table", 0]]);
  assert.deepEqual(bank.seedTables("missing.sql"), []);
});

test("userOf：先 user_info，再 context 邮箱，再 JWT", () => {
  assert.deepEqual(userOf({ mcp_server_name: "s", mcp_server_url: "", context: { "x-user-email": "a@x.com" },
    user_info: { name: "Ann Lee", email: "ann@x.com" } }), { name: "Ann Lee", email: "ann@x.com" });
  assert.deepEqual(userOf({ mcp_server_name: "s", mcp_server_url: "", context: { " x-user-email": "jose@sn.com" } }),
    { name: "", email: "jose@sn.com" });
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6ImpAYy5jb20iLCJuYW1lIjoiSiBTIn0.sig";   // {"email":"j@c.com","name":"J S"}
  assert.deepEqual(userOf({ mcp_server_name: "s", mcp_server_url: "", context: { "x-auth-token": jwt } }), { name: "J S", email: "j@c.com" });
  assert.equal(userOf({ mcp_server_name: "s", mcp_server_url: "", context: { "x-access-token": "tok_306099600e3ecd5e" } }), null);
});

test("只有 token 时到种子库的用户表里认人", () => {
  const dir = mkdtempSync(join(tmpdir(), "oa-gym-"));
  mkdirSync(join(dir, "gym", "dbs", "hr"), { recursive: true });
  writeFileSync(join(dir, "gym", "dbs", "hr", "s.sql"),
    "INSERT INTO user (user_id, first_name, last_name, email, static_token, created_at) VALUES\n"
    + "(1, 'Sarah', 'O''Chen', 'sarah.chen@techcorp.com', 'hr_token_sarah_chen_001', datetime('2024-01-15 09:00:00')),\n"
    + "(2, 'Bob', 'Lee', 'bob@x.com', 'hr_token_bob_002', datetime('now'));\n");
  const bank = new TaskBank(dir);
  assert.deepEqual(bank.userOf({ mcp_server_name: "s", mcp_server_url: "", seed_database_file: "hr/s.sql",
    context: { "x-access-token": "hr_token_bob_002" } }), { name: "Bob Lee", email: "bob@x.com" });
  assert.deepEqual(bank.seedUser("hr/s.sql", "hr_token_sarah_chen_001"), { name: "Sarah O'Chen", email: "sarah.chen@techcorp.com" });
  assert.equal(bank.seedUser("hr/s.sql", "nobody_token_xyz"), null);
});

test("同名 verifier 按官方语义：后者覆盖前者，位置留在第一次出现处", async () => {
  const { effectiveVerifiers } = await import("../src/sandbox/tasks.js");
  const v = (name: string, q: string) => ({ verifier_type: "database_state", name, validation_config: { query: q, expected_value: 1 } });
  const out = effectiveVerifiers([v("a", "q1"), v("b", "q2"), v("a", "q3"), v("b", "q4"), v("", "q5")]);
  assert.deepEqual(out.map((x) => [x.name, x.validation_config?.query]), [["a", "q3"], ["b", "q4"], ["", "q5"]]);
});

test("gym_name 不在配置里的 verifier 跳过（官方 continue，不计入）", async () => {
  const { effectiveVerifiers } = await import("../src/sandbox/tasks.js");
  const out = effectiveVerifiers([
    { verifier_type: "database_state", name: "a", gym_name: "x", validation_config: {} },
    { verifier_type: "database_state", name: "a", gym_name: "missing", validation_config: {} },
  ], ["x"]);
  assert.equal(out.length, 1);
  assert.equal(out[0].gym_name, "x");
});

test("质检有标记的题不加载", () => {
  const dir = mkdtempSync(join(tmpdir(), "oa-gym-"));
  mkdirSync(join(dir, "gym", "tasks"), { recursive: true });
  const row = (id: string) => JSON.stringify({ task_id: id, domain: "hr", system_prompt: "", user_prompt: "", selected_tools: [],
    restricted_tools: [], gym_servers_config: [], verifiers: [] });
  writeFileSync(join(dir, "gym", "tasks", "hr.jsonl"), [row("t1"), row("t2"), row("t3")].join("\n"));
  writeFileSync(join(dir, "gym", "task_flags.json"), JSON.stringify({ t1: [], t2: ["sql_error"] }));
  assert.deepEqual([...new TaskBank(dir).load().keys()], ["t1", "t3"]);
});
