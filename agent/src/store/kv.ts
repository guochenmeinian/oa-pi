/**
 * 键值存储：服务的“共享状态”都放这里，而不是进程内存。只用到 Redis 的一小部分命令，所以包一层接口：
 *   RedisKV   正式实现（REDIS_URL 配了就用它）：进程重启、多个实例都能看到同一份状态
 *   MemoryKV  内存实现：单元测试、没装 Redis 时本地凑合用（重启就丢，等于没有 Redis 时的老行为）
 *
 * 用到的 Redis 语义：
 *   SET key value PX <毫秒> NX   带过期时间写入；NX = 只在不存在时写（锁就靠它）
 *   PEXPIRE key <毫秒>           续期（租约每用一次就续一次）
 *   EXISTS / GET / DEL
 *   HSET / HGET / HDEL / HGETALL 一个不过期的哈希表，记“有哪些环境”，回收器靠它找过期的
 *   EVAL（Lua）                   比较后删除，保证原子：只删自己加的锁
 */
import { Redis } from "ioredis";

export interface SetOptions {
  /** 过期时间（毫秒） */
  px?: number;
  /** 只在键不存在时写入 */
  nx?: boolean;
}

export interface KV {
  get(key: string): Promise<string | null>;
  /** 返回是否写入（nx 时键已存在返回 false） */
  set(key: string, value: string, opts?: SetOptions): Promise<boolean>;
  del(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** 续期；键不存在返回 false */
  pexpire(key: string, ms: number): Promise<boolean>;
  /** 剩余毫秒；不存在 -2，没有过期时间 -1（和 Redis PTTL 一样） */
  pttl(key: string): Promise<number>;
  hset(hash: string, field: string, value: string): Promise<void>;
  hget(hash: string, field: string): Promise<string | null>;
  hdel(hash: string, field: string): Promise<void>;
  hgetall(hash: string): Promise<Record<string, string>>;
  /** 值等于 expected 才删，原子操作；返回是否删了 */
  delIfEquals(key: string, expected: string): Promise<boolean>;
  close(): Promise<void>;
}

const DEL_IF_EQUALS = `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end`;

export class RedisKV implements KV {
  private readonly r: Redis;

  constructor(url: string) {
    // maxRetriesPerRequest: 断线时命令最多重试 2 次就报错，不无限挂起请求
    this.r = new Redis(url, { maxRetriesPerRequest: 2, lazyConnect: false });
    this.r.on("error", (e) => console.warn(`[redis] ${e.message}`));
  }

  async get(key: string) { return this.r.get(key); }
  async set(key: string, value: string, opts: SetOptions = {}) {
    const args: Array<string | number> = [key, value];
    if (opts.px) args.push("PX", Math.max(1, Math.round(opts.px)));
    if (opts.nx) args.push("NX");
    // ioredis 的 set 重载很多，这里直接发原始命令
    return (await this.r.call("SET", ...args)) === "OK";
  }
  async del(key: string) { await this.r.del(key); }
  async exists(key: string) { return (await this.r.exists(key)) === 1; }
  async pexpire(key: string, ms: number) { return (await this.r.pexpire(key, Math.max(1, Math.round(ms)))) === 1; }
  async pttl(key: string) { return this.r.pttl(key); }
  async hset(hash: string, field: string, value: string) { await this.r.hset(hash, field, value); }
  async hget(hash: string, field: string) { return this.r.hget(hash, field); }
  async hdel(hash: string, field: string) { await this.r.hdel(hash, field); }
  async hgetall(hash: string) { return this.r.hgetall(hash); }
  async delIfEquals(key: string, expected: string) { return (await this.r.eval(DEL_IF_EQUALS, 1, key, expected)) === 1; }
  async ping() { return this.r.ping(); }
  async close() { await this.r.quit(); }
}

/** 内存实现，语义和 Redis 一致（过期是读的时候才检查，Redis 也是惰性 + 定期清理）。now 可注入，测试里快进时间。 */
export class MemoryKV implements KV {
  private readonly data = new Map<string, { value: string; expiresAt: number | null }>();
  private readonly hashes = new Map<string, Map<string, string>>();

  constructor(private readonly now: () => number = Date.now) {}

  private live(key: string) {
    const e = this.data.get(key);
    if (e && e.expiresAt !== null && e.expiresAt <= this.now()) {
      this.data.delete(key);
      return undefined;
    }
    return e;
  }

  async get(key: string) { return this.live(key)?.value ?? null; }
  async set(key: string, value: string, opts: SetOptions = {}) {
    if (opts.nx && this.live(key)) return false;
    this.data.set(key, { value, expiresAt: opts.px ? this.now() + opts.px : null });
    return true;
  }
  async del(key: string) { this.data.delete(key); }
  async exists(key: string) { return !!this.live(key); }
  async pexpire(key: string, ms: number) {
    const e = this.live(key);
    if (!e) return false;
    e.expiresAt = this.now() + ms;
    return true;
  }
  async pttl(key: string) {
    const e = this.live(key);
    return !e ? -2 : e.expiresAt === null ? -1 : e.expiresAt - this.now();
  }
  async hset(hash: string, field: string, value: string) {
    if (!this.hashes.has(hash)) this.hashes.set(hash, new Map());
    this.hashes.get(hash)!.set(field, value);
  }
  async hget(hash: string, field: string) { return this.hashes.get(hash)?.get(field) ?? null; }
  async hdel(hash: string, field: string) { this.hashes.get(hash)?.delete(field); }
  async hgetall(hash: string) { return Object.fromEntries(this.hashes.get(hash) ?? []); }
  async delIfEquals(key: string, expected: string) {
    if (this.live(key)?.value !== expected) return false;
    this.data.delete(key);
    return true;
  }
  async close() {}
}

/** 分布式锁：SET NX PX 加锁，值是随机 token；释放时只删 token 还是自己的那把（防止锁过期后被别人拿走，又被自己误删）。 */
export async function withLock<T>(kv: KV, key: string, ttlMs: number, onBusy: () => Error, work: () => Promise<T>): Promise<T> {
  const token = crypto.randomUUID();
  if (!(await kv.set(key, token, { px: ttlMs, nx: true }))) throw onBusy();
  try {
    return await work();
  } finally {
    await kv.delIfEquals(key, token);
  }
}
