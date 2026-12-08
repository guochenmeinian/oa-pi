/* 后端接口（经 next.config 的 /api 代理；两个流式接口走 app/api/v1 下自己的代理，见 lib/sse-proxy.ts）。 */

export type ModelOption = { id: string; label: string; provider: string; vendor: string; default: boolean };

export type LastRun = { run_id: string; passed: boolean; checks_passed: number; checks_total: number; model: string };
export type TaskUser = { name: string; email: string } | null;
export type TaskRow = {
  task_id: string; domain: string; prompt: string; servers: string[]; user: TaskUser; tools: number; checks: number; flags: string[]; last_run: LastRun | null;
};
export type Verifier = { name: string; server: string; type: string; query: string; expected: unknown; how: string };
/** 题目的 gym_servers_config 一项，外加种子库每张表的行数。 */
export type TaskServer = {
  server: string; url: string; seed_database_file: string; context: Record<string, unknown>;
  user_info: Record<string, unknown> | null; user: TaskUser; table_rows: { table: string; rows: number }[];
};
export type TaskDetail = {
  task_id: string; domain: string; system_prompt: string; user_prompt: string;
  selected_tools: string[]; restricted_tools: string[]; verifiers: Verifier[]; flags: string[];
  servers: TaskServer[]; modes: Record<string, number>; mode: string;
  tools: { name: string; description: string }[];
};
export type Check = {
  name: string; passed: boolean; expected: unknown; actual: unknown; how: string; lenient_passed: boolean; error: string;
};
export type Call = { seq: number; turn: number; tool: string; args: unknown; ok: boolean; ms: number; result: string };
export type RunSummary = {
  run_id: string; task_id: string; domain: string; model: string; passed: boolean;
  checks_passed: number; checks_total: number; tool_calls: number; tool_errors: number; steps: number; ms: number;
  tokens: { prompt: number; cache_read: number; output: number } | null; cost: number | null;
  error: string; tag: string; created_at: string;
};
export type RunRecord = RunSummary & { checks: Check[]; calls: Call[]; answer: string; user_prompt: string };
export type GymServer = { server: string; url: string; up: boolean };

export type RunEvent =
  | { type: "status"; stage: string; server?: string; tools?: string[]; ms: number }
  | { type: "turn"; turn: number; ms: number }
  | { type: "tool_start"; seq: number; tool: string; args: unknown; turn: number; ms: number }
  | { type: "tool_end"; seq: number; tool: string; ok: boolean; ms: number; turn: number; preview: string }
  | { type: "verify"; checks: Check[]; passed: boolean; ms: number }
  | { type: "error"; message: string }
  | { type: "result"; record: RunSummary & { answer: string } };

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`/api/v1${path}`, { cache: "no-store" });
  if (!r.ok) throw new Error(await errorText(r));
  return (await r.json()).data as T;
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/v1${path}`, {
    method, headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await errorText(r));
  return (await r.json()).data as T;
}

async function errorText(r: Response): Promise<string> {
  const text = await r.text();
  try { return JSON.parse(text).detail ?? `${r.status}`; } catch { return text || `${r.status}`; }
}

export async function listModels(): Promise<{ models: ModelOption[]; default: string }> {
  const models = await get<ModelOption[]>("/models");
  return { models, default: models.find(m => m.default)?.id ?? models[0]?.id ?? "" };
}

export const listTasks = (domain = "") =>
  get<{ domains: string[]; mode: string; modes: string[]; tasks: TaskRow[] }>(`/tasks${domain ? `?domain=${domain}` : ""}`);
export const getTask = (id: string, mode = "") =>
  get<TaskDetail>(`/tasks/${encodeURIComponent(id)}${mode ? `?mode=${mode}` : ""}`);
export const listRuns = (taskId: string) => get<RunSummary[]>(`/runs?task_id=${encodeURIComponent(taskId)}&limit=20`);
export const getRun = (id: string) => get<RunRecord>(`/runs/${encodeURIComponent(id)}`);
export const gymStatus = () => get<GymServer[]>("/gym/status");

/** POST 一个流式接口，逐条回调 data: 事件；signal 中止只断开连接，后端那一轮照样跑完并保存。 */
async function streamPost<E>(path: string, body: unknown, onEvent: (e: E) => void, signal?: AbortSignal) {
  const r = await fetch(`/api/v1${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal, body: JSON.stringify(body),
  });
  if (!r.ok || !r.body) throw new Error(await errorText(r));
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i).trim();
      buf = buf.slice(i + 2);
      if (!chunk.startsWith("data: ")) continue;
      const data = chunk.slice(6);
      if (data === "[DONE]") return;
      try { onEvent(JSON.parse(data)); } catch { /* 跳过坏行 */ }
    }
  }
}

/** 跑一道题（评测）。 */
export const streamRun = (taskId: string, model: string, onEvent: (e: RunEvent) => void, signal?: AbortSignal) =>
  streamPost<RunEvent>("/runs/stream", { task_id: taskId, model: model || undefined }, onEvent, signal);

/* ---------------------------------------------------------------- 对话 */

export type ChatServer = { server: string; seed: string; user?: TaskUser };
export type ChatSummary = {
  id: string; title: string; domain: string; source: { task_id: string; mode: string }; model: string; user?: TaskUser;
  turns: number; live: boolean; created_at: string; updated_at: string;
};
export type Usage = { prompt: number; cache_read: number; output: number };
/** 模型这一轮实际看到和说的内容（pi 的 transcript）。 */
export type TranscriptItem = {
  role: string; text?: string; toolCalls?: { name: string; args: unknown }[]; toolName?: string; isError?: boolean;
};
export type AssistantMessage = {
  role: "assistant"; text: string; error: string; model: string; calls: Call[];
  tokens: Usage; cost: number | null; ms: number; at: string;
  usage?: Usage[]; transcript?: TranscriptItem[]; context?: number;   // 旧会话没有
};
export type ChatMessage =
  | { role: "user"; text: string; at: string }
  | { role: "event"; text: string; at: string }
  | AssistantMessage;
export type ChatChecks = { passed: boolean; checks: Check[]; at: string };
export type Chat = Omit<ChatSummary, "turns"> & {
  system_prompt: string; servers: ChatServer[]; tools: string[]; draft: string; messages: ChatMessage[];
  checks: ChatChecks | null;
};
export type ChatEvent =
  | { type: "step_start"; step: number; ms: number }
  | { type: "text"; step: number; delta: string }
  | { type: "step_end"; step: number; toolCalls: string[]; usage: Usage | null; ms: number }
  | { type: "tool_start"; seq: number; tool: string; args: unknown; turn: number; ms: number }
  | { type: "tool_end"; seq: number; tool: string; ok: boolean; ms: number; turn: number; preview: string }
  | { type: "message"; message: AssistantMessage }
  | { type: "error"; message: string };

export const listChats = () => get<ChatSummary[]>("/chats");
export const getChat = (id: string) => get<Chat>(`/chats/${id}`);
export const createChat = (taskId: string, mode: string, model: string) =>
  send<Chat>("POST", "/chats", { task_id: taskId, mode: mode || undefined, model: model || undefined });
export const resetChat = (id: string) => send<Chat>("POST", `/chats/${id}/reset`);
export const checkChat = (id: string) => send<ChatChecks>("POST", `/chats/${id}/check`);
export const deleteChat = (id: string) => send<null>("DELETE", `/chats/${id}`);
export const streamChat = (id: string, content: string, model: string, onEvent: (e: ChatEvent) => void,
  signal?: AbortSignal) => streamPost<ChatEvent>(`/chats/${id}/messages`, { content, model: model || undefined }, onEvent, signal);
