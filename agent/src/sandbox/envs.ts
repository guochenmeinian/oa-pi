/**
 * 环境登记：每个环境（一组 gym 库）是哪个会话 / 哪次评测的，库 id 是什么。存在 Postgres 的 envs 表（store/db.ts）。
 *
 *   会话   不过期，删会话时一起删库。服务重启后按登记接回原来的库
 *   评测   跑完就删库、删登记；登记带过期时间（单轮上限 + 5 分钟），只为评测进程中途崩了时由回收器把库删掉
 */
import { GymServer, type Fetch } from "./gym.js";
import { errText, type TaskBank } from "./tasks.js";
import type { Db, EnvRow } from "../store/db.js";

export type EnvRecord = EnvRow;

export class Envs {
  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {}

  /** ttlMs 不给 = 不过期（会话） */
  put(rec: EnvRecord, ttlMs?: number): Promise<void> { return this.db.putEnv(rec, ttlMs ? this.now() + ttlMs : null); }
  get(id: string): Promise<EnvRecord | null> { return this.db.getEnv(id); }
  remove(id: string): Promise<void> { return this.db.removeEnv(id); }
  expired(): Promise<EnvRecord[]> { return this.db.expiredEnvs(this.now()); }
}

/** 回收一次：删掉登记已过期的环境（崩掉的评测）的库。返回回收了几个。删库失败的保留登记，下一轮再试。 */
export async function reap(envs: Envs, bank: TaskBank, http: Fetch = fetch): Promise<number> {
  let n = 0;
  for (const rec of await envs.expired()) {
    try {
      for (const [name, databaseId] of Object.entries(rec.databases)) {
        // 删库只要服务地址，不需要身份
        const url = bank.knownServers()[name];
        if (!url) continue;
        const s = new GymServer(name, url, null, {}, http);
        s.databaseId = databaseId;
        await s.drop();
      }
      await envs.remove(rec.id);
      n++;
      console.log(`[reaper] ${rec.kind} ${rec.id.slice(0, 8)} expired, dropped ${Object.values(rec.databases).join(", ")}`);
    } catch (e) {
      console.warn(`[reaper] ${rec.id.slice(0, 8)}: ${errText(e)}`);
    }
  }
  return n;
}
