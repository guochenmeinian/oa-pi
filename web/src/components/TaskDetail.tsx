"use client";

import { useEffect, useState } from "react";
import { getTask, type GymServer, type TaskDetail as Detail } from "@/lib/api";
import { num, toolMeta } from "@/lib/tools";
import Avatar, { userLabel, userSeed } from "./Avatar";
import Drawer, { Loading, Pre, Stats } from "./Drawer";
import Icon from "./Icon";
import s from "./TaskDetail.module.css";

/* 题目详情：EnterpriseOps-Gym 一道题的全部原始字段。
 *   题目      user_prompt、质检标记
 *   工具      给模型的 selected_tools（restricted_tools 划掉）
 *   环境      gym_servers_config：服务、种子库（表和行数）、context 请求头、user_info
 *   system prompt
 *   verifiers 每条 SQL、比较方式、期望值 */

type Tab = "prompt" | "tools" | "env" | "system" | "verifiers";
/** 评测时可选混入的干扰工具数（基准自带的 4 个版本；oracle = 不混入） */
const fmt = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

export default function TaskDetail({ taskId, servers, onClose, onStart, starting, startLabel = "做这道题" }: {
  taskId: string;
  servers: GymServer[];
  onClose: () => void;
  onStart?: (taskId: string) => void;         // 不传：只看
  starting?: boolean;
  startLabel?: string;
}) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<Tab>("prompt");
  useEffect(() => {
    setErr("");
    getTask(taskId).then(setD).catch(e => setErr(String(e instanceof Error ? e.message : e)));
  }, [taskId]);

  const up = (name: string) => servers.find(x => x.server === name)?.up;
  const rows = (d?.servers ?? []).reduce((a, x) => a + x.table_rows.reduce((b, t) => b + t.rows, 0), 0);
  const user = d?.servers.find(x => x.user)?.user ?? null;
  const tabs: [Tab, string][] = [["prompt", "user_prompt"], ["tools", `tools · ${d?.tools.length ?? ""}`],
    ["env", "gym_servers_config"], ["system", "system_prompt"], ["verifiers", `verifiers · ${d?.verifiers.length ?? ""}`]];

  return (
    <Drawer panel onClose={onClose}
      head={<Avatar seed={userSeed(user)} size={48} />}
      title={d ? userLabel(user) || "未知用户" : "…"}
      sub={d ? <span className={s.title}>{d.domain} · <code>{taskId}</code></span> : undefined}
      foot={d && onStart ? (
        <>
          <span className={s.footHint}>按题目的种子库重建环境，清空当前上下文</span>
          <button className={s.primary} onClick={() => onStart(taskId)} disabled={!!starting}>
            {starting ? <><i className={s.spin} />建库中…</> : <>{startLabel}<Icon name="arrow" size={14} /></>}
          </button>
        </>
      ) : undefined}>
      {err && <p className={s.err}>{err}</p>}
      {!d && !err && <Loading />}
      {d && (
        <>
          <Stats items={[["tools", d.tools.length], ["verifiers", d.verifiers.length], ["servers", d.servers.length],
            ["seed rows", num(rows)]]} />
          <nav className={s.tabs}>
            {tabs.map(([k, label]) => <button key={k} className={k === tab ? s.tabOn : ""} onClick={() => setTab(k)}>{label}</button>)}
          </nav>

          <div className={s.panel} key={tab}>
            {tab === "prompt" && (
              <section className={s.card}>
                <p className={s.prompt}>{d.user_prompt}</p>
              </section>
            )}

            {tab === "tools" && (
              <ul className={s.tools}>
                {d.tools.map((t, i) => {
                  const m = toolMeta(t.name);
                  return (
                    <li key={t.name} style={{ animationDelay: `${Math.min(i, 20) * 15}ms` }}>
                      <span className={s.toolIcon}><Icon name={m.icon} size={13} /></span>
                      <div><code>{t.name}</code>{t.description && <p>{t.description}</p>}</div>
                    </li>
                  );
                })}
                {d.restricted_tools.map(t => (
                  <li key={t} className={s.restricted}>
                    <span className={s.toolIcon}><Icon name="x" size={13} /></span>
                    <div><code>{t}</code><em>restricted</em></div>
                  </li>
                ))}
                {d.tools.length === 0 && <li className={s.none}>—</li>}
              </ul>
            )}

            {tab === "env" && d.servers.map(x => {
              const max = Math.max(1, ...x.table_rows.map(t => t.rows));
              return (
                <section key={x.server} className={s.card}>
                  <header>
                    <Avatar seed={userSeed(x.user)} size={34} />
                    <div><b>{x.server}</b><small>{userLabel(x.user) || "未知用户"} · {x.url}</small></div>
                    <span className={up(x.server) ? s.on : s.off}>{up(x.server) ? "在线" : "离线"}</span>
                  </header>
                  <table className={s.kv}>
                    <tbody>
                      <tr><th>seed_database_file</th><td>{x.seed_database_file}</td></tr>
                      {Object.entries(x.context).map(([k, v]) => <tr key={k}><th>context.{k}</th><td>{fmt(v)}</td></tr>)}
                      {x.user_info && Object.entries(x.user_info).map(([k, v]) => <tr key={k}><th>user_info.{k}</th><td>{fmt(v)}</td></tr>)}
                    </tbody>
                  </table>
                  <p className={s.sub}>{x.table_rows.length} tables · {num(x.table_rows.reduce((a, t) => a + t.rows, 0))} rows</p>
                  <ul className={s.tables}>
                    {x.table_rows.map((t, i) => (
                      <li key={t.table} style={{ animationDelay: `${Math.min(i, 20) * 18}ms` }}>
                        <code>{t.table}</code>
                        <span className={s.bar}><i style={{ width: `${Math.max(2, (t.rows / max) * 100)}%` }} /></span>
                        <small>{num(t.rows)}</small>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}

            {tab === "system" && <section className={s.card}><Pre text={d.system_prompt} max={6000} /></section>}

            {tab === "verifiers" && d.verifiers.map((v, i) => (
              <section key={i} className={s.ver} style={{ animationDelay: `${i * 40}ms` }}>
                <header><b>{v.name}</b><small>{v.server} · {v.type}</small></header>
                <pre>{v.query}</pre>
                <p><code>{v.how}</code> <code>{fmt(v.expected)}</code></p>
              </section>
            ))}
          </div>
        </>
      )}
    </Drawer>
  );
}
