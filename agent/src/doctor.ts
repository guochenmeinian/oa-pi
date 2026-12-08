/**
 * 自检：能不能连上配置的模型，一轮工具调用能不能跑通。用法：npm run doctor [模型 id]
 */
import { loadConfig, loadDotenv } from "./config.js";
import { piRunner } from "./harness/loop.js";
import { ModelRegistry, resolveModel } from "./models.js";

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  const model = resolveModel(config, process.argv[2] ?? "");
  if (!model) {
    console.log("[FAIL] 没有可用模型：在 .env 里填 LLM_* 或 DEEPSEEK_API_KEY");
    process.exit(1);
  }
  const run = piRunner(new ModelRegistry());
  const base = { model, history: [], maxSteps: 4, timeoutMs: 60_000, callTool: async () => ({ ok: true, text: "" }) };
  let ok = true;

  const chat = await run({ ...base, systemPrompt: "Reply with exactly: OK", prompt: "ping", tools: [] });
  console.log(chat.error ? `[FAIL] chat (${model.id}): ${chat.error}` : `[PASS] chat (${model.id}): ${chat.answer.slice(0, 40)}`);
  ok &&= !chat.error;

  let called = false;
  const tool = await run({
    ...base, systemPrompt: "Use the tool to answer.", prompt: "What time is it in UTC?",
    tools: [{ name: "get_time", description: "Return the current UTC time.", parameters: { type: "object", properties: {} } }],
    callTool: async () => { called = true; return { ok: true, text: new Date().toISOString() }; },
  });
  console.log(`[${called ? "PASS" : "FAIL"}] tool calling${tool.error ? `: ${tool.error}` : ""}`
    + (tool.usage.length ? `  usage=${JSON.stringify(tool.usage)}` : ""));
  ok &&= called;
  process.exit(ok ? 0 : 1);
}

main();
