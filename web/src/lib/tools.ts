import type { IconName } from "@/components/Icon";

/* gym 工具名 → 可读标题和图标。工具名形如 get_user_using_name、create_hr_case、list_calendar_events。 */

const VERBS: [RegExp, string, IconName][] = [
  [/^(get|fetch|read|retrieve|lookup|find|show|view|query)_/, "查询", "search"],
  [/^(list|search|browse)_/, "列出", "layers"],
  [/^(create|add|insert|new|register|open)_/, "新建", "plus"],
  [/^(update|edit|modify|patch|set|change|assign|move|rename|reassign)_/, "修改", "pen"],
  [/^(delete|remove|revoke|cancel|archive|deactivate|offboard|close|drop)_/, "删除", "trash"],
  [/^(send|reply|forward|post|notify|share|invite)_/, "发送", "mail"],
  [/^(approve|reject|resolve|complete|submit|escalate)_/, "处理", "check"],
];

/** 全公司环境里工具名带系统前缀（itsm__create_incident） */
const SYSTEMS: Record<string, string> = { hr: "HR", itsm: "ITSM", csm: "CSM", calendar: "Calendar" };

export function toolMeta(full: string): { verb: string; icon: IconName; label: string } {
  const m = full.match(/^([a-z]+)__(.+)$/);
  const name = m ? m[2] : full;
  const sys = m ? `${SYSTEMS[m[1]] ?? m[1]} · ` : "";
  for (const [re, verb, icon] of VERBS) {
    if (re.test(name)) return { verb, icon, label: sys + name.replace(re, "").replace(/_/g, " ") };
  }
  return { verb: "", icon: "tool", label: sys + name.replace(/_/g, " ") };
}

/** 参数 → 行内 key=value 片段，跳过空值，值过长截断。 */
export function paramChips(args: unknown, max = 6): [string, string][] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (v === "" || v == null || (Array.isArray(v) && !v.length)) continue;
    const s = typeof v === "string" ? v : JSON.stringify(v);
    out.push([k, s.length > 60 ? `${s.slice(0, 57)}…` : s]);
    if (out.length >= max) break;
  }
  return out;
}

export function pretty(text: string): string {
  try { return JSON.stringify(JSON.parse(text), null, 1); } catch { return text; }
}

export const fmtMs = (ms?: number) => (ms == null ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
export const num = (n: number) => n.toLocaleString();
