"use client";

import { useEffect, useState } from "react";
import { sessionTranscript, type CallUsage, type RunLog, type SessionTranscript, type TranscriptMsg } from "@/lib/api";
import Icon from "./Icon";
import styles from "./Transcript.module.css";

/* 会话完整记录：每一问模型实际收到的东西（系统提示 → 输入消息 → 逐轮的工具调用与返回 → 答案），
 * 以及每次模型调用的 token 和缓存命中。数据来自后端 run_logs（/chat/{sid}/transcript）。 */

const PHASE: Record<string, string> = { agent: "作答", rewrite: "重写", verify: "核对" };

const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const num = (n: number) => n.toLocaleString();

function Fold({ title, hint, children, open: initial = false }: {
  title: string; hint?: string; children: React.ReactNode; open?: boolean;
}) {
  const [open, setOpen] = useState(initial);
  return (
    <div className={`${styles.fold} ${open ? styles.foldOpen : ""}`}>
      <button className={styles.foldHead} onClick={() => setOpen(v => !v)} aria-expanded={open}>
        <Icon name="arrow" size={12} className={styles.chev} />
        <b>{title}</b>
        {hint && <small>{hint}</small>}
      </button>
      {open && <div className={styles.foldBody}>{children}</div>}
    </div>
  );
}

function UsageTable({ rows }: { rows: CallUsage[] }) {
  if (!rows.length) return <p className={styles.quiet}>没有记录到 token 用量（模型未返回 usage）。</p>;
  let agentTurn = 0;
  return (
    <table className={styles.usage}>
      <thead><tr><th>调用</th><th>输入</th><th>命中缓存</th><th>命中率</th><th>输出</th></tr></thead>
      <tbody>
        {rows.map((u, i) => {
          const label = u.phase === "verify" ? "核对" : `${PHASE[u.phase] || u.phase} · 第 ${++agentTurn} 轮`;
          const rate = u.prompt ? u.cache_read / u.prompt : null;
          return (
            <tr key={i}>
              <td>{label}</td>
              <td>{num(u.prompt)}</td>
              <td>{num(u.cache_read)}</td>
              <td>
                <span className={styles.rate}><i style={{ width: `${Math.round((rate ?? 0) * 100)}%` }} /></span>
                {pct(rate)}
              </td>
              <td>{num(u.output)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Pre({ text, max = 1600 }: { text: string; max?: number }) {
  const [all, setAll] = useState(false);
  const long = text.length > max;
  return (
    <>
      <pre className={styles.pre}>{all || !long ? text : text.slice(0, max) + "\n…"}</pre>
      {long && <button className={styles.more} onClick={() => setAll(v => !v)}>{all ? "收起" : `展开全部（${num(text.length)} 字）`}</button>}
    </>
  );
}

function pretty(text: string) {
  try { return JSON.stringify(JSON.parse(text), null, 1); } catch { return text; }
}

function Msg({ m }: { m: TranscriptMsg }) {
  if (m.role === "tool") {
    return (
      <li className={`${styles.msg} ${styles.mTool} ${m.isError ? styles.mBad : ""}`}>
        <span className={styles.role}>工具返回{m.toolName ? ` · ${m.toolName}` : ""}</span>
        <Pre text={pretty(m.text || "")} max={900} />
      </li>
    );
  }
  if (m.role === "assistant") {
    return (
      <li className={`${styles.msg} ${styles.mAsst}`}>
        <span className={styles.role}>模型</span>
        {m.text ? <Pre text={m.text} /> : null}
        {m.toolCalls?.map((c, i) => (
          <div key={i} className={styles.call}>
            <code>{c.name}</code>
            <span>{JSON.stringify(c.args)}</span>
          </div>
        ))}
      </li>
    );
  }
  return (
    <li className={`${styles.msg} ${styles.mUser}`}>
      <span className={styles.role}>{m.role === "user" ? "用户（发给模型的原文）" : m.role}</span>
      <Pre text={m.text || ""} />
    </li>
  );
}

function Turn({ t, n }: { t: RunLog; n: number }) {
  const v = t.verification || {};
  return (
    <article className={styles.turn}>
      <header className={styles.turnHead}>
        <span className={styles.turnNo}>{n}</span>
        <div>
          <b>{t.query}</b>
          <small>
            {t.created_at.slice(11, 19)} · {t.model ? `${t.model.split("/").pop()} · ` : ""}{t.runtime} · {(t.latency_ms / 1000).toFixed(1)} s · 模型调用 {t.usage_summary.calls} 次 ·
            缓存命中 {pct(t.usage_summary.hit_rate)}
          </small>
        </div>
      </header>

      <Fold title="token 与缓存" hint={`输入 ${num(t.usage_summary.prompt)} · 命中 ${num(t.usage_summary.cache_read)} · 输出 ${num(t.usage_summary.output)}`} open>
        <UsageTable rows={t.usage} />
      </Fold>
      <Fold title="系统提示" hint={`${num(t.system_prompt.length)} 字`}>
        <Pre text={t.system_prompt} max={4000} />
      </Fold>
      <Fold title="输入消息" hint={`${t.input_messages.length} 条（历史 + 本轮问题）`}>
        <ol className={styles.msgs}>
          {t.input_messages.map((m, i) => <Msg key={i} m={{ role: m.role, text: m.content }} />)}
        </ol>
      </Fold>
      {t.transcript.map((seg, i) => (
        <Fold key={i} title={seg.phase === "rewrite" ? "重写过程" : "执行过程"}
          hint={`${seg.runtime} · ${seg.messages.filter(m => m.role === "assistant").length} 轮 · ${seg.messages.filter(m => m.role === "tool").length} 次工具返回`}
          open={i === 0}>
          <ol className={styles.msgs}>{seg.messages.map((m, j) => <Msg key={j} m={m} />)}</ol>
        </Fold>
      ))}
      <Fold title="核对结果" hint={v.passed === undefined ? "未核对" : v.passed ? `通过 ${pct(v.score ?? null)}` : "未通过"}>
        {v.issues?.length ? <ul className={styles.issues}>{v.issues.map((x, i) => <li key={i}>{x}</li>)}</ul>
          : <p className={styles.quiet}>没有问题。</p>}
      </Fold>
      <Fold title="最终答案">
        <Pre text={t.answer} />
      </Fold>
    </article>
  );
}

export default function Transcript({ sessionId, onClose }: { sessionId: string | null; onClose: () => void }) {
  const [data, setData] = useState<SessionTranscript | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!sessionId) return;
    sessionTranscript(sessionId).then(setData).catch(e => setError(e instanceof Error ? e.message : String(e)));
  }, [sessionId]);

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <section className={styles.drawer} onClick={e => e.stopPropagation()} role="dialog" aria-label="完整记录">
        <header className={styles.head}>
          <div>
            <h2>完整记录</h2>
            <small>模型在这个会话里实际收到和返回的全部内容</small>
          </div>
          <button className={styles.close} aria-label="关闭" onClick={onClose}><Icon name="x" size={16} /></button>
        </header>

        {!sessionId && <p className={styles.quiet}>还没有对话。</p>}
        {error && <p className={styles.err}>{error}</p>}
        {sessionId && !data && !error && <div className={styles.loading}><i /><i /><i /></div>}
        {data && (
          <>
            <div className={styles.stats}>
              <div><small>问答</small><b>{data.turns.length}</b></div>
              <div><small>模型调用</small><b>{data.usage.calls}</b></div>
              <div><small>输入 token</small><b>{num(data.usage.prompt)}</b></div>
              <div><small>缓存命中率</small><b>{pct(data.usage.hit_rate)}</b></div>
            </div>
            {data.turns.length === 0 && <p className={styles.quiet}>这个会话还没有可回放的记录（只记录本次改动之后的问答）。</p>}
            {data.turns.map((t, i) => <Turn key={t._id} t={t} n={i + 1} />)}
          </>
        )}
      </section>
    </div>
  );
}
