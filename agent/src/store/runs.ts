/**
 * 运行记录：每次运行一个 <run_id>.json（完整轨迹），另有 index.jsonl 存摘要（列表、最近结果、--resume 只读它）。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SUMMARY_KEYS = ["run_id", "task_id", "domain", "task_flags", "model", "passed", "checks_passed",
  "checks_total", "tool_calls", "tool_errors", "steps", "ms", "tokens", "cost", "error", "tag", "created_at"] as const;
export const HEX_ID = /^[0-9a-f]{32}$/;

export type RunRecord = Record<string, any> & { run_id: string; task_id: string };

export const summary = (r: RunRecord) => Object.fromEntries(SUMMARY_KEYS.map((k) => [k, r[k] ?? null]));

export class RunStore {
  private readonly index: string;
  constructor(private readonly root: string) { this.index = join(root, "index.jsonl"); }

  save(record: RunRecord): void {
    mkdirSync(this.root, { recursive: true });
    writeFileSync(join(this.root, `${record.run_id}.json`), JSON.stringify(record, null, 1));
    appendFileSync(this.index, JSON.stringify(summary(record)) + "\n");
  }

  /** 最新的在前；limit=0 不限 */
  list(taskId = "", tag = "", limit = 50): RunRecord[] {
    if (!existsSync(this.index)) return [];
    const out: RunRecord[] = [];
    for (const line of readFileSync(this.index, "utf-8").split("\n").reverse()) {
      if (!line.trim()) continue;
      let r: RunRecord;
      try { r = JSON.parse(line); } catch { continue; }
      if ((taskId && r.task_id !== taskId) || (tag && r.tag !== tag)) continue;
      out.push(r);
      if (limit && out.length >= limit) break;
    }
    return out;
  }

  latestByTask(tag = ""): Map<string, RunRecord> {
    const latest = new Map<string, RunRecord>();
    for (const r of this.list("", tag, 0)) if (!latest.has(r.task_id)) latest.set(r.task_id, r);
    return latest;
  }

  get(runId: string): RunRecord | null {
    const p = join(this.root, `${runId}.json`);
    return HEX_ID.test(runId) && existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")) : null;
  }
}
