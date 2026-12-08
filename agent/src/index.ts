/**
 * oa-gym agent 服务入口：沙盒层（gym 环境）+ harness（pi Agent）+ 存储 + HTTP API，一个进程。
 */
import { join } from "node:path";
import { buildApp } from "./api/server.js";
import { loadConfig, loadDotenv } from "./config.js";
import { piRunner } from "./harness/loop.js";
import { catalog, ModelRegistry } from "./models.js";
import { Leases, reap } from "./sandbox/leases.js";
import { TaskBank } from "./sandbox/tasks.js";
import { ChatManager } from "./store/chats.js";
import { MemoryKV, RedisKV, type KV } from "./store/kv.js";
import { RunStore } from "./store/runs.js";

/** 回收器多久扫一次 */
const REAP_EVERY_MS = 60_000;

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  let kv: KV;
  if (config.redisUrl) {
    const r = new RedisKV(config.redisUrl);
    await r.ping();   // 连不上就别启动，免得悄悄退回内存、重启丢状态
    kv = r;
  } else {
    console.warn("[agent] REDIS_URL 未配置：用内存存状态，重启后会话环境会丢失");
    kv = new MemoryKV();
  }
  const bank = new TaskBank(config.dataDir, config.gymMode);
  const leases = new Leases(kv, config.envTtlMs);
  const runner = piRunner(new ModelRegistry());
  const chats = new ChatManager(join(config.dataDir, "chats"), config, bank, runner, kv, leases);
  const app = buildApp({ config, bank, runs: new RunStore(join(config.dataDir, "runs")), chats, runner, kv, leases });

  // 回收器：启动时先扫一遍（补上停机期间过期的），之后每分钟一次
  const sweep = () => reap(leases, bank).catch((e) => console.warn("[reaper]", e));
  await sweep();
  const timer = setInterval(sweep, REAP_EVERY_MS);

  const shutdown = async () => {
    clearInterval(timer);
    chats.close();   // 不删库：租约还在，重启后接回
    await app.close();
    await kv.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  await app.listen({ port: config.port, host: config.host });
  console.log(`[agent] http://${config.host}:${config.port}  models=${catalog(config).map((m) => m.id).join(",") || "(none)"}  `
    + `tasks=${bank.load().size} (${config.gymMode})  redis=${config.redisUrl ? "on" : "memory"}  env_ttl=${config.envTtlMs / 1000}s`);
}

main().catch((err) => {
  console.error("[agent] failed to start:", err);
  process.exit(1);
});
