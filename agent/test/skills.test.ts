/**
 * skill 和系统说明的一致性检查，对着 gym 真实的工具清单（fixtures/gym-tools.json）。
 *
 * 清单更新：对每个 gym 服务发 JSON-RPC tools/list（POST <url>/mcp），工具名加上系统前缀写回 fixture。
 *
 *   1. skill 里提到的工具都是这个系统真有的：提到的工具读 skill 时会一并加载，名字写错就静默加载不上
 *   2. 每个系统的说明（prompts/agents/<key>.md）都有调度用的 description 和业务 agent 用的数据模型
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { skillsOf, skillTools } from "../src/agents/skills.js";
import { WORKERS } from "../src/agents/roster.js";
import { agentDoc } from "../src/prompts.js";

const GYM: Record<string, string[]> = JSON.parse(readFileSync(new URL("./fixtures/gym-tools.json", import.meta.url), "utf8"));

test("skill 里提到的工具都是本系统真有的", () => {
  for (const [system, tools] of Object.entries(GYM)) {
    const have = new Set(tools);
    for (const s of skillsOf(system)) {
      assert.deepEqual(skillTools(s).filter((t) => !have.has(t)), [], `${s.name} 提到了不存在的工具`);
    }
  }
});

test("系统说明里提到的工具都是本系统真有的", () => {
  for (const w of WORKERS) {
    const have = new Set(GYM[w.key]);
    const named = [...(agentDoc(w.key)?.scope ?? "").matchAll(/`([a-z]+__[a-z0-9_]+)`/g)].map((m) => m[1]);
    assert.deepEqual(named.filter((t) => !have.has(t)), [], `${w.key}.md 提到了不存在的工具`);
  }
});

test("每个系统说明都有调度用的 description 和业务 agent 用的数据模型", () => {
  for (const w of WORKERS) {
    const doc = agentDoc(w.key);
    assert.ok(doc, `缺 prompts/agents/${w.key}.md`);
    assert.ok(doc.description.length > 80, `${w.key} 的 description 太短，调度靠它分派`);
    assert.match(doc.scope, /^## Data model$/m, `${w.key} 缺数据模型`);
  }
});
