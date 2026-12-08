"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  createChat, getRun, getTask, gymStatus, listRuns, listTasks, streamRun,
  type Call, type Check, type GymServer, type RunEvent, type RunSummary, type TaskDetail, type TaskRow,
} from "@/lib/api";
import ModelPicker, { useModelChoice } from "./ModelPicker";
import Icon from "./Icon";
import Nav from "./Nav";
import s from "./Workbench.module.css";

/* 评测工作台：左边题目列表，中间题目（指令 / 规则 / 工具 / 检查）+ 运行轨迹，右边这道题的历史运行。
   “在对话里打开”用这道题的规则、库和工具开一个会话，自己追问着试。 */

const FLAG_LABEL: Record<string, string> = {
  seed_error: "建库失败", missing_tools: "缺工具", passes_on_seed: "空操作即通过", sql_error: "检查 SQL 报错",
  type_mismatch: "期望值类型不符", hardcoded_new_id: "检查写死新 ID",
};
const STAGE_LABEL: Record<string, string> = { seed: "建库", ready: "就绪", verify: "判分" };

type LiveCall = Call & { pending?: boolean };
type RunView = {
  run_id: string; live: boolean; stage: string; calls: LiveCall[]; checks: Check[] | null; passed: boolean | null;
  answer: string; error: string; model: string; ms: number; turn: number; tokens: string;
};

const emptyRun = (): RunView => ({
  run_id: "", live: true, stage: "seed", calls: [], checks: null, passed: null, answer: "", error: "",
  model: "", ms: 0, turn: 0, tokens: "",
});

const fmt = (v: unknown) => (typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v, null, 0) ?? "null");
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const kTokens = (t: RunSummary["tokens"]) => (t ? `${((t.prompt + t.output) / 1000).toFixed(1)}k tokens` : "");

export default function Workbench() {
  const [domains, setDomains] = useState<string[]>([]);
  const [mode, setMode] = useState("");
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [domain, setDomain] = useState("");
  const [q, setQ] = useState("");
  const [hideFlagged, setHideFlagged] = useState(true);
  const [servers, setServers] = useState<GymServer[]>([]);
  const [taskId, setTaskId] = useState("");
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [history, setHistory] = useState<RunSummary[]>([]);
  const [run, setRun] = useState<RunView | null>(null);
  const [err, setErr] = useState("");
  const abort = useRef<AbortController | null>(null);
  const { models, model, choose } = useModelChoice();
  const running = !!run?.live;
  const router = useRouter();
  const [opening, setOpening] = useState(false);

  const refreshTasks = useCallback(() => {
    listTasks().then(d => { setDomains(d.domains); setMode(d.mode); setTasks(d.tasks); }).catch(e => setErr(String(e)));
  }, []);
  useEffect(() => {
    refreshTasks();
    gymStatus().then(setServers).catch(() => setServers([]));
  }, [refreshTasks]);

  useEffect(() => {
    if (!taskId) return;
    setTask(null); setRun(null); setHistory([]);
    getTask(taskId).then(setTask).catch(e => setErr(String(e)));
    listRuns(taskId).then(h => {
      setHistory(h);
      if (h[0]) openRun(h[0].run_id);
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  const shown = useMemo(() => tasks.filter(t =>
    (!domain || t.domain === domain) && (!hideFlagged || t.flags.length === 0) &&
    (!q || t.prompt.toLowerCase().includes(q.toLowerCase()) || t.task_id.includes(q))), [tasks, domain, q, hideFlagged]);

  const stats = useMemo(() => {
    const ran = shown.filter(t => t.last_run);
    return { n: shown.length, ran: ran.length, passed: ran.filter(t => t.last_run!.passed).length };
  }, [shown]);

  async function openRun(id: string) {
    try {
      const r = await getRun(id);
      setRun({ run_id: r.run_id, live: false, stage: "done", calls: r.calls, checks: r.checks, passed: r.passed,
        answer: r.answer, error: r.error, model: r.model, ms: r.ms, turn: r.steps,
        tokens: kTokens(r.tokens) });
    } catch (e) { setErr(String(e)); }
  }

  function onEvent(e: RunEvent) {
    setRun(prev => {
      const r = { ...(prev ?? emptyRun()) };
      if ("run_id" in e && typeof e.run_id === "string") r.run_id = e.run_id;
      if ("ms" in e && typeof e.ms === "number" && e.type !== "tool_end") r.ms = e.ms;
      switch (e.type) {
        case "status": r.stage = e.stage; break;
        case "turn": r.turn = e.turn; break;
        case "tool_start":
          r.stage = "agent";
          r.calls = [...r.calls, { seq: e.seq, turn: e.turn, tool: e.tool, args: e.args, ok: true, ms: 0, result: "", pending: true }];
          break;
        case "tool_end":
          r.calls = r.calls.map(c => c.seq === e.seq ? { ...c, ok: e.ok, ms: e.ms, result: e.preview, pending: false } : c);
          break;
        case "verify": r.checks = e.checks; r.passed = e.passed; break;
        case "error": r.error = e.message; break;
        case "result":
          r.answer = e.record.answer; r.model = e.record.model; r.ms = e.record.ms;
          r.error = e.record.error || r.error; r.stage = "done";
          break;
      }
      return r;
    });
  }

  async function start() {
    if (!task || running) return;
    setErr("");
    setRun(emptyRun());
    const ctrl = new AbortController();
    abort.current = ctrl;
    let runId = "";
    try {
      await streamRun(task.task_id, model, e => {
        if ("run_id" in e && typeof e.run_id === "string") runId = e.run_id;
        onEvent(e);
      }, ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted) setErr(String(e instanceof Error ? e.message : e));
    }
    abort.current = null;
    setRun(r => r && { ...r, live: false });
    if (runId) openRun(runId);  // 换成完整记录（工具结果不截断）
    listRuns(task.task_id).then(setHistory).catch(() => undefined);
    refreshTasks();
  }

  async function openInChat() {
    if (!task || opening) return;
    setOpening(true);
    try {
      const c = await createChat({ task_id: task.task_id }, model);
      router.push(`/?chat=${c.id}`);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
      setOpening(false);
    }
  }

  const up = servers.filter(x => x.up).length;

  return (
    <div className={s.app}>
      <header className={s.top}>
        <Nav />
        <span className={s.meta}>EnterpriseOps-Gym · {mode || "…"}</span>
        <span className={s.meta} title={servers.map(x => `${x.server} ${x.up ? "在线" : "离线"}`).join("\n")}>
          <i className={up === servers.length && up > 0 ? s.dotOk : s.dotBad} /> 环境服务 {up}/{servers.length}
        </span>
        <span className={s.grow} />
        <ModelPicker models={models} value={model} onChange={choose} disabled={running} />
      </header>

      <aside className={s.side}>
        <div className={s.filters}>
          <div className={s.chips}>
            {["", ...domains].map(d => (
              <button key={d || "all"} className={d === domain ? s.chipOn : s.chip} onClick={() => setDomain(d)}>{d || "全部"}</button>
            ))}
          </div>
          <label className={s.search}>
            <Icon name="search" size={15} />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜索指令或题号" />
          </label>
          <label className={s.toggle}>
            <input type="checkbox" checked={hideFlagged} onChange={e => setHideFlagged(e.target.checked)} /> 隐藏质检标记的题
          </label>
          <small className={s.stat}>{stats.n} 题 · 跑过 {stats.ran} · 通过 {stats.passed}
            {stats.ran > 0 && `（${Math.round((stats.passed / stats.ran) * 100)}%）`}</small>
        </div>
        <ul className={s.list}>
          {shown.map(t => (
            <li key={t.task_id}>
              <button className={t.task_id === taskId ? s.rowOn : s.row} onClick={() => setTaskId(t.task_id)}>
                <span className={s.rowHead}>
                  <i className={!t.last_run ? s.dot : t.last_run.passed ? s.dotOk : s.dotBad} />
                  <em>{t.domain}</em>
                  <small>{t.tools} 工具 · {t.checks} 检查</small>
                  {t.flags.length > 0 && <small className={s.warn} title={t.flags.map(f => FLAG_LABEL[f] ?? f).join("、")}>!</small>}
                </span>
                <span className={s.rowText}>{t.prompt}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <main className={s.main}>
        {err && <div className={s.err} onClick={() => setErr("")}>{err}</div>}
        {!task ? (
          <div className={s.empty}>{taskId ? "加载中…" : "从左边选一道题"}</div>
        ) : (
          <>
            <section className={s.head}>
              <div>
                <code className={s.tid}>{task.task_id}</code>
                <div className={s.tags}>
                  <span className={s.tag}>{task.domain}</span>
                  {task.flags.map(f => <span key={f} className={s.tagWarn}>{FLAG_LABEL[f] ?? f}</span>)}
                </div>
              </div>
              <div className={s.actions}>
                <button className={s.ghost} onClick={openInChat} disabled={opening} title="用这道题的规则、库和工具开一个会话">
                  {opening ? "建库中…" : "在对话里打开"}
                </button>
                <button className={s.run} onClick={running ? () => abort.current?.abort() : start}>
                  <Icon name={running ? "stop" : "bolt"} size={15} />{running ? "停止观看" : "运行"}
                </button>
              </div>
            </section>

            <section className={s.block}>
              <h3>指令</h3>
              <p className={s.prompt}>{task.user_prompt}</p>
              <details className={s.fold}>
                <summary>领域规则（system prompt，{task.system_prompt.length} 字）</summary>
                <pre>{task.system_prompt}</pre>
              </details>
              <details className={s.fold}>
                <summary>可用工具 {task.selected_tools.length}{task.restricted_tools.length > 0 && ` · 禁用 ${task.restricted_tools.length}`}</summary>
                <div className={s.toolChips}>
                  {task.selected_tools.map(t => <code key={t}>{t}</code>)}
                  {task.restricted_tools.map(t => <code key={t} className={s.blocked}>{t}</code>)}
                </div>
              </details>
            </section>

            <section className={s.block}>
              <h3>检查 <small>全部通过才算这道题通过</small></h3>
              <table className={s.checks}>
                <thead><tr><th /><th>检查</th><th>期望</th><th>实际</th></tr></thead>
                <tbody>
                  {task.verifiers.map((v, i) => {
                    const c = run?.checks?.[i];
                    return (
                      <tr key={i}>
                        <td>{c ? <i className={c.passed ? s.dotOk : s.dotBad} /> : <i className={s.dot} />}</td>
                        <td>
                          <div>{v.name}</div>
                          <details className={s.sql}><summary>SQL</summary><pre>{v.query}</pre></details>
                        </td>
                        <td><code>{v.how === "equals" ? "" : `${v.how} `}{fmt(v.expected)}</code></td>
                        <td>{c ? <code className={c.passed ? "" : s.bad}>{c.error ? `错误：${c.error}` : fmt(c.actual)}</code> : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>

            {run && (
              <section className={s.block}>
                <h3>
                  运行
                  {run.passed !== null && <span className={run.passed ? s.pass : s.fail}>{run.passed ? "通过" : "未通过"}</span>}
                  <small>
                    {run.live ? `${STAGE_LABEL[run.stage] ?? "执行中"}${run.turn ? ` · 第 ${run.turn} 步` : ""} · ${secs(run.ms)}`
                      : [run.model, `${run.calls.length} 次调用`, secs(run.ms), run.tokens].filter(Boolean).join(" · ")}
                  </small>
                  {run.live && <i className={s.spin} />}
                </h3>
                <ol className={s.calls}>
                  {run.calls.map(c => (
                    <li key={c.seq} className={c.pending ? s.callPending : c.ok ? "" : s.callErr}>
                      <details>
                        <summary>
                          <span className={s.seq}>{c.seq}</span>
                          <code className={s.tool}>{c.tool}</code>
                          <code className={s.args}>{JSON.stringify(c.args)}</code>
                          <small>{c.pending ? "…" : `${c.ms}ms`}</small>
                        </summary>
                        <pre>{JSON.stringify(c.args, null, 2)}</pre>
                        <pre className={s.result}>{c.result || (c.pending ? "执行中…" : "")}</pre>
                      </details>
                    </li>
                  ))}
                  {run.live && run.calls.length === 0 && <li className={s.callPending}><small>{STAGE_LABEL[run.stage] ?? run.stage}…</small></li>}
                </ol>
                {run.answer && <div className={s.answer}><h4>最终回复</h4><p>{run.answer}</p></div>}
                {run.error && <div className={s.err}>{run.error}</div>}
              </section>
            )}
          </>
        )}
      </main>

      <aside className={s.runs}>
        <h4>历史运行</h4>
        {history.length === 0 && <small className={s.stat}>还没有</small>}
        {history.map(h => (
          <button key={h.run_id} className={h.run_id === run?.run_id ? s.histOn : s.hist} onClick={() => openRun(h.run_id)}>
            <span><i className={h.passed ? s.dotOk : s.dotBad} />{h.checks_passed}/{h.checks_total} · {h.tool_calls} 调用</span>
            <small>{h.model}</small>
            <small>{h.created_at?.replace("T", " ")} · {secs(h.ms)}{h.tag && h.tag !== "ui" ? ` · ${h.tag}` : ""}</small>
          </button>
        ))}
      </aside>
    </div>
  );
}
