/**
 * pi-agent service entry point.
 */
import { loadConfig } from "./config.js";
import { buildRuntime } from "./providers.js";
import { buildApp } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const app = buildApp(config, buildRuntime(config));
  await app.listen({ port: config.port, host: config.host });
  console.log(`[pi-agent] listening on http://${config.host}:${config.port}, model=${config.llmModel}, backend=${config.backendUrl}`);
}

main().catch((err) => {
  console.error("[pi-agent] failed to start:", err);
  process.exit(1);
});
