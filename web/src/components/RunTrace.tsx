"use client";

import { useEffect, useRef, useState } from "react";
import type { AssistantMessage, Call, Usage } from "@/lib/api";
import { fmtMs, paramChips, pretty, toolMeta } from "@/lib/tools";
import Icon from "./Icon";
import styles from "./RunTrace.module.css";

/* 一轮的执行过程：上下文 → 每次模型调用一行（调了哪些工具、参数和返回）→ 整理回答。
 * 实时运行时由事件驱动，事件到一条显示一条；完成后收起为一行摘要。 */

export type LiveCall = Call & { pending?: boolean };
export type Step = {
  n: number;
  text: string;              // 模型这一步输出的文字（带工具调用的步骤里通常是"先查一下…"）
  toolNames: string[];       // 模型这一步决定调用的工具
  calls: LiveCall[];         // 实际执行的调用
  usage?: Usage | null;
  done: boolean;
};

/** 已保存的回答 → 步骤：transcript 里每条 assistant 消息是一步，calls 按 turn 归到对应的步。 */
export function stepsOf(m: AssistantMessage): Step[] {
  const said = (m.transcript ?? []).filter(x => x.role === "assistant");
  const n = Math.max(said.length, ...m.calls.map(c => c.turn), 0);
  return Array.from({ length: n }, (_, i) => ({
    n: i + 1,
    text: said[i]?.text ?? "",
    toolNames: said[i]?.toolCalls?.map(c => c.name) ?? [],
    calls: m.calls.filter(c => c.turn === i + 1),
    usage: m.usage?.[i] ?? null,
    done: true,
  }));
}

function CallRow({ c }: { c: LiveCall }) {
  const [open, setOpen] = useState(false);
  const meta = toolMeta(c.tool);
  const params = paramChips(c.args);
  const failed = !c.pending && !c.ok;
  return (
    <li className={`${styles.call} ${failed ? styles.callBad : ""}`}>
      <button className={styles.callHead} onClick={() => setOpen(v => !v)} aria-expanded={open}>
        <span className={styles.callIcon}>{c.pending ? <i className={styles.ring} /> : <Icon name={meta.icon} size={12} />}</span>
        <b>{meta.verb && <em>{meta.verb}</em>}{meta.label}</b>
        {failed ? <span className={styles.fail}>出错</span> : !c.pending ? <i className={styles.okDot} /> : null}
        <small>{c.pending ? "" : fmtMs(c.ms)}</small>
      </button>
      <div className={styles.request}>
        <code>{c.tool}</code>
        {params.length ? params.map(([k, v], i) => <span key={i} className={styles.param}><i>{k}</i>{v}</span>)
          : <span className={styles.paramQuiet}>{"{}"}</span>}
      </div>
      {failed && c.result && <div className={styles.noteBad}>{c.result.slice(0, 240)}</div>}
      {open && (
        <div className={styles.detail}>
          <label>arguments</label><pre>{JSON.stringify(c.args, null, 1)}</pre>
          <label>result</label><pre>{c.result ? pretty(c.result) : c.pending ? "…" : "（空）"}</pre>
        </div>
      )}
    </li>
  );
}

function StepRow({ s, last, live }: { s: Step; last: boolean; live: boolean }) {
  const running = live && (!s.done || s.calls.some(c => c.pending));
  const answer = s.done && !s.toolNames.length;          // 不调工具的那一步就是最终回答，文字在下面的答案里
  const n = s.toolNames.length || s.calls.length;
  const title = !s.done ? "思考中" : answer ? "整理回答" : n > 1 ? `同时调用 ${n} 个工具` : "调用工具";
  return (
    <li className={`${styles.phase} ${running ? styles.p_active : styles.p_done}`}>
      <span className={styles.phaseDot}>
        {running ? <i className={styles.ring} /> : <Icon name={answer ? "check" : "tool"} size={11} />}
      </span>
      <div className={styles.phaseBody}>
        <div className={styles.phaseHead}><b>{title}</b></div>
        {!answer && s.text && s.toolNames.length > 0 && <p className={styles.said}>{s.text}</p>}
        {!s.done && !s.text && last && live && <div className={styles.shimmer}><i /><i /></div>}
        {s.calls.length > 0 && <ol className={styles.calls}>{s.calls.map(c => <CallRow key={c.seq} c={c} />)}</ol>}
      </div>
    </li>
  );
}

export default function RunTrace({ steps, chips, done, live, elapsed, onGrow }: {
  steps: Step[];
  chips: string[];             // 这一轮带给模型的上下文
  done: boolean;
  live: boolean;               // 正在实时进行的这一轮：展开；历史：收起
  elapsed?: number;
  onGrow?: () => void;
}) {
  const [open, setOpen] = useState(live);
  const wasDone = useRef(done);
  useEffect(() => {
    if (done && !wasDone.current) { wasDone.current = true; const t = setTimeout(() => setOpen(false), 900); return () => clearTimeout(t); }
  }, [done]);
  const size = steps.length + steps.reduce((a, s) => a + s.calls.length + (s.text ? 1 : 0), 0);
  useEffect(() => { onGrow?.(); }, [size, onGrow]);

  const calls = steps.flatMap(s => s.calls);
  const errors = calls.filter(c => !c.pending && !c.ok).length;
  const names = [...new Set(calls.map(c => { const m = toolMeta(c.tool); return `${m.verb}${m.verb ? " " : ""}${m.label}`; }))];
  const summary = !calls.length ? "没有调用工具，直接回答"
    : `调用了 ${calls.length} 次工具：${names.slice(0, 3).join("、")}${names.length > 3 ? ` 等 ${names.length} 种` : ""}${errors ? `（${errors} 次出错）` : ""}`;
  const current = steps[steps.length - 1];
  const liveLabel = !current ? "准备中" : !current.done ? "思考中" : current.calls.some(c => c.pending) ? "调用工具中" : "读取结果";
  const waiting = live && !done && (steps.length === 0 || (steps[steps.length - 1].done && !steps[steps.length - 1].calls.some(c => c.pending)));

  return (
    <section className={`${styles.trace} ${open ? styles.open : ""}`}>
      <button className={styles.bar} onClick={() => setOpen(v => !v)} aria-expanded={open}>
        <Icon name="activity" size={13} />
        <span>{done ? summary : liveLabel}</span>
        {elapsed != null && <small>{fmtMs(elapsed)}</small>}
        <Icon name="arrow" size={12} className={styles.chev} />
      </button>
      <div className={styles.collapse}>
        <div>
          <ol className={styles.phases}>
            <li className={`${styles.phase} ${styles.p_done}`}>
              <span className={styles.phaseDot}><Icon name="layers" size={11} /></span>
              <div className={styles.phaseBody}>
                <div className={styles.phaseHead}><b>上下文</b></div>
                <div className={styles.chips}>{chips.map(c => <span key={c}>{c}</span>)}</div>
              </div>
            </li>
            {steps.map((s, i) => <StepRow key={s.n} s={s} last={i === steps.length - 1} live={live && !done} />)}
            {waiting && (
              <li className={styles.ghost}>
                <span className={styles.ghostDot}><i className={styles.ring} /></span>
                <span>{steps.length ? "读取工具结果" : "思考中"}</span>
              </li>
            )}
          </ol>
        </div>
      </div>
    </section>
  );
}
