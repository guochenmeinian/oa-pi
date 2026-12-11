/** 可观测：真实 pi Agent + 假模型 + 假 gym 跑一道题，检查导出的 span 树和属性（Langfuse 靠这些字段渲染）。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { runTask } from "../src/harness/run.js";
import { piRunner } from "../src/harness/loop.js";
import { initTracing, postScore, shutdownTracing } from "../src/obs/trace.js";
import { TaskBank } from "../src/sandbox/tasks.js";
import { fakeRegistry, FakeGym, makeConfig, makeTask, MODEL } from "./fakes.js";

const exporter = new InMemorySpanExporter();
initTracing({ host: "http://langfuse.test", publicKey: "pk-test", secretKey: "sk-test" }, new SimpleSpanProcessor(exporter));

const parentOf = (s: ReadableSpan) => s.parentSpanContext?.spanId;

test("一道题 = 一条 trace：eval → agent → generation / tool", async () => {
  const gym = new FakeGym();
  const runner = piRunner(fakeRegistry([
    [{ name: "create_ticket", arguments: {} }],                    // 缺必填参数：pi 拦下，记成 rejected 事件
    [{ name: "create_ticket", arguments: { title: "VPN down" } }],
    "Created ticket 1.",
  ]));
  const rec = await runTask({ config: makeConfig(), bank: new TaskBank("/nonexistent"), runner, http: gym.fetch },
    makeTask(), MODEL, { tag: "t1" });
  assert.ok(rec.passed);

  const spans = exporter.getFinishedSpans();
  const by = (n: string) => spans.filter((s) => s.name === n);
  const [root] = by("eval"), [agent] = by("agent");
  const gens = by("generation"), tools = by("tool create_ticket"), rejected = by("rejected create_ticket");
  assert.equal(gens.length, 3);
  assert.equal(tools.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(spans.every((s) => s.spanContext().traceId === root.spanContext().traceId), "全在同一条 trace 里");
  assert.equal(parentOf(root), undefined);
  assert.equal(parentOf(agent), root.spanContext().spanId);
  for (const s of [...gens, ...tools, ...rejected]) assert.equal(parentOf(s), agent.spanContext().spanId);

  // trace 级：名字、标签、输入输出、判分
  assert.equal(root.attributes["langfuse.trace.name"], "eval");
  assert.deepEqual(root.attributes["langfuse.trace.tags"], ["eval", "itsm", "fake-model", "t1"]);
  assert.equal(root.attributes["langfuse.trace.output"], "Created ticket 1.");
  assert.equal(root.attributes["oa.passed"], true);

  // generation：类型、模型、上下文、用量明细与费用（MODEL 单价 [1, 0.1, 2] / 百万 token）
  const g = gens[0].attributes;
  assert.equal(g["langfuse.observation.type"], "generation");
  assert.equal(g["gen_ai.request.model"], "fake-model");
  assert.equal(g["oa.step"], 1);
  const input = JSON.parse(String(g["langfuse.observation.input"]));
  assert.deepEqual(input.map((m: { role: string }) => m.role), ["system", "user"]);
  assert.deepEqual(JSON.parse(String(g["langfuse.observation.usage_details"])), { input: 10, input_cached_tokens: 0, output: 2 });
  assert.ok(Math.abs(JSON.parse(String(g["langfuse.observation.cost_details"])).total - (10 * 1 + 2 * 2) / 1e6) < 1e-12);
  assert.equal(g["pi.ai.usage.cache_read_tokens"], 0);
  assert.equal(JSON.parse(String(gens[2].attributes["langfuse.observation.input"])).length, 6, "第 3 步看到完整上下文");

  // 工具：参数、结果；被拦下的调用是 ERROR 级事件
  assert.equal(tools[0].attributes["langfuse.observation.type"], "tool");
  assert.deepEqual(JSON.parse(String(tools[0].attributes["langfuse.observation.input"])), { title: "VPN down" });
  assert.equal(tools[0].attributes["oa.step"], 2);
  assert.equal(rejected[0].attributes["langfuse.observation.level"], "ERROR");
  assert.equal(agent.attributes["oa.steps"], 3);
});

test("postScore：Basic 认证，布尔分数按 0/1 发", async () => {
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const http = (async (url: string, init: RequestInit) => { sent.push({ url, init }); return new Response("{}"); }) as typeof fetch;
  await postScore("abc123", "passed", true, "ok", http);
  assert.equal(sent[0].url, "http://langfuse.test/api/public/scores");
  assert.equal((sent[0].init.headers as Record<string, string>).Authorization, `Basic ${Buffer.from("pk-test:sk-test").toString("base64")}`);
  assert.deepEqual(JSON.parse(String(sent[0].init.body)), { traceId: "abc123", name: "passed", value: 1, dataType: "BOOLEAN", comment: "ok" });
  await shutdownTracing();
});
