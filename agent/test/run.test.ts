/** 一道题的完整流程：建库 → 工具过滤 → Agent 跑一轮（工具落到 Episode）→ 判分 → 删库 → 保存。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { runTask } from "../src/harness/run.js";
import { Episode, safeToolName } from "../src/sandbox/episode.js";
import { runVerifiers, TaskBank } from "../src/sandbox/tasks.js";
import { RunStore } from "../src/store/runs.js";
import { MemoryDb } from "../src/store/db.js";
import { FakeAgent, FakeGym, makeConfig, makeTask, MODEL } from "./fakes.js";

const bank = new TaskBank("/nonexistent");

test("safeToolName：合法名字原样保留（官方不改名），非法字符才替换", () => {
  assert.equal(safeToolName("Delete-All"), "Delete-All");
  assert.equal(safeToolName("generate_files_Ids"), "generate_files_Ids");
  assert.equal(safeToolName("hr.copy case"), "hr_copy_case");
});

test("setup 过滤掉 restricted_tools，判分在操作前后不同", async () => {
  const gym = new FakeGym();
  const ep = new Episode(makeTask(), bank, "r1", gym.fetch);
  await ep.setup();
  assert.deepEqual(ep.toolNames(), ["create_ticket"]);            // Delete-All 在 restricted_tools 里，不给模型
  assert.deepEqual(ep.toolSpecs()[0].parameters.required, ["title"]);
  assert.equal((await runVerifiers(ep.task, ep.servers))[0].passed, false);
  await ep.callTool("create_ticket", { title: "VPN down" });
  assert.ok((await ep.verify())[0].passed && ep.passed);
  await ep.teardown();
  assert.equal(gym.dbs.size, 0);
});

test("runTask 端到端：记录、费用、事件顺序", async () => {
  const gym = new FakeGym();
  const store = new RunStore(new MemoryDb());
  const agent = new FakeAgent([[["tool", "create_ticket", {}], ["tool", "create_ticket", { title: "VPN down" }], ["answer", "Created ticket 1."]]]);
  const events: Array<Record<string, unknown>> = [];
  const rec = await runTask({ config: makeConfig(), bank, runner: agent.runner, store, http: gym.fetch }, makeTask(), MODEL,
    { emit: (e) => events.push(e), tag: "t" });
  assert.ok(rec.passed);
  assert.equal(rec.answer, "Created ticket 1.");
  assert.equal(rec.tool_calls, 2);
  assert.equal(rec.tool_errors, 1);                               // 第一次漏参数
  // system = 题目的领域规则，user = 题目指令，工具已过滤
  assert.deepEqual(agent.seen[0], { mode: "task", systemPrompt: "You are an ITSM agent.",
    prompt: "Create a ticket titled 'VPN down'.", tools: ["create_ticket"], history: [], model: "fake-model" });
  assert.deepEqual([rec.delegation_count, rec.parallel, rec.unreported, rec.failed], [0, false, 0, 0]);
  assert.match(String((rec.transcript as Array<{ text: string }>)[1].text), /^ERROR: title is required/);
  // 1 次模型调用：((1000-400)*1 + 400*0.1 + 50*2) / 1e6
  assert.equal(rec.cost, 740 / 1e6);
  assert.deepEqual(rec.tokens, { prompt: 1000, cache_read: 400, output: 50 });
  assert.deepEqual((await store.list()).map((r) => r.run_id), [rec.run_id]);
  assert.equal((await store.latestByTask("t")).get(rec.task_id)?.passed, true);
  assert.equal((await store.get(rec.run_id))?.calls[0].tool, "create_ticket");
  assert.equal(await store.get("../etc/passwd"), null);
  const types = events.map((e) => e.type);
  assert.equal(types[0], "status");
  assert.ok(types.includes("tool_start") && types.includes("step_end"));
  assert.deepEqual(types.slice(-2), ["verify", "result"]);
  assert.ok(gym.dropped.length === 1 && gym.dbs.size === 0);
});

test("Agent 出错和建库失败都记进 record.error，不抛", async () => {
  const gym = new FakeGym();
  const failing = new FakeAgent([[["fail", "agent error: boom"]]]);
  const r1 = await runTask({ config: makeConfig(), bank, runner: failing.runner, http: gym.fetch }, makeTask(), MODEL);
  assert.equal(r1.error, "agent error: boom");
  assert.equal(r1.passed, false);

  const task = makeTask();
  task.servers[0].mcp_server_url = "http://127.0.0.1:9";
  const r2 = await runTask({ config: makeConfig(), bank, runner: new FakeAgent([]).runner, http: gym.fetch }, task, MODEL);
  assert.ok(!r2.passed && r2.error);
});

test("namespaced：工具名加系统前缀，调用时去掉前缀发给服务", async () => {
  const gym = new FakeGym();
  const ep = new Episode(makeTask({ namespaced: true }), bank, "r3", gym.fetch);
  await ep.setup();
  assert.deepEqual(ep.toolNames(), ["itsm__create_ticket"]);
  assert.ok((await ep.callTool("itsm__create_ticket", { title: "VPN down" })).ok);
  assert.ok((await ep.verify())[0].passed);
  await ep.teardown();
});
