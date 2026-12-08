/**
 * 模型目录 + pi-ai 注册：有哪些模型可选、各自走哪个供应商、单价多少。目录只在这里定义一次。
 *
 * 两类供应商：
 *   main   主模型：LLM_* 配置了就用它，否则 DEEPSEEK_*
 *   relay  中转站：RELAY_BASE_URL / RELAY_API_KEY，一个 key 下有多家模型（CHAT_MODELS 列出）
 * 都按 OpenAI chat-completions 兼容接口调用。
 */
import { createModels, createProvider, envApiKeyAuth, type Model, type MutableModels } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { Config } from "./config.js";

const VENDORS: Array<[string, string]> = [["deepseek", "DeepSeek"], ["gpt", "OpenAI"], ["claude", "Anthropic"],
  ["gemini", "Google"], ["qwen", "Qwen"], ["glm", "Zhipu"], ["kimi", "Moonshot"], ["doubao", "ByteDance"]];

/** 一次模型调用的用量。prompt = 全部输入 token；cache_read = 其中命中前缀缓存的部分。 */
export interface Usage { prompt: number; cache_read: number; output: number }

export interface ModelOption {
  id: string;                 // 发给供应商的模型名
  provider: "main" | "relay";
  baseUrl: string;
  apiKey: string;
  price: [number, number, number] | null;   // 每百万 token：未命中输入、命中缓存输入、输出
}

export const label = (m: ModelOption) => m.id.split("/").pop() ?? m.id;

export function publicModel(m: ModelOption, isDefault: boolean) {
  const l = label(m).toLowerCase();
  return {
    id: m.id, label: label(m), provider: m.provider,
    vendor: VENDORS.find(([k]) => l.startsWith(k))?.[1] ?? "",
    price: m.price ? { input_miss: m.price[0], input_hit: m.price[1], output: m.price[2] } : null,
    default: isDefault,
  };
}

/** 按单价估算费用；没配单价返回 null。 */
export function cost(m: ModelOption, usage: Usage[]): number | null {
  if (!m.price) return null;
  const [miss, hit, out] = m.price;
  const total = usage.reduce((a, u) => a + (u.prompt - u.cache_read) * miss + u.cache_read * hit + u.output * out, 0);
  return Math.round(total) / 1e6;
}

export function catalog(config: Config): ModelOption[] {
  const out: ModelOption[] = [];
  const price = (id: string) => config.modelPrices[id] ?? null;
  if (config.main) {
    out.push({ id: config.main.model, provider: "main", baseUrl: config.main.baseUrl, apiKey: config.main.apiKey,
      price: price(config.main.model) });
  }
  for (const id of config.relay?.models ?? []) {
    if (out.some((o) => o.id === id)) continue;
    out.push({ id, provider: "relay", baseUrl: config.relay!.baseUrl, apiKey: config.relay!.apiKey, price: price(id) });
  }
  return out;
}

/** 按 id 找模型；空 id → 默认模型；未知 id → null。 */
export function resolveModel(config: Config, id = ""): ModelOption | null {
  const all = catalog(config);
  if (!id) return all.find((m) => m.id === config.defaultChatModel) ?? all[0] ?? null;
  return all.find((m) => m.id === id) ?? null;
}

/** key 由 pi-ai 在请求时从环境变量读，不经过我们的对象传递 */
const KEY_ENV = { main: ["LLM_API_KEY", "DEEPSEEK_API_KEY"], relay: ["RELAY_API_KEY"] } as const;

function piModel(m: ModelOption): Model<"openai-completions"> {
  return {
    id: m.id, name: m.id, api: "openai-completions", provider: m.provider, baseUrl: m.baseUrl,
    reasoning: false, input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000, maxTokens: 4096,   // 与官方 max_tokens 一致（每次调用另由 bench.ts 显式传）
    // 通用 OpenAI 兼容网关：普通 system 角色，不发 reasoning_effort / store
    compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false },
  };
}

/** pi-ai 的模型注册表：第一次用到某个模型时才登记到它的供应商下。 */
export class ModelRegistry {
  readonly models: MutableModels = createModels();
  private readonly ids = new Map<string, ModelOption[]>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly streamFn: any = this.models.streamSimple.bind(this.models);   // 第三方类型边界

  resolve(m: ModelOption): Model<"openai-completions"> {
    const known = this.ids.get(m.provider) ?? [];
    if (!known.some((k) => k.id === m.id)) {
      known.push(m);
      this.ids.set(m.provider, known);
      this.models.setProvider(createProvider({
        id: m.provider, name: m.provider, baseUrl: m.baseUrl,
        auth: { apiKey: envApiKeyAuth(`${m.provider} API key`, KEY_ENV[m.provider]) },
        models: known.map(piModel),
        api: openAICompletionsApi(),
      }));
    }
    const got = this.models.getModel(m.provider, m.id);
    if (!got) throw new Error(`model not configured: ${m.provider}/${m.id}`);
    return got as Model<"openai-completions">;
  }
}
