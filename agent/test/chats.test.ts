/** 对话：建库 → 多轮（history 原样传回、库一直保留）→ 检查 → 重置 → 删除。 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TaskBank, type Task } from "../src/sandbox/tasks.js";
import { ChatError, ChatManager } from "../src/store/chats.js";
import { Leases } from "../src/sandbox/leases.js";
import { MemoryKV } from "../src/store/kv.js";
import { FakeAgent, FakeGym, makeConfig, makeTask, MODEL } from "./fakes.js";

class StubBank extends TaskBank {
  override get(id: string): Task | undefined { return id === "task_fake_1" ? makeTask() : undefined; }
}

function setup(script: ConstructorParameters<typeof FakeAgent>[0]) {
  const gym = new FakeGym();
  const agent = new FakeAgent(script);
  const kv = new MemoryKV();
  const mgr = new ChatManager(mkdtempSync(join(tmpdir(), "oa-chats-")), makeConfig(), new StubBank("/nonexistent"), agent.runner,
    kv, new Leases(kv, 60_000), gym.fetch);
  return { gym, agent, mgr, kv };
}

test("多轮对话保留库和上下文", async () => {
  const { gym, agent, mgr } = setup([
    [["tool", "create_ticket", { title: "VPN down" }], ["answer", "Created ticket 1."]],
    [["tool", "create_ticket", { title: "Printer" }], ["answer", "Created ticket 2."]],
    [["answer", "fresh start"]],
  ]);
  let c = await mgr.create({ task_id: "task_fake_1" }, MODEL);
  assert.deepEqual(c.tools, ["create_ticket"]);
  assert.ok(c.draft.startsWith("Create a ticket") && (await mgr.public(c)).live);

  const events: Array<Record<string, unknown>> = [];
  const m1 = await mgr.send(c.id, "Create a ticket titled 'VPN down'.", MODEL, (e) => events.push(e));
  const m2 = await mgr.send(c.id, "One more for the printer.", MODEL, (e) => events.push(e));
  assert.deepEqual([m1.text, m2.text], ["Created ticket 1.", "Created ticket 2."]);
  // 每条回答只带本轮的工具调用
  assert.deepEqual((m2.calls as Array<{ args: { title: string } }>).map((x) => x.args.title), ["Printer"]);
  // 第二轮收到第一轮结束时的完整上下文
  assert.deepEqual(agent.seen[1].history, [
    { role: "user", text: "Create a ticket titled 'VPN down'." },
    { role: "tool", text: '{"success":true,"id":1}' },
    { role: "assistant", text: "Created ticket 1." }]);
  const types = new Set(events.map((e) => e.type));
  assert.ok(["step_start", "text", "tool_start", "step_end"].every((t) => types.has(t)));
  assert.equal(events[0].run_id, c.id);
  // 同一个库：两张工单都在
  assert.equal([...gym.dbs.values()][0].tickets, 2);

  const saved = mgr.get(c.id);
  assert.deepEqual(saved.messages.map((m) => m.role), ["user", "assistant", "user", "assistant"]);
  assert.equal(saved.draft, "");
  assert.equal((await mgr.list())[0].turns, 2);

  const checks = await mgr.check(c.id);
  assert.equal(checks!.passed, false);
  assert.equal(checks!.checks[0].actual, 2);                     // 题目要求恰好 1 张

  c = await mgr.reset(c.id);
  assert.deepEqual(c.history, []);
  assert.equal(c.messages.at(-1)!.role, "event");
  assert.equal(gym.dropped.length, 1);
  await mgr.send(c.id, "hi", MODEL, () => {});
  assert.deepEqual(agent.seen[2].history, []);

  await mgr.delete(c.id);
  assert.equal(gym.dbs.size, 0);
  assert.deepEqual(await mgr.list(), []);
});

test("Agent 出错时不污染上下文；非法 id", async () => {
  const { mgr } = setup([[["fail", "agent error: boom"]]]);
  const c = await mgr.create({ task_id: "task_fake_1" }, MODEL);
  const m = await mgr.send(c.id, "go", MODEL, () => {});
  assert.equal(m.error, "agent error: boom");
  assert.deepEqual(mgr.get(c.id).history, []);

  assert.throws(() => mgr.get("../../etc/passwd"), ChatError);
  await assert.rejects(mgr.create({ task_id: "nope" }, MODEL), (e: unknown) => e instanceof ChatError && e.status === 404);
});
