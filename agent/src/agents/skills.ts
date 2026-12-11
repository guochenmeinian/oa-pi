/**
 * 领域 skill：每个业务场景一份流程知识（agent/skills/<name>/SKILL.md，agentskills.io 格式，用 pi 的 loadSkills 加载）。
 *
 * 和工具一样渐进式加载：
 *   1. 目录   业务 agent 的提示词里只列自己系统的 skill，每个一行（name: description），约几十 token
 *   2. 正文   load_tools({names, skills}) 把 skill 全文作为工具结果交给模型，和加载工具同一次调用。
 *   3. 工具   skill 正文里提到的工具（`hr__…` 这样带系统前缀的名字），读 skill 时一并加载。
 *             模型第一步就要决定加载哪些工具，那时还没读到 skill，靠一行说明容易漏选。
 *             不单独维护工具清单：清单和正文会各写各的，评测里清单是正文提到的 2～3 倍，多加载的定义每步都要发
 *
 * skill 属于哪个系统看名字前缀：hr-…、itsm-…、csm-…、calendar-…。
 * 内容只来自各系统的 policy 和工具说明，是通用的领域知识，不针对某道题；和题目自带的 policy 冲突时以 policy 为准。
 * 进程启动时加载一次（顶层 await）。
 */
import { fileURLToPath } from "node:url";
import { loadSkills, type Skill } from "@earendil-works/pi-agent-core";
import { NodeExecutionEnv } from "@earendil-works/pi-agent-core/node";

/** src/ 和编译后的 dist/ 都在 agent/ 下一层 */
export const SKILL_DIR = fileURLToPath(new URL("../../skills/", import.meta.url));

async function load(dir: string): Promise<Skill[]> {
  const { skills, diagnostics } = await loadSkills(new NodeExecutionEnv({ cwd: dir }), dir);
  for (const d of diagnostics) console.warn(`[skills] ${d.code} ${d.path}: ${d.message}`);
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

const ALL = await load(SKILL_DIR);

/** 某个系统（业务 agent 的 key）的 skill */
export const skillsOf = (system: string, all: Skill[] = ALL): Skill[] => all.filter((s) => s.name.startsWith(`${system}-`));

/** 提示词里的 skill 目录：每个一行 */
export function skillList(skills: Skill[]): string {
  return skills.length ? skills.map((s) => `- ${s.name}: ${s.description}`).join("\n") : "None for this system.";
}

/** skill 正文里提到的工具名（带系统前缀的才算），按出现顺序去重 */
export function skillTools(skill: Skill): string[] {
  return [...new Set([...skill.content.matchAll(/`([a-z]+__[a-z0-9_]+)`/g)].map((x) => x[1]))];
}

/** 读 skill（load_tools 的 skills 参数）：全文拼在一起返回，连同这些 skill 带的工具；不认识的名字照实说 */
export function readSkills(skills: Skill[], names: unknown): { ok: boolean; text: string; tools: string[] } {
  const list = Array.isArray(names) ? names.map(String) : [];
  const hit = list.map((n) => skills.find((s) => s.name === n)).filter((s): s is Skill => !!s);
  const unknown = list.filter((n) => !skills.some((s) => s.name === n));
  if (!hit.length) {
    return { ok: false, text: `No skill loaded. Unknown names: ${unknown.join(", ") || "(none given)"}. Use exact names from the list.`, tools: [] };
  }
  const body = hit.map((s) => `<skill name="${s.name}">\n${s.content.trim()}\n</skill>`).join("\n\n");
  return { ok: true, text: unknown.length ? `${body}\n\nUnknown, not loaded: ${unknown.join(", ")}.` : body, tools: hit.flatMap(skillTools) };
}
