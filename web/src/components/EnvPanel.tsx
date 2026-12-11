"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  checkChat, dbTable, dbTables,
  type AssistantMessage, type Chat, type ChatChecks, type DbPage, type DbTables, type Row, type TableChange,
} from "@/lib/api";
import { num } from "@/lib/tools";
import Avatar, { userLabel, userSeed } from "./Avatar";
import Icon from "./Icon";
import { PANEL_DEFAULT, PANEL_KEY, PANEL_MIN, panelWidth } from "@/lib/panel";
import s from "./EnvPanel.module.css";

/* 对话右侧：环境的实时状态。宽度可以拖左边缘调整（记在 localStorage）。
 *   数据  像代码编辑器：左边目录（系统 → 表），改过的表标 M；右边“内容”看数据、“改动”看这张表每一轮的 diff
 *   题目  当前基准题和检查结果（逐条检查默认收起）
 * 没改过东西时没有“改动”页签。切页签只隐藏不卸载。 */

export type PanelTab = "changes" | "data" | "checks" | "task";
/** 从对话里跳过来：看某一轮的改动，或某张表 */
export type PanelJump = { tab: PanelTab; turn?: number; table?: string; n: number };

const ROWID = "__rowid";
const key = (server: string, table: string) => `${server}/${table}`;
const cell = (v: unknown) => (v == null ? "NULL" : typeof v === "object" ? JSON.stringify(v) : String(v));

type Touched = { added: number; changed: number; removed: number; ids: Set<string>; addedIds: Set<string>; changedCols: Map<string, Set<string>> };

/** 库重建（开题 / 重置）之后的消息才算当前库的改动 */
function sinceRebuild(chat: Chat): number {
  let since = 0;
  chat.messages.forEach((m, i) => { if (m.role === "event" && (m.kind === "task" || m.kind === "reset")) since = i; });
  return since;
}

/** 当前库每张表累计被改了什么：给表列表打标记、给行高亮 */
function touchedOf(chat: Chat): Map<string, Touched> {
  const out = new Map<string, Touched>();
  for (const m of chat.messages.slice(sinceRebuild(chat))) {
    if (m.role !== "assistant") continue;
    for (const c of (m as AssistantMessage).changes ?? []) {
      const k = key(c.server, c.table);
      const t = out.get(k) ?? { added: 0, changed: 0, removed: 0, ids: new Set(), addedIds: new Set(), changedCols: new Map() };
      t.added += c.counts.added; t.changed += c.counts.changed; t.removed += c.counts.removed;
      c.added.forEach(r => { const id = String(r[ROWID]); t.addedIds.add(id); t.ids.add(id); });
      c.removed.forEach(r => { const id = String(r[ROWID]); t.ids.delete(id); t.addedIds.delete(id); t.changedCols.delete(id); });
      c.changed.forEach(x => {
        const id = String(x.after[ROWID]);
        t.ids.add(id);
        if (t.addedIds.has(id)) return;
        const cols = t.changedCols.get(id) ?? new Set<string>();
        x.cols.forEach(col => cols.add(col));
        t.changedCols.set(id, cols);
      });
      out.set(k, t);
    }
  }
  return out;
}

function Counts({ c }: { c: { added: number; changed: number; removed: number } }) {
  return (
    <span className={s.counts}>
      {c.added > 0 && <em className={s.add}>+{c.added}</em>}
      {c.changed > 0 && <em className={s.mod}>~{c.changed}</em>}
      {c.removed > 0 && <em className={s.del}>−{c.removed}</em>}
    </span>
  );
}

/* ================================================================ 改动 */

/** 认得出是哪一行的列（diff 里作为上下文，像 git 的 hunk 头） */
const LABEL_COLS = ["name", "title", "subject", "number", "email", "first_name", "last_name", "short_description", "display_name"];
function labelOf(r: Row, skip: string[] = []): string {
  const cols = LABEL_COLS.filter(c => c in r && !skip.includes(c) && r[c] != null && r[c] !== "").slice(0, 3);
  return cols.map(c => cell(r[c])).join(" · ");
}
const pairs = (r: Row, cols?: string[]) =>
  (cols ?? Object.keys(r).filter(k => k !== ROWID)).map(k => [k, cell(r[k])] as const);

function TableDiff({ c, multi, onOpen }: { c: TableChange; multi: boolean; onOpen?: () => void }) {
  const more = c.counts.added - c.added.length + c.counts.changed - c.changed.length + c.counts.removed - c.removed.length;
  return (
    <div className={s.file}>
      <div className={s.fileHead}>
        <Icon name="table" size={13} />
        <b>{c.table}</b>
        {multi && <small>{c.server}</small>}
        <Counts c={c.counts} />
        <span className={s.grow} />
        {onOpen && <button onClick={onOpen} title="在数据里看这张表">查看表<Icon name="arrow" size={11} /></button>}
      </div>
      <div className={s.hunks}>
        {c.changed.map((x, i) => {
          const ctx = labelOf(x.after, x.cols);
          return (
            <div key={`c${i}`} className={s.hunk}>
              <div className={s.hunkHead}>@@ rowid {cell(x.after[ROWID])}{ctx && <span> · {ctx}</span>}</div>
              <div className={`${s.line} ${s.lineDel}`}><i>-</i><span>{pairs(x.before, x.cols).map(([k, v]) => <span key={k} className={s.kv}><b>{k}</b>=<mark>{v}</mark></span>)}</span></div>
              <div className={`${s.line} ${s.lineAdd}`}><i>+</i><span>{pairs(x.after, x.cols).map(([k, v]) => <span key={k} className={s.kv}><b>{k}</b>=<mark>{v}</mark></span>)}</span></div>
            </div>
          );
        })}
        {c.added.map((r, i) => (
          <div key={`a${i}`} className={s.hunk}>
            <div className={s.hunkHead}>@@ 新增 rowid {cell(r[ROWID])}</div>
            <div className={`${s.line} ${s.lineAdd}`}><i>+</i><span>{pairs(r).map(([k, v]) => <span key={k} className={s.kv}><b>{k}</b>={v}</span>)}</span></div>
          </div>
        ))}
        {c.removed.map((r, i) => (
          <div key={`r${i}`} className={s.hunk}>
            <div className={s.hunkHead}>@@ 删除 rowid {cell(r[ROWID])}</div>
            <div className={`${s.line} ${s.lineDel}`}><i>-</i><span>{pairs(r).map(([k, v]) => <span key={k} className={s.kv}><b>{k}</b>={v}</span>)}</span></div>
          </div>
        ))}
        {more > 0 && <div className={s.hunkMore}>还有 {more} 行没列出</div>}
      </div>
    </div>
  );
}

/* ================================================================ 数据 */

function Grid({ page, touched }: { page: DbPage; touched?: Touched }) {
  const cols = useMemo(() => {
    const out: string[] = [];
    page.rows.forEach(r => Object.keys(r).forEach(k => { if (k !== ROWID && !out.includes(k)) out.push(k); }));
    return out;
  }, [page]);
  return (
    <div className={s.grid}>
      <table>
        <thead><tr><th>rowid</th>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>
          {page.rows.map(r => {
            const id = String(r[ROWID]);
            const added = touched?.addedIds.has(id);
            const changed = touched?.changedCols.get(id);
            return (
              <tr key={id} className={added ? s.rowAdd : changed ? s.rowMod : ""}>
                <td>{id}</td>
                {cols.map(c => <td key={c} className={changed?.has(c) ? s.cellMod : ""} title={cell(r[c])}>{cell(r[c])}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
      {page.rows.length === 0 && <p className={s.quiet}>没有数据</p>}
    </div>
  );
}

/** 服务名 → 系统名（目录名） */
const SYSTEM = (server: string) =>
  /hr/i.test(server) ? "HR" : /itsm/i.test(server) ? "ITSM" : /csm/i.test(server) ? "CSM" : /calendar/i.test(server) ? "日历" : server;

/** 这张表在当前库上每一轮的改动（像一个文件的提交历史） */
function historyOf(chat: Chat, k: string) {
  const out: { n: number; question: string; c: TableChange }[] = [];
  let n = 0, question = "";
  chat.messages.forEach((m, i) => {
    if (m.role === "user") { n++; question = m.text; }
    if (m.role !== "assistant" || i < sinceRebuild(chat)) return;
    for (const c of (m as AssistantMessage).changes ?? []) if (key(c.server, c.table) === k) out.push({ n, question, c });
  });
  return out;
}

/* 像代码编辑器的资源管理器：左边目录（系统 → 表），改过的表标 M 和行数变化；
   右边是选中的表，“内容”看数据（改过的行高亮），“改动”看这张表每一轮的 diff。 */
function DataTab({ chat, table, view, onTable, onView }: {
  chat: Chat; table: string | null; view: "rows" | "diff";
  onTable: (k: string) => void; onView: (v: "rows" | "diff") => void;
}) {
  const [tables, setTables] = useState<DbTables | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState<DbPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [onlyTouched, setOnlyTouched] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const touched = useMemo(() => touchedOf(chat), [chat]);
  const turns = chat.messages.length;

  useEffect(() => {
    setErr("");
    dbTables(chat.id).then(setTables).catch(e => setErr(String(e instanceof Error ? e.message : e)));
  }, [chat.id, turns]);

  const all = useMemo(() => (tables ?? []).flatMap(x => x.tables.map(t => ({ ...t, server: x.server, k: key(x.server, t.table) }))), [tables]);
  // 默认打开改动最多的那张表，没有就打开第一张
  const current = table && all.some(t => t.k === table) ? table : ([...touched.keys()][0] ?? all[0]?.k ?? null);
  const tc = current ? touched.get(current) : undefined;
  const mode = view === "diff" && tc ? "diff" : "rows";
  const filterIds = onlyTouched && tc ? [...tc.ids] : undefined;

  // 目录默认收起，只展开当前表和改过的表所在的系统
  useEffect(() => {
    const open = new Set([current, ...touched.keys()].filter(Boolean).map(k => k!.split("/")[0]));
    setClosed(new Set((tables ?? []).map(x => x.server).filter(sv => !open.has(sv))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tables === null, chat.id]);

  useEffect(() => { setOffset(0); setOnlyTouched(false); }, [current]);
  useEffect(() => {
    if (!current || mode !== "rows") return;
    const [server, t] = current.split("/");
    setPage(null);
    dbTable(chat.id, server, t, offset, filterIds).then(setPage).catch(e => setErr(String(e instanceof Error ? e.message : e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id, current, offset, turns, onlyTouched, mode]);

  const multi = (tables?.length ?? 0) > 1;
  const match = (t: { table: string }) => !q || t.table.toLowerCase().includes(q.toLowerCase());
  const toggle = (sv: string) => setClosed(c => { const n = new Set(c); if (n.has(sv)) n.delete(sv); else n.add(sv); return n; });
  const history = useMemo(() => (current && mode === "diff" ? historyOf(chat, current) : []), [chat, current, mode]);

  const row = (t: typeof all[number], label: string) => {
    const tt = touched.get(t.k);
    return (
      <li key={t.k}>
        <button onClick={() => onTable(t.k)} className={`${t.k === current ? s.tableOn : ""} ${tt ? s.touched : ""}`} title={t.k}>
          <Icon name="table" size={12} className={s.fileIcon} />
          <code>{label}</code>
          {tt ? <><Counts c={tt} /><i className={s.mBadge}>M</i></> : <small>{num(t.rows)}</small>}
        </button>
      </li>
    );
  };

  return (
    <div className={s.dataSplit}>
      <div className={s.tableNav}>
        <label className={s.filter}><Icon name="search" size={13} /><input value={q} onChange={e => setQ(e.target.value)} placeholder="筛选表" /></label>
        {!tables && !err && <p className={s.quiet}>读取中…</p>}
        <div className={s.tree}>
          {touched.size > 0 && (
            <div className={s.folder}>
              <div className={s.folderHead}><span>改动</span><small>{touched.size}</small></div>
              <ul className={s.tables}>
                {all.filter(t => touched.has(t.k) && match(t)).map(t => row(t, multi ? `${SYSTEM(t.server)}/${t.table}` : t.table))}
              </ul>
            </div>
          )}
          {(tables ?? []).map(x => {
            const ts = all.filter(t => t.server === x.server && match(t));
            if (!ts.length) return null;
            const open = !!q || !closed.has(x.server);
            const nTouched = ts.filter(t => touched.has(t.k)).length;
            return (
              <div key={x.server} className={s.folder}>
                <button className={s.folderHead} onClick={() => toggle(x.server)} aria-expanded={open}>
                  <Icon name="arrow" size={10} className={open ? s.chevOpen : s.chev} />
                  <Icon name="database" size={12} />
                  <span>{SYSTEM(x.server)}</span>
                  {nTouched > 0 && <i className={s.mDot} />}
                  <small>{ts.length}</small>
                </button>
                {open && <ul className={s.tables}>{ts.map(t => row(t, t.table))}</ul>}
              </div>
            );
          })}
        </div>
        {/* 面板窄的时候目录收成下拉框 */}
        <select className={s.tableSelect} value={current ?? ""} onChange={e => onTable(e.target.value)}>
          {all.map(t => <option key={t.k} value={t.k}>{SYSTEM(t.server)}/{t.table}{touched.has(t.k) ? " (M)" : ""}</option>)}
        </select>
      </div>
      <div className={s.tableMain}>
        {err && <p className={s.err}>{err}</p>}
        {current && (
          <div className={s.tableHead}>
            <span className={s.path}>{SYSTEM(current.split("/")[0])} / <b>{current.split("/")[1]}</b></span>
            {tc && <Counts c={tc} />}
            <span className={s.grow} />
            {tc && (
              <div className={s.viewSeg}>
                <button className={mode === "rows" ? s.viewOn : ""} onClick={() => onView("rows")}>内容</button>
                <button className={mode === "diff" ? s.viewOn : ""} onClick={() => onView("diff")}>改动</button>
              </div>
            )}
          </div>
        )}
        {mode === "diff" ? (
          <div className={s.diffList}>
            {history.map((h, i) => (
              <div key={i}>
                <div className={s.diffTurn}><span className={s.turnNo}>#{h.n}</span><span title={h.question}>{h.question}</span></div>
                <TableDiff c={h.c} multi={false} />
              </div>
            ))}
          </div>
        ) : (
          <>
            {current && (tc?.ids.size || page) ? (
              <div className={s.rowsBar}>
                {tc && tc.ids.size > 0 && (
                  <label className={s.onlyTouched}><input type="checkbox" checked={onlyTouched} onChange={e => setOnlyTouched(e.target.checked)} />只看改过的行</label>
                )}
                <span className={s.grow} />
                {page && <small>{num(page.total)} 行</small>}
              </div>
            ) : null}
            {page ? <Grid page={page} touched={tc} /> : current && <p className={s.quiet}>读取中…</p>}
            {page && !onlyTouched && page.total > 100 && (
              <div className={s.pager}>
                <button disabled={offset === 0} onClick={() => setOffset(o => Math.max(0, o - 100))}>上一页</button>
                <small>{offset + 1}–{Math.min(offset + 100, page.total)} / {num(page.total)}</small>
                <button disabled={offset + 100 >= page.total} onClick={() => setOffset(o => o + 100)}>下一页</button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ================================================================ 题目（含检查结果） */

function TaskTab({ chat, onChecks, onOpenTask, onPick }: {
  chat: Chat; onChecks: (c: ChatChecks) => void; onOpenTask: () => void; onPick: () => void;
}) {
  const [open, setOpen] = useState(!!chat.readonly);   // 逐条检查默认收起；评测回放里展开
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const cur = chat.checks;
  const met = cur?.checks.filter(c => c.passed).length ?? 0;
  const run = async () => {
    setBusy(true); setErr("");
    try { onChecks(await checkChat(chat.id)); setOpen(true); } catch (e) { setErr(String(e instanceof Error ? e.message : e)); }
    setBusy(false);
  };
  const systems = new Set(chat.servers.map(x => x.server)).size;
  return (
    <div className={s.task}>
      <div className={s.taskWho}>
        <Avatar seed={userSeed(chat.user)} size={32} />
        <div><b>{userLabel(chat.user) || "未知用户"}</b><code title={chat.task_id ?? ""}>{chat.task_id?.slice(-8)}</code></div>
        {chat.source === "custom" && <span className={s.customTag}>自定义</span>}
      </div>
      {chat.prompt && <p className={s.prompt}>{chat.prompt}</p>}
      <p className={s.facts}>{systems} 个系统 · {chat.tools.length} 个工具 · {chat.verifiers.length} 条检查</p>

      <div className={s.result}>
        {cur ? (
          <>
            <span className={cur.passed ? s.resOk : s.resBad}>{cur.passed ? "做对" : "做错"}</span>
            <b>{met} / {cur.checks.length}</b>
            <span className={s.bar}><i style={{ width: `${(met / Math.max(1, cur.checks.length)) * 100}%` }} /></span>
          </>
        ) : <span className={s.quietHead}>未检查</span>}
        <button onClick={() => setOpen(v => !v)}>{open ? "收起" : "明细"}</button>
        {!chat.readonly && <button onClick={run} disabled={busy}><Icon name="refresh" size={12} />{busy ? "检查中" : "检查"}</button>}
      </div>
      {err && <p className={s.err}>{err}</p>}
      {open && (
        <ul className={s.checkList}>
          {chat.verifiers.map((v, i) => {
            const c = cur?.checks[i];
            return (
              <li key={i} className={!c ? s.todo : c.passed ? s.pass : s.fail}>
                <span className={s.mark}>{c ? <Icon name={c.passed ? "check" : "x"} size={12} /> : <i />}</span>
                <div>
                  <b>{v.name}</b>
                  <p><span>期望</span><code>{v.how} {cell(v.expected)}</code></p>
                  {c && <p><span>实际</span><code className={c.passed ? "" : s.bad}>{c.error || cell(c.actual)}</code></p>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {!chat.readonly && (
        <div className={s.taskActions}>
          <button onClick={onOpenTask}><Icon name="file" size={13} />全部字段</button>
          <button onClick={onPick}><Icon name="grid" size={13} />换一道题</button>
        </div>
      )}
    </div>
  );
}

/* ================================================================ 面板 */

export default function EnvPanel({ chat, tab, onTab, jump, onChecks, onOpenTask, onPick, onClose }: {
  chat: Chat;
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  jump: PanelJump | null;
  onChecks: (c: ChatChecks) => void;
  onOpenTask: () => void;
  onPick: () => void;
  onClose: () => void;
}) {
  const task = !!chat.task_id;
  const touchedN = useMemo(() => touchedOf(chat).size, [chat]);
  // 检查并在题目里；评测回放没有库，只有题目；没改过东西就没有“改动”
  const shown: PanelTab[] = chat.readonly ? ["task"] : ["data", ...(task ? ["task"] as PanelTab[] : [])];
  const want: PanelTab = tab === "checks" ? "task" : tab === "changes" ? "data" : tab;
  const active: PanelTab = shown.includes(want) ? want : task ? "task" : "data";
  const [table, setTable] = useState<string | null>(null);
  const [view, setView] = useState<"rows" | "diff">("rows");
  useEffect(() => { setTable(null); setView("rows"); }, [chat.id]);
  // 从对话里点某一轮的改动：打开那一轮改过的第一张表的 diff
  useEffect(() => {
    if (!jump) return;
    if (jump.table) { setTable(jump.table); return; }
    const m = jump.turn != null ? (chat.messages[jump.turn] as AssistantMessage | undefined) : undefined;
    const c = m?.changes?.[0];
    if (c) { setTable(key(c.server, c.table)); setView("diff"); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  // 拖左边缘调宽度
  const [width, setWidth] = useState(PANEL_DEFAULT);
  useEffect(() => { setWidth(panelWidth()); }, []);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      if (!drag.current) return;
      const max = Math.max(PANEL_MIN, window.innerWidth - 720);      // 给左栏和对话至少留出位置
      setWidth(Math.round(Math.min(max, Math.max(PANEL_MIN, drag.current.w + drag.current.x - e.clientX))));
    };
    const up = () => { setDragging(false); drag.current = null; };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  }, [dragging]);
  useEffect(() => { if (!dragging) localStorage.setItem(PANEL_KEY, String(width)); }, [dragging, width]);

  const met = chat.checks ? `${chat.checks.checks.filter(c => c.passed).length}/${chat.checks.checks.length}` : "";
  const label: Record<string, [string, string]> = { data: ["数据", touchedN ? `${touchedN} M` : ""], task: ["题目", met] };
  const tabs = shown.map(k => [k, ...label[k]] as [PanelTab, string, string]);
  return (
    <aside className={`${s.panel} ${dragging ? s.dragging : ""}`} style={{ width }}>
      <div className={s.handle} onPointerDown={e => { drag.current = { x: e.clientX, w: width }; setDragging(true); }}
        onDoubleClick={() => setWidth(PANEL_DEFAULT)} title="拖动调整宽度，双击恢复" role="separator" aria-orientation="vertical" />
      <header className={s.head}>
        <nav className={s.tabs}>
          {tabs.map(([k, label, badge]) => (
            <button key={k} className={k === active ? s.tabOn : ""} onClick={() => onTab(k)}>
              {label}{badge && <small>{badge}</small>}
            </button>
          ))}
        </nav>
        <button className={s.close} onClick={onClose} aria-label="收起"><Icon name="x" size={14} /></button>
      </header>
      {/* 切页签只是隐藏，不卸载：打开的表、正在跑的检查切回来都还在 */}
      {shown.includes("data") && (
        <div className={`${s.body} ${s.bodyFlush}`} hidden={active !== "data"}>
          <DataTab chat={chat} table={table} view={view} onTable={k => { setTable(k); }} onView={setView} />
        </div>
      )}
      {shown.includes("task") && <div className={s.body} hidden={active !== "task"}><TaskTab chat={chat} onChecks={onChecks} onOpenTask={onOpenTask} onPick={onPick} /></div>}
    </aside>
  );
}
