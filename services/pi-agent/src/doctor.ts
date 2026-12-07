/**
 * Self-check: can pi reach the configured model, and does a tool-calling turn work?
 * Usage: npm run doctor
 */
import { Agent } from "@earendil-works/pi-agent-core";
import { loadConfig } from "./config.js";
import { buildRuntime } from "./runtime.js";
import { runAgent } from "./agents.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const runtime = buildRuntime(config);
  let ok = true;
  try {
    const { text: out } = await runAgent(runtime, "Reply with exactly: OK", "ping");
    console.log(`[PASS] chat (${config.llmModel}): ${out.slice(0, 40)}`);
  } catch (err) {
    ok = false;
    console.log(`[FAIL] chat: ${String(err)}`);
  }
  try {
    let called = false;
    const agent = new Agent({
      initialState: {
        systemPrompt: "Use the tool to answer.",
        model: runtime.model,
        tools: [{
          name: "get_time", label: "get_time", description: "Return the current UTC time.",
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          parameters: { type: "object", properties: {}, additionalProperties: false } as any,
          execute: async () => { called = true; return { content: [{ type: "text" as const, text: new Date().toISOString() }], details: {} }; },
        }],
      },
      streamFn: runtime.streamFn,
    });
    await agent.prompt("What time is it in UTC?");
    console.log(`[${called ? "PASS" : "FAIL"}] tool calling`);
    ok = ok && called;
  } catch (err) {
    ok = false;
    console.log(`[FAIL] tool calling: ${String(err)}`);
  }
  process.exit(ok ? 0 : 1);
}

main();
