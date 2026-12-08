/** 后端 API 类型与调用封装（经 Next.js rewrites 代理到 Python 后端）。 */

// ==================== 类型 ====================
export interface Citation {
  doc_id: string;
  doc_title: string;
  dept_id: string;
  chunk_index: number;
  section_path: string[];
  snippet: string;
}

export interface DeptRoute {
  type?: "rag";
  dept_ids: string[];
  dept_names: string[];
  matched_by: string;
  confidence: number;
  reasons: string[];
}

/** 工具路径：个人 / 组织数据问题由 ToolAgent 直接查 HR 服务，不走 RAG。 */
export interface ToolRoute {
  type: "tool";
  tool: string;
  args: Record<string, unknown>;
}

/** Agent 路径：模型自主多步调用工具（检索制度 / 查 HR 数据），runtime 为 pi 或 python。 */
export interface AgentToolCall {
  tool: string;
  args: Record<string, unknown>;
  turn?: number;
  status: string; // ok | permission_denied | not_found | not_allowed | tool_error | bad_arguments
  ms: number;
}

export interface AgentRoute {
  type: "agent";
  runtime: "pi" | "python";
  steps: number;
  tools: AgentToolCall[];
  suggested_depts: string[];
}

/** 元问题（问候 / 能力 / 身份 / 致谢）：直接回答，不检索。 */
export interface MetaRoute {
  type: "meta";
  kind: string;
}

export interface ChatResult {
  session_id: string;
  answer: string;
  citations: Citation[];
  dept_ids: string[];
  confidence: number;
  intent_type: string;
  verification: {
    passed: boolean; score: number; issues: string[]; refused?: boolean; reason?: string;
    mode?: "llm" | "extractive" | "meta" | "agent";
  };
  retrieved_count: number;
  route?: DeptRoute | ToolRoute | MetaRoute | AgentRoute | null;
  /** 本轮生成的待确认单（业务规格 §8）。 */
  actions?: PendingAction[];
  /** 数据工具结果整理成的展示卡片（backend/app/harness/cards.py）。 */
  cards?: ResultCard[];
  /** 本次回答的 token 汇总（含缓存命中率）。 */
  usage?: UsageSummary;
}

// ==================== 结果卡片（通用块） ====================
export type CardTone = "ok" | "warn" | "bad" | "info" | "quiet" | "accent";
export type CardBlock =
  | { kind: "stats"; items: { label: string; value: string; tone?: CardTone | null; hint?: string | null }[] }
  | { kind: "bars"; items: { label: string; value: string; max: number; tone?: CardTone | null;
      segments: { value: number; tone: CardTone; label: string }[]; marker?: { value: number; label: string } }[];
      legend?: { label: string; tone: CardTone }[] }
  | { kind: "table"; columns: string[]; rows: (string | number)[][]; tones?: string[][]; more?: number }
  | { kind: "steps"; items: { label: string; who: string; status: string; note?: string | null }[] }
  | { kind: "note"; text: string; tone?: CardTone };
export interface ResultCard {
  tool: string;
  seq?: number;
  title: string;
  subtitle?: string | null;
  icon?: string;
  blocks: CardBlock[];
}

// ==================== 办事：待确认单 / 申请单 / 审批（业务规格 §5、§8） ====================
export type CheckLevel = "ok" | "warn" | "block";
export interface ActionCheck { level: CheckLevel; text: string }
export interface SummaryItem { label: string; value: string }

/** 审批链上的一环（待确认单里是预计审批人）。 */
export interface ApprovalChainItem {
  role?: string;
  label: string;
  approver_id?: string | null;
  approver_name: string | null;
}

export type PendingActionStatus = "pending" | "confirmed" | "cancelled" | "expired";

/** 待确认单 pending_actions（§5.1）。工具返回里的 id 叫 action_id，接口里叫 _id，两者都兼容。 */
export interface PendingAction {
  _id: string;
  action_id?: string;
  kind: "create" | "update" | "cancel" | "decision";
  type: string | null;
  tool: string;
  status: PendingActionStatus;
  user_id?: string;
  emp_id?: string;
  session_id?: string;
  title: string;
  summary: SummaryItem[];
  payload?: Record<string, unknown>;
  checks: ActionCheck[];
  blocking: boolean;
  approval_chain: ApprovalChainItem[];
  target_request_id?: string | null;
  result_request_id?: string | null;
  created_at?: string;
  expires_at?: string;
}

export type RequestStatus = "pending" | "returned" | "approved" | "rejected" | "cancelled" | "open" | "in_progress" | "resolved" | "submitted";
export type StepStatus = "pending" | "approved" | "rejected" | "returned" | "waiting" | "skipped";

export interface RequestStep {
  role: string;
  label: string;
  approver_id: string | null;
  approver_name: string | null;
  queue: string | null;
  status: StepStatus;
  decided_by: string | null;
  decided_at: string | null;
  comment: string | null;
}

export interface RequestHistoryEntry {
  at: string;
  by: string;
  by_name?: string;
  event: "submitted" | "approved" | "rejected" | "returned" | "updated" | "resubmitted" | "cancelled" | "commented";
  comment: string | null;
  changes?: Record<string, [unknown, unknown]>;
}

/** 申请单 requests（§5.2）。 */
export interface OARequest {
  _id: string;
  type: string;
  title: string;
  requester: string;
  requester_name: string;
  dept_id: string;
  payload: Record<string, unknown>;
  amount_usd?: number | null;
  status: RequestStatus;
  steps: RequestStep[];
  current_step: number | null;
  checks: ActionCheck[];
  history: RequestHistoryEntry[];
  created_at: string;
  updated_at: string;
  source?: "assistant" | "seed";
}

/** 当前用户可见的 skill 目录项（GET /api/v1/skills）。 */
export interface SkillCatalogItem {
  name: string;
  title: string;
  description: string;
  domain: string;
  tools: string[];
}

export interface ActionResult { action: PendingAction; request?: OARequest | null }

/** 历史会话摘要（“最近”边栏列表项）。 */
export interface SessionSummary {
  session_id: string;
  title: string;
  message_count: number;
  updated_at: string;
}

/** 会话历史中的单条消息。 */
export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
  query?: string;
  actions?: PendingAction[];
}

export interface Department {
  _id: string;
  name: string;
  name_en?: string;
  category?: string;
  admin_users?: string[];
  agent_config?: Record<string, unknown>;
  loop_phase?: string;
  review_stats?: { total: number; correct: number; accuracy: number };
  fade_out?: { achieved_at: string; accuracy: number; samples: number; reason: string } | null;
}

export interface User {
  id: string;
  username: string;
  name: string;
  role: "employee" | "admin";
  dept_id: string;
  emp_id?: string;
  roles?: string[];
}

// ==================== 员工数据（HR / 组织） ====================
export interface EmployeeProfile {
  user_id: string;
  emp_id: string;
  name: string;
  dept_id: string;
  title: string;
  level: string;
  country: string;
  entity: string;
  manager_id: string | null;
  direct_reports: string[];
  roles: string[];
  capabilities: string[];
  is_admin: boolean;
  tools: string[];
}

export interface Payslip {
  emp_id: string;
  period: string;
  currency: string;
  gross: number;
  earnings?: Record<string, number>;
  deductions: Record<string, number>;
  net: number;
  unpaid_leave_days: number;
}

export interface TimeOffRecord {
  id: string;
  type: string;
  start: string;
  end: string;
  days: number;
  status: string;
}

export interface TimeOffSummary {
  emp_id: string;
  name: string;
  records: TimeOffRecord[];
  total_days: number;
}

export interface EmployeePublic {
  emp_id: string;
  name: string;
  email: string;
  dept_id: string;
  title: string;
  level: string;
  country: string;
  manager_id: string | null;
}

export interface PipelineStage {
  key: string;
  name: string;
  done: boolean;
  detail?: string;
}

export interface Document {
  _id: string;
  dept_id: string;
  title: string;
  doc_type: string;
  version?: string;
  status: string;
  effective_date?: string | null;
  tags?: string[];
  chunk_count?: number;
  vector_status?: string;
  applicable_scope?: string[];
  cross_refs?: string[];
  pipeline_stages?: PipelineStage[];
  source?: { file_name: string; uploaded_by: string; uploaded_at: string };
  created_at?: string;
  updated_at?: string;
  chunks?: unknown[];
}

export interface QAItem {
  question: string;
  expected: string;
  answer: string;
  citations: Citation[];
  confidence: number;
  verdict: string | null;
  correct: boolean | null;
  correction: string;
}

export interface ReviewOrder {
  _id: string;
  dept_id: string;
  doc_id: string;
  doc_title: string;
  status: string;
  qa_pairs: QAItem[];
  total: number;
  correct: number;
  accuracy: number | null;
  created_at: string;
  reviewed_at?: string | null;
  reviewed_by?: string | null;
}

export interface Skill {
  _id: string;
  name: string;
  dept_id?: string;
  scope?: string;
  trigger?: { intent_patterns?: string[]; confidence_threshold?: number };
  action?: Record<string, unknown>;
  metrics?: { trigger_count?: number; success_rate?: number; avg_latency_ms?: number };
  version?: number;
  status?: string;
  auto_generated?: boolean;
  confidence?: number;
  created_by?: string;
  created_at?: string;
  unique_rules?: string[];
  rubric_rules?: string[];
  description?: string;
  origin?: string;
  gray_percent?: number;
  replay?: { baseline_score?: number; candidate_score?: number; delta?: number; passed?: boolean };
}

export interface Hook {
  _id: string;
  name: string;
  scope?: string;
  trigger?: Record<string, unknown>;
  action?: Record<string, unknown>;
  confidence?: number;
  status?: string;
  auto_generated?: boolean;
}

export interface Rule {
  _id: string;
  name: string;
  scope?: string;
  content?: string;
  priority?: number;
  status?: string;
  auto_generated?: boolean;
}

export interface AgentInfo {
  _id: string;
  name: string;
  name_en?: string;
  model: string;
  temperature: number;
  agent_config: Record<string, unknown>;
  loop_phase: string;
  review_stats: { total: number; correct: number; accuracy: number };
  doc_count: number;
  skill_count: number;
  hook_count: number;
  hot_queries: { q: string; n: number }[];
  replicas: number;
}

export interface MemoryPlaneInsight {
  key: "working" | "episodic" | "user" | "organization" | "learning";
  name: string;
  count: number;
  detail: string;
  store: string;
}

export interface SystemInsights {
  memory_planes: MemoryPlaneInsight[];
  fact_plane: {
    documents: number;
    active_documents: number;
    chunks: number;
    relations: number;
    conflicts: number;
  };
  governance: { usage_records: number; stale_org_memory: number; invalidated_user_memory: number };
  evolution: {
    strategy_versions: number;
    executions: number;
    experiments: Array<Record<string, unknown>>;
    proposals: Array<Record<string, unknown>>;
    treatment: number;
    control: number;
  };
  signals: Record<string, number>;
  recent_traces: Array<{
    id: string; query: string; latency_ms: number; success: boolean; intent: string; created_at: string;
  }>;
}

export interface MemorySource { session_id?: string; quote?: string; said_at?: string }

export interface UserMemoryItem {
  _id: string;
  key: string;
  value: unknown;
  category: string;
  kind?: string;
  status?: "active" | "superseded" | "invalidated";
  source_type?: string;
  source?: MemorySource;
  /** 这条更新了哪条旧记忆 */
  replaces?: { id: string; value: unknown };
  revision?: number;
  valid_at?: string;
  invalid_at?: string | null;
  invalid_source?: MemorySource;
  created_at?: string;
  last_confirmed_at?: string;
  expires_at?: string;
}

export interface MemorySettings { instructions: string; auto_memory: boolean; updated_at?: string }

export interface Dashboard {
  loop_phase_global: string;
  loop_enabled: boolean;
  thresholds: Record<string, number>;
  departments: Array<
    Department & {
      doc_count: number;
      chunk_count: number;
      skill_count: number;
      conflict_count: number;
    }
  >;
  skills: Skill[];
  hooks: Hook[];
  rules: Rule[];
  feedback: { total: number; up: number; down: number; adoption_rate: number };
  trace_count: number;
  pending_review_count: number;
  test_question_count: number;
}

interface ApiResponse<T> {
  code: number;
  message: string;
  data: T;
}

// ==================== 鉴权 token 存取 ====================
const TOKEN_KEY = "oa_token";

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_KEY);
}
export function setToken(token: string) {
  window.localStorage.setItem(TOKEN_KEY, token);
}
export function clearToken() {
  window.localStorage.removeItem(TOKEN_KEY);
}

// ==================== 请求封装 ====================
/** 带 HTTP 状态码的错误，调用方据此区分 403 / 409 等。 */
export class ApiError extends Error {
  status: number;
  detail: unknown;
  constructor(message: string, status: number, detail?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

function errorText(json: unknown, status: number): string {
  if (json && typeof json === "object") {
    const o = json as { detail?: unknown; message?: unknown };
    if (typeof o.detail === "string") return o.detail;
    if (o.detail && typeof o.detail === "object") {
      const d = o.detail as { message?: unknown; msg?: unknown; error?: unknown };
      const m = d.message ?? d.error ?? d.msg;
      if (typeof m === "string") return m;
    }
    if (Array.isArray(o.detail) && typeof (o.detail[0] as { msg?: unknown })?.msg === "string") return (o.detail[0] as { msg: string }).msg;
    if (typeof o.message === "string" && o.message) return o.message;
  }
  return `HTTP ${status}`;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string> | undefined),
  };
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const resp = await fetch(path, { ...options, headers });
  let json: ApiResponse<T> | { detail?: string } = { code: -1, message: "请求失败", data: null as unknown as T };
  try {
    json = (await resp.json()) as ApiResponse<T>;
  } catch {
    /* ignore parse error */
  }
  if (!resp.ok) {
    throw new ApiError(errorText(json, resp.status), resp.status, (json as { detail?: unknown }).detail);
  }
  if (json && typeof json === "object" && "code" in json && (json as ApiResponse<T>).code !== 0) {
    throw new ApiError((json as ApiResponse<T>).message || "请求失败", resp.status);
  }
  // 兼容不带 {code, message, data} 外壳的响应
  if (json && typeof json === "object" && !("code" in json)) return json as unknown as T;
  return (json as ApiResponse<T>).data;
}

// ==================== 鉴权 ====================
export async function login(username: string, password: string): Promise<{ token: string; user: User }> {
  return request<{ token: string; user: User }>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export async function me(): Promise<User> {
  return request<User>("/api/v1/auth/me");
}

// ==================== 问答 ====================
export async function listDepartments(): Promise<Department[]> {
  return request<Department[]>("/api/v1/departments");
}

export async function askQuestion(payload: {
  query: string;
  session_id: string | null;
  dept_ids: string[] | null;
  model?: string | null;
}): Promise<ChatResult> {
  return request<ChatResult>("/api/v1/chat", {
    method: "POST",
    body: JSON.stringify({
      query: payload.query,
      session_id: payload.session_id,
      dept_ids: payload.dept_ids,
      model: payload.model || null,
    }),
  });
}

/** 可切换的对话模型（输入框右下角）。price 为每百万 token 单价，没配置时为 null。 */
export interface ModelOption {
  id: string; label: string; provider: string; vendor: string; default: boolean;
  price: { input_miss: number; input_hit: number; output: number } | null;
}
export interface ModelCatalog { default: string; currency: string; models: ModelOption[] }

export async function listModels(): Promise<ModelCatalog> {
  return request<ModelCatalog>("/api/v1/models");
}

/** 进度事件：/chat/stream 边执行边推送，最后一条 type=result 为完整结果。 */
export type StreamEvent = (
  | { type: "stage"; stage: "plan" | "agent" | "verify" | "rewrite"; suggested_depts?: string[]; skills?: string[];
      rules?: number; rule_names?: string[]; catalog?: string[]; memory_chars?: number; calendar?: boolean; org?: boolean;
      base_tools?: string[]; runtime?: string; evidence?: number; issues?: string[] }
  | { type: "turn"; turn: number; tools?: string[] }
  | { type: "tool_start"; tool: string; args: Record<string, unknown>; step: number; turn?: number }
  | { type: "tool_end"; tool: string; args: Record<string, unknown>; status: string; ms: number; step: number; turn?: number;
      preview?: string; error?: string;
      hits?: { title: string; dept: string; source_id: string; section?: string }[]; widened_from?: string[] | null;
      expanded?: { term: string; canonical: string }[];
      skill?: { name: string; title: string; unlocked_tools?: string[]; request_types?: string[]; chars?: number };
      card?: ResultCard }
  | { type: "verdict"; passed?: boolean; score?: number | null; issues?: string[]; skipped?: boolean }
  | { type: "action"; action: PendingAction }
  | { type: "result"; data: ChatResult }
  | { type: "error"; message: string }
) & { t?: number };

/** 流式提问：逐条回调进度事件，返回最终结果；流不可用时回退到普通接口。 */
export async function askQuestionStream(
  payload: { query: string; session_id: string | null; dept_ids: string[] | null; model?: string | null },
  onEvent: (e: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<ChatResult> {
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream" };
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const resp = await fetch("/api/v1/chat/stream", { method: "POST", headers, body: JSON.stringify(payload), signal });
  if (!resp.ok || !resp.body) {
    if (resp.status === 401 || resp.status === 403) throw new Error(`HTTP ${resp.status}`);
    return askQuestion(payload);
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let result: ChatResult | null = null;
  // 后端每 15 秒至少发一次心跳；60 秒什么都没收到，说明连接已断（例如后端重启），别让界面一直转圈
  const IDLE_MS = 60_000;
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const idle = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("连接中断，请重试")), IDLE_MS);
    });
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await Promise.race([reader.read(), idle]);
    } catch (e) {
      reader.cancel().catch(() => undefined);
      throw e;
    } finally {
      clearTimeout(timer);
    }
    const { value, done } = chunk;
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const line = buf.slice(0, idx).replace(/^data: ?/, "");
      buf = buf.slice(idx + 2);
      if (!line || line === "[DONE]") continue;
      let ev: StreamEvent;
      try { ev = JSON.parse(line) as StreamEvent; } catch { continue; }
      if (ev.type === "error") throw new Error(ev.message);
      if (ev.type === "result") result = ev.data;
      onEvent(ev);
    }
  }
  if (!result) throw new Error("回答中断，请重试");
  return result;
}

/** 提交显式反馈（点赞 👍 / 点踩 👎 / 纠错 correction），计入回答采纳率。 */
export async function submitFeedback(payload: {
  session_id: string;
  query: string;
  answer: string;
  signal: "up" | "down" | "correction";
}): Promise<{ received: string }> {
  return request<{ received: string }>("/api/v1/feedback", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function submitImplicitFeedback(payload: {
  session_id: string;
  signal: "copy" | "follow_up" | "abandon";
  query?: string;
  answer?: string;
}): Promise<{ received: string }> {
  return request<{ received: string }>("/api/v1/feedback/implicit", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ==================== 会话历史（“最近”边栏） ====================
/** 列出某用户的历史会话（按最近活跃时间倒序）。 */
export async function listSessions(): Promise<SessionSummary[]> {
  return request<SessionSummary[]>("/api/v1/chat/sessions");
}

/** 读取某会话的完整消息历史。 */
/** 一次模型调用的 token：prompt = 全部输入，cache_read = 命中前缀缓存的部分。 */
export interface CallUsage { phase: "agent" | "rewrite" | "verify"; prompt: number; cache_read: number; output: number }
export interface UsageSummary {
  calls: number; prompt: number; cache_read: number; output: number; hit_rate: number | null; model?: string;
}
export interface TranscriptMsg {
  role: string; text?: string; toolCalls?: { name: string; args: unknown }[]; toolName?: string; isError?: boolean;
}
export interface RunLog {
  _id: string; query: string; created_at: string; runtime: string; latency_ms: number; model?: string;
  system_prompt: string; input_messages: { role: string; content: string }[];
  transcript: { phase: string; runtime: string; messages: TranscriptMsg[] }[];
  usage: CallUsage[]; usage_summary: UsageSummary; answer: string;
  verification?: { passed?: boolean; score?: number | null; issues?: string[]; retries?: number };
}
export interface SessionTranscript { session_id: string; turns: RunLog[]; usage: UsageSummary }

export async function sessionTranscript(sessionId: string): Promise<SessionTranscript> {
  return request<SessionTranscript>(`/api/v1/chat/${sessionId}/transcript`);
}

export async function sessionHistory(sessionId: string): Promise<HistoryMessage[]> {
  return request<HistoryMessage[]>(`/api/v1/chat/${sessionId}/history`);
}

/** 删除某会话（同时清除工作记忆与持久 trace）。 */
export async function deleteSession(sessionId: string): Promise<{ cleared: string }> {
  return request<{ cleared: string }>(`/api/v1/chat/${sessionId}`, { method: "DELETE" });
}

// ==================== 文档 ====================
export async function listDocuments(deptId?: string, status?: string): Promise<Document[]> {
  const q = new URLSearchParams();
  if (deptId) q.set("dept_id", deptId);
  if (status) q.set("status", status);
  const qs = q.toString();
  return request<Document[]>(`/api/v1/documents${qs ? "?" + qs : ""}`);
}

export async function getDocument(id: string): Promise<Document> {
  return request<Document>(`/api/v1/documents/${id}`);
}

export async function uploadDocument(
  file: File,
  deptId: string,
  uploadedBy = "admin"
): Promise<{ queued: boolean; job_id: string; file_name: string }> {
  const form = new FormData();
  form.append("file", file);
  form.append("dept_id", deptId);
  form.append("uploaded_by", uploadedBy);
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const resp = await fetch("/api/v1/documents/upload", { method: "POST", headers, body: form });
  const json = (await resp.json()) as ApiResponse<{ queued: boolean; job_id: string; file_name: string }>;
  if (!resp.ok || json.code !== 0) throw new Error(json.message || "上传失败");
  return json.data;
}

export interface AsyncJob {
  _id: string;
  type: string;
  status: "queued" | "running" | "completed" | "failed";
  result?: { document_id?: string; relations?: number; review_id?: string; error?: string };
}

export interface LoopCycleReport {
  cycle_id: string;
  started_at: string;
  completed_at: string;
  duration_ms: number;
  observed: number;
  bad_cases: number;
  signals: Record<string, number>;
  reflect: { root_causes?: Record<string, number>; suggestions?: Array<Record<string, unknown>> };
  adaptations: Array<{ type?: string; id?: string; name?: string; dept_id?: string; auto_activated?: boolean }>;
  deployed: { skills?: number; hooks?: number; rules?: number; rolled_back?: number };
  before: Record<string, number>;
  after: Record<string, number>;
  changes: Record<string, number>;
  summary: string;
  next_action: string;
  memory_retention?: Record<string, number>;
}

export interface LoopJob {
  _id: string;
  type: "run_loop";
  status: "queued" | "running" | "completed" | "failed";
  progress?: { stage?: string; detail?: string };
  result?: LoopCycleReport | { error?: string };
  created_at: string;
  updated_at: string;
}

export async function getUploadJob(jobId: string): Promise<AsyncJob> {
  return request<AsyncJob>(`/api/v1/documents/jobs/${jobId}`);
}

export async function updateDocumentStatus(id: string, status: string): Promise<{ doc_id: string; status: string }> {
  return request(`/api/v1/documents/${id}/status`, {
    method: "POST",
    body: JSON.stringify({ status }),
  });
}

// ==================== 管理端 ====================
export async function dashboard(): Promise<Dashboard> {
  return request<Dashboard>("/api/v1/admin/dashboard");
}

export async function agents(): Promise<AgentInfo[]> {
  return request<AgentInfo[]>("/api/v1/admin/agents");
}

export async function listReviewOrders(deptId?: string, status?: string): Promise<ReviewOrder[]> {
  const q = new URLSearchParams();
  if (deptId) q.set("dept_id", deptId);
  if (status) q.set("status", status);
  const qs = q.toString();
  return request<ReviewOrder[]>(`/api/v1/admin/review/orders${qs ? "?" + qs : ""}`);
}

export async function getReviewOrder(id: string): Promise<ReviewOrder> {
  return request<ReviewOrder>(`/api/v1/admin/review/orders/${id}`);
}

export async function submitReview(
  id: string,
  verdicts: { index: number; correct: boolean; correction: string }[]
): Promise<ReviewOrder> {
  return request<ReviewOrder>(`/api/v1/admin/review/orders/${id}/submit`, {
    method: "POST",
    body: JSON.stringify({ verdicts }),
  });
}

export async function generateReview(docId: string): Promise<ReviewOrder | null> {
  return request<ReviewOrder | null>(`/api/v1/admin/documents/${docId}/review`, { method: "POST" });
}

export async function listAdminSkills(status?: string): Promise<Skill[]> {
  const q = status ? `?status=${encodeURIComponent(status)}` : "";
  return request<Skill[]>(`/api/v1/admin/skills${q}`);
}

export async function approveSkill(id: string): Promise<Skill> {
  return request<Skill>(`/api/v1/admin/skills/${id}/approve`, { method: "POST" });
}

export async function listHooks(): Promise<Hook[]> {
  return request<Hook[]>("/api/v1/admin/hooks");
}

export async function listRules(): Promise<Rule[]> {
  return request<Rule[]>("/api/v1/admin/rules");
}

export async function runLoop(): Promise<{ queued: boolean; job_id: string; status: string; message: string }> {
  return request<{ queued: boolean; job_id: string; status: string; message: string }>("/api/v1/admin/loop/run", { method: "POST" });
}

export async function getLoopJob(jobId: string): Promise<LoopJob> {
  return request<LoopJob>(`/api/v1/admin/loop/jobs/${jobId}`);
}

export async function listLoopJobs(limit = 10): Promise<LoopJob[]> {
  return request<LoopJob[]>(`/api/v1/admin/loop/jobs?limit=${limit}`);
}

export async function loopStats(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>("/api/v1/admin/loop/stats");
}

export async function pendingFeedback(): Promise<Record<string, unknown>[]> {
  return request<Record<string, unknown>[]>("/api/v1/admin/feedback/pending");
}

export async function listTraces(limit = 50): Promise<Record<string, unknown>[]> {
  return request<Record<string, unknown>[]>(`/api/v1/admin/traces?limit=${limit}`);
}

/** Token 用量统计（/admin/usage）。prompt = 全部输入 token，cache_read = 命中前缀缓存，uncached = prompt − cache_read。 */
export interface TokenTotals {
  calls: number; prompt: number; cache_read: number; uncached: number; output: number; hit_rate: number | null;
}
export interface UsageStats {
  days: number; since: string;
  pricing: { currency: string; unpriced_tokens: number; priced_models: number };
  totals: TokenTotals & { answers: number; sessions: number; tool_calls: number; cost: number; cost_without_cache: number };
  averages: {
    per_call: { prompt: number; output: number };
    per_answer: { prompt: number; output: number; calls: number; tool_calls: number; latency_s: number };
    per_session: { prompt: number; output: number; answers: number };
    per_tool_result: number;
  };
  percentiles: { answer_prompt_p50: number; answer_prompt_p90: number; answer_latency_p50: number; answer_latency_p90: number };
  by_source: (TokenTotals & { source: string; label: string })[];
  by_model: (TokenTotals & {
    model: string; label: string; vendor: string; cost: number | null; cost_without_cache: number | null;
    price: { input_miss: number; input_hit: number; output: number } | null;
    answers: number; per_answer_prompt: number | null; latency_s: number | null;
  })[];
  by_day: (TokenTotals & { day: string })[];
  by_tool: { tool: string; calls: number; errors: number; avg_result_tokens: number; total_result_tokens: number }[];
  by_variant: (TokenTotals & { variant: string; answers: number })[];
  by_round: { round: number; calls: number; prompt: number; hit_rate: number | null }[];
}

export async function usageStats(days = 7): Promise<UsageStats> {
  return request<UsageStats>(`/api/v1/admin/usage?days=${days}`);
}

export async function systemInsights(): Promise<SystemInsights> {
  return request<SystemInsights>("/api/v1/admin/system-insights");
}

export async function setLoopPhase(phase: string): Promise<{ loop_phase: string }> {
  return request<{ loop_phase: string }>("/api/v1/admin/loop/phase", {
    method: "POST",
    body: JSON.stringify({ phase }),
  });
}

export async function createDepartment(payload: {
  id: string;
  name: string;
  name_en?: string;
  category?: string;
  admin_users?: string[];
}): Promise<Department> {
  return request<Department>("/api/v1/departments", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function myMemories(): Promise<UserMemoryItem[]> {
  return request<UserMemoryItem[]>("/api/v1/memory/me");
}

/** 已失效的记忆：被新说法取代或被否定的旧版本 */
export async function memoryHistory(): Promise<UserMemoryItem[]> {
  return request<UserMemoryItem[]>("/api/v1/memory/me/history");
}

export async function memorySettings(): Promise<MemorySettings> {
  return request<MemorySettings>("/api/v1/memory/me/settings");
}

export async function saveMemorySettings(payload: { instructions?: string; auto_memory?: boolean }): Promise<MemorySettings> {
  return request<MemorySettings>("/api/v1/memory/me/settings", { method: "PUT", body: JSON.stringify(payload) });
}

export async function rememberForMe(payload: {
  text?: string; key?: string; value?: unknown; category?: string; consent?: boolean;
}): Promise<UserMemoryItem> {
  return request<UserMemoryItem>("/api/v1/memory/me", {
    method: "POST",
    body: JSON.stringify({ ...payload, consent: payload.consent ?? true }),
  });
}

export async function forgetMemory(id: string): Promise<{ deleted: string }> {
  return request<{ deleted: string }>(`/api/v1/memory/me/${id}`, { method: "DELETE" });
}

export async function checkHealth(): Promise<boolean> {
  try {
    const resp = await fetch("/healthz");
    return resp.ok;
  } catch {
    return false;
  }
}

// ==================== 员工数据接口 ====================
export async function myProfile(): Promise<EmployeeProfile> {
  return request<EmployeeProfile>("/api/v1/hr/me");
}

export async function listPayslips(empId?: string): Promise<Payslip[]> {
  const q = empId ? `?emp_id=${encodeURIComponent(empId)}` : "";
  return request<Payslip[]>(`/api/v1/hr/payslips${q}`);
}

export async function listTimeOff(empId?: string, year?: number): Promise<TimeOffSummary> {
  const q = new URLSearchParams();
  if (empId) q.set("emp_id", empId);
  if (year) q.set("year", String(year));
  const qs = q.toString();
  return request<TimeOffSummary>(`/api/v1/hr/time-off${qs ? "?" + qs : ""}`);
}

export async function myReports(): Promise<EmployeePublic[]> {
  return request<EmployeePublic[]>("/api/v1/org/reports");
}

export async function getEmployee(empId: string): Promise<EmployeePublic> {
  return request<EmployeePublic>(`/api/v1/org/employees/${encodeURIComponent(empId)}`);
}

// ==================== 办事：待确认单 / 申请 / 审批 ====================
/** 待确认单的 id：接口里是 _id，工具原始返回里是 action_id。 */
export function actionId(a: Pick<PendingAction, "_id" | "action_id">): string {
  return a._id || a.action_id || "";
}

/** 用户确认待确认单。block 或已过期时后端返回 409（ApiError.status === 409）。 */
export async function confirmAction(id: string): Promise<ActionResult> {
  return request<ActionResult>(`/api/v1/actions/${encodeURIComponent(id)}/confirm`, { method: "POST" });
}

export async function cancelAction(id: string): Promise<ActionResult> {
  return request<ActionResult>(`/api/v1/actions/${encodeURIComponent(id)}/cancel`, { method: "POST" });
}

function unwrapRequest(r: OARequest | { request: OARequest }): OARequest {
  return "request" in r && r.request ? r.request : (r as OARequest);
}

export async function listMyRequests(params?: { type?: string; status?: string }): Promise<OARequest[]> {
  const q = new URLSearchParams();
  if (params?.type) q.set("type", params.type);
  if (params?.status) q.set("status", params.status);
  const qs = q.toString();
  const r = await request<{ items: OARequest[] }>(`/api/v1/requests${qs ? "?" + qs : ""}`);
  return r?.items ?? [];
}

export async function getRequest(id: string): Promise<OARequest> {
  return unwrapRequest(await request<OARequest | { request: OARequest }>(`/api/v1/requests/${encodeURIComponent(id)}`));
}

export async function listApprovals(): Promise<OARequest[]> {
  const r = await request<{ items: OARequest[] }>("/api/v1/approvals");
  return r?.items ?? [];
}

export async function decideApproval(requestId: string, decision: "approve" | "reject" | "return", comment?: string): Promise<OARequest> {
  const r = await request<{ request: OARequest }>(`/api/v1/approvals/${encodeURIComponent(requestId)}`, {
    method: "POST",
    body: JSON.stringify(comment ? { decision, comment } : { decision }),
  });
  return unwrapRequest(r);
}

/** 当前用户可见的 skill 目录（与管理端的 listAdminSkills 不同）。 */
export async function listSkills(): Promise<SkillCatalogItem[]> {
  const r = await request<{ items: SkillCatalogItem[] }>("/api/v1/skills");
  return r?.items ?? [];
}

export interface BusinessStructure {
  domains: { name: string; skills: {
    name: string; title: string; description: string; tools: string[]; requests: string[];
  }[] }[];
  base_tools: string[];
  tool_count: number;
}
export interface DatabaseStructure {
  storage: string;
  sample_limit: number;
  groups: { name: string; collections: { name: string; fields: Record<string, string[]> }[] }[];
}
export const businessStructure = () => request<BusinessStructure>("/api/v1/admin/structure");
export const databaseStructure = () => request<DatabaseStructure>("/api/v1/admin/structure/database");
