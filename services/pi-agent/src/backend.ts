/**
 * Backend callback. pi never touches the gym directly: the backend resolves run_id to the task's episode and
 * forwards the call to its MCP server. The answer is {data: {result: string}}.
 */
import type { Config } from "./config.js";

export async function callTool(
  config: Config, runId: string, name: string, args: Record<string, unknown>, turn: number, signal?: AbortSignal,
): Promise<string> {
  const resp = await fetch(`${config.backendUrl}/api/v1/internal/tools/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Token": config.internalApiToken },
    body: JSON.stringify({ run_id: runId, arguments: args, turn }),
    signal,
  });
  const body = (await resp.json().catch(() => ({}))) as { code?: number; message?: string; detail?: string; data?: { result?: unknown } };
  if (!resp.ok || (body.code ?? 0) !== 0) {
    throw new Error(`tool ${name} failed (${resp.status}): ${body.message ?? body.detail ?? "unknown"}`);
  }
  const result = body.data?.result;
  return typeof result === "string" ? result : JSON.stringify(result ?? null);
}
