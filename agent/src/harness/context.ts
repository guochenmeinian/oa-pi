/**
 * 上下文管理：每个 agent（调度和业务 agent）都用。
 *
 *   1. 工具结果压紧 + 预算    去掉 MCP 外壳和缩进、删空字段；仍超预算就按数组元素截断，并告诉模型共几条、怎么缩小范围。
 *   2. 缓存友好的上下文压缩  更早轮次（上一轮之前）的工具结果折叠成一行占位，模型需要时重新调用。
 *                            只在发给模型时变换，会话里存的 history 不动；规则只看消息本身，已折叠的部分不再变，
 *                            所以前缀缓存只在"新折叠的那一段"之后失效。
 *   3. 说明                  接在 system prompt 后面：说明上面两条，加上"先查再答、读内容不等于读元数据"等。
 *                            正文在 prompts/notes.md、notes-chat.md。
 */

import { render } from "../prompts.js";

/** 一个工具结果最多给模型多少字符（约 2–3k token） */
export const TOOL_BUDGET = 8000;

// ------------------------------------------------------------------ 1. 工具结果
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** 递归删掉 null、空串、空数组、空对象（模型不需要知道某字段为空，省 token） */
export function prune(v: Json): Json | undefined {
  if (v === null || v === "") return undefined;
  if (Array.isArray(v)) {
    const out = v.map(prune).filter((x): x is Json => x !== undefined);
    return out.length ? out : undefined;
  }
  if (typeof v === "object") {
    const out: Record<string, Json> = {};
    for (const [k, x] of Object.entries(v)) {
      const p = prune(x);
      if (p !== undefined) out[k] = p;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return v;
}

/** 找最值得截断的数组：顶层或下一层里最长的那个（list_* 的结果一般是 {files: [...]} 或 {data: {items: [...]}}） */
function biggestArray(v: Json, path: string[] = [], depth = 0): { path: string[]; arr: Json[] } | null {
  if (Array.isArray(v)) return { path, arr: v };
  if (!v || typeof v !== "object" || depth > 2) return null;
  let best: { path: string[]; arr: Json[] } | null = null;
  for (const [k, x] of Object.entries(v)) {
    const hit = biggestArray(x, [...path, k], depth + 1);
    if (hit && hit.arr.length > 1 && (!best || JSON.stringify(hit.arr).length > JSON.stringify(best.arr).length)) best = hit;
  }
  return best;
}

function setAt(v: Json, path: string[], value: Json): Json {
  if (!path.length) return value;
  const [k, ...rest] = path;
  return { ...(v as Record<string, Json>), [k]: setAt((v as Record<string, Json>)[k], rest, value) };
}

/** 摘要字段的优先级：标识、名字、类型、状态、时间、大小、归属在前 */
const KEY_FIELD = /(^id$|_id$|Id$|name|title|subject|type|kind|status|state|email|owner|time|date|size|count|priority|role)/i;
/** 低价值的值：false、链接、哈希样的长串 */
const lowValue = (v: Json) => v === false || (typeof v === "string" && (/^https?:\/\//.test(v) || /^[0-9a-f]{24,}$/i.test(v)));

/** 列表里的一项缩成摘要：只留短的标量字段，按优先级取前 k 个（嵌套对象、长文本、链接、false 去掉） */
export function summarize(item: Json, k = Infinity, maxLen = 80): Json {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item;
  const fields = Object.entries(item).filter(([, v]) =>
    (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= maxLen)) && !lowValue(v));
  const ranked = [...fields.filter(([key]) => KEY_FIELD.test(key)), ...fields.filter(([key]) => !KEY_FIELD.test(key))];
  return Object.fromEntries(ranked.slice(0, k)) as Json;
}

/**
 * 模型看到的工具结果，按顺序退让：
 *   1. 去缩进、删空字段，放得下就给全量；
 *   2. 最长的那个列表：每一项缩成摘要字段，但一项不少（列表通常是拿来总览的，细节再按 id 查）；
 *   3. 还放不下，才按条截断，并说明共几条、怎么缩小范围。
 * 例：{"items":[{…76 个字段…} × 19]} 69,530 字符
 *   → {"items":[{id,name,status,…} × 19],"_note":"…summary fields only…"}  ≤ 8,000 字符
 */
export function toolView(r: { ok: boolean; text: string }, budget = TOOL_BUDGET): string {
  const prefix = r.ok ? "" : "ERROR: ";
  let parsed: Json | undefined;
  try { parsed = JSON.parse(r.text) as Json; } catch { parsed = undefined; }
  if (parsed === undefined || typeof parsed !== "object" || parsed === null) return prefix + clip(r.text, budget);

  const data = prune(parsed) ?? {};
  const full = JSON.stringify(data);
  if (full.length <= budget) return prefix + full;

  const hit = biggestArray(data);
  if (hit && hit.arr.length > 1) {
    const where = hit.path.join(".") || "the result";
    const wrap = (obj: Json, key: string, note: string) =>
      JSON.stringify(Array.isArray(obj) ? { items: obj, [key]: note } : { ...(obj as object), [key]: note });
    const summaryNote = `all ${hit.arr.length} items in ${where} are listed with summary fields only (nested objects, `
      + `long text and links omitted; full result ${full.length} chars). Fetch an item by id for details.`;
    const withFields = (k: number) => wrap(setAt(data, hit.path, hit.arr.map((x) => summarize(x, k))), "_note", summaryNote);
    // 二分找每项最多能留几个字段，使全部条目放得下（至少 2 个：通常是 id + name）
    let fl = 2, fh = 40;
    if (withFields(fl).length <= budget) {
      while (fl < fh) {
        const mid = Math.ceil((fl + fh) / 2);
        if (withFields(mid).length <= budget) fl = mid; else fh = mid - 1;
      }
      return prefix + withFields(fl);
    }
    const brief = hit.arr.map((x) => summarize(x, 2));
    const note = (k: number) => `showing ${k} of ${hit.arr.length} items in ${where} (full result ${full.length} chars). `
      + "To see others, narrow the query (filters, fields, page size) or fetch specific items by id.";
    // 二分找能放下的最多条数
    let lo = 0, hi = hit.arr.length - 1;
    const render = (k: number) => wrap(setAt(data, hit.path, brief.slice(0, k)), "_truncated", note(k));
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (render(mid).length <= budget) lo = mid; else hi = mid - 1;
    }
    if (lo > 0) return prefix + render(lo);
  }
  return prefix + clip(full, budget);
}

function clip(s: string, budget: number): string {
  return s.length <= budget ? s : `${s.slice(0, budget)}… [truncated: ${s.length} chars total]`;
}

// ------------------------------------------------------------------ 2. 上下文压缩
type Msg = { role?: string; toolName?: string; content?: unknown; isError?: boolean };

const textLen = (content: unknown) => (Array.isArray(content)
  ? content.reduce((a: number, c: { text?: string }) => a + (c.text?.length ?? 0), 0) : String(content ?? "").length);

/**
 * 把"上一轮之前"的工具结果折叠成一行占位（本轮和上一轮的保留，用户常会接着上一轮问"讲讲第 12 个"）。
 * 例：第 20 轮时，第 14 轮 list_files 的 69,530 字符 → "[elided: list_files result from an earlier turn …]"。
 * 返回新数组，不改入参（会话里存的 history 保持完整）。
 */
export function compactHistory<T extends Msg>(messages: T[]): T[] {
  const users = messages.flatMap((m, i) => (m.role === "user" ? [i] : []));
  if (users.length < 3) return messages;
  const keepFrom = users[users.length - 2];   // 上一轮的用户消息
  return messages.map((m, i) => {
    if (i >= keepFrom || m.role !== "toolResult") return m;
    const n = textLen(m.content);
    if (n <= 300) return m;   // 短结果留着，折叠也省不了多少
    return { ...m, content: [{ type: "text", text:
      `[elided: ${m.toolName ?? "tool"} result from an earlier turn (${n} chars). Call the tool again if you need it.]` }] };
  });
}

// ------------------------------------------------------------------ 3. 提示词
/** 接在 system prompt 后面（正文在 prompts/notes*.md）。mode：task = 做一道题，chat = 自由提问 */
export function notesPrompt(mode: "task" | "chat"): string {
  return mode === "chat" ? `${render("notes").trim()}\n\n\n${render("notes-chat").trim()}` : render("notes").trim();
}
