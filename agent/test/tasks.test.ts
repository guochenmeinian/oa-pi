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
