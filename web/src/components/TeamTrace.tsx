"use client";

import { useEffect, useState } from "react";
import type { AssistantMessage, Confirmation, HandoffStatus, Review, TranscriptItem } from "@/lib/api";
import { fmtMs, num, paramChips, toolMeta } from "@/lib/tools";
import Icon, { type IconName } from "./Icon";
import { CallRow, stepsOf, type Step } from "./RunTrace";
import styles from "./TeamTrace.module.css";

/* 执行过程：调度一步一步地分派，每一步里同时发出的几次分派并排显示（它们是并行跑的）。
 * 每张分派卡片：交给哪个业务 agent、交代了什么（task + context）、它调了哪些工具、交回了什么（summary + facts）。
 * 业务 agent 要做写操作时，卡片里出现确认框：批准 / 拒绝 / 本轮全部批准。 */

export const AGENTS: Record<string, { label: string; icon: IconName }> = {
  hr: { label: "人事", icon: "users" }, itsm: { label: "IT 服务", icon: "ticket" }, csm: { label: "客户服务", icon: "inbox" },
  calendar: { label: "日历", icon: "calendar" },
};
export const agentMeta = (k: string) => AGENTS[k] ?? { label: k, icon: "agent" as IconName };

const STATUS: Record<HandoffStatus, { label: string; cls: string }> = {
  done: { label: "完成", cls: "sDone" }, blocked: { label: "受阻", cls: "sWarn" },
  needs_input: { label: "需要你决定", cls: "sWarn" }, failed: { label: "出错", cls: "sBad" },
};

/** 一次分派（运行中的或已保存的） */
export type LiveDelegation = {
  id: string; agent: string; step: number; task: string; context: Record<string, unknown>;
  status?: HandoffStatus; summary?: string; facts?: Record<string, unknown>; question?: string; ms?: number; unreported?: boolean;
  steps: Step[]; transcript?: TranscriptItem[];
  /** 检查 agent：它的步骤（工具调用）和每次的结论 */
  check?: Step[]; reviews?: Review[];
};
/** 等你答复的写操作；answering = 已经点了，等后端回 confirm_end */
export type PendingConfirm = { id: string; tool: string; args: Record<string, unknown>; agent?: string; delegation?: string; answering?: boolean };

/** 已保存的回答 → 调度的步骤（它自己的 transcript；工具调用都属于业务 agent） */
export function orchestratorSteps(m: AssistantMessage): Step[] {
  return stepsOf({ ...m, calls: [] });
}

/** 已保存的回答 → 每次分派，业务 agent 的步骤按它自己的 transcript 和带 delegation 标记的工具调用还原 */
export function delegationsOf(m: AssistantMessage): LiveDelegation[] {
  return (m.delegations ?? []).map(d => ({
    ...d,
    steps: stepsOf({ ...m, transcript: d.transcript, usage: d.usage, calls: m.calls.filter(c => c.delegation === d.id) }),
    check: d.reviews ? stepsOf({ ...m, transcript: d.reviews.flatMap(r => r.transcript), usage: [],
      calls: m.calls.filter(c => c.delegation === `${d.id}.check`) }) : undefined,
  }));
}

function ConfirmBox({ c, onAnswer }: { c: PendingConfirm; onAnswer: (approve: boolean, all?: boolean) => void }) {
  const meta = toolMeta(c.tool);
  return (
    <div className={styles.confirm}>
      <div className={styles.confirmHead}><Icon name="alert" size={13} /><b>要执行写操作，等你确认</b></div>
      <div className={styles.confirmTool}><Icon name={meta.icon} size={12} />{meta.verb && <em>{meta.verb}</em>}{meta.label}<code>{c.tool}</code></div>
      <div className={styles.params}>
        {paramChips(c.args, 10).map(([k, v], i) => <span key={i}><i>{k}</i>{v}</span>)}
      </div>
      <div className={styles.confirmBtns}>
        <button disabled={c.answering} onClick={() => onAnswer(false)}>拒绝</button>
        <button disabled={c.answering} onClick={() => onAnswer(true, true)} title="这一轮后面的写操作不再询问">本轮全部批准</button>
        <button disabled={c.answering} className={styles.approve} onClick={() => onAnswer(true)}>批准</button>
      </div>
    </div>
  );
}

/** 检查 agent 单独一张卡：另起的只读 agent，自己查库核对业务 agent 的改动，最后给结论；有问题就退回业务 agent 改 */
function CheckCard({ d, live }: { d: LiveDelegation; live: boolean }) {
  const calls = (d.check ?? []).flatMap(s => s.calls).sort((a, b) => a.seq - b.seq);
  const reviews = d.reviews ?? [];
  if (!calls.length && !reviews.length) return null;
  const meta = agentMeta(d.agent);
  const last = reviews[reviews.length - 1];
  const running = live && !d.status;
  const ms = reviews.reduce((a, r) => a + r.ms, 0);
  const tokens = reviews.flatMap(r => r.usage).reduce((a, u) => a + u.prompt + u.output, 0);
  const writes = (d.steps ?? []).flatMap(s => s.calls).filter(c => c.ok && /^(修改|新建|删除|发送|处理)$/.test(toolMeta(c.tool).verb));
  return (
    <div className={`${styles.card} ${styles.checkCard} ${running ? styles.cardLive : ""}`}>
      <div className={styles.cardHead}>
        <span className={styles.agentIcon}><Icon name="shield" size={13} /></span>
        <b>检查</b><small className={styles.did}>{meta.label} · {d.id}.check</small>
        {last ? <span className={`${styles.status} ${last.ok ? styles.sDone : styles.sWarn}`}>{last.ok ? "通过" : "有问题"}</span>
          : <span className={styles.status}>{running ? "检查中" : "未完成"}</span>}
        <small className={styles.ms}>{tokens ? `${num(tokens)} tokens · ` : ""}{ms ? fmtMs(ms) : ""}</small>
      </div>
      {writes.length > 0 && (
        <div className={styles.row}><label>核对</label>
          <div className={styles.plain}>{writes.map(c => <span key={c.seq}>{c.tool.replace(/^[a-z]+__/, "")}</span>)}</div>
        </div>
      )}
      {calls.length > 0 && <ol className={styles.calls}>{calls.map(c => <CallRow key={c.seq} c={c} />)}</ol>}
      {reviews.length > 0 && (
        <div className={`${styles.row} ${styles.check}`}><label>结论</label>
          <div>
            {reviews.map((r, i) => (
              <p key={i} className={r.ok ? styles.checkOk : styles.checkBad}>
                <Icon name={r.ok ? "check" : "alert"} size={12} />
                {reviews.length > 1 && <b>第 {i + 1} 次</b>}
                {r.ok ? "通过" : <>退回：{r.problems.join(" ")}</>}
              </p>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Card({ d, live, confirms, decided, onConfirm }: {
  d: LiveDelegation; live: boolean; confirms: PendingConfirm[]; decided: Confirmation[];
  onConfirm?: (id: string, approve: boolean, all?: boolean) => void;
}) {
  const [full, setFull] = useState(false);
  const meta = agentMeta(d.agent);
  const calls = d.steps.flatMap(s => s.calls);
  const running = live && !d.status;
  const thinking = running && !confirms.length && !calls.some(c => c.pending);
  const st = d.status ? STATUS[d.status] : null;
  const ctx = Object.entries(d.context ?? {});
  const facts = Object.entries(d.facts ?? {});
  const yes = decided.filter(c => c.approved).length, no = decided.length - yes;
  const namesOf = (tool: string, key = "names") => [...new Set((d.transcript ?? []).flatMap(x => (x.toolCalls ?? []).filter(c => c.name === tool)
    .flatMap(c => ((c.args as Record<string, unknown> | undefined)?.[key] as string[] | undefined) ?? [])))];
  const loaded = namesOf("load_tools");
  const skills = [...new Set([...namesOf("load_tools", "skills"), ...namesOf("load_skill")])];
  const returned = (d.transcript ?? []).filter(x => x.toolName === "report" && /^(ERROR: )?Not accepted/.test(x.text ?? "")).length;
  return (
    <div className={`${styles.card} ${running ? styles.cardLive : ""} ${confirms.length ? styles.cardAsk : ""}`}>
      <div className={styles.cardHead}>
        <span className={styles.agentIcon}><Icon name={meta.icon} size={13} /></span>
        <b>{meta.label}</b><small className={styles.did}>{d.id}</small>
        {st ? <span className={`${styles.status} ${styles[st.cls]}`}>{st.label}</span>
          : <span className={styles.status}>{confirms.length ? "等你确认" : "进行中"}</span>}
        <small className={styles.ms}>{d.ms != null ? fmtMs(d.ms) : ""}</small>
      </div>
      <div className={styles.row}><label>交代</label>
        <div>
          <p className={`${styles.task} ${full ? styles.taskFull : ""}`}>{d.task}</p>
          {d.task.length > 140 && <button className={styles.more} onClick={() => setFull(v => !v)}>{full ? "收起" : "展开"}</button>}
        </div>
      </div>
      {ctx.length > 0 && (
        <div className={styles.row}><label>上游</label>
          <div className={styles.plain}>{ctx.map(([k, v]) => <span key={k}><i>{k}</i> {typeof v === "string" ? v : JSON.stringify(v)}</span>)}</div>
        </div>
      )}
      {skills.length > 0 && (
        <div className={styles.row}><label>skill</label><div className={styles.plain}>{skills.map(n => <span key={n}>{n}</span>)}</div></div>
      )}
      {loaded.length > 0 && (
        <div className={styles.row}><label>工具</label><div className={styles.plain}>{loaded.map(n => <span key={n}>{n.replace(/^[a-z]+__/, "")}</span>)}</div></div>
      )}
      {calls.length > 0 && <ol className={styles.calls}>{calls.map(c => <CallRow key={c.seq} c={c} />)}</ol>}
      {thinking && <div className={styles.shimmer}><i /></div>}
      {confirms.map(c => <ConfirmBox key={c.id} c={c} onAnswer={(a, all) => onConfirm?.(c.id, a, all)} />)}
      {decided.length > 0 && !live && (
        <div className={styles.decided}><Icon name="check" size={11} />写操作确认：批准 {yes} 次{no ? `，拒绝 ${no} 次` : ""}</div>
      )}
      {d.status && (
        <div className={`${styles.row} ${styles.report}`}><label>交回</label>
          <div>
          <p>{d.summary || "（没有说明）"}{d.unreported && <em title="业务 agent 没调用 report，用它最后的回答代替">未正式交回</em>}
            {returned > 0 && <em>退回 {returned} 次</em>}</p>
          {d.question && <p className={styles.question}><Icon name="user" size={11} />{d.question}</p>}
          {facts.length > 0 && (
            <div className={`${styles.plain} ${styles.facts}`}>
              {facts.map(([k, v]) => <span key={k}><i>{k}</i> {typeof v === "string" ? v : JSON.stringify(v)}</span>)}
            </div>
          )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function TeamTrace({ steps, delegations, confirms = [], decided = [], done, live, elapsed, onGrow, onConfirm }: {
  steps: Step[];                       // 调度的步骤
  delegations: LiveDelegation[];
  confirms?: PendingConfirm[];
  decided?: Confirmation[];
  done: boolean;
  live: boolean;
  elapsed?: number;
  onGrow?: () => void;
  onConfirm?: (id: string, approve: boolean, all?: boolean) => void;
}) {
  // 运行中有了分派就实时展开，跑完自动收起成一行；等你确认写操作时一定展开。手动点过就听你的
  const [manual, setManual] = useState<boolean | null>(null);
  const auto = confirms.length > 0 || (!!live && !done && delegations.length > 0);
  const open = manual ?? auto;
  useEffect(() => { if (confirms.length) setManual(null); }, [confirms.length]);
  const size = steps.length + delegations.reduce((a, d) => a + 1 + d.steps.reduce((b, s) => b + s.calls.length, 0) + (d.status ? 1 : 0), 0) + confirms.length;
  useEffect(() => { onGrow?.(); }, [size, onGrow]);

  const calls = delegations.flatMap(d => d.steps.flatMap(s => s.calls));
  const agents = [...new Set(delegations.map(d => agentMeta(d.agent).label))];
  const parallel = Math.max(0, ...steps.map(s => delegations.filter(d => d.step === s.n).length));
  const summary = `分派 ${delegations.length} 次：${agents.join("、")}${parallel > 1 ? `（最多 ${parallel} 个并行）` : ""} · 工具调用 ${calls.length} 次`;
  const running = delegations.filter(d => !d.status);
  const liveLabel = confirms.length ? `${agentMeta(confirms[0].agent ?? "").label} 等你确认写操作`
    : running.length ? `${running.map(d => agentMeta(d.agent).label).join("、")} 在处理`
    : steps.length && !steps[steps.length - 1].done ? "调度在思考" : "准备中";

  // 没分派也没在跑：调度直接回答，不显示这一块
  if (done && !delegations.length && !confirms.length) return null;
  const busy = !done;

  return (
    <section className={`${styles.trace} ${open ? styles.open : ""}`}>
      <button className={styles.bar} onClick={() => setManual(!open)} aria-expanded={open}>
        {busy ? <i className={styles.ring} /> : <Icon name="agent" size={13} />}
        <span>{done ? summary : liveLabel}</span>
        {elapsed != null && <small>{fmtMs(elapsed)}</small>}
        <Icon name="arrow" size={12} className={styles.chev} />
      </button>
      <div className={styles.collapse}>
        <div>
          <ol className={styles.steps}>
            {steps.map((s, i) => {
              const ds = delegations.filter(d => d.step === s.n);
              const answer = s.done && !s.toolNames.length;
              const active = live && !done && (!s.done || ds.some(d => !d.status));
              const title = !s.done ? "调度在思考" : answer ? "整理回答"
                : ds.length > 1 ? `同时分派给 ${ds.length} 个 agent` : ds.length ? `分派给 ${agentMeta(ds[0].agent).label}` : "分派";
              return (
                <li key={s.n} className={`${styles.step} ${active ? styles.stepActive : ""}`}>
                  <span className={styles.dot}>{active ? <i className={styles.ring} /> : <Icon name={answer ? "check" : "layers"} size={11} />}</span>
                  <div className={styles.stepBody}>
                    <div className={styles.stepHead}><b>{title}</b>{ds.length > 1 && <small>并行</small>}</div>
                    {!answer && s.text && s.toolNames.length > 0 && <p className={styles.said}>{s.text}</p>}
                    {!s.done && !s.text && i === steps.length - 1 && live && <div className={styles.shimmer}><i /></div>}
                    {ds.length > 0 && (
                      <div className={ds.length > 1 ? styles.lanes : ""}>
                        {ds.map(d => (
                          <div key={d.id} className={styles.lane}>
                            <Card d={d} live={live && !done} onConfirm={onConfirm}
                              confirms={confirms.filter(c => c.delegation === d.id)} decided={decided.filter(c => c.delegation === d.id)} />
                            <CheckCard d={d} live={live && !done} />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
            {live && !done && !steps.length && (
              <li className={styles.step}><span className={styles.dot}><i className={styles.ring} /></span><div className={styles.stepBody}><b>调度在思考</b></div></li>
            )}
          </ol>
        </div>
      </div>
    </section>
  );
}
