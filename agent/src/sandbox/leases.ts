/**
 * 环境租约：每个活着的环境（一组 gym 库）在 Redis 里有一份登记和一个会过期的租约。
 *
 *   oa:envs               哈希表，不过期：环境 id → {kind, task_id, mode, databases: {服务名: database_id, …}}
 *   oa:env:<id>           租约，带 TTL：存在 = 环境还活着；每次使用续期；过期 = 该回收了
 *
 * 为什么分两个键：TTL 过期后键连同值一起消失，就不知道该删哪些库了。所以“删哪些库”记在不过期的哈希表里，
 * “还要不要”交给会过期的租约；回收器定期对比两者，把租约已过期的环境的库删掉，再从哈希表里去掉。
 *
 * 为什么不用 Redis 的过期通知（keyspace notifications）：通知是“发了就算”，回收器恰好没连着就错过了，
 * 而且通知里只有键名、拿不到值。定期扫描慢一点，但不会漏，服务停了一阵再起来也能补上。
 */
import { GymServer, type Fetch } from "./gym.js";
import { errText, serverUrl, type TaskBank } from "./tasks.js";
import type { KV } from "../store/kv.js";

const INDEX = "oa:envs";
const lease = (id: string) => `oa:env:${id}`;

export interface EnvRecord {
  id: string;
  kind: "chat" | "run";
  task_id: string;
  mode: string;
  databases: Record<string, string>;   // 服务名 → database_id
  created_at: string;
}

export class Leases {
  constructor(private readonly kv: KV, readonly ttlMs: number) {}

  async put(rec: EnvRecord, ttlMs = this.ttlMs): Promise<void> {
    // 先登记再给租约：中间崩了，最坏是一条没有租约的登记，回收器会把它的库删掉，不会留下没人知道的库
    await this.kv.hset(INDEX, rec.id, JSON.stringify(rec));
    await this.kv.set(lease(rec.id), "1", { px: ttlMs });
  }

  async get(id: string): Promise<EnvRecord | null> {
    const raw = await this.kv.hget(INDEX, id);
    return raw ? JSON.parse(raw) : null;
  }

  async alive(id: string): Promise<boolean> { return this.kv.exists(lease(id)); }

  /** 续期；租约已过期返回 false */
  async renew(id: string, ttlMs = this.ttlMs): Promise<boolean> { return this.kv.pexpire(lease(id), ttlMs); }

  async ttl(id: string): Promise<number> { return this.kv.pttl(lease(id)); }

  async remove(id: string): Promise<void> {
    await this.kv.del(lease(id));
    await this.kv.hdel(INDEX, id);
  }

  /** 已登记但租约已过期的环境 */
  async expired(): Promise<EnvRecord[]> {
    const out: EnvRecord[] = [];
    for (const [id, raw] of Object.entries(await this.kv.hgetall(INDEX))) {
      if (!(await this.alive(id))) out.push(JSON.parse(raw));
    }
    return out;
  }
}

/** 回收一次：删掉租约过期的环境的库。返回回收了几个。删库失败的保留登记，下一轮再试。 */
export async function reap(leases: Leases, bank: TaskBank, http: Fetch = fetch): Promise<number> {
  let n = 0;
  for (const rec of await leases.expired()) {
    const task = bank.get(rec.task_id, rec.mode);
    try {
      for (const [name, databaseId] of Object.entries(rec.databases)) {
        const cfg = task?.servers.find((c) => c.mcp_server_name === name);
        if (!cfg) continue;
        const s = new GymServer(name, serverUrl(name, cfg.mcp_server_url), null, cfg.context ?? {}, http);
        s.databaseId = databaseId;
        await s.drop();
      }
      await leases.remove(rec.id);
      n++;
      console.log(`[reaper] ${rec.kind} ${rec.id.slice(0, 8)} expired, dropped ${Object.values(rec.databases).join(", ")}`);
    } catch (e) {
      console.warn(`[reaper] ${rec.id.slice(0, 8)}: ${errText(e)}`);
    }
  }
  return n;
}
