/* 后端接口（经 next.config 的 /api 代理；两个流式接口走 app/api/v1 下自己的代理，见 lib/sse-proxy.ts）。 */

export type ModelOption = { id: string; label: string; provider: string; vendor: string; default: boolean };

export type LastRun = { run_id: string; passed: boolean; checks_passed: number; checks_total: number; model: string };
export type TaskUser = { name: string; email: string } | null;
export type TaskRow = {
  task_id: string; domain: string; prompt: string; servers: string[]; user: TaskUser; tools: number; checks: number; last_run: LastRun | null;
  source?: "official" | "custom";   // custom = 我们自己写的题（data/custom/），不是 EnterpriseOps-Gym 原题
};
export type Verifier = { name: string; server: string; type: string; query: string; expected: unknown; how: string };
/** 题目的 gym_servers_config 一项，外加种子库每张表的行数。 */
export type TaskServer = {
  server: string; url: string; seed_database_file: string; context: Record<string, unknown>;
  user_info: Record<string, unknown> | null; user: TaskUser; table_rows: { table: string; rows: number }[];
};
export type TaskDetail = {
  task_id: string; domain: string; source?: "official" | "custom"; system_prompt: string; user_prompt: string;
  selected_tools: string[]; restricted_tools: string[]; verifiers: Verifier[];
  servers: TaskServer[];
  tools: { name: string; description: string }[];
};
export type Check = {
  name: string; passed: boolean; expected: unknown; actual: unknown; how: string; lenient_passed: boolean; error: string;
};
/** agent / delegation：哪个业务 agent、第几次分派发起的；rejected：没执行（参数不对或用户拒绝） */
export type Call = {
  seq: number; turn: number; tool: string; args: unknown; ok: boolean; ms: number; result: string;
  agent?: string; delegation?: string; rejected?: boolean;
};
export type RunSummary = {
  run_id: string; task_id: string; domain: string; model: string; passed: boolean;
  checks_passed: number; checks_total: number; tool_calls: number; tool_errors: number; steps: number; ms: number;
  delegation_count: number; parallel: boolean; unreported: number; failed: number;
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
  get<{ domains: string[]; tasks: TaskRow[] }>(`/tasks${domain ? `?domain=${domain}` : ""}`);
export const getTask = (id: string) => get<TaskDetail>(`/tasks/${encodeURIComponent(id)}`);
/** 一个领域的默认环境：被最多题目共用的种子库，以及其中出现过的身份 */
export type EnvInfo = {
  domain: string; tasks: number; total: number;
  servers: { server: string; url: string; seed_database_file: string }[];
  identities: Identity[];
};
/** 全公司（hq）的身份带各系统的角色和停用情况 */
export type Identity = {
  index: number; user: TaskUser; tasks: number;
  roles?: Partial<Record<"hr" | "itsm" | "csm" | "calendar", string>>; inactive?: string[];
};
export const listEnvs = () => get<EnvInfo[]>("/envs");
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

/* ---------------------------------------------------------------- team：调度和业务 agent */
/** 业务 agent 交回的状态：完成 / 受阻（无权限、被拒绝、做不了）/ 需要员工决定 / 出错 */
export type HandoffStatus = "done" | "blocked" | "needs_input" | "failed";
/** 一次分派：调度交给谁、交代了什么（task + context），业务 agent 交回了什么（summary + facts） */
export type Delegation = {
  id: string; agent: string; step: number; task: string; context: Record<string, unknown>;
  status: HandoffStatus; summary: string; facts: Record<string, unknown>; question?: string;
  steps: number; tool_calls: number; ms: number; usage: Usage[]; transcript: TranscriptItem[]; unreported?: boolean; error?: string;
  system_prompt?: string;   // 业务 agent 实际收到的系统提示词
  reviews?: Review[];       // 检查 agent 的每次检查（改过库又报 done 时才有）
};
/** 检查 agent 一次检查的结论；它的工具调用记在 delegation = "<分派 id>.check" 下 */
export type Review = { ok: boolean; problems: string[]; steps: number; ms: number; usage: Usage[]; transcript: TranscriptItem[]; unreported?: boolean };
/** 一次写操作确认；by：user = 你点的，all = 之前点了“本轮全部批准”，timeout = 没答复，ended = 轮已结束 */
export type Confirmation = {
  id: string; tool: string; args: Record<string, unknown>; agent?: string; delegation?: string;
  approved: boolean; by: "user" | "all" | "timeout" | "ended"; note?: string;
};
export const confirmChat = (id: string, confirmId: string, approve: boolean, all = false) =>
  send<null>("POST", `/chats/${id}/confirm`, { confirm_id: confirmId, approve, all });
export type ChatSummary = {
  id: string; title: string; domain: string; task_id: string | null; model: string; user?: TaskUser;
  turns: number; created_at: string; updated_at: string;
};
export type Usage = { prompt: number; cache_read: number; output: number };
/** 模型这一轮实际看到和说的内容（pi 的 transcript）。 */
export type TranscriptItem = {
  role: string; text?: string; toolCalls?: { name: string; args: unknown }[]; toolName?: string; isError?: boolean;
};
/** 一轮里库的改动：按 rowid 比对前后快照 */
export type Row = Record<string, unknown>;
export type TableChange = {
  server: string; table: string; added: Row[]; removed: Row[];
  changed: { before: Row; after: Row; cols: string[] }[];
  counts: { added: number; removed: number; changed: number };
};
export type AssistantMessage = {
  role: "assistant"; text: string; error: string; model: string; calls: Call[];
  tokens: Usage; cost: number | null; ms: number; at: string;
  changes?: TableChange[] | null;       // null = 没比对（取不到快照）
  checks?: ChatChecks | null;           // 做题时这一轮结束后的 verifiers
  usage?: Usage[]; transcript?: TranscriptItem[]; context?: number;   // 旧会话没有
  delegations?: Delegation[]; confirmations?: Confirmation[];
  system_prompt?: string;               // 调度（或单个 agent）实际收到的系统提示词
};
export type ChatMessage =
  | { role: "user"; text: string; at: string }
  | { role: "event"; text: string; at: string; kind?: "task" | "identity" | "reset" | "rebuild"; task_id?: string }
  | AssistantMessage;
export type ChatChecks = { passed: boolean; checks: Check[]; at: string };
export type Chat = Omit<ChatSummary, "turns"> & {
  identity: number; prompt: string;                         // prompt：当前基准题的 user_prompt
  verifiers: { name: string; how: string; expected: unknown; query: string; server: string }[];
  system_prompt: string; servers: ChatServer[]; tools: string[]; draft: string; messages: ChatMessage[];
  checks: ChatChecks | null;
  readonly?: boolean;         // 一次评测运行的回放：不能接着聊、没有库
  source?: "official" | "custom";   // 当前题是原题还是自定义的
  tag?: string;               // 回放时：属于哪批评测
};
/** 谁发出的事件：单 agent 时没有；team 里调度是 delegation = "main"，业务 agent 是 d1、d2… */
type By = { agent?: string; delegation?: string };
export type ChatEvent =
  | ({ type: "step_start"; step: number; ms: number } & By)
  | ({ type: "text"; step: number; delta: string } & By)
  | ({ type: "step_end"; step: number; toolCalls: string[]; usage: Usage | null; ms: number } & By)
  | ({ type: "tool_start"; seq: number; tool: string; args: unknown; turn: number; ms: number } & By)
  | ({ type: "tool_end"; seq: number; tool: string; ok: boolean; ms: number; turn: number; preview: string } & By)
  | { type: "delegate_start"; id: string; agent: string; label: string; step: number; task: string; context: Record<string, unknown> }
  | { type: "delegate_end"; id: string; agent: string; step: number; steps: number; ms: number;
      status: HandoffStatus; summary: string; facts: Record<string, unknown>; question?: string }
  | { type: "confirm"; id: string; tool: string; args: Record<string, unknown>; agent?: string; delegation?: string }
  | { type: "confirm_end"; id: string; approved: boolean; by: Confirmation["by"] }
  | { type: "changes"; changes: TableChange[] }
  | { type: "verify"; checks: Check[]; passed: boolean }
  | { type: "status"; stage: string }
  | { type: "message"; message: AssistantMessage }
  | { type: "error"; message: string };

export const listChats = () => get<ChatSummary[]>("/chats");
export const getChat = (id: string) => get<Chat>(`/chats/${id}`);
/** Langfuse 会话页前缀（拼上会话 id）；没开追踪是 null */
export const getObs = () => get<{ sessions: string | null }>("/obs");
/** 一次评测运行，按会话的形状（对话页只读回放） */
export const getRunChat = (runId: string) => get<Chat>(`/runs/${runId}/chat`);
/** 开会话：{domain, identity} 是一个领域的环境；{task_id} 直接进一道题 */
export const createChat = (src: { domain?: string; identity?: number; task_id?: string }, model: string) =>
  send<Chat>("POST", "/chats", { ...src, model: model || undefined });

/* ---------------------------------------------------------------- 评测批次 */

/** 一个评测批次（一个 tag 的报告）：配置、汇总、逐题结果 */
export type Batch = {
  tag: string; model: string;
  source: "official" | "custom" | "all"; sample: number | null; created_at: string;
  n: number; pass: number; check_rate: number; by_domain: Record<string, { n: number; pass: number }>;
  avg_tools: number; avg_calls: number; avg_seconds: number; avg_prompt: number;
  avg_delegations: number; parallel_rate: number; unreported_rate: number; failed_rate: number;
  cost: number | null; run_errors: number; wall_seconds: number | null;
  status: "running" | "done" | "stopped"; total: number;   // running 时 n 是已经跑完的题数
  tasks: Record<string, { passed: boolean; run_id: string; error: boolean; checks: string;
    delegations: number; parallel: boolean; unreported: number }>;
};
export type Batches = {
  hq: { n: number; custom: number; by_domain: Record<string, number>; employees: number };
  batches: Batch[];
};
export const getBatches = () => get<Batches>("/batches");
export const startBatch = (b: { model: string; sample: number; source: "official" | "custom" }) =>
  send<{ tag: string }>("POST", "/batches", { ...b, model: b.model || undefined });
export const startTask = (id: string, taskId: string) => send<Chat>("POST", `/chats/${id}/task`, { task_id: taskId });
export const setIdentity = (id: string, identity: number) => send<Chat>("POST", `/chats/${id}/identity`, { identity });
export type DbTables = { server: string; tables: { table: string; rows: number }[] }[];
export type DbPage = { server: string; table: string; offset: number; total: number; rows: Row[] };
export const dbTables = (id: string) => get<DbTables>(`/chats/${id}/db`);
export const dbTable = (id: string, server: string, table: string, offset = 0, rowids?: string[]) =>
  get<DbPage>(`/chats/${id}/db/${encodeURIComponent(server)}/${encodeURIComponent(table)}?offset=${offset}${rowids ? `&rowids=${rowids.join(",")}` : ""}`);
export const checkChat = (id: string) => send<ChatChecks>("POST", `/chats/${id}/check`);
export const deleteChat = (id: string) => send<null>("DELETE", `/chats/${id}`);
export const streamChat = (id: string, content: string, model: string, onEvent: (e: ChatEvent) => void,
  signal?: AbortSignal) =>
  streamPost<ChatEvent>(`/chats/${id}/messages`, { content, model: model || undefined }, onEvent, signal);
