/**
 * EnterpriseOps-Gym 题目质检：不跑 Agent，只在“刚建好、什么都没做”的库上检查每道题。
 *
 * 每道题打上标记（写入 data/gym/task_flags.json，评测时用来剔除或单独统计）：
 *   seed_error          建库失败
 *   missing_tools       selected_tools 里有服务端不存在的工具
 *   passes_on_seed      所有检查在空操作下就通过 → 什么都不做也能得分，题目无效
 *   sql_error           某个检查的 SQL 在种子库上执行报错（表/列名不对）
 *   type_mismatch       某个检查只因期望值类型写错（"1" vs 1）在官方严格比较下永远过不了
 *   hardcoded_new_id    检查里写死了要新生成记录的 ID，既不在种子库和题目里，也不是种子库编号的顺延
 *   unknown_user        题目里的 token 在它自己的种子库里查不到人，服务端认不出是谁
 *
 * 有任何标记的题是坏题：npm run gym:import 导入时直接删掉，TaskBank 加载时也会跳过。
 *
 * 用法（gym 容器已启动）：npm run preflight -- --domain hr [--concurrency 4] [--limit 10]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, loadDotenv } from "../config.js";
import type { GymServer } from "../sandbox/gym.js";
import { DOMAINS, errText, runVerifiers, TaskBank, type Check, type Task } from "../sandbox/tasks.js";

const NEW_ID = /^([a-z]{2,6}_?)(\d{2,})$/;

/** 种子库里同前缀、同位数编号的最大值 + 1 … + 10 之内：是新建记录顺延出来的编号（INC_023 之后的 INC_024），能做出来 */
function sequential(seed: string, prefix: string, digits: string): boolean {
  const re = new RegExp(`'${prefix.replace(/[^a-z0-9_]/g, "")}(\\d{${digits.length}})'`, "g");
  const nums = [...seed.matchAll(re)].map((m) => Number(m[1]));
  if (!nums.length) return false;
  const max = Math.max(...nums), n = Number(digits);
  return n > max && n <= max + 10;
}

/** 检查里写死、但种子库和题目里都没有、也不是顺延编号的 ID（例如种子库是 KB-0000363，检查要 KB000370） */
function hardcodedIds(task: Task, servers: GymServer[]): string[] {
  const seed = servers.filter((s) => s.seedFile && existsSync(s.seedFile))
    .map((s) => readFileSync(s.seedFile!, "utf-8").toLowerCase()).join(" ");
  const prompt = task.user_prompt.toLowerCase();
  const found = new Set<string>();
  for (const v of task.verifiers) {
    for (const m of (v.validation_config?.query ?? "").matchAll(/'((?:[^']|'')*)'/g)) {
      const low = m[1].toLowerCase();
      const id = NEW_ID.exec(low);
      if (id && !seed.includes(low) && !prompt.includes(low) && !sequential(seed, id[1], id[2])) found.add(m[1]);
    }
  }
  return [...found].sort();
}

interface Report { task_id: string; domain: string; flags: string[]; missing_tools?: string[]; checks?: Check[];
  error?: string; hardcoded_ids?: string[] }

async function check(bank: TaskBank, task: Task): Promise<Report> {
  const servers = bank.buildServers(task);
  const rep: Report = { task_id: task.task_id, domain: task.domain, flags: [] };
  try {
    for (const s of servers) { await s.seed(); await s.initialize(); }
    const names = new Set((await Promise.all(servers.map((s) => s.listTools()))).flat().map((t) => t.name));
    const missing = task.selected_tools.filter((t) => !names.has(t));
    if (missing.length) { rep.flags.push("missing_tools"); rep.missing_tools = missing; }
    const checks = await runVerifiers(task, servers);
    rep.checks = checks;
    if (checks.length && checks.every((c) => c.passed)) rep.flags.push("passes_on_seed");
    if (checks.some((c) => c.error)) rep.flags.push("sql_error");
    // 类型错误只能在“本该通过”时看出来：空库上严格比较失败、宽松比较通过，说明期望值类型和 SQL 返回不一致
    if (checks.some((c) => c.lenient_passed && !c.passed)) rep.flags.push("type_mismatch");
  } catch (e) {
    rep.flags.push("seed_error");
    rep.error = errText(e).slice(0, 300);
  } finally {
    for (const s of servers) await s.drop();
  }
  if (task.servers.some((c) => Object.keys(c.context ?? {}).length) && !bank.taskUser(task)) rep.flags.push("unknown_user");
  const ids = hardcodedIds(task, servers);
  if (ids.length) { rep.flags.push("hardcoded_new_id"); rep.hardcoded_ids = ids; }
  return rep;
}

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  const { values: a } = parseArgs({ options: {
    domain: { type: "string", default: "hr" }, limit: { type: "string", default: "0" }, concurrency: { type: "string", default: "3" } } });
  if (![...DOMAINS, "all"].includes(a.domain!)) throw new Error(`--domain 只能是 ${[...DOMAINS, "all"].join(" / ")}`);
  const bank = new TaskBank(config.dataDir);
  let tasks = [...bank.load().values()].filter((t) => a.domain === "all" || t.domain === a.domain);
  if (Number(a.limit)) tasks = tasks.slice(0, Number(a.limit));

  const reports: Report[] = [];
  const queue = [...tasks];
  await Promise.all(Array.from({ length: Math.max(1, Number(a.concurrency)) }, async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      const r = await check(bank, t);
      reports.push(r);
      console.log(`  ${t.domain.padEnd(8)} ${t.task_id.slice(-17)}  ${r.flags.join(",") || "ok"}`);
    }
  }));

  const flagsPath = join(bank.gymDir, "task_flags.json");
  const flags: Record<string, string[]> = existsSync(flagsPath) ? JSON.parse(readFileSync(flagsPath, "utf-8")) : {};
  for (const r of reports) flags[r.task_id] = r.flags;
  writeFileSync(flagsPath, JSON.stringify(flags, null, 1));
  const out = join(bank.gymDir, `preflight_${a.domain}.json`);
  writeFileSync(out, JSON.stringify(reports, null, 1));
  const counts: Record<string, number> = {};
  for (const f of reports.flatMap((r) => r.flags)) counts[f] = (counts[f] ?? 0) + 1;
  console.log(`\n${reports.length} 题，无标记 ${reports.filter((r) => !r.flags.length).length}；标记分布 ${JSON.stringify(counts)}\n详情 ${out}`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
