/**
 * 可观测：OpenTelemetry 埋点，OTLP 导出到 Langfuse（也可以换成任何收 OTLP 的后端，比如 Phoenix）。
 *
 * 一次对话轮 / 一道评测题 = 一条 trace：
 *
 *   chat | eval            根：会话 id、用户、题目、输入输出、判分
 *   └─ agent               pi Agent 跑一轮
 *      ├─ generation       每次模型调用：上下文、回复、用量（含缓存命中）、费用、首 token 时间
 *      ├─ tool <name>      每次工具调用：参数、结果、是否出错
 *      └─ ...
 *
 * 属性分三类：
 *   pi.ai.*           pi-telemetry 规定的字段名（pi 只定义名字，不负责导出）
 *   gen_ai.*          OTel 的 GenAI 语义约定，各家后端通用
 *   langfuse.*        Langfuse 专用：观测类型、输入输出、用量明细、会话 / 用户 / 标签
 * 换后端只需改导出地址，埋点不动。
 *
 * 没配置 LANGFUSE_* 时不注册 provider，OTel API 全是空操作，没有开销。
 */
import { context, trace, SpanStatusCode, type Attributes, type Context, type Span } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, type SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

export interface ObsConfig {
  /** Langfuse 地址，例如 http://localhost:3100；容器里是 http://langfuse-web:3000 */
  host: string;
  publicKey: string;
  secretKey: string;
}

export const tracer = () => trace.getTracer("oa-gym-agent");

let active: { provider: NodeTracerProvider; cfg: ObsConfig } | null = null;
/** 还没发完的 score 请求：退出前等它们 */
const pending = new Set<Promise<unknown>>();

/** 注册全局 tracer。processor 可替换（测试用内存导出器）。 */
export function initTracing(cfg: ObsConfig | null, processor?: SpanProcessor): boolean {
  if (!cfg && !processor) return false;
  const spanProcessors = processor ? [processor] : [new BatchSpanProcessor(new OTLPTraceExporter({
    url: `${cfg!.host.replace(/\/$/, "")}/api/public/otel/v1/traces`,
    headers: { Authorization: basicAuth(cfg!) },
  }), { scheduledDelayMillis: 2000 })];
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": "oa-gym-agent" }),
    spanProcessors,
  });
  provider.register();   // 同时注册 AsyncLocalStorage 上下文：await 之后 context.active() 仍是当前 span
  active = cfg ? { provider, cfg } : { provider, cfg: { host: "", publicKey: "", secretKey: "" } };
  return true;
}

/** 退出前把缓冲里的 span 发完 */
export async function shutdownTracing(): Promise<void> {
  if (!active) return;
  await Promise.allSettled([...pending]);
  await active.provider.shutdown().catch((e) => console.warn("[obs] shutdown:", e));
  trace.disable();
  context.disable();
  active = null;
}

export const tracingEnabled = () => active !== null;

const basicAuth = (c: ObsConfig) => `Basic ${Buffer.from(`${c.publicKey}:${c.secretKey}`).toString("base64")}`;

/** Langfuse 项目 id（拼会话页链接用）；key 只属于一个项目，取一次缓存住。取不到返回 null */
let projectId: Promise<string | null> | null = null;
export function langfuseProject(http: typeof fetch = fetch): Promise<string | null> {
  if (!active?.cfg.host) return Promise.resolve(null);
  const cfg = active.cfg;
  projectId ??= http(`${cfg.host.replace(/\/$/, "")}/api/public/projects`, { headers: { Authorization: basicAuth(cfg) } })
    .then(async (r) => (r.ok ? ((await r.json()) as { data?: Array<{ id: string }> }).data?.[0]?.id ?? null : null))
    .catch(() => null)
    .then((id) => { if (!id) projectId = null; return id; });
  return projectId;
}

/** 截断后转 JSON 字符串（span 属性只能是基本类型） */
export function json(v: unknown, max = 20_000): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max)}…(+${s.length - max} chars)` : s;
}

/** 去掉 undefined / null，span 属性不接受 */
export function attrs(a: Record<string, unknown>): Attributes {
  const out: Attributes = {};
  for (const [k, v] of Object.entries(a)) {
    if (v === undefined || v === null) continue;
    out[k] = (typeof v === "object" && !Array.isArray(v) ? json(v) : v) as Attributes[string];
  }
  return out;
}

/** 根 span 上的 trace 级信息（Langfuse 的 trace 名、会话、用户、标签、输入输出） */
export function traceAttrs(t: { name: string; sessionId?: string; userId?: string; tags?: string[];
  input?: unknown; metadata?: Record<string, unknown> }): Attributes {
  const meta = Object.fromEntries(Object.entries(t.metadata ?? {}).map(([k, v]) => [`langfuse.trace.metadata.${k}`, v]));
  return attrs({
    "langfuse.trace.name": t.name, "session.id": t.sessionId, "langfuse.session.id": t.sessionId,
    "user.id": t.userId, "langfuse.user.id": t.userId, "langfuse.trace.tags": t.tags?.filter(Boolean),
    "langfuse.trace.input": t.input === undefined ? undefined : json(t.input), ...meta,
  });
}

/** 在一个新的活动 span 里跑 fn：结束、异常状态都处理好 */
export async function inSpan<T>(name: string, a: Attributes, fn: (span: Span) => Promise<T>): Promise<T> {
  return tracer().startActiveSpan(name, { attributes: a }, async (span) => {
    try {
      return await fn(span);
    } catch (e) {
      fail(span, e);
      throw e;
    } finally {
      span.end();
    }
  });
}

/** 以 parent 为父开一个子 span（不改变活动上下文；回调式 API 里用，比如 pi 的事件订阅） */
export function child(parent: Context, name: string, a: Attributes): Span {
  return tracer().startSpan(name, { attributes: a }, parent);
}

export function fail(span: Span, e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e);
  span.setStatus({ code: SpanStatusCode.ERROR, message: msg.slice(0, 500) });
  span.setAttribute("langfuse.observation.level", "ERROR");
  span.setAttribute("langfuse.observation.status_message", msg.slice(0, 500));
}

/** 当前活动 span 的 trace id（Langfuse 直接用 OTel 的 trace id 作为 trace id） */
export const currentTraceId = () => trace.getActiveSpan()?.spanContext().traceId ?? "";

/**
 * 判分写成 Langfuse 的 score（OTel 没有"分数"这个概念，走 Langfuse 公共 API）。
 * 失败只打日志：观测不能影响主流程。
 */
export async function postScore(traceId: string, name: string, value: number | boolean, comment = "",
  http: typeof fetch = fetch): Promise<void> {
  if (!active?.cfg.host || !traceId) return;
  const body = typeof value === "boolean"
    ? { traceId, name, value: value ? 1 : 0, dataType: "BOOLEAN", comment }
    : { traceId, name, value, dataType: "NUMERIC", comment };
  try {
    const r = await http(`${active.cfg.host.replace(/\/$/, "")}/api/public/scores`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: basicAuth(active.cfg) },
      body: JSON.stringify(body),
    });
    if (!r.ok) console.warn(`[obs] score ${name}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  } catch (e) {
    console.warn(`[obs] score ${name}:`, e instanceof Error ? e.message : e);
  }
}

/** 判分结果 → 两个 score：passed（全过）和 checks（通过比例） */
export function scoreChecks(traceId: string, passed: boolean, checks: Array<{ passed: boolean; name?: string }>): Promise<void> {
  if (!active?.cfg.host || !checks.length) return Promise.resolve();
  const p = sendChecks(traceId, passed, checks).finally(() => pending.delete(p));
  pending.add(p);
  return p;
}

async function sendChecks(traceId: string, passed: boolean, checks: Array<{ passed: boolean; name?: string }>): Promise<void> {
  const ok = checks.filter((c) => c.passed).length;
  const failed = checks.filter((c) => !c.passed).map((c) => c.name).filter(Boolean).join("; ");
  await Promise.all([
    postScore(traceId, "passed", passed, failed ? `未通过：${failed}` : ""),
    postScore(traceId, "checks", Math.round((ok / checks.length) * 1000) / 1000, `${ok}/${checks.length}`),
  ]);
}
