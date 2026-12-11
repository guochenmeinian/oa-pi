/**
 * 提示词：全部放在 agent/prompts/*.md，用 pi 的 loadPromptTemplates 加载（frontmatter 里的 description 是一句话说明）。
 *
 *   prompts/orchestrator.md       调度 agent
 *   prompts/worker.md             业务 agent 的通用部分
 *   prompts/agents/<系统>.md      每个业务 agent 的系统说明；description 给调度用来分派
 *   prompts/notes*.md             每个 agent 的 system prompt 后面都追加的说明
 *
 * 模板里用 {{name}} 占位。render 时少给一个变量就报错，免得把 "{{policy}}" 原样发给模型。
 * 进程启动时加载一次（顶层 await），之后都是同步取用。
 */
import { fileURLToPath } from "node:url";
import { loadPromptTemplates, type PromptTemplate } from "@earendil-works/pi-agent-core";
import { NodeExecutionEnv } from "@earendil-works/pi-agent-core/node";

/** src/ 和编译后的 dist/ 都在 agent/ 下一层，所以 ../prompts 都指向 agent/prompts */
export const PROMPT_DIR = fileURLToPath(new URL("../prompts/", import.meta.url));

async function load(dir: string): Promise<Map<string, PromptTemplate>> {
  const env = new NodeExecutionEnv({ cwd: dir });
  const { promptTemplates, diagnostics } = await loadPromptTemplates(env, dir);
  for (const d of diagnostics) console.warn(`[prompts] ${d.code} ${d.path}: ${d.message}`);
  return new Map(promptTemplates.map((t) => [t.name, t]));
}

const main = await load(PROMPT_DIR);
const agents = await load(`${PROMPT_DIR}agents/`);

function get(map: Map<string, PromptTemplate>, name: string): PromptTemplate {
  const t = map.get(name);
  if (!t) throw new Error(`prompt not found: ${name} (in ${PROMPT_DIR})`);
  return t;
}

/** 把 {{name}} 换成变量；模板里出现但没给的变量直接报错 */
export function fill(content: string, vars: Record<string, string> = {}): string {
  return content.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    if (!(k in vars)) throw new Error(`prompt variable missing: ${k}`);
    return vars[k];
  });
}

export const render = (name: string, vars?: Record<string, string>) => fill(get(main, name).content, vars);

/** 业务 agent 的系统说明（正文）和一句话说明（frontmatter description） */
export function agentDoc(key: string): { description: string; scope: string } | null {
  const t = agents.get(key);
  return t ? { description: t.description ?? "", scope: t.content } : null;
}

export const promptNames = () => ({ main: [...main.keys()].sort(), agents: [...agents.keys()].sort() });
