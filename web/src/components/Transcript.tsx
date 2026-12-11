"use client";

import { useEffect, useRef, useState } from "react";
import { getObs, type AssistantMessage, type Chat, type TranscriptItem, type Usage } from "@/lib/api";
import { fmtMs, num, pretty } from "@/lib/tools";
import Drawer, { Fold, Pre, Stats } from "./Drawer";
import Icon from "./Icon";
import { agentMeta } from "./TeamTrace";
import s from "./Transcript.module.css";

/* 完整上下文：每一轮每个 agent 实际收到和返回的全部内容——系统提示词 → 本轮消息 → 逐步的工具调用与返回，
 * 以及每次模型调用的 token 和缓存命中。调度的最后一条消息就是回答，不再单列。
 * focus 是要定位到的那条回答在 messages 里的下标。 */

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

const sumOf = (us: Usage[]) => us.reduce((a, u) => ({ prompt: a.prompt + u.prompt, cache_read: a.cache_read + u.cache_read, output: a.output + u.output }),
  { prompt: 0, cache_read: 0, output: 0 });
const tok = (u: Usage) => `输入 ${num(u.prompt)} · 输出 ${num(u.output)}`;

/** 一次工具调用：工具名 + 参数（delegate 直接写成“交给谁：交代了什么”） */
function Call({ name, args }: { name: string; args: unknown }) {
  const a = (args ?? {}) as Record<string, unknown>;
  if (name === "delegate" && typeof a.task === "string") {
    const { agent, task, ...rest } = a;
    return (
      <div className={s.call}>
        <code>delegate → {agentMeta(String(agent)).label}</code>
        <p>{task}</p>
        {Object.keys(rest).length > 0 && <Pre text={JSON.stringify(rest, null, 1)} max={600} />}
      </div>
    );
  }
  return (
    <div className={s.call}>
      <code>{name}</code>
      {Object.keys(a).length > 0 && <Pre text={JSON.stringify(a, null, 1)} max={600} />}
    </div>
  );
}

function Msg({ m, userLabel }: { m: TranscriptItem; userLabel: string }) {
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
        {m.toolCalls?.map((c, i) => <Call key={i} name={c.name} args={c.args} />)}
      </li>
    );
  }
  return (
    <li className={`${s.msg} ${s.mUser}`}>
      <span className={s.role}>{m.role === "user" ? userLabel : m.role}</span>
      <Pre text={m.text || ""} />
    </li>
  );
}

/** 一个 agent 这一轮的上下文：系统提示词 → （之前的对话）→ 本轮消息 */
function Agent({ title, hint, prompt, earlier, items, userLabel, error, open = false }: {
  title: string; hint: string; prompt?: string; earlier?: number; items: TranscriptItem[]; userLabel: string; error?: string; open?: boolean;
}) {
  return (
    <Fold title={title} hint={hint} open={open}>
      <div className={s.agent}>
        {prompt && (
          <Fold title="系统提示词" hint={`${num(prompt.length)} 字`}>
            <Pre text={prompt} max={4000} />
          </Fold>
        )}
        {earlier ? <p className={s.earlier}>之前的对话 {earlier} 条消息（见前面几轮）</p> : null}
        <ol className={s.msgs}>{items.map((m, j) => <Msg key={j} m={m} userLabel={userLabel} />)}</ol>
        {error && <p className={s.err}>{error}</p>}
      </div>
    </Fold>
  );
}

function Turn({ q, a, n, earlier, focused }: { q: string; a: AssistantMessage; n: number; earlier: number; focused: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { if (focused) ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [focused]);
  const usage = a.usage ?? [];
  const items = a.transcript ?? [];
  const dels = a.delegations ?? [];
  // 调度自己的用量 = 全部 − 各业务 agent − 各次检查
  const others = sumOf([...dels.flatMap(d => d.usage ?? []), ...dels.flatMap(d => (d.reviews ?? []).flatMap(r => r.usage))]);
  const all = sumOf(usage);
  const mine = { prompt: all.prompt - others.prompt, cache_read: all.cache_read - others.cache_read, output: all.output - others.output };
  const said = items.filter(m => m.role === "assistant").length;
  return (
    <article ref={ref} className={`${s.turn} ${focused ? s.focused : ""}`}>
      <header className={s.turnHead}>
        <span className={s.turnNo}>{n}</span>
        <div>
          <b>{q}</b>
          <small>
            {new Date(a.at).toLocaleTimeString()} · {a.model.split("/").pop()} · {fmtMs(a.ms)} · {num(all.prompt + all.output)} tokens
            {a.cost ? ` · $${a.cost.toFixed(4)}` : ""} · 缓存命中 {pct(hitRate(usage))}
          </small>
        </div>
      </header>
      {a.transcript === undefined ? (
        <p className={s.quiet}>—</p>
      ) : (
        <>
          <Agent title="调度" hint={`模型调用 ${said} 次 · ${tok(mine)}`} prompt={a.system_prompt} open
            earlier={earlier ? a.context ?? 0 : 0} items={items} userLabel="员工" error={a.error} />
          {/* 每次分派是一个独立的上下文：业务 agent 收到的第一条消息就是调度交代的 task，看不到别的 agent */}
          {dels.map(d => (
            <div key={d.id} className={s.pair}>
              <Agent title={`${agentMeta(d.agent).label} · ${d.id}`} userLabel="调度交代"
                hint={`第 ${d.step} 步 · ${d.status} · 模型调用 ${d.steps} 次 · ${tok(sumOf(d.usage ?? []))} · ${fmtMs(d.ms)}`}
                prompt={d.system_prompt} items={d.transcript ?? []} error={d.error} />
              {(d.reviews ?? []).map((r, i) => (
                <Agent key={i} title={`检查 · ${d.id}${(d.reviews ?? []).length > 1 ? ` 第 ${i + 1} 次` : ""}`} userLabel="待检查"
                  hint={`${r.ok ? "通过" : "有问题"} · 模型调用 ${r.steps} 次 · ${tok(sumOf(r.usage))} · ${fmtMs(r.ms)}`}
                  items={r.transcript} />
              ))}
            </div>
          ))}
          <Fold title="每次模型调用" hint={`${usage.length} 次 · 命中 ${num(all.cache_read)}`} open={false}>
            <UsageTable rows={usage} />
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
  const spent = turns.reduce((a, t) => a + (t.a.cost ?? 0), 0);
  const [trace, setTrace] = useState<string | null>(null);
  useEffect(() => {
    if (chat.readonly) return;
    getObs().then(o => setTrace(o.sessions ? o.sessions + encodeURIComponent(chat.id) : null)).catch(() => setTrace(null));
  }, [chat.id, chat.readonly]);
  // 重置之后上下文清空：每轮的"之前几轮"从最近一次重置算起
  const resetAt = chat.messages.map((m, i) => (m.role === "event" ? i : -1)).filter(i => i >= 0);
  const earlierOf = (i: number) => {
    const from = Math.max(-1, ...resetAt.filter(r => r < i));
    return turns.filter(t => t.i > from && t.i < i).length;
  };

  return (
    <Drawer title="完整上下文" sub={[chat.user?.name || chat.user?.email, chat.task_id ?? "全公司"].filter(Boolean).join(" · ")} onClose={onClose}
      aside={<>
        <span>{num(sum("prompt") + sum("output"))} tokens{spent ? ` · $${spent.toFixed(4)}` : ""}</span>
        {trace && <a href={trace} target="_blank" rel="noreferrer">Langfuse<Icon name="external" size={12} /></a>}
      </>}>
      <Stats items={[["对话轮数", turns.length], ["模型调用", usage.length], ["输入 token", num(sum("prompt"))],
        ["缓存命中率", pct(hitRate(usage))]]} />
      <div className={s.session}>
        {!turns.some(t => t.a.system_prompt) && (
          <Fold title="系统提示词" hint={`${num(chat.system_prompt.length)} 字`}>
            <Pre text={chat.system_prompt} max={4000} />
          </Fold>
        )}
        <Fold title="tools" hint={`${chat.tools.length}`}>
          <div className={s.tools}>{chat.tools.map(t => <code key={t}>{t}</code>)}</div>
        </Fold>
      </div>
      {turns.length === 0 && <p className={s.quiet}>—</p>}
      {turns.map((t, n) => <Turn key={t.i} q={t.q} a={t.a} n={n + 1} earlier={earlierOf(t.i)} focused={focus === t.i} />)}
    </Drawer>
  );
}
