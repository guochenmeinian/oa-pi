/** HTTP API：路由、返回格式、SSE。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "../src/api/server.js";
import { ChatManager } from "../src/store/chats.js";
import { RunStore } from "../src/store/runs.js";
import { Envs } from "../src/sandbox/envs.js";
import { MemoryDb } from "../src/store/db.js";
import { MemoryKV } from "../src/store/kv.js";
import { FakeAgent, FakeGym, hqBank, makeConfig } from "./fakes.js";

// 网页只有公司一个环境：用一家假公司，hr1 是一道能做、能判分的题
const VERIFIER = { name: "ticket created", verifier_type: "database_state", gym_name: "sn-hr-internal",
  validation_config: { query: "SELECT COUNT(*) AS count FROM tickets", expected_value: 1, comparison_type: "equals" } };

function app() {
  const config = makeConfig({ main: { provider: "x", apiKey: "k", baseUrl: "http://fake-llm", model: "fake-model" } });
  const gym = new FakeGym();
  const bank = hqBank({ selected_tools: ["create_ticket"], verifiers: [VERIFIER] });
  const agent = new FakeAgent([[["tool", "hr__create_ticket", { title: "VPN down" }], ["answer", "ok"]]]);
  const kv = new MemoryKV();
  const db = new MemoryDb();
  const envs = new Envs(db);
  const chats = new ChatManager(db, config, bank, agent.runner, kv, envs, gym.fetch);
  return buildApp({ config, bank, runs: new RunStore(db), chats, runner: agent.runner, db, kv, envs, http: gym.fetch });
}

const events = (body: string) => body.split("\n\n").filter((c) => c.startsWith("data: ") && c !== "data: [DONE]")
  .map((c) => JSON.parse(c.slice(6)));

test("health、models、tasks", async () => {
  const a = app();
  assert.equal((await a.inject("/health")).json().status, "ok");
  const models = (await a.inject("/api/v1/models")).json();
  assert.equal(models.code, 0);
  assert.deepEqual(models.data.map((m: { id: string; default: boolean }) => [m.id, m.default]), [["fake-model", true]]);
  const tasks = (await a.inject("/api/v1/tasks")).json().data;
  assert.deepEqual(tasks.tasks.map((t: { task_id: string }) => t.task_id).sort(), ["csm1", "hr1", "hr2", "it1"]);   // 外部人员出的 cal1 不在题库里
  assert.deepEqual((await a.inject("/api/v1/envs")).json().data.map((e: { domain: string }) => e.domain), ["hq"]);
  assert.equal((await a.inject("/api/v1/tasks/nope")).statusCode, 404);
  assert.equal((await a.inject("/api/v1/runs/nope")).json().detail, "run not found");
});

test("对话：建会话 → SSE 一轮 → 删除", async () => {
  const a = app();
  const created = await a.inject({ method: "POST", url: "/api/v1/chats", payload: { task_id: "hr1" } });
  const chat = created.json().data;
  assert.ok(!("history" in chat));
  assert.equal((await a.inject({ method: "POST", url: `/api/v1/chats/${chat.id}/messages`, payload: { content: " " } })).statusCode, 400);
  const r = await a.inject({ method: "POST", url: `/api/v1/chats/${chat.id}/messages`, payload: { content: "go" } });
  assert.equal(r.headers["content-type"], "text/event-stream");
  assert.ok(r.body.trimEnd().endsWith("data: [DONE]"));
  const evs = events(r.body);
  assert.deepEqual(evs.map((e) => e.type), ["step_start", "tool_start", "tool_end", "text", "step_end", "status", "verify", "message"]);
  assert.equal(evs.at(-1).message.checks.checks.length, 1);        // 做题时每轮自动跑 verifiers
  assert.equal(evs.at(-1).message.text, "ok");
  assert.equal((await a.inject(`/api/v1/chats/${chat.id}`)).json().data.messages.length, 3);   // 开始题目 + 一问一答
  assert.equal((await a.inject({ method: "DELETE", url: `/api/v1/chats/${chat.id}` })).json().code, 0);
  assert.equal((await a.inject(`/api/v1/chats/${chat.id}`)).statusCode, 404);
});

test("评测：SSE 跑一道题并保存记录", async () => {
  const a = app();
  const r = await a.inject({ method: "POST", url: "/api/v1/runs/stream", payload: { task_id: "hr1", tag: "t" } });
  const result = events(r.body).at(-1);
  assert.equal(result.type, "result");
  assert.equal(result.record.passed, true);
  const runs = (await a.inject("/api/v1/runs?tag=t")).json().data;
  assert.equal(runs[0].run_id, result.record.run_id);
});

test("网页开一批评测：后台跑完，批次报告带进度；运行可以按会话的形状回放", async () => {
  const a = app();
  const { tag } = (await a.inject({ method: "POST", url: "/api/v1/batches", payload: {} })).json().data;
  assert.match(tag, /^fake-model_\d{8}$/);
  assert.equal((await a.inject({ method: "POST", url: "/api/v1/batches", payload: { source: "nope" } })).statusCode, 400);
  let b: any;
  for (let i = 0; i < 50; i++) {
    b = (await a.inject("/api/v1/batches")).json().data.batches.find((x: { tag: string }) => x.tag === tag);
    if (b?.status === "done") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(b.status, "done");
  assert.equal(b.total, 4);                       // 公司题池 4 道（cal1 是外部人员出的，不在内）
  assert.equal(b.n, 4);
  assert.equal(b.tasks.hr1.checks, "0/1");         // 假 Agent 只有一段剧本，被先跑的那道题用掉了；hr1 有一条检查

  const chat = (await a.inject(`/api/v1/runs/${b.tasks.hr1.run_id}/chat`)).json().data;
  assert.equal(chat.readonly, true);
  assert.equal(chat.tag, tag);
  assert.deepEqual(chat.messages.map((m: { role: string }) => m.role), ["event", "user", "assistant"]);
  assert.ok(Array.isArray(chat.messages[2].calls));
  assert.equal(chat.checks.checks.length, 1);
  assert.equal(chat.verifiers[0].name, "ticket created");
  assert.equal((await a.inject("/api/v1/runs/nope/chat")).statusCode, 404);
});
