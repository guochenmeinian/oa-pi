/**
 * 库快照与改动：一轮前后各取一次全部表，按 rowid 比对，得出这一轮新增、修改、删除了哪些行。
 *
 * gym 的库是 SQLite，每张普通表都有 rowid，用它当行的身份（主键可能是复合的或没有）。
 * 一个库通常几十张表、几百到几千行，全量取一次 0.1 秒左右（最大的种子 4 MB 也在 1 秒量级）。
 */
import type { GymServer } from "./gym.js";

/** 表名 → (rowid → 行) */
export type DbSnapshot = Map<string, Map<string, Record<string, unknown>>>;
/** 服务名 → 库快照 */
export type Snapshot = Map<string, DbSnapshot>;

export type Row = Record<string, unknown>;
export interface TableChange {
  server: string;
  table: string;
  added: Row[];
  removed: Row[];
  changed: Array<{ before: Row; after: Row; cols: string[] }>;
  counts: { added: number; removed: number; changed: number };
}

/** 每张表每类改动最多记几行（计数照算全量） */
export const MAX_CHANGE_ROWS = 20;
export const ROWID = "__rowid";

const quote = (t: string) => `"${t.replaceAll('"', '""')}"`;

export async function listTables(s: GymServer): Promise<string[]> {
  const rows = await s.rows("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return rows.map((r) => r.name).filter((n): n is string => typeof n === "string");
}

/** 读一张表；rowids 给了就只读这些行（看改过的行） */
export async function readTable(s: GymServer, table: string, limit?: number, offset = 0, rowids?: number[]): Promise<Row[]> {
  const where = rowids ? ` WHERE rowid IN (${rowids.map((n) => Math.floor(n)).join(",") || "NULL"})` : "";
  const page = limit ? ` LIMIT ${Math.floor(limit)} OFFSET ${Math.floor(offset)}` : "";
  return s.rows(`SELECT rowid AS ${ROWID}, * FROM ${quote(table)}${where}${page}`);
}

export async function countRows(s: GymServer, table: string): Promise<number> {
  const r = await s.rows(`SELECT count(*) AS n FROM ${quote(table)}`);
  return Number(r[0]?.n ?? 0);
}

export async function snapshotDb(s: GymServer): Promise<DbSnapshot> {
  const out: DbSnapshot = new Map();
  for (const t of await listTables(s)) {
    const rows = new Map<string, Row>();
    for (const r of await readTable(s, t)) rows.set(String(r[ROWID]), r);
    out.set(t, rows);
  }
  return out;
}

export async function snapshot(servers: GymServer[]): Promise<Snapshot> {
  const out: Snapshot = new Map();
  for (const s of servers) out.set(s.name, await snapshotDb(s));
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function diff(before: Snapshot, after: Snapshot): TableChange[] {
  const out: TableChange[] = [];
  for (const [server, db] of after) {
    const old = before.get(server) ?? new Map();
    for (const table of new Set([...old.keys(), ...db.keys()])) {
      const a = old.get(table) ?? new Map<string, Row>(), b = db.get(table) ?? new Map<string, Row>();
      const ch: TableChange = { server, table, added: [], removed: [], changed: [], counts: { added: 0, removed: 0, changed: 0 } };
      for (const [k, row] of b) {
        const prev = a.get(k);
        if (!prev) {
          ch.counts.added++;
          if (ch.added.length < MAX_CHANGE_ROWS) ch.added.push(row);
        } else if (!same(prev, row)) {
          ch.counts.changed++;
          const cols = Object.keys(row).filter((c) => !same(prev[c], row[c]));
          if (ch.changed.length < MAX_CHANGE_ROWS) ch.changed.push({ before: prev, after: row, cols });
        }
      }
      for (const [k, row] of a) {
        if (b.has(k)) continue;
        ch.counts.removed++;
        if (ch.removed.length < MAX_CHANGE_ROWS) ch.removed.push(row);
      }
      if (ch.counts.added + ch.counts.removed + ch.counts.changed) out.push(ch);
    }
  }
  return out;
}
