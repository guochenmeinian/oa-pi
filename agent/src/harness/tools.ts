/**
 * 工具和模型调用的底层细节，沿用官方 EnterpriseOps-Gym（benchmark/ 下的 Python 实现）的做法：
 *
 *   采样      temperature=0（llm_client.py）
 *   重试      每次模型调用失败最多试 3 次，指数退避加抖动（with_retry(stop_after_attempt=3, wait_exponential_jitter=True)）
 *   schema    发给模型的工具参数先过 _clean_json_schema
 *
 * 和官方不同的地方：
 *   max_tokens 16384（官方 4096）：推理模型的思考也算在输出里，4096 会把整次回答截掉，回复变成空的
 *   关掉思考（thinkingOff）：deepseek-v4.1-flash 默认深度思考，一步几千 token，又慢又贵
 *   工具结果按 context.ts 压紧；另外两处在 loop.ts：
 *   1. 同一步里的多个工具调用，全是只读工具时并行执行（官方一律串行）。只要有一个写工具，整批按模型给出的顺序串行。
 *   2. 工具参数先按 gym 的原始 schema 校验并做类型转换（官方不校验，原样交给 gym）。
 */
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

export const TEMPERATURE = 0;
export const MAX_TOKENS = 16384;

/**
 * 关思考的请求参数，各家写法不同，发错了会 400：
 *   gpt-*（Turing 走 Azure）  reasoning_effort: "none"；不认 enable_thinking
 *   其他（DashScope 的 deepseek / qwen 等）  enable_thinking: false
 */
export function thinkingOff(modelId: string): Record<string, unknown> {
  return /(^|\/)gpt-/.test(modelId) ? { reasoning_effort: "none" } : { enable_thinking: false };
}
export const MAX_ATTEMPTS = 3;

// ------------------------------------------------------------------ 读写分类
/**
 * gym 的 MCP 工具没有 readOnlyHint 之类的标注，只能按名字的动词判断。
 * 白名单之外一律当写工具（串行），宁可慢也不冒并发写的风险。
 *   读：get_* list_* find_* count_* avg_* retrieve_* fetch_* query_* search_* check_* …，以及 *_count
 *   写：update_* create_* delete_* add_* remove_* send_* set_* register_* …，以及没见过的动词
 */
const READ_VERBS = new Set(["get", "list", "find", "count", "avg", "average", "total", "retrieve", "fetch", "query",
  "search", "check"]);

export function isReadOnlyTool(name: string): boolean {
  // 全公司档的工具名带系统前缀（hr__list_users），判断时去掉
  let words = name.replace(/^[a-z]+__/, "").replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().split(/[_-]+/).filter(Boolean);
  return READ_VERBS.has(words[0] ?? "") || words[words.length - 1] === "count";
}

// ------------------------------------------------------------------ schema
type Schema = Record<string, any>;
const emptyObject = (): Schema => ({ type: "object", properties: {}, required: [] });

/** 官方 llm_client.py::_clean_json_schema 的逐行移植（含它的副作用：原地改 schema）。 */
export function cleanJsonSchema(input: unknown): Schema {
  if (!input || typeof input !== "object" || Array.isArray(input)) return emptyObject();
  let schema = input as Schema;
  if ("oneOf" in schema) {
    const hit = (schema.oneOf as unknown[]).find((o) => isObj(o) && (o as Schema).type === "object");
    if (!hit) return emptyObject();
    schema = hit as Schema;
  }
  if ("allOf" in schema) {
    const merged = emptyObject();
    for (const sub of schema.allOf as unknown[]) {
      if (!isObj(sub)) continue;
      if ("properties" in sub) Object.assign(merged.properties, sub.properties);
      if ("required" in sub) merged.required.push(...sub.required);
    }
    schema = merged;
  }
  if ("anyOf" in schema) {
    const hit = (schema.anyOf as unknown[]).find((o) => isObj(o) && (o as Schema).type === "object");
    if (!hit) return emptyObject();
    schema = hit as Schema;
  }
  if (!("type" in schema)) schema.type = "object";
  if (schema.type === "object" && !("properties" in schema)) schema.properties = {};
  if ("properties" in schema) {
    const cleaned: Schema = {};
    const optional: string[] = [];
    for (const [prop, ps] of Object.entries(schema.properties as Schema)) {
      if (!isObj(ps)) { cleaned[prop] = ps; continue; }
      let p: Schema = { ...ps };
      if (Array.isArray(p.type)) {
        const types = p.type as string[];
        const nonNull = types.filter((t) => t.toLowerCase() !== "null");
        if (nonNull.length) {
          p.type = nonNull[0];
          if (nonNull.length < types.length) optional.push(prop);
        } else {
          p.type = "string";
          optional.push(prop);
        }
      }
      if (p.type === "object" && "properties" in p) p = cleanJsonSchema(p);
      if (p.type === "array" && isObj(p.items)) p.items = cleanJsonSchema(p.items);
      cleaned[prop] = p;
    }
    schema.properties = cleaned;
    if ("required" in schema && optional.length) {
      schema.required = (schema.required as string[]).filter((r) => !optional.includes(r));
    }
  }
  return schema;
}

const isObj = (v: unknown): v is Schema => !!v && typeof v === "object" && !Array.isArray(v);

// ------------------------------------------------------------------ 模型调用
/** 把异常包成 pi 认识的 error 事件 */
function errorEvent(model: Schema, err: unknown): Schema {
  const message = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error", errorMessage: err instanceof Error ? err.message : String(err), timestamp: Date.now() };
  return { type: "error", reason: "error", error: message };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type StreamFn = (model: any, context: any, options?: any) => any;

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true });
});

/** tenacity wait_exponential_jitter 的默认值：1s、2s、4s… 上限 60s，再加 0–1s 随机 */
export const backoffMs = (attempt: number) => Math.min(60, 2 ** (attempt - 1)) * 1000 + Math.random() * 1000;

/**
 * 包一层 pi 的 streamFn：
 *   1. temperature、max_tokens 用上面的值，请求体里加上关思考的参数；
 *   2. 发给模型的工具 schema 换成清洗后的版本（pi 校验参数仍用原始 schema）；
 *   3. 失败重试：在任何内容（文本、工具调用）流出之前出错才重试；已经流出内容再断，就按失败处理，
 *      因为已经推给前端的增量收不回来。官方是非流式调用，等价于“整次调用失败就重试”。
 */
export function modelStream(inner: StreamFn, schemas: Map<string, Schema>, wait = backoffMs): StreamFn {
  return (model, context, options) => {
    const opts = {
      ...options, temperature: TEMPERATURE, maxTokens: MAX_TOKENS,
      onPayload: async (params: Schema, m: unknown) => {
        const next = (await options?.onPayload?.(params, m)) ?? params;
        return { ...next, ...thinkingOff(String(next.model ?? "")) };
      },
    };
    const ctx = { ...context, tools: context.tools?.map((t: Schema) => ({ ...t, parameters: schemas.get(t.name) ?? t.parameters })) };
    const out = createAssistantMessageEventStream();
    (async () => {
      for (let attempt = 1; ; attempt++) {
        let pending: unknown[] = [];          // 还没流出的 start 事件
        let committed = false;
        let failure: Schema | null = null;
        try {
          for await (const e of await inner(model, ctx, opts)) {
            if (e.type === "error" && !committed) { failure = e; break; }
            if (e.type === "start" && !committed) { pending = [e]; continue; }
            if (!committed) { committed = true; pending.forEach((p) => out.push(p as never)); }
            out.push(e);
          }
        } catch (err) {
          failure = errorEvent(model, err);    // 传输层直接抛出的异常
          if (committed) { out.push(failure as never); return; }
        }
        if (!failure) return;
        if (failure.reason === "aborted" || opts.signal?.aborted || attempt >= MAX_ATTEMPTS) {
          out.push(failure as never);
          return;
        }
        await sleep(wait(attempt), opts.signal);
      }
    })();
    return out;
  };
}
