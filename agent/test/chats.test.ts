/** 对话：建库 → 多轮（history 原样传回、库一直保留）→ 检查 → 重置 → 删除。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { TaskBank, type Task } from "../src/sandbox/tasks.js";
import { ChatError, ChatManager, writesSinceReset } from "../src/store/chats.js";
import { Envs } from "../src/sandbox/envs.js";
import { MemoryDb } from "../src/store/db.js";
import { MemoryKV } from "../src/store/kv.js";
import { FakeAgent, FakeGym, makeConfig, makeTask, MODEL } from "./fakes.js";
import type { TurnRunner } from "../src/harness/loop.js";

class StubBank extends TaskBank {
  override get(id: string): Task | undefined { return id === "task_fake_1" ? makeTask() : undefined; }
  override envTask(domain: string, identity = 0): Task | null {
    if (domain !== "itsm" || identity > 1) return null;
    return makeTask({ task_id: "env:itsm", user_prompt: "", selected_tools: [], restricted_tools: [], verifiers: [],
      servers: [{ ...makeTask().servers[0], context: { itsm_token: `tok_${identity + 1}` } }] });
  }
}

function setup(script: ConstructorParameters<typeof FakeAgent>[0]) {
  const gym = new FakeGym();
  const agent = new FakeAgent(script);
  const kv = new MemoryKV();
  const db = new MemoryDb();
  const mgr = new ChatManager(db, makeConfig(), new StubBank("/nonexistent"), agent.runner, kv, new Envs(db), gym.fetch);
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
  assert.ok(c.draft.startsWith("Create a ticket"));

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

  const saved = await mgr.get(c.id);
  assert.deepEqual(saved.messages.map((m) => m.role), ["event", "user", "assistant", "user", "assistant"]);
  assert.equal(saved.messages[2].checks.checks[0].actual, 1);      // 做题的第一句（题目指令）自动跑 verifiers
  assert.equal(saved.messages[4].checks, null);                     // 之后接着聊不再判分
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
  assert.deepEqual((await mgr.get(c.id)).history, []);

  await assert.rejects(mgr.get("../../etc/passwd"), ChatError);
  await assert.rejects(mgr.create({ task_id: "nope" }, MODEL), (e: unknown) => e instanceof ChatError && e.status === 404);
});

test("环境会话：全部工具、没有 verifier；换身份不动库；选题后按题目重建", async () => {
  const { gym, mgr } = setup([
    [["tool", "create_ticket", { title: "free" }], ["answer", "done"]],
    [["answer", "as task"]],
  ]);
  let c = await mgr.create({ domain: "itsm" }, MODEL);
  assert.equal(c.task_id, null);
  assert.deepEqual(c.tools, ["Delete-All", "create_ticket"]);       // 环境里是服务的全部工具
  assert.equal(c.draft, "");
  const m = await mgr.send(c.id, "make one", MODEL, () => {});
  assert.equal(m.checks, null);                                     // 自由提问没有 verifier
  assert.equal(c.title || (await mgr.get(c.id)).title, "make one");
  await assert.rejects(mgr.check(c.id), (e: unknown) => e instanceof ChatError && e.status === 409);

  const db = [...gym.dbs.keys()][0];
  c = await mgr.setIdentity(c.id, 1);
  assert.equal(c.identity, 1);
  assert.deepEqual([...gym.dbs.keys()], [db]);                      // 库没换
  assert.equal(gym.dbs.get(db)!.tickets, 1);
  assert.deepEqual(c.history, []);                                  // 换了人：上一个人的对话不带进模型上下文
  await mgr.send(c.id, "who am i", MODEL, () => {});
  assert.equal(gym.headersSeen.at(-1)!["x-itsm-token"], "tok_2");

  c = await mgr.startTask(c.id, "task_fake_1");
  assert.equal(c.task_id, "task_fake_1");
  assert.deepEqual(c.history, []);
  assert.deepEqual(c.tools, ["create_ticket"]);
  assert.ok(c.draft.startsWith("Create a ticket"));
  assert.equal(gym.dropped[0], db);                                 // 旧库删掉，按题目新建
  assert.equal([...gym.dbs.values()][0].tickets, 0);
  assert.equal(c.messages.at(-1)!.kind, "task");
  await assert.rejects(mgr.setIdentity(c.id, 0), (e: unknown) => e instanceof ChatError && e.status === 409);
});

test("对话一律 team：带公司上下文、chat 模式", async () => {
  const { agent, mgr } = setup([[["answer", "one"]]]);
  const c = await mgr.create({ domain: "itsm" }, MODEL);
  await mgr.assertCanSend(c.id);
  await mgr.send(c.id, "hi", MODEL, () => {});
  assert.equal(agent.seen[0].mode, "chat");
});

test("重放范围：从上一次建库（做题 / 手动重置）开始；之前的重建不算；只要成功的写操作，带当时的身份", () => {
  const call = (tool: string, ok = true, extra = {}) => ({ seq: 0, turn: 1, tool, args: { t: tool }, ok, ms: 0, result: "", ...extra });
  const msgs: Array<Record<string, any>> = [
    { role: "assistant", identity: 0, calls: [call("create_ticket")] },
    { role: "event", kind: "reset", text: "已重置：重新建库，清空上下文" },
    { role: "assistant", identity: 0, calls: [call("get_ticket"), call("create_ticket"), call("update_ticket", false)] },
    { role: "event", kind: "identity", identity: 2, text: "切换身份：Tom" },
    { role: "assistant", identity: 2, calls: [call("delete_ticket", true, { rejected: true }), call("assign_ticket")] },
    { role: "event", kind: "rebuild", text: "库已重建，重放写操作 3/3" },
    { role: "assistant", calls: [call("close_ticket")] },
  ];
  assert.deepEqual(writesSinceReset(msgs, 5).map((w) => [w.tool, w.identity]),
    [["create_ticket", 0], ["assign_ticket", 2], ["close_ticket", 5]]);
});

test("停机时正在跑的一轮存成中断记录：已调的工具、分派、库改动都在；之后这一轮跑完也不再重复记录", async () => {
  const gym = new FakeGym();
  const db = new MemoryDb();
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  let called!: () => void;
  const wrote = new Promise<void>((r) => { called = r; });
  const runner: TurnRunner = async (req) => {
    req.onEvent?.({ type: "delegate_start", id: "d1", agent: "itsm", label: "IT", step: 1, task: "Open a ticket", context: {} } as never);
    await req.callTool("create_ticket", { title: "VPN down" }, 1, { agent: "itsm", id: "d1" });
    called();
    await hold;                                         // 模拟检查 agent 还在跑时服务被停
    return { answer: "late", error: "", steps: 1, usage: [], transcript: [], messages: [] };
  };
  const mgr = new ChatManager(db, makeConfig(), new StubBank("/nonexistent"), runner, new MemoryKV(), new Envs(db), gym.fetch);
  const c = await mgr.create({ task_id: "task_fake_1" }, MODEL);
  const sending = mgr.send(c.id, "Create a ticket titled 'VPN down'.", MODEL, () => {});
  await wrote;
  await mgr.interrupt();

  let saved = await mgr.get(c.id);
  const m = saved.messages.at(-1)!;
  assert.equal(m.role, "assistant");
  assert.match(m.error, /没跑完/);
  assert.deepEqual(m.calls.map((x: { tool: string; delegation: string }) => [x.tool, x.delegation]), [["create_ticket", "d1"]]);
  assert.deepEqual(m.delegations.map((d: { id: string; task: string; status: string }) => [d.id, d.task, d.status]), [["d1", "Open a ticket", "failed"]]);
  assert.equal(m.transcript[0].toolCalls[0].name, "delegate");

  release();
  await sending;
  saved = await mgr.get(c.id);
  assert.equal(saved.messages.filter((x) => x.role === "assistant").length, 1);
});
