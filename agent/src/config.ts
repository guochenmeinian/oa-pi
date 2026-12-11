/**
 * 配置：全部来自环境变量（compose 注入仓库根目录的 .env；本地 `npm run dev` 时由 index.ts 先读 ../.env）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** 仓库根目录（agent/src 或 agent/dist 往上两级） */
export const REPO_ROOT = resolve(HERE, "..", "..");

/** 读 KEY=VALUE 格式的 .env，不覆盖已有环境变量。只在本地直接跑时有用，compose 已经注入。
 *  先读的优先：agent/.env 覆盖根目录 .env，与 compose 的 env_file 顺序效果一致。 */
export function loadDotenv(paths = [resolve(REPO_ROOT, "agent", ".env"), resolve(REPO_ROOT, ".env")]): void {
  for (const p of paths) {
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf-8").split("\n")) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      process.env[m[1]] = m[2].replace(/\s+#.*$/, "").replace(/^(['"])(.*)\1$/, "$2");
    }
  }
}

const str = (name: string, fallback = ""): string => process.env[name] ?? fallback;
function num(name: string, fallback: number): number {
  const v = process.env[name];
  const n = v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
}
/** .env.example 里的占位 key 视为未配置（顺手从环境里删掉，pi-ai 按环境变量取 key 时就不会拿到它） */
function key(name: string): string {
  const v = str(name).trim();
  if (v.toLowerCase().includes("xxxx") || ["sk-", "your-key", "changeme"].includes(v)) {
    delete process.env[name];
    return "";
  }
  return v;
}

export interface Config {
  port: number;
  host: string;
  corsOrigins: string[];
  /** 题目、种子库、运行记录、会话的根目录；容器里是 /data（compose 挂载 ./data） */
  dataDir: string;
  /** 主模型：LLM_*（任意 OpenAI 兼容端点）优先，否则 DEEPSEEK_* */
  main: { provider: string; apiKey: string; baseUrl: string; model: string } | null;
  /** 中转站：一个 key 下多家模型（CHAT_MODELS 列出） */
  relay: { apiKey: string; baseUrl: string; models: string[] } | null;
  defaultChatModel: string;
  /** {"模型名": [未命中输入, 命中缓存输入, 输出]}，每百万 token */
  modelPrices: Record<string, [number, number, number]>;
  /** 与官方 ReAct 基线一致：最多 50 步 */
  maxSteps: number;
  /** 单题墙钟上限（毫秒） */
  timeoutMs: number;
  /** Postgres：会话、评测记录、评测批次、库登记。必须配 */
  databaseUrl: string;
  /** Redis 地址：会话锁、工具列表缓存；空 = 用内存实现（只能单实例） */
  redisUrl: string;
  /** Langfuse（OTLP 追踪 + 判分）；三项都配了才开 */
  langfuse: { host: string; publicKey: string; secretKey: string } | null;
  /** 浏览器能打开的 Langfuse 地址（容器里的 LANGFUSE_HOST 浏览器打不开）；空 = 用 LANGFUSE_HOST */
  langfuseUi: string;
}

function prices(raw: string): Config["modelPrices"] {
  try {
    const obj = JSON.parse(raw || "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(obj).filter(([, v]) => Array.isArray(v) && v.length === 3)
      .map(([k, v]) => [k, (v as unknown[]).map(Number) as [number, number, number]]));
  } catch {
    return {};
  }
}

export function loadConfig(): Config {
  const llmKey = key("LLM_API_KEY");
  const dsKey = key("DEEPSEEK_API_KEY");
  const relayKey = key("RELAY_API_KEY");
  const main = llmKey
    ? { provider: str("LLM_PROVIDER") || "openai-compatible", apiKey: llmKey, baseUrl: str("LLM_BASE_URL"),
        model: str("LLM_MODEL") || str("DEEPSEEK_MODEL", "deepseek-v4-flash") }
    : dsKey
      ? { provider: "deepseek", apiKey: dsKey, baseUrl: str("DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
          model: str("DEEPSEEK_MODEL", "deepseek-v4-flash") }
      : null;
  return {
    port: num("PORT", 8000),
    host: str("HOST", "0.0.0.0"),
    corsOrigins: str("CORS_ORIGINS", "http://localhost:3000").split(",").map((s) => s.trim()).filter(Boolean),
    dataDir: str("OA_DATA_DIR") || resolve(REPO_ROOT, "data"),
    main,
    relay: relayKey
      ? { apiKey: relayKey, baseUrl: str("RELAY_BASE_URL", "https://yunwu.ai/v1"),
          models: str("CHAT_MODELS").split(",").map((s) => s.trim()).filter(Boolean) }
      : null,
    defaultChatModel: str("DEFAULT_CHAT_MODEL"),
    modelPrices: prices(str("MODEL_PRICES")),
    maxSteps: num("AGENT_MAX_STEPS", 50),
    timeoutMs: num("AGENT_TIMEOUT", 900) * 1000,
    databaseUrl: str("DATABASE_URL"),
    redisUrl: str("REDIS_URL"),
    langfuse: str("LANGFUSE_HOST") && key("LANGFUSE_PUBLIC_KEY") && key("LANGFUSE_SECRET_KEY")
      ? { host: str("LANGFUSE_HOST"), publicKey: key("LANGFUSE_PUBLIC_KEY"), secretKey: key("LANGFUSE_SECRET_KEY") }
      : null,
    langfuseUi: str("LANGFUSE_UI") || str("LANGFUSE_HOST"),
  };
}
