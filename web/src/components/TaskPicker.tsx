"use client";

import { useEffect, useMemo, useState } from "react";
import { listTasks, type TaskRow } from "@/lib/api";
import Avatar, { userLabel, userSeed } from "./Avatar";
import Drawer, { Loading } from "./Drawer";
import Icon from "./Icon";
import s from "./TaskPicker.module.css";

/* 选一道题：点开看详情，再决定做不做。批量跑在评测页。 */

const PAGE = 60;

export default function TaskPicker({ current, onPreview, onClose }: {
  current: string | null;            // 当前会话在做的题
  onPreview: (taskId: string) => void;
  onClose: () => void;
}) {
  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [mine, setMine] = useState(false);   // 只看自定义的题

  useEffect(() => { listTasks().then(d => setTasks(d.tasks)).catch(e => setErr(String(e instanceof Error ? e.message : e))); }, []);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (tasks ?? []).filter(t => !mine || t.source === "custom").filter(t => !needle || t.prompt.toLowerCase().includes(needle) || t.task_id.includes(needle)
      || userLabel(t.user).toLowerCase().includes(needle));
  }, [tasks, q, mine]);
  const nMine = (tasks ?? []).filter(t => t.source === "custom").length;

  return (
    <Drawer panel onClose={onClose} head={<span className={s.headIcon}><Icon name="grid" size={18} /></span>}
      title="选一道题" sub={tasks ? `${tasks.length} 道` : undefined}>
      <div className={s.toolbar}>
        <label className={s.search}>
          <Icon name="search" size={15} />
          <input value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} placeholder="搜索题目、员工或题号" autoFocus />
        </label>
        {nMine > 0 && (
          <div className={s.seg}>
            <button className={!mine ? s.segOn : ""} onClick={() => setMine(false)}>全部</button>
            <button className={mine ? s.segOn : ""} onClick={() => setMine(true)}>自定义 {nMine}</button>
          </div>
        )}
      </div>
      {err && <p className={s.err}>{err}</p>}
      {!tasks && !err && <Loading />}
      <ul className={s.list}>
        {shown.slice(0, limit).map((t, i) => {
          const last = t.last_run;
          return (
            <li key={t.task_id} style={{ animationDelay: `${Math.min(i, 16) * 18}ms` }}>
              <button className={`${s.card} ${t.task_id === current ? s.cardCurrent : ""}`} onClick={() => onPreview(t.task_id)}>
                <div className={s.cardBody}>
                  <span className={s.who}>
                    <Avatar seed={userSeed(t.user)} size={20} />
                    <b>{userLabel(t.user)}</b>
                    {t.source === "custom" && <span className={s.custom}>自定义</span>}
                    {t.task_id === current && <em className={s.nowTag}>当前</em>}
                    <span className={s.grow} />
                    {last && (
                      <span className={s.evalTag} title={`最近一次（${last.model}）：检查通过 ${last.checks_passed}/${last.checks_total}`}>
                        <i className={last.passed ? s.okDot : s.noDot} />{last.passed ? "上次做对" : "上次做错"}
                      </span>
                    )}
                  </span>
                  <p>{t.prompt}</p>
                  <span className={s.meta}>
                    <code>{t.task_id.slice(-8)}</code>
                  </span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {tasks && shown.length === 0 && <p className={s.empty}>没有匹配的题目</p>}
      {shown.length > limit && <button className={s.more} onClick={() => setLimit(l => l + PAGE)}>再显示 {Math.min(PAGE, shown.length - limit)} 道</button>}
    </Drawer>
  );
}
