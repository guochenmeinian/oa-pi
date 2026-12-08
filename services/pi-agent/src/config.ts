/**
 * Configuration from environment variables (compose injects the repo's .env).
 * LLM_* (any OpenAI-compatible endpoint) takes precedence; DEEPSEEK_* is the fallback provider.
 */

function str(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export interface Config {
  port: number;
  host: string;
  /** Python backend; tool calls go to {backendUrl}/api/v1/internal/tools/{name} */
  backendUrl: string;
  /** Shared token for /internal/* (must equal the backend's INTERNAL_API_TOKEN) */
  internalApiToken: string;
  llmProvider: string;
  llmBaseUrl: string;
  llmModel: string;
}

export function loadConfig(): Config {
  const generic = Boolean(process.env.LLM_API_KEY);
  return {
    port: num("PORT", 8100),
    host: str("HOST", "0.0.0.0"),
    backendUrl: str("BACKEND_URL", "http://localhost:8000"),
    internalApiToken: str("INTERNAL_API_TOKEN", ""),
    llmProvider: generic ? str("LLM_PROVIDER", "openai-compatible") : "deepseek",
    llmBaseUrl: generic ? str("LLM_BASE_URL", "") : str("DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
    llmModel: generic ? str("LLM_MODEL", "") : str("DEEPSEEK_MODEL", "deepseek-v4-flash"),
  };
}
