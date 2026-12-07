/**
 * Python backend client. pi never touches data directly: every tool call is executed by the backend, which
 * resolves run_id to the user's permission context and evidence bank (app/harness/toolkit.py).
 */
import type { Config } from "./config.js";

interface ApiResponse {
  code?: number;
  message?: string;
  detail?: string;
  data?: unknown;
}

export async function callTool(
  config: Config,
  runId: string,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  turn = 0,
): Promise<unknown> {
  const resp = await fetch(`${config.backendUrl}/api/v1/internal/tools/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Token": config.internalApiToken },
    body: JSON.stringify({ run_id: runId, arguments: args, turn }),
    signal,
  });
  const body = (await resp.json().catch(() => ({}))) as ApiResponse;
  if (!resp.ok || (body.code ?? 0) !== 0) {
    throw new Error(`tool ${name} failed (${resp.status}): ${body.message ?? body.detail ?? "unknown"}`);
  }
  return body.data;
}
