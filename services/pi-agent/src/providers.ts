/**
 * Model provider wiring on top of @earendil-works/pi-ai (OpenAI chat-completions compatible endpoints).
 *
 * Two providers, named the same as on the Python side (backend/app/llm.py):
 *   main   LLM_* if set, else DEEPSEEK_*: the default model
 *   relay  RELAY_BASE_URL / RELAY_API_KEY: a gateway with many models behind one key
 * A request may name {provider, id}; the model is registered on first use, so the catalog lives in Python only.
 */
import { createModels, createProvider, envApiKeyAuth, type Model, type MutableModels } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { Config } from "./config.js";

export interface ModelRef { provider: string; id: string }

/** Model registry + streamFn shared by every loop. */
export interface Runtime {
  model: Model<"openai-completions">;
  resolve: (ref?: ModelRef | null) => Model<"openai-completions">;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  streamFn: any; // models.streamSimple.bind(models): third-party type boundary
}

interface ProviderDef { name: string; baseUrl: string; keys: string[] }

const MODEL_ID = /^[A-Za-z0-9._:/-]{1,80}$/;

function makeModel(provider: string, baseUrl: string, id: string): Model<"openai-completions"> {
  return {
    id,
    name: id,
    api: "openai-completions",
    provider,
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 8000,
    // Generic OpenAI-compatible gateways: plain system role, no reasoning_effort / store fields.
    compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false },
  };
}

export class ModelRegistry {
  readonly models: MutableModels = createModels();
  private readonly defs = new Map<string, ProviderDef>();
  private readonly ids = new Map<string, string[]>();
  readonly main: Model<"openai-completions">;

  constructor(config: Config) {
    this.defs.set("main", { name: config.llmProvider, baseUrl: config.llmBaseUrl, keys: ["LLM_API_KEY", "DEEPSEEK_API_KEY"] });
    const relay = process.env.RELAY_BASE_URL;
    if (relay && process.env.RELAY_API_KEY) this.defs.set("relay", { name: "relay", baseUrl: relay, keys: ["RELAY_API_KEY"] });
    this.main = this.resolve({ provider: "main", id: config.llmModel });
  }

  /** The model a request asked for, registering it with its provider on first use. Unknown provider → error. */
  resolve(ref?: ModelRef | null): Model<"openai-completions"> {
    if (!ref) return this.main;
    const def = this.defs.get(ref.provider);
    if (!def) throw new Error(`provider not configured: ${ref.provider}`);
    if (!MODEL_ID.test(ref.id)) throw new Error(`bad model id: ${ref.id}`);
    const known = this.ids.get(ref.provider) ?? [];
    if (!known.includes(ref.id)) {
      known.push(ref.id);
      this.ids.set(ref.provider, known);
      this.models.setProvider(createProvider({
        id: ref.provider,
        name: def.name,
        baseUrl: def.baseUrl,
        auth: { apiKey: envApiKeyAuth(`${ref.provider} API key`, def.keys) },
        models: known.map((id) => makeModel(ref.provider, def.baseUrl, id)),
        api: openAICompletionsApi(),
      }));
    }
    const m = this.models.getModel(ref.provider, ref.id);
    if (!m) throw new Error(`model not configured: ${ref.provider}/${ref.id}`);
    return m as Model<"openai-completions">;
  }
}

export function buildRuntime(config: Config): Runtime {
  const registry = new ModelRegistry(config);
  return {
    model: registry.main,
    resolve: (ref) => registry.resolve(ref),
    streamFn: registry.models.streamSimple.bind(registry.models),
  };
}
