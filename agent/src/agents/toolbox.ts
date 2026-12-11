/**
 * 业务 agent 的工具按需加载。
 *
 * 一个系统有 89～93 个工具，全部定义约 2 万 token，每次调用模型都要发一遍；
 * 而一次分派实际只用 8～9 个（评测统计的中位数）。所以：
 *   system prompt 里放工具目录：每个工具一行（名字 + 描述的第一句），一个系统约 1.7k token
 *   一开始激活 report、load_tools 和几个常用查询（找人、找组）；模型用 load_tools 点名要的工具和 skill，
 *   skill 正文里提到的工具跟着一起加载，下一步起都能调用
 *   照目录直接调了没加载的工具：不执行（模型没见过它的参数定义，是在猜），把定义交给它并加载上，下一步再调
 *   参数里有定义之外的名字：不执行，告诉它有哪些参数（gym 对多余的参数不报错，会被静默忽略，过滤条件就丢了）
 * 激活的工具只增不减，同一次分派里前缀稳定，KV cache 只在加载那一步失效一次。
 */
import type { Skill } from "@earendil-works/pi-agent-core";
import type { ToolSpec } from "../sandbox/episode.js";
import { readSkills } from "./skills.js";

export const LOAD_TOOLS = "load_tools";

export const LOAD_TOOLS_SPEC: ToolSpec = loadToolsSpec(false);

/**
 * load_tools 的说明。系统有 skill 时多一个 skills 参数：读 skill 和加载工具一次调用完成，
 * 第一步就把两件事都做了，不用为读 skill 单独多花一步（每步都是一次完整的模型往返）。
 */
export function loadToolsSpec(withSkills: boolean): ToolSpec {
  const names = { type: "array", items: { type: "string" }, description: "Exact tool names from the catalog." };
  const skills = { type: "array", items: { type: "string" }, description: "Exact skill names from the skill list. Their full text comes back in the result." };
  return {
    name: LOAD_TOOLS, internal: true, parallel: true,
    description: "Make tools from the catalog in your instructions callable. Name every tool you expect to need for this sub-task "
      + "in one call, both lookups and changes. They can be called from your next step on."
      + (withSkills ? " In the same call, name every skill that matches the sub-task. A skill also loads the tools it names." : ""),
    parameters: { type: "object", properties: withSkills ? { names, skills } : { names }, required: withSkills ? [] : ["names"] },
  };
}

/** 描述的第一句（gym 的描述第一行就是一句话说明），最多 120 字符 */
export function summaryOf(description: string): string {
  const first = description.trim().split(/\n|(?<=[.!?])\s/)[0] ?? "";
  return first.length > 120 ? `${first.slice(0, 117)}...` : first;
}

/** 工具目录：每个工具一行 */
export function catalog(tools: ToolSpec[]): string {
  return tools.map((t) => `- ${t.name}: ${summaryOf(t.description)}`).join("\n");
}

/**
 * 每个系统一开始就能调用的常用查询：找人、找组、找客户。几乎每次分派都要用，
 * 又常被模型漏掉（比如查到 GROUP_007 想知道它叫什么），所以不用点名。
 */
const COMMON: Record<string, string[]> = {
  hr: ["get_user", "get_user_using_email", "get_user_using_name", "find_group_by_name", "list_user_groups"],
  itsm: ["get_user", "get_user_using_email", "get_user_using_name", "find_group_by_name", "list_user_groups"],
  csm: ["find_user", "find_user_by_email", "find_user_group", "find_account", "find_contacts"],
  calendar: ["get_user_by_email", "get_calendar_list"],
};

/** 某个系统的常用查询（带系统前缀，只留这个系统真有的） */
export function commonLookups(system: string, tools: ToolSpec[]): string[] {
  const have = new Set(tools.map((t) => t.name));
  return (COMMON[system] ?? []).map((n) => `${system}__${n}`).filter((n) => have.has(n));
}

/** 一次分派里激活了哪些工具 */
export class Toolbox {
  readonly active: Set<string>;
  private readonly pool: Map<string, ToolSpec>;

  constructor(tools: ToolSpec[], always: string[]) {
    this.pool = new Map(tools.map((t) => [t.name, t]));
    this.active = new Set(always);
  }

  /** load_tools 的执行：names 是模型点名的，extra 是它读的 skill 带来的（不在这个工具池里的静默跳过） */
  load(names: unknown, extra: string[] = []): { ok: boolean; text: string } {
    const list = Array.isArray(names) ? names.map(String) : [];
    const unknown = list.filter((n) => !this.pool.has(n));
    const fresh = [...new Set([...list, ...extra])].filter((n) => this.pool.has(n) && !this.active.has(n));
    for (const n of fresh) this.active.add(n);
    const miss = unknown.length ? ` Unknown, not loaded: ${unknown.join(", ")}. Use exact names from the catalog.` : "";
    if (!fresh.length && unknown.length) return { ok: false, text: `No tool loaded.${miss}` };
    if (!fresh.length) return { ok: true, text: "Nothing new to load. The tools you named are already callable." };
    return { ok: true, text: `Loaded, callable from your next step: ${fresh.join(", ")}.${miss}` };
  }

  /**
   * 调一个 gym 工具之前检查。返回 null 就照常执行；返回文字就不执行，把它作为错误结果交给模型：
   *   没加载：模型只见过目录里的一行说明，参数是猜的。把完整定义给它，同时加载上，下一步按定义再调
   *   参数名不在定义里：gym 会静默忽略多余的参数，过滤条件丢了也不报错，所以这里拦下
   */
  guard(name: string, args: Record<string, unknown>): string | null {
    const spec = this.pool.get(name);
    if (!spec) return null;
    if (!this.active.has(name)) {
      this.active.add(name);
      return `Not run: ${name} was not loaded, so you have not seen its parameters. It is loaded now. Here is its definition. Call it again from your next step.\n`
        + JSON.stringify({ name, description: spec.description, parameters: spec.parameters });
    }
    const props = (spec.parameters as { properties?: Record<string, unknown> }).properties;
    if (!props) return null;
    const extra = Object.keys(args).filter((k) => !(k in props));
    if (!extra.length) return null;
    return `Not run: ${name} has no parameter ${extra.map((k) => `"${k}"`).join(", ")}. Its parameters are: ${Object.keys(props).join(", ")}.`;
  }
}

/** load_tools 的执行（业务 agent 和检查 agent 共用）：读 skill，加载点名的工具和 skill 带的工具 */
export function loadTools(box: Toolbox, skills: Skill[], args: Record<string, unknown>): { ok: boolean; text: string } {
  const read = skills.length && Array.isArray(args.skills) && args.skills.length ? readSkills(skills, args.skills) : null;
  const loaded = box.load(args.names, read?.tools ?? []);
  return read ? { ok: loaded.ok || read.ok, text: `${read.text}\n\n${loaded.text}` } : loaded;
}

/** 提示词里列出的常用查询 */
export const commonText = (system: string, tools: ToolSpec[]) =>
  commonLookups(system, tools).map((n) => `\`${n}\``).join(", ") || "none";
