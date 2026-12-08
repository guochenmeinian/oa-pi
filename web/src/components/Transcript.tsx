"use client";

import { useEffect, useRef } from "react";
import type { AssistantMessage, Chat, TranscriptItem, Usage } from "@/lib/api";
import { fmtMs, num, pretty } from "@/lib/tools";
import Drawer, { Fold, Pre, Stats } from "./Drawer";
import s from "./Transcript.module.css";

/* 完整记录：每一轮模型实际收到和返回的全部内容——领域规则 → 带上的历史 → 本轮用户消息 → 逐步的工具调用与返回 → 答案，
 * 以及每次模型调用的 token 和缓存命中。focus 是要定位到的那条回答在 messages 里的下标。 */

const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const hitRate = (us: Usage[]) => {
  const p = us.reduce((a, u) => a + u.prompt, 0);
  return p ? us.reduce((a, u) => a + u.cache_read, 0) / p : null;
};

function UsageTable({ rows }: { rows: Usage[] }) {
  if (!rows.length) return <p className={s.quiet}>没有记录到 token 用量。</p>;
  return (
    <table className={s.usage}>
      <thead><tr><th>模型调用</th><th>输入</th><th>命中缓存</th><th>命中率</th><th>输出</th></tr></thead>
      <tbody>
        {rows.map((u, i) => {
          const rate = u.prompt ? u.cache_read / u.prompt : null;
          return (
            <tr key={i}>
              <td>第 {i + 1} 次</td>
              <td>{num(u.prompt)}</td>
              <td>{num(u.cache_read)}</td>
              <td><span className={s.rate}><i style={{ width: `${Math.round((rate ?? 0) * 100)}%` }} /></span>{pct(rate)}</td>
              <td>{num(u.output)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Msg({ m }: { m: TranscriptItem }) {
  if (m.role === "tool") {
    return (
      <li className={`${s.msg} ${s.mTool} ${m.isError ? s.mBad : ""}`}>
        <span className={s.role}>工具返回{m.toolName ? ` · ${m.toolName}` : ""}</span>
        <Pre text={pretty(m.text || "")} max={900} />
      </li>
    );
  }
  if (m.role === "assistant") {
    return (
      <li className={`${s.msg} ${s.mAsst}`}>
        <span className={s.role}>模型</span>
        {m.text ? <Pre text={m.text} /> : null}
        {m.toolCalls?.map((c, i) => (
          <div key={i} className={s.call}><code>{c.name}</code><span>{JSON.stringify(c.args)}</span></div>
        ))}
      </li>
    );
  }
  return (
    <li className={`${s.msg} ${s.mUser}`}>
      <span className={s.role}>{m.role === "user" ? "用户" : m.role}</span>
      <Pre text={m.text || ""} />
    </li>
  );
}

function Turn({ q, a, n, earlier, focused }: { q: string; a: AssistantMessage; n: number; earlier: number; focused: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { if (focused) ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [focused]);
  const usage = a.usage ?? [];
  const items = a.transcript ?? [];
  return (
    <article ref={ref} className={`${s.turn} ${focused ? s.focused : ""}`}>
      <header className={s.turnHead}>
        <span className={s.turnNo}>{n}</span>
        <div>
          <b>{q}</b>
          <small>
            {new Date(a.at).toLocaleTimeString()} · {a.model.split("/").pop()} · {fmtMs(a.ms)} · 模型调用 {usage.length} 次 ·
            工具调用 {a.calls.length} 次 · 缓存命中 {pct(hitRate(usage))} · history {earlier ? `${a.context ?? 0} 条消息` : "无"}
          </small>
        </div>
      </header>
      {a.transcript === undefined ? (
        <p className={s.quiet}>—</p>
      ) : (
        <>
          <Fold title="usage" hint={`输入 ${num(a.tokens.prompt)} · 命中 ${num(a.tokens.cache_read)} · 输出 ${num(a.tokens.output)}`} open={focused}>
            <UsageTable rows={usage} />
          </Fold>
          <Fold title="messages" hint={`${items.filter(m => m.role === "assistant").length} 次模型输出 · ${items.filter(m => m.role === "tool").length} 次工具返回`} open>
            <ol className={s.msgs}>{items.map((m, j) => <Msg key={j} m={m} />)}</ol>
          </Fold>
          <Fold title="answer">
            {a.error ? <p className={s.err}>{a.error}</p> : <Pre text={a.text || "（空）"} />}
          </Fold>
        </>
      )}
    </article>
  );
}

export default function Transcript({ chat, focus, onClose }: { chat: Chat; focus: number | null; onClose: () => void }) {
  const turns: { q: string; a: AssistantMessage; i: number }[] = [];
  let lastQ = "";
  chat.messages.forEach((m, i) => {
    if (m.role === "user") lastQ = m.text;
    else if (m.role === "assistant") turns.push({ q: lastQ, a: m, i });
  });
  const usage = turns.flatMap(t => t.a.usage ?? []);
  const sum = (k: keyof Usage) => usage.reduce((a, u) => a + u[k], 0);
  // 重置之后上下文清空：每轮的"之前几轮"从最近一次重置算起
  const resetAt = chat.messages.map((m, i) => (m.role === "event" ? i : -1)).filter(i => i >= 0);
  const earlierOf = (i: number) => {
    const from = Math.max(-1, ...resetAt.filter(r => r < i));
    return turns.filter(t => t.i > from && t.i < i).length;
  };

  return (
    <Drawer title="完整记录" sub={`${chat.source.task_id ?? ""} · ${chat.source.mode ?? ""}`} onClose={onClose}>
      <Stats items={[["对话轮数", turns.length], ["模型调用", usage.length], ["输入 token", num(sum("prompt"))],
        ["缓存命中率", pct(hitRate(usage))]]} />
      <div className={s.session}>
        <Fold title="system_prompt" hint={`${num(chat.system_prompt.length)} 字`}>
          <Pre text={chat.system_prompt} max={4000} />
        </Fold>
        <Fold title="tools" hint={`${chat.tools.length}`}>
          <div className={s.tools}>{chat.tools.map(t => <code key={t}>{t}</code>)}</div>
        </Fold>
      </div>
      {turns.length === 0 && <p className={s.quiet}>—</p>}
      {turns.map((t, n) => <Turn key={t.i} q={t.q} a={t.a} n={n + 1} earlier={earlierOf(t.i)} focused={focus === t.i} />)}
    </Drawer>
  );
}
