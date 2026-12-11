"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { createChat, getTask, listRuns, type RunSummary, type TaskDetail } from "@/lib/api";
import Drawer from "./Drawer";
import Icon from "./Icon";
import s from "./EvalTask.module.css";

/* 题库里点开一道题：题目（指令、规则、工具、检查）+ 跑过的记录。
   点一条记录，在对话页回放那次运行；想自己试，就“在对话里打开”。 */

const fmt = (v: unknown) => (typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v, null, 0) ?? "null");
const when = (t: string | null | undefined) => (t ? t.slice(5, 16).replace("T", " ") : "");

export default function EvalTask({ taskId, model, modelPicker, onClose }: {
  taskId: string; model: string; modelPicker?: ReactNode; onClose: () => void;
}) {
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [history, setHistory] = useState<RunSummary[]>([]);
  const [err, setErr] = useState("");
  const [opening, setOpening] = useState(false);
  const router = useRouter();

  useEffect(() => {
    setTask(null); setHistory([]); setErr("");
    getTask(taskId).then(setTask).catch(e => setErr(String(e instanceof Error ? e.message : e)));
    listRuns(taskId).then(setHistory).catch(() => undefined);
  }, [taskId]);

  async function openInChat() {
    if (!task || opening) return;
    setOpening(true);
    try {
      const c = await createChat({ task_id: task.task_id }, model);
      router.push(`/?chat=${c.id}`);
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); setOpening(false); }
  }

  return (
    <Drawer wide onClose={onClose}
      title={<code className={s.tid}>{taskId}</code>}
      sub={task && (
        <span className={s.tags}>
          <span className={s.tag}>{task.domain}</span>
          {task.source === "custom" && <span className={s.tagCustom}>自定义</span>}
        </span>
      )}
      foot={task && (
        <div className={s.actions}>
          {modelPicker && <span className={s.withModel}>用 {modelPicker}</span>}
          <button className={s.run} onClick={openInChat} disabled={opening}>
            <Icon name="chat" size={15} />{opening ? "建库中…" : "在对话里打开"}
          </button>
        </div>
      )}>
      {err && <div className={s.err} onClick={() => setErr("")}>{err}</div>}
      {!task ? <div className={s.empty}>加载中…</div> : (
        <>
          <section className={s.block}>
            <h3>指令</h3>
            <p className={s.prompt}>{task.user_prompt}</p>
            <details className={s.fold}>
              <summary>系统规则（{task.system_prompt.length} 字）</summary>
              <pre>{task.system_prompt}</pre>
            </details>
            <details className={s.fold}>
              <summary>工具 {task.selected_tools.length}{task.restricted_tools.length > 0 && ` · 禁用 ${task.restricted_tools.length}`}</summary>
              <div className={s.toolChips}>
                {task.selected_tools.map(t => <code key={t}>{t}</code>)}
                {task.restricted_tools.map(t => <code key={t} className={s.blocked}>{t}</code>)}
              </div>
            </details>
          </section>

          <section className={s.block}>
            <h3>检查 <small>全部通过才算做对</small></h3>
            <table className={s.checks}>
              <thead><tr><th>检查</th><th>期望</th></tr></thead>
              <tbody>
                {task.verifiers.map((v, i) => (
                  <tr key={i}>
                    <td><div>{v.name}</div><details className={s.sql}><summary>SQL</summary><pre>{v.query}</pre></details></td>
                    <td><code>{v.how === "equals" ? "" : `${v.how} `}{fmt(v.expected)}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className={s.block}>
            <h3>记录 <small>{history.length || ""}</small></h3>
            {!history.length ? <small className={s.muted}>还没跑过</small> : (
              <ul className={s.runs}>
                {history.map(h => (
                  <li key={h.run_id}>
                    <a href={`/eval?replay=${h.run_id}`}>
                      <span className={h.passed ? s.pass : s.fail}>{h.passed ? "对" : "错"}</span>
                      <span>{h.checks_passed}/{h.checks_total}</span>
                      <span className={s.muted}>{h.model}</span>
                      <span className={s.grow} />
                      <span className={s.muted}>{when(h.created_at)}</span>
                      <Icon name="arrow" size={12} />
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </Drawer>
  );
}
