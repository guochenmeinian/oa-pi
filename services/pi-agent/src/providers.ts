/**
 * Model provider wiring on top of @earendil-works/pi-ai (OpenAI chat-completions compatible endpoint).
 */
import { createModels, createProvider, envApiKeyAuth, type Model, type Models } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { Config } from "./config.js";

const PROVIDER_ID = "main";

export function buildModels(config: Config): Models {
  const models = createModels();
  const model: Model<"openai-completions"> = {
    id: config.llmModel,
    name: config.llmModel,
    api: "openai-completions",
    provider: PROVIDER_ID,
    baseUrl: config.llmBaseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 8000,
    // Generic OpenAI-compatible gateways: plain system role, no reasoning_effort / store fields.
    compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false },
  };
  models.setProvider(
    createProvider({
      id: PROVIDER_ID,
      name: config.llmProvider,
      baseUrl: config.llmBaseUrl,
      auth: { apiKey: envApiKeyAuth("LLM API key", ["LLM_API_KEY", "DEEPSEEK_API_KEY"]) },
      models: [model],
      api: openAICompletionsApi(),
    }),
  );
  return models;
}

export function getMainModel(models: Models, config: Config): Model<"openai-completions"> {
  const m = models.getModel(PROVIDER_ID, config.llmModel);
  if (!m) throw new Error(`model not configured: ${config.llmModel}`);
  return m as Model<"openai-completions">;
}
