/**
 * oa-gym agent 服务入口：沙盒层（gym 环境）+ harness（pi Agent）+ 存储 + HTTP API，一个进程。
 */
import { buildApp } from "./api/server.js";
import { loadConfig, loadDotenv } from "./config.js";
import { piRunner } from "./harness/loop.js";
import { teamRunner } from "./agents/team.js";
import { catalog, ModelRegistry } from "./models.js";
import { Envs, reap } from "./sandbox/envs.js";
import { TaskBank } from "./sandbox/tasks.js";
import { ChatManager } from "./store/chats.js";
import { MemoryKV, RedisKV, type KV } from "./store/kv.js";
import { RunStore } from "./store/runs.js";
import { PgDb } from "./store/db.js";
import { initTracing, shutdownTracing } from "./obs/trace.js";

/** 回收器多久扫一次 */
const REAP_EVERY_MS = 60_000;

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  initTracing(config.langfuse);
  if (!config.databaseUrl) throw new Error("DATABASE_URL 未配置：会话和评测记录存在 Postgres 里");
  const db = await new PgDb(config.databaseUrl).init();   // 连不上就别启动
  let kv: KV;
  if (config.redisUrl) {
    const r = new RedisKV(config.redisUrl);
    await r.ping();   // 连不上就别启动，免得悄悄退回内存、重启丢状态
    kv = r;
  } else {
    console.warn("[agent] REDIS_URL 未配置：锁和缓存放内存，只能跑一个实例");
    kv = new MemoryKV();
  }
  const bank = new TaskBank(config.dataDir);
  const envs = new Envs(db);
  // bench / oa：一个 pi Agent；team：调度 + 业务 agent（每个也是 piRunner 跑的 pi Agent）
  const runner = teamRunner(piRunner(new ModelRegistry()));
  const chats = new ChatManager(db, config, bank, runner, kv, envs);
  const app = buildApp({ config, bank, runs: new RunStore(db), chats, runner, db, kv, envs });

  // 回收器：删掉崩掉的评测留下的库。启动时先扫一遍（补上停机期间过期的），之后每分钟一次
  const sweep = () => reap(envs, bank).catch((e) => console.warn("[reaper]", e));
  await sweep();
  const timer = setInterval(sweep, REAP_EVERY_MS);

  const shutdown = async () => {
    clearInterval(timer);
    await chats.interrupt().catch((e) => console.warn("[agent] interrupt:", e));   // 正在跑的轮次存成中断记录
    chats.close();   // 不删库：登记还在，重启后接回
    await app.close();
    await kv.close();
    await db.close();
    await shutdownTracing();   // 把缓冲里的 span 发完
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  await app.listen({ port: config.port, host: config.host });
  console.log(`[agent] http://${config.host}:${config.port}  models=${catalog(config).map((m) => m.id).join(",") || "(none)"}  `
    + `tasks=${bank.load().size}  postgres=on  redis=${config.redisUrl ? "on" : "memory"}  `
    + `langfuse=${config.langfuse?.host ?? "off"}`);
}

main().catch((err) => {
  console.error("[agent] failed to start:", err);
  process.exit(1);
});
