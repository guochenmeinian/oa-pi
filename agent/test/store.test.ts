/**
 * 存储：KV 语义和锁（Redis）；会话 / 评测记录、环境登记（Postgres）——会话的库重启后接回、一直保留，评测崩了由回收器删库。
 * 用 MemoryKV / MemoryDb + 可快进的时钟，不需要真的 Redis 和 Postgres；正式实现和它们是同一个接口。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { runTask } from "../src/harness/run.js";
import { Envs, reap } from "../src/sandbox/envs.js";
import { TaskBank, type Task } from "../src/sandbox/tasks.js";
import { ChatManager } from "../src/store/chats.js";
import { MemoryKV, withLock } from "../src/store/kv.js";
import { MemoryDb } from "../src/store/db.js";
import { RunStore } from "../src/store/runs.js";
import { Clock, FakeAgent, FakeGym, makeConfig, makeTask, MODEL } from "./fakes.js";

class StubBank extends TaskBank {
  override get(id: string): Task | undefined { return id === "task_fake_1" ? makeTask() : undefined; }
  override knownServers(): Record<string, string> { return { "gym-itsm-mcp": "http://fake-itsm:8006" }; }
}

test("KV：NX、过期、比较后删除", async () => {
  const clock = new Clock();
  const kv = new MemoryKV(clock.now);
  assert.equal(await kv.set("a", "1", { px: 1000, nx: true }), true);
  assert.equal(await kv.set("a", "2", { nx: true }), false);         // 已存在，NX 不写
  clock.advance(600);
  assert.equal(await kv.get("a"), "1");
  clock.advance(500);
  assert.equal(await kv.exists("a"), false);                         // 过期
  await kv.set("b", "tok1");
  assert.equal(await kv.delIfEquals("b", "tok2"), false);
  assert.equal(await kv.delIfEquals("b", "tok1"), true);
});

test("锁：同一把锁同时只能拿一次，过期后自动释放", async () => {
  const clock = new Clock();
  const kv = new MemoryKV(clock.now);
  const busy = () => new Error("busy");
  let inner: unknown;
  await withLock(kv, "L", 1000, busy, async () => {
    inner = await withLock(kv, "L", 1000, busy, async () => "got it").catch((e: Error) => e.message);
  });
  assert.equal(inner, "busy");
  assert.equal(await withLock(kv, "L", 1000, busy, async () => "free again"), "free again");
  // 持锁的进程“崩了”（没释放）：过期后别人能拿到
  await kv.set("L", "dead-owner", { px: 1000 });
  clock.advance(1001);
  assert.equal(await withLock(kv, "L", 1000, busy, async () => "after expiry"), "after expiry");
  // 上一个进程留下、还没过期的锁（重新部署时那一轮被打断）：直接接管
  await kv.set("L", "old-process:token", { px: 60_000 });
  assert.equal(await withLock(kv, "L", 1000, busy, async () => "taken over"), "taken over");
});

function world() {
  const clock = new Clock();
  const kv = new MemoryKV(clock.now);
  const gym = new FakeGym();
  const bank = new StubBank("/nonexistent");
  const db = new MemoryDb();
  const envs = new Envs(db, clock.now);
  const agent = new FakeAgent([
    [["tool", "create_ticket", { title: "VPN down" }], ["answer", "Created ticket 1."]],
    [["tool", "create_ticket", { title: "Printer" }], ["answer", "Created ticket 2."]],
  ]);
  /** 每次调用相当于起一个新进程：内存全新，Postgres（db）、Redis（kv）和 gym 还是同一个 */
  const boot = () => new ChatManager(db, makeConfig(), bank, agent.runner, kv, envs, gym.fetch);
  return { clock, kv, db, gym, bank, envs, agent, boot };
}

test("服务重启后，会话按登记接回原来的库继续对话", async () => {
  const w = world();
  const before = w.boot();
  const c = await before.create({ task_id: "task_fake_1" }, MODEL);
  await before.send(c.id, "first", MODEL, () => {});
  const [dbId] = Object.values((await w.envs.get(c.id))!.databases);
  before.close();                                                    // 进程退出：不删库

  const after = w.boot();
  const m = await after.send(c.id, "second", MODEL, () => {});
  assert.equal(m.text, "Created ticket 2.");
  assert.equal(w.gym.dbs.size, 1);                                   // 没有建新库
  assert.equal(w.gym.dbs.get(dbId)!.tickets, 2);                     // 两张工单在同一个库里
  assert.equal(w.agent.seen[1].history.length, 3);                   // 上下文也接上了
});

test("会话的库不过期：放多久都不回收，删会话时才删库", async () => {
  const w = world();
  const mgr = w.boot();
  const c = await mgr.create({ task_id: "task_fake_1" }, MODEL);
  w.clock.advance(30 * 24 * 3600_000);                               // 一个月没动
  assert.equal(await reap(w.envs, w.bank, w.gym.fetch), 0);
  const m = await mgr.send(c.id, "still here", MODEL, () => {});
  assert.equal(m.text, "Created ticket 1.");
  assert.equal(w.gym.dbs.size, 1);
  await mgr.delete(c.id);
  assert.equal(w.gym.dbs.size, 0);
  assert.equal(await w.envs.get(c.id), null);
});

test("库已经不在了（gym 容器重建过）：按种子库重建，再把之前的写操作重放一遍", async () => {
  const w = world();
  const before = w.boot();
  const c = await before.create({ task_id: "task_fake_1" }, MODEL);
  await before.send(c.id, "first", MODEL, () => {});               // 建了工单 VPN down
  const [oldDb] = Object.values((await w.envs.get(c.id))!.databases);
  w.gym.dbs.clear();                                                 // gym 重建，库全没了
  const after = w.boot();
  const m = await after.send(c.id, "second", MODEL, () => {});      // 再建一张 Printer
  assert.equal(m.text, "Created ticket 2.");
  const [newDb] = Object.values((await w.envs.get(c.id))!.databases);
  assert.notEqual(newDb, oldDb);
  assert.ok(!w.gym.dbs.has(oldDb));                                  // 没有因为 MCP 调用悄悄在旧 id 上建出空库
  assert.deepEqual(w.gym.dbs.get(newDb)!.titles, ["VPN down", "Printer"]);   // 重放的 + 这一轮的
  const chat = await after.get(c.id);
  assert.ok(chat.messages.some((x) => x.kind === "rebuild" && x.text === "库已重建，重放写操作 1/1"));
  assert.equal((m.calls as unknown[]).length, 1);                    // 这一轮的调用记录里没有重放的
});

test("评测：跑完删登记；中途崩了由回收器删库", async () => {
  const w = world();
  const rec = await runTask({ config: makeConfig(), bank: w.bank, runner: new FakeAgent([[["answer", "ok"]]]).runner,
    http: w.gym.fetch, envs: w.envs }, makeTask(), MODEL);
  assert.equal(await w.envs.get(rec.run_id), null);
  // 模拟评测进程在跑题中途被杀：库建了、登记了，但没走到 teardown
  await w.envs.put({ id: "deadbeef".repeat(4), kind: "run", task_id: "task_fake_1",
    databases: { "gym-itsm-mcp": "db_orphan" }, created_at: "" }, 1000);
  w.gym.dbs.set("db_orphan", { tickets: 0, titles: [] });
  assert.equal(await reap(w.envs, w.bank, w.gym.fetch), 0);       // 登记还没到期，不动
  w.clock.advance(1001);
  assert.equal(await reap(w.envs, w.bank, w.gym.fetch), 1);
  assert.ok(!w.gym.dbs.has("db_orphan"));
});

test("会话存储：消息只追加，工具调用拆成行；评测和会话在同一张表里", async () => {
  const w = world();
  const mgr = w.boot();
  const c = await mgr.create({ task_id: "task_fake_1" }, MODEL);
  await mgr.send(c.id, "first", MODEL, () => {});
  await mgr.send(c.id, "second", MODEL, () => {});
  const s = (await w.db.getSession(c.id))!;
  assert.deepEqual(s.messages.map((m) => m.role), ["event", "user", "assistant", "user", "assistant"]);
  assert.equal(s.head.turns, 2);
  assert.deepEqual(w.db.toolCalls.filter((x) => x.session_id === c.id).map((x) => [x.message_seq, x.tool]),
    [[2, "create_ticket"], [4, "create_ticket"]]);                   // 每条消息的调用只记一次
  const runs = new RunStore(w.db);
  const rec = await runTask({ config: makeConfig(), bank: w.bank, runner: new FakeAgent([[["answer", "ok"]]]).runner,
    http: w.gym.fetch, store: runs }, makeTask(), MODEL, { tag: "t1" });
  assert.equal((await mgr.list()).length, 1);                        // 会话列表里没有评测
  assert.deepEqual((await runs.list()).map((r) => r.run_id), [rec.run_id]);
  assert.equal((await runs.get(rec.run_id))!.answer, "ok");
  assert.equal(await runs.get(c.id), null);                          // 会话不会被当成评测读出来
});
