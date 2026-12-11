/** 库快照比对：按 rowid 得出新增、修改、删除的行 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { diff, type Snapshot } from "../src/sandbox/snapshot.js";

const snap = (rows: Record<string, Record<string, unknown>[]>): Snapshot =>
  new Map([["sn-hr-internal", new Map(Object.entries(rows).map(([t, rs]) => [t, new Map(rs.map((r) => [String(r.__rowid), r]))]))]]);

test("diff：新增、修改（只列变了的列）、删除，没变的表不出现", () => {
  const before = snap({
    user: [{ __rowid: 1, email: "maria.garcia@techcorp.com", active: 1 }, { __rowid: 2, email: "bob@techcorp.com", active: 1 }],
    role: [{ __rowid: 1, name: "admin" }],
  });
  const after = snap({
    user: [{ __rowid: 1, email: "maria.garcia@techcorp.com", active: 0 }],
    role: [{ __rowid: 1, name: "admin" }],
    hr_case: [{ __rowid: 1, priority: "critical" }],
  });
  const out = diff(before, after);
  assert.deepEqual(out.map((c) => [c.table, c.counts]), [
    ["user", { added: 0, removed: 1, changed: 1 }],
    ["hr_case", { added: 1, removed: 0, changed: 0 }],
  ]);
  assert.deepEqual(out[0].changed[0].cols, ["active"]);
  assert.equal(out[0].removed[0].email, "bob@techcorp.com");
});
