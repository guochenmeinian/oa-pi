/** HTTP API：路由、返回格式、SSE。 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildApp } from "../src/api/server.js";
import { TaskBank, type Task } from "../src/sandbox/tasks.js";
import { ChatManager } from "../src/store/chats.js";
import { RunStore } from "../src/store/runs.js";
import { Leases } from "../src/sandbox/leases.js";
import { MemoryKV } from "../src/store/kv.js";
import { FakeAgent, FakeGym, makeConfig, makeTask } from "./fakes.js";

class StubBank extends TaskBank {
  override load() { return new Map([["task_fake_1", makeTask()]]); }
  override get(id: string): Task | undefined { return this.load().get(id); }
}

function app() {
  const config = makeConfig({ main: { provider: "x", apiKey: "k", baseUrl: "http://fake-llm", model: "fake-model" } });
  const gym = new FakeGym();
  const bank = new StubBank("/nonexistent");
  const agent = new FakeAgent([[["tool", "create_ticket", { title: "VPN down" }], ["answer", "ok"]]]);
  const dir = mkdtempSync(join(tmpdir(), "oa-api-"));
  const kv = new MemoryKV();
  const leases = new Leases(kv, 60_000);
  const chats = new ChatManager(join(dir, "chats"), config, bank, agent.runner, kv, leases, gym.fetch);
  return buildApp({ config, bank, runs: new RunStore(join(dir, "runs")), chats, runner: agent.runner, kv, leases, http: gym.fetch });
}

const events = (body: string) => body.split("\n\n").filter((c) => c.startsWith("data: ") && c !== "data: [DONE]")
  .map((c) => JSON.parse(c.slice(6)));

test("health、models、tasks", async () => {
  const a = app();
  assert.equal((await a.inject("/health")).json().status, "ok");
  const models = (await a.inject("/api/v1/models")).json();
  assert.equal(models.code, 0);
  assert.deepEqual(models.data.map((m: { id: string; default: boolean }) => [m.id, m.default]), [["fake-model", true]]);
  const tasks = (await a.inject("/api/v1/tasks?domain=itsm")).json().data;
  assert.equal(tasks.tasks[0].task_id, "task_fake_1");
  assert.equal((await a.inject("/api/v1/tasks/nope")).statusCode, 404);
  assert.equal((await a.inject("/api/v1/runs/nope")).json().detail, "run not found");
});

test("对话：建会话 → SSE 一轮 → 删除", async () => {
  const a = app();
  const created = await a.inject({ method: "POST", url: "/api/v1/chats", payload: { task_id: "task_fake_1" } });
  const chat = created.json().data;
  assert.equal(chat.live, true);
  assert.ok(!("history" in chat));
  assert.equal((await a.inject({ method: "POST", url: `/api/v1/chats/${chat.id}/messages`, payload: { content: " " } })).statusCode, 400);
  const r = await a.inject({ method: "POST", url: `/api/v1/chats/${chat.id}/messages`, payload: { content: "go" } });
  assert.equal(r.headers["content-type"], "text/event-stream");
  assert.ok(r.body.trimEnd().endsWith("data: [DONE]"));
  const evs = events(r.body);
  assert.deepEqual(evs.map((e) => e.type), ["step_start", "tool_start", "tool_end", "text", "step_end", "message"]);
  assert.equal(evs.at(-1).message.text, "ok");
  assert.equal((await a.inject(`/api/v1/chats/${chat.id}`)).json().data.messages.length, 2);
  assert.equal((await a.inject({ method: "DELETE", url: `/api/v1/chats/${chat.id}` })).json().code, 0);
  assert.equal((await a.inject(`/api/v1/chats/${chat.id}`)).statusCode, 404);
});

test("评测：SSE 跑一道题并保存记录", async () => {
  const a = app();
  const r = await a.inject({ method: "POST", url: "/api/v1/runs/stream", payload: { task_id: "task_fake_1", tag: "t" } });
  const result = events(r.body).at(-1);
  assert.equal(result.type, "result");
  assert.equal(result.record.passed, true);
  const runs = (await a.inject("/api/v1/runs?tag=t")).json().data;
  assert.equal(runs[0].run_id, result.record.run_id);
});
