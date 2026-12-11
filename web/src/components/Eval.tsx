"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  getBatches, gymStatus, listTasks, startBatch,
  type Batch, type Batches, type GymServer, type TaskRow,
} from "@/lib/api";
import Link from "next/link";
import EvalTask from "./EvalTask";
import RunReplay from "./RunReplay";
import Icon from "./Icon";
import ModelPicker, { useModelChoice } from "./ModelPicker";
import Sidebar from "./Sidebar";
import s from "./Eval.module.css";
import cs from "./Chat.module.css";

/* 评测页两个页签：
 *   记录：一次评测 = 让模型把一组题各做一遍，再用 SQL 查库判分。在这里点“新评测”开，或者命令行 npm run eval，结果都在这。
 *         跑的时候卡片上实时显示进度。点开看每道题做对没有，可以和另一条记录逐题对比；点一道题在对话页回放那次运行。
 *   题库：全部题目，带最近一次运行的结果；点开看题目和跑过的记录。
 * 地址栏 ?run=<tag>&vs=<tag> / ?tab=tasks，刷新和后退都能回来。 */

const DOMAIN_LABEL: Record<string, string> = {
  hq: "跨系统", hr: "HR", itsm: "ITSM", csm: "CSM", calendar: "日历",
};
const dl = (d: string) => DOMAIN_LABEL[d] ?? d;
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
const kt = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v)));
const day = (t: string) => (t ? `${Number(t.slice(5, 7))}月${Number(t.slice(8, 10))}日 ${t.slice(11, 16)}` : "");
const short = (m: string) => m.split("/").pop() ?? m;
const errMsg = (e: unknown) => String(e instanceof Error ? e.message : e);

const titleOf = (b: Batch) => short(b.model);
const nPassed = (b: Batch) => Object.values(b.tasks).filter(x => x.passed).length;
const acc = (b: Batch) => (b.n ? nPassed(b) / b.n : 0);
/** 跑了哪些题，一行 */
const setup = (b: Batch) => (b.source === "custom" ? "自定义题" : b.sample ? `抽样 ${b.sample} 题` : `全部 ${b.total} 题`);

export default function Eval() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const runTag = params.get("run") ?? "";
  const cmpTag = params.get("vs") ?? "";
  const tab = params.get("tab") === "tasks" ? "tasks" : "runs";
  const replay = params.get("replay") ?? "";

  const [data, setData] = useState<Batches | null>(null);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [servers, setServers] = useState<GymServer[]>([]);
  const [open, setOpen] = useState("");
  const [err, setErr] = useState("");
  const { models, model, choose } = useModelChoice();

  const go = useCallback((q: Record<string, string>) => {
    const sp = new URLSearchParams(Object.entries(q).filter(([, v]) => v));
    router.push(sp.size ? `${path}?${sp}` : path);
    setOpen("");
  }, [router, path]);

  const refresh = useCallback(() => {
    getBatches().then(setData).catch(e => setErr(errMsg(e)));
    listTasks().then(d => setTasks(d.tasks)).catch(e => setErr(errMsg(e)));
  }, []);
  useEffect(() => {
    refresh();
    gymStatus().then(setServers).catch(() => setServers([]));
  }, [refresh]);

  const batches = useMemo(() => data?.batches ?? [], [data]);
  const anyRunning = batches.some(b => b.status === "running");
  // 有在跑的批次就每 3 秒刷一次
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => getBatches().then(setData).catch(() => undefined), 3000);
    return () => clearInterval(t);
  }, [anyRunning]);
  const [creating, setCreating] = useState(false);
  const [sideOpen, setSideOpen] = useState(true);
  const run = batches.find(b => b.tag === runTag);
  const cmp = batches.find(b => b.tag === cmpTag);
  const byId = useMemo(() => new Map(tasks.map(t => [t.task_id, t])), [tasks]);
  const owner = replay ? batches.find(b => Object.values(b.tasks).some(x => x.run_id === replay)) : undefined;
  const order = owner ? listOrder(owner).map(id => owner.tasks[id].run_id) : [];

  // 侧栏里的评测记录：新的在前
  const recent = [...batches].sort((x, y) => y.created_at.localeCompare(x.created_at));
  const crumb = replay ? (owner ? titleOf(owner) : "回放") : run ? titleOf(run) : tab === "tasks" ? "题库" : "";

  return (
    <div className={`${cs.app} ${sideOpen ? "" : cs.appCollapsed}`}>
      <Sidebar open={sideOpen} onToggle={() => setSideOpen(v => !v)} servers={servers} nav={<>
        <Link href="/"><Icon name="plus" size={16} />新对话</Link>
        <button className={cs.envOn} onClick={() => go({})}><Icon name="chart" size={16} />评测</button>
      </>}>
        <div className={cs.history}>
          <div className={cs.historyTitle}><span>评测记录</span></div>
          {data && !recent.length && <div className={cs.historyEmpty}>还没有评测记录</div>}
          {recent.map(b => {
            const on = b.tag === runTag || b.tag === owner?.tag;
            return (
              <div key={b.tag} className={`${cs.historyItem} ${on ? cs.historyActive : ""}`} onClick={() => go({ run: b.tag })} title={b.tag}>
                {b.status === "running" ? <i className={s.spin} /> : <Icon name="chart" size={15} className={cs.historyIcon} />}
                <span>{titleOf(b)}</span>
                <small className={s.histScore}>{b.n ? pct(acc(b)) : "—"}</small>
              </div>
            );
          })}
        </div>
      </Sidebar>

      <section className={cs.main}>
      <header className={cs.header}>
        <button className={s.crumbRoot} onClick={() => go({})}>评测</button>
        {crumb && <><Icon name="arrow" size={12} className={s.crumbSep} /><b className={s.crumb}>{crumb}</b></>}
        <span className={cs.grow} />
        {!replay && <button className={s.newBtn} onClick={() => { go({}); setCreating(true); }}><Icon name="plus" size={14} />新评测</button>}
      </header>

      {replay ? (
        <RunReplay runId={replay} model={model} order={order}
          record={owner ? { title: `${titleOf(owner)} · ${short(owner.model)}`, href: `/eval?run=${owner.tag}` } : null}
          onBack={() => (owner ? go({ run: owner.tag }) : router.back())} />
      ) : (
      <main className={s.main}>
        {err && <div className={s.err} onClick={() => setErr("")}>{err}</div>}

        {runTag && !run && data && <div className={s.err}>找不到评测记录 {runTag}</div>}
        {run ? (
          <RunDetail run={run} cmp={cmp} batches={batches} byId={byId}
            onCompare={vs => go({ run: run.tag, vs })} />
        ) : (
          <>
            <div className={s.tabs}>
              <button className={tab === "runs" ? s.tabOn : s.tab} onClick={() => go({})}>
                记录 <small>{batches.length}</small>
              </button>
              <button className={tab === "tasks" ? s.tabOn : s.tab} onClick={() => go({ tab: "tasks" })}>
                题库 <small>{tasks.length}</small>
              </button>
            </div>
            {creating && (
              <NewBatch total={tasks.filter(t => t.source !== "custom").length} custom={tasks.filter(t => t.source === "custom").length}
                picker={<ModelPicker models={models} value={model} onChange={choose} />}
                onCancel={() => setCreating(false)}
                onStart={async b => {
                  try {
                    await startBatch({ ...b, model });
                    setCreating(false); go({});
                    getBatches().then(setData).catch(() => undefined);
                  } catch (e) { setErr(errMsg(e)); }
                }} />
            )}
            {tab === "runs"
              ? <RunList batches={batches} loaded={!!data} onOpen={tag => go({ run: tag })} />
              : <TaskBank tasks={tasks} openTask={setOpen} active={open} />}
          </>
        )}
      </main>
      )}
      </section>

      {open && (
        <EvalTask taskId={open} model={model} onClose={() => setOpen("")}
          modelPicker={<ModelPicker models={models} value={model} onChange={choose} />} />
      )}
    </div>
  );
}

/** 一次评测里题目的顺序：做对的在前 */
const byPassed = (b: Batch) => (x: string, y: string) => Number(b.tasks[y].passed) - Number(b.tasks[x].passed);
const listOrder = (b: Batch) => Object.keys(b.tasks).sort(byPassed(b));

/* ---------------------------------------------------------------- 评测记录列表 */

function RunList({ batches, loaded, onOpen }: { batches: Batch[]; loaded: boolean; onOpen: (tag: string) => void }) {
  // 原题在前、自定义在后；新的在前
  const items = [...batches].sort((x, y) => Number(x.source === "custom") - Number(y.source === "custom")
    || y.created_at.localeCompare(x.created_at));

  if (loaded && !batches.length) {
    return (
      <div className={s.empty}>
        <b>还没有评测记录</b>
        <p>点右上角“新评测”，或者在 agent 目录下：</p>
        <pre>npm run eval -- --sample 20</pre>
      </div>
    );
  }
  return (
    <>
      <div className={s.cards}>
        {items.map(b => (
          <button key={b.tag} className={s.card} onClick={() => onOpen(b.tag)}>
            <div className={s.cardHead}>
              <b>{titleOf(b)}</b>
              {b.source === "custom" && <span className={s.tagCustom}>自定义</span>}
              <span className={s.grow} />
              <small>{day(b.created_at)}</small>
            </div>
            <div className={s.score}>
              <span className={s.big}>{b.n ? pct(acc(b)) : "—"}</span>
              <small>{nPassed(b)} / {b.n}{b.run_errors > 0 && <em className={s.warn}> · {b.run_errors} 题出错</em>}</small>
            </div>
            {b.status === "done" ? <span className={s.meter}><i style={{ width: `${acc(b) * 100}%` }} /></span> : (
              <span className={s.progress}>
                <span className={s.meter}><i className={s.meterRun} style={{ width: `${(b.n / (b.total || 1)) * 100}%` }} /></span>
                <small>{b.status === "running" ? <><i className={s.spin} />进行中</> : "已中断"} {b.n}/{b.total}</small>
              </span>
            )}
            <div className={s.cardFoot}>{setup(b)}</div>
          </button>
        ))}
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- 一条评测记录 */

type Filter = "all" | "pass" | "fail" | "better" | "worse";

function RunDetail({ run, cmp, batches, byId, onCompare }: {
  run: Batch; cmp?: Batch; batches: Batch[]; byId: Map<string, TaskRow>;
  onCompare: (tag: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  useEffect(() => setFilter("all"), [cmp?.tag]);

  // 能对比的：和这条记录有共同题目的其他记录，共同题多的在前
  const peers = useMemo(() => batches.filter(b => b.tag !== run.tag).map(b => ({
    b, both: Object.keys(run.tasks).filter(id => b.tasks[id]).length,
  })).filter(x => x.both > 0).sort((x, y) => y.both - x.both), [batches, run]);

  const ids = useMemo(() => Object.keys(run.tasks), [run]);
  const diff = useMemo(() => {
    if (!cmp) return null;
    const both = ids.filter(id => cmp.tasks[id]);
    return {
      both: both.length,
      mine: both.filter(id => run.tasks[id].passed).length,
      theirs: both.filter(id => cmp.tasks[id].passed).length,
      better: both.filter(id => run.tasks[id].passed && !cmp.tasks[id].passed).length,
      worse: both.filter(id => !run.tasks[id].passed && cmp.tasks[id].passed).length,
    };
  }, [cmp, run, ids]);

  const rows = ids.filter(id => {
    const a = run.tasks[id], b = cmp?.tasks[id];
    if (filter === "pass") return a.passed;
    if (filter === "fail") return !a.passed;
    if (filter === "better") return !!b && a.passed && !b.passed;
    if (filter === "worse") return !!b && !a.passed && b.passed;
    return true;
  }).sort(byPassed(run));
  const passed = ids.filter(id => run.tasks[id].passed).length;

  const filters: [Filter, string][] = [["all", `全部 ${ids.length}`], ["pass", `对 ${passed}`], ["fail", `错 ${ids.length - passed}`]];
  if (diff) filters.push(["better", `多对 ${diff.better}`], ["worse", `多错 ${diff.worse}`]);

  return (
    <>
      <section className={s.head}>
        <div>
          <h1>{titleOf(run)}{run.source === "custom" && <span className={s.tagCustom}>自定义</span>}</h1>
          <p className={s.sub}>{setup(run)} · {day(run.created_at)}{run.status === "running" && <> · 进行中 {run.n}/{run.total}</>}
            {run.status === "stopped" && <> · 已中断 {run.n}/{run.total}</>}<code title="评测 tag">{run.tag}</code></p>
        </div>
        <label className={s.cmpPick}>
          <span>对比</span>
          <select value={cmp?.tag ?? ""} onChange={e => onCompare(e.target.value)}>
            <option value="">不对比</option>
            {peers.map(({ b, both }) => (
              <option key={b.tag} value={b.tag}>
                {titleOf(b)}{b.source === "custom" ? "（自定义）" : ""} · {short(b.model)} · {pct(acc(b))} · {day(b.created_at)}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className={s.stats}>
        <Stat k="准确率" v={<>{pct(passed / (ids.length || 1))}<small> {passed}/{ids.length}</small></>} />
        <Stat k="检查通过率" v={pct(run.check_rate)} hint="不要求整题做对，只数单条检查通过了多少" />
        <Stat k="平均分派" v={run.avg_delegations} />
        <Stat k="并行" v={pct(run.parallel_rate)} />
        <Stat k="未交回" v={pct(run.unreported_rate)} />
        <Stat k="平均调用" v={run.avg_calls} />
        <Stat k="平均输入 token" v={kt(run.avg_prompt)} />
        <Stat k="平均耗时" v={<>{run.avg_seconds}<small> s</small></>} />
        {run.cost != null && run.cost > 0 && <Stat k="费用" v={`$${run.cost.toFixed(2)}`} />}
      </section>

      {cmp && diff && (
        <section className={s.diff}>
          <span>对比 <b>{titleOf(cmp)}</b> <small>{setup(cmp)}</small></span>
          <span className={s.diffNums}>
            共同 {diff.both} 题 · 准确率 {pct(diff.theirs / (diff.both || 1))} → <b>{pct(diff.mine / (diff.both || 1))}</b>
            <span className={s.better}>多对 {diff.better}</span>
            <span className={s.worse}>多错 {diff.worse}</span>
          </span>
        </section>
      )}

      <div className={s.seg}>
        {filters.map(([k, l]) => <button key={k} className={filter === k ? s.segOn : ""} onClick={() => setFilter(k)}>{l}</button>)}
        {cmp && <span className={s.legend}>左边这次，右边对比</span>}
      </div>

      <ul className={s.list}>
        {rows.map(id => {
          const t = byId.get(id), a = run.tasks[id], b = cmp?.tasks[id];
          return (
            <li key={id} className={s.row}>
              <Link className={s.item} href={`/eval?replay=${a.run_id}`}>
                <Verdict r={a} />
                <span className={s.itemText}>
                  <span className={s.promptText}>{t?.prompt ?? id}</span>
                  <span className={s.itemSub}>
                    {t && <span>{dl(t.domain)}</span>}
                    {t?.user && <span>{t.user.name || t.user.email}</span>}
                    <span>分派 {a.delegations}{a.parallel ? " · 并行" : ""}</span>
                    {a.unreported > 0 && <em className={s.warn}>未交回 {a.unreported}</em>}
                    {t?.source === "custom" && <em className={s.custom}>自定义</em>}
                    <code>{id.slice(-8)}</code>
                  </span>
                </span>
                <Icon name="arrow" size={13} className={s.chev} />
              </Link>
              {cmp && (b ? <Link className={s.cmpLink} href={`/eval?replay=${b.run_id}`} title="回放对比的那次"><Verdict r={b} dim /></Link>
                : <span className={s.cmpLink}><Verdict dim /></span>)}
            </li>
          );
        })}
        {!rows.length && <li className={s.none}>没有符合的题</li>}
      </ul>
    </>
  );
}

/* ---------------------------------------------------------------- 新评测 */

function NewBatch({ total, custom, picker, onStart, onCancel }: {
  total: number; custom: number; picker: ReactNode;
  onStart: (b: { sample: number; source: "official" | "custom" }) => Promise<void>; onCancel: () => void;
}) {
  const [size, setSize] = useState("20");
  const [busy, setBusy] = useState(false);
  const sizes: [string, string][] = [["20", "20 题"], ["50", "50 题"], ["0", `全部 ${total} 题`], ["custom", `自定义 ${custom} 题`]];
  return (
    <section className={s.newBox}>
      <div className={s.newRow}><span>模型</span>{picker}</div>
      <div className={s.newRow}>
        <span>题目</span>
        <div className={s.seg}>
          {sizes.filter(([k]) => k !== "custom" || custom > 0).map(([k, l]) => <button key={k} className={size === k ? s.segOn : ""} onClick={() => setSize(k)}>{l}</button>)}
        </div>
      </div>
      <div className={s.newFoot}>
        <button className={s.ghostBtn} onClick={onCancel}>取消</button>
        <button className={s.newBtn} disabled={busy} onClick={async () => {
          setBusy(true);
          await onStart({ sample: size === "custom" ? 0 : Number(size), source: size === "custom" ? "custom" : "official" });
          setBusy(false);
        }}>{busy ? "开始中…" : "开始"}</button>
      </div>
    </section>
  );
}

function Stat({ k, v, hint }: { k: string; v: ReactNode; hint?: string }) {
  return <div className={s.stat} title={hint}><small>{k}</small><b>{v}</b></div>;
}

function Verdict({ r, dim = false }: { r?: { passed: boolean; checks: string; error: boolean }; dim?: boolean }) {
  if (!r) return <span className={`${s.verdict} ${s.vNone}`} title="那次没跑这道题">—</span>;
  const cls = r.passed ? s.vOk : r.error ? s.vErr : s.vBad;
  return (
    <span className={`${s.verdict} ${cls} ${dim ? s.vDim : ""}`} title={r.error ? "运行出错" : `检查通过 ${r.checks}`}>
      {r.passed ? "对" : r.error ? "出错" : "错"}<small>{r.checks}</small>
    </span>
  );
}

/* ---------------------------------------------------------------- 题库 */

function TaskBank({ tasks, openTask, active }: { tasks: TaskRow[]; openTask: (id: string) => void; active: string }) {
  const [q, setQ] = useState("");
  const shown = tasks.filter(t => !q || t.prompt.toLowerCase().includes(q.toLowerCase()) || t.task_id.includes(q)
    || (t.user?.name ?? "").toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      <div className={s.filters}>
        <label className={s.search}>
          <Icon name="search" size={14} />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜索题目、员工或题号" />
        </label>
      </div>
      <ul className={s.list}>
        {shown.slice(0, 300).map(t => {
          const last = t.last_run;
          return (
            <li key={t.task_id}>
              <button className={active === t.task_id ? s.itemOn : s.item} onClick={() => openTask(t.task_id)}>
                {last ? <Verdict r={{ passed: last.passed, checks: `${last.checks_passed}/${last.checks_total}`, error: false }} />
                  : <span className={`${s.verdict} ${s.vNone}`} title="还没跑过">未跑</span>}
                <span className={s.itemText}>
                  <span className={s.promptText}>{t.prompt}</span>
                  <span className={s.itemSub}>
                    <span>{dl(t.domain)}</span>
                    {t.user && <span>{t.user.name || t.user.email}</span>}
                    <span>{t.checks} 检查</span>
                    {t.source === "custom" && <em className={s.custom}>自定义</em>}
                    <code>{t.task_id.slice(-8)}</code>
                  </span>
                </span>
                <Icon name="arrow" size={13} className={s.chev} />
              </button>
            </li>
          );
        })}
      </ul>
      {shown.length > 300 && <p className={s.lead}>只显示前 300 道，搜索可以缩小范围。</p>}
    </>
  );
}
