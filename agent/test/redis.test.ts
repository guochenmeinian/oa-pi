/**
 * Redis 相关：KV 语义、锁、环境租约（重启后接回、闲置过期后回收）。
 * 用 MemoryKV + 可快进的时钟，不需要真的 Redis；RedisKV 和它实现同一个接口，命令语义一致。
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runTask } from "../src/harness/run.js";
import { Leases, reap } from "../src/sandbox/leases.js";
import { TaskBank, type Task } from "../src/sandbox/tasks.js";
import { ChatError, ChatManager } from "../src/store/chats.js";
import { MemoryKV, withLock } from "../src/store/kv.js";
import { Clock, FakeAgent, FakeGym, makeConfig, makeTask, MODEL } from "./fakes.js";

class StubBank extends TaskBank {
  override get(id: string): Task | undefined { return id === "task_fake_1" ? makeTask() : undefined; }
}

test("KV：NX、过期、续期、比较后删除", async () => {
  const clock = new Clock();
  const kv = new MemoryKV(clock.now);
  assert.equal(await kv.set("a", "1", { px: 1000, nx: true }), true);
  assert.equal(await kv.set("a", "2", { nx: true }), false);         // 已存在，NX 不写
  assert.equal(await kv.pttl("a"), 1000);
  clock.advance(600);
  assert.equal(await kv.pexpire("a", 1000), true);                   // 续期：从现在起再 1000
  clock.advance(600);
  assert.equal(await kv.get("a"), "1");
  clock.advance(500);
  assert.equal(await kv.exists("a"), false);                         // 过期
  assert.equal(await kv.pexpire("a", 1000), false);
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
});

function world() {
  const clock = new Clock();
  const kv = new MemoryKV(clock.now);
  const gym = new FakeGym();
  const bank = new StubBank("/nonexistent");
  const leases = new Leases(kv, 60_000);
  const dir = mkdtempSync(join(tmpdir(), "oa-redis-"));
  const agent = new FakeAgent([
    [["tool", "create_ticket", { title: "VPN down" }], ["answer", "Created ticket 1."]],
    [["tool", "create_ticket", { title: "Printer" }], ["answer", "Created ticket 2."]],
  ]);
  /** 每次调用相当于起一个新进程：内存全新，Redis（kv）和 gym 还是同一个 */
  const boot = () => new ChatManager(dir, makeConfig(), bank, agent.runner, kv, leases, gym.fetch);
  return { clock, kv, gym, bank, leases, agent, boot };
}

test("服务重启后，会话按租约接回原来的库继续对话", async () => {
  const w = world();
  const before = w.boot();
  const c = await before.create({ task_id: "task_fake_1" }, MODEL);
  await before.send(c.id, "first", MODEL, () => {});
  const [dbId] = Object.values((await w.leases.get(c.id))!.databases);
  before.close();                                                    // 进程退出：不删库

  const after = w.boot();
  assert.equal((await after.list())[0].live, true);
  const m = await after.send(c.id, "second", MODEL, () => {});
  assert.equal(m.text, "Created ticket 2.");
  assert.equal(w.gym.dbs.size, 1);                                   // 没有建新库
  assert.equal(w.gym.dbs.get(dbId)!.tickets, 2);                     // 两张工单在同一个库里
  assert.equal(w.agent.seen[1].history.length, 3);                   // 上下文也接上了
});

test("闲置超过 TTL：租约过期 → 会话失效 → 回收器删库", async () => {
  const w = world();
  const mgr = w.boot();
  const c = await mgr.create({ task_id: "task_fake_1" }, MODEL);
  w.clock.advance(59_000);
  await mgr.send(c.id, "still here", MODEL, () => {});             // 用一次就续期
  w.clock.advance(59_000);
  assert.equal((await mgr.list())[0].live, true);
  w.clock.advance(2_000);                                            // 距离上次使用 61 秒 > 60 秒
  assert.equal((await mgr.list())[0].live, false);
  await assert.rejects(mgr.send(c.id, "hello?", MODEL, () => {}), (e: unknown) => e instanceof ChatError && e.status === 409);
  assert.equal(w.gym.dbs.size, 1);                                   // 过期不等于已删：库还在，等回收器
  assert.equal(await reap(w.leases, w.bank, w.gym.fetch), 1);
  assert.equal(w.gym.dbs.size, 0);
  assert.equal(await w.leases.get(c.id), null);
  const reset = await mgr.reset(c.id);                               // 重置 = 新建库 + 新租约
  assert.equal((await mgr.public(reset)).live, true);
});

test("库已经不在了（gym 容器重建过）：不在空库上继续，租约作废", async () => {
  const w = world();
  const c = await w.boot().create({ task_id: "task_fake_1" }, MODEL);
  w.gym.dbs.clear();                                                 // gym 重启，库全没了
  const after = w.boot();
  await assert.rejects(after.send(c.id, "hi", MODEL, () => {}), (e: unknown) => e instanceof ChatError && e.status === 409);
  assert.equal(w.gym.dbs.size, 0);                                   // 没有因为 MCP 调用悄悄建出空库
  assert.equal(await w.leases.alive(c.id), false);
});

test("评测：跑完删租约；中途崩了由回收器删库", async () => {
  const w = world();
  const rec = await runTask({ config: makeConfig(), bank: w.bank, runner: new FakeAgent([[["answer", "ok"]]]).runner,
    http: w.gym.fetch, leases: w.leases }, makeTask(), MODEL);
  assert.equal(await w.leases.get(rec.run_id), null);
  // 模拟评测进程在跑题中途被杀：库建了、租约登记了，但没走到 teardown
  await w.leases.put({ id: "deadbeef".repeat(4), kind: "run", task_id: "task_fake_1", mode: "oracle",
    databases: { "gym-itsm-mcp": "db_orphan" }, created_at: "" }, 1000);
  w.gym.dbs.set("db_orphan", { tickets: 0, titles: [] });
  assert.equal(await reap(w.leases, w.bank, w.gym.fetch), 0);       // 租约还没到期，不动
  w.clock.advance(1001);
  assert.equal(await reap(w.leases, w.bank, w.gym.fetch), 1);
  assert.ok(!w.gym.dbs.has("db_orphan"));
});
