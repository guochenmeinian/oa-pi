/**
 * 键值存储：多个实例之间共享、丢了也无所谓的状态（会话锁、工具列表缓存）。要持久的数据在 Postgres（store/db.ts）。
 * 只用到 Redis 的一小部分命令，所以包一层接口：
 *   RedisKV   正式实现（REDIS_URL 配了就用它）
 *   MemoryKV  内存实现：单元测试、只跑一个实例时用
 *
 * 用到的 Redis 语义：
 *   SET key value PX <毫秒> NX   带过期时间写入；NX = 只在不存在时写（锁就靠它）
 *   EXISTS / GET / DEL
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
  async delIfEquals(key: string, expected: string) { return (await this.r.eval(DEL_IF_EQUALS, 1, key, expected)) === 1; }
  async ping() { return this.r.ping(); }
  async close() { await this.r.quit(); }
}

/** 内存实现，语义和 Redis 一致（过期是读的时候才检查，Redis 也是惰性 + 定期清理）。now 可注入，测试里快进时间。 */
export class MemoryKV implements KV {
  private readonly data = new Map<string, { value: string; expiresAt: number | null }>();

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
  async delIfEquals(key: string, expected: string) {
    if (this.live(key)?.value !== expected) return false;
    this.data.delete(key);
    return true;
  }
  async close() {}
}

/** 这个进程的标识。锁的值带上它，就能认出上一个进程留下的锁 */
const BOOT = crypto.randomUUID();

/**
 * 分布式锁：SET NX PX 加锁，值是“进程标识:随机 token”；释放时只删 token 还是自己的那把（防止锁过期后被别人拿走，又被自己误删）。
 * agent 只跑一个实例。进程在一轮对话中途重启（比如重新部署）时，旧进程的锁没人释放，要等 TTL 过期。
 * 所以碰到不是本进程加的锁，就当它已经失效，删掉再加。
 */
export async function withLock<T>(kv: KV, key: string, ttlMs: number, onBusy: () => Error, work: () => Promise<T>): Promise<T> {
  const token = `${BOOT}:${crypto.randomUUID()}`;
  if (!(await kv.set(key, token, { px: ttlMs, nx: true }))) {
    const held = await kv.get(key);
    const stale = !!held && !held.startsWith(`${BOOT}:`) && (await kv.delIfEquals(key, held));
    if (!stale || !(await kv.set(key, token, { px: ttlMs, nx: true }))) throw onBusy();
  }
  try {
    return await work();
  } finally {
    await kv.delIfEquals(key, token);
  }
}
