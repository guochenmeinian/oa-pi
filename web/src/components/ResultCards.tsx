"use client";

import { useState } from "react";
import type { CardBlock, ResultCard, StreamEvent } from "@/lib/api";
import { DEPT_NAMES } from "@/lib/demo";
import Icon, { type IconName } from "./Icon";
import styles from "./ResultCards.module.css";

/** 工具结果卡片：后端 cards.py 把每个数据工具的返回整理成通用块（stats / bars / table / steps / note），这里只负责画。 */

const ICONS = new Set<string>(["wallet", "chart", "users", "calendar", "file", "inbox", "receipt", "laptop", "key",
  "ticket", "grid", "cart", "user", "award"]);
const STEP_LABEL: Record<string, string> = {
  approved: "已通过", rejected: "已驳回", returned: "已退回", pending: "审批中", waiting: "未开始", skipped: "已跳过",
};
const MAX_VISIBLE = 3;

const tone = (t?: string | null) => (t ? styles[`t_${t}`] || "" : "");

function Stats({ b }: { b: Extract<CardBlock, { kind: "stats" }> }) {
  return (
    <div className={styles.stats}>
      {b.items.map((s, i) => (
        <div key={i} className={`${styles.stat} ${tone(s.tone)}`}>
          <small>{s.label}</small>
          <b>{s.value}</b>
          {s.hint ? <em>{s.hint}</em> : null}
        </div>
      ))}
    </div>
  );
}

function Bars({ b }: { b: Extract<CardBlock, { kind: "bars" }> }) {
  return (
    <div className={styles.bars}>
      {b.items.map((it, i) => {
        const max = it.max || 1;
        return (
          <div key={i} className={styles.barRow}>
            <span className={styles.barLabel}>{it.label}</span>
            <div className={styles.track} style={{ animationDelay: `${i * 60}ms` }}>
              {it.segments.map((s, j) => (
                <span key={j} className={`${styles.seg} ${tone(s.tone)}`} title={`${s.label} ${s.value.toLocaleString()}`}
                  style={{ width: `${Math.max(0, Math.min(100, (s.value / max) * 100))}%` }} />
              ))}
              {it.marker && (
                <span className={styles.marker} style={{ left: `${Math.min(100, (it.marker.value / max) * 100)}%` }}>
                  <i>{it.marker.label}</i>
                </span>
              )}
            </div>
            <span className={`${styles.barValue} ${tone(it.tone)}`}>{it.value}</span>
          </div>
        );
      })}
      {b.legend?.length ? (
        <div className={styles.legend}>
          {b.legend.map((l, i) => <span key={i}><i className={tone(l.tone)} />{l.label}</span>)}
        </div>
      ) : null}
    </div>
  );
}

function Table({ b }: { b: Extract<CardBlock, { kind: "table" }> }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead><tr>{b.columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
        <tbody>
          {b.rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => {
                const t = b.tones?.[i]?.[j];
                const v = typeof c === "string" && DEPT_NAMES[c] ? DEPT_NAMES[c] : c;
                return <td key={j}>{t ? <span className={`${styles.pill} ${tone(t)}`}>{v}</span> : v}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {b.more ? <div className={styles.more}>另有 {b.more} 条</div> : null}
    </div>
  );
}

function Steps({ b }: { b: Extract<CardBlock, { kind: "steps" }> }) {
  return (
    <ol className={styles.steps}>
      {b.items.map((s, i) => (
        <li key={i} className={styles[`s_${s.status}`] || ""}>
          <span className={styles.dot}>
            {s.status === "approved" ? <Icon name="check" size={11} /> : s.status === "rejected" ? <Icon name="x" size={11} />
              : s.status === "returned" ? <Icon name="refresh" size={11} /> : i + 1}
          </span>
          <div>
            <small>{s.label}</small>
            <b>{s.who}</b>
            <em>{STEP_LABEL[s.status] || s.status}</em>
            {s.note ? <q>{s.note}</q> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Block({ b }: { b: CardBlock }) {
  switch (b.kind) {
    case "stats": return <Stats b={b} />;
    case "bars": return <Bars b={b} />;
    case "table": return <Table b={b} />;
    case "steps": return <Steps b={b} />;
    case "note": return b.text ? <p className={`${styles.note} ${tone(b.tone || "quiet")}`}>{b.text}</p> : null;
    default: return null;
  }
}

export function Card({ card, index = 0 }: { card: ResultCard; index?: number }) {
  const icon = (card.icon && ICONS.has(card.icon) ? card.icon : "file") as IconName;
  return (
    <section className={styles.card} style={{ animationDelay: `${index * 70}ms` }} aria-label={card.title}>
      <header className={styles.head}>
        <span className={styles.icon}><Icon name={icon} size={15} /></span>
        <div className={styles.headText}>
          <b>{card.title}</b>
          {card.subtitle ? <small>{DEPT_NAMES[card.subtitle] || card.subtitle}</small> : null}
        </div>
        <code className={styles.tool}>{card.tool}</code>
      </header>
      <div className={styles.body}>
        {card.blocks.map((b, i) => <Block key={i} b={b} />)}
      </div>
    </section>
  );
}

export default function ResultCards({ cards }: { cards: ResultCard[] }) {
  const [all, setAll] = useState(false);
  if (!cards.length) return null;
  const shown = all ? cards : cards.slice(0, MAX_VISIBLE);
  return (
    <div className={styles.wrap}>
      {shown.map((c, i) => <Card key={`${c.tool}-${c.seq ?? i}`} card={c} index={i} />)}
      {cards.length > MAX_VISIBLE && (
        <button className={styles.toggle} onClick={() => setAll(v => !v)}>
          {all ? "收起" : `展开其余 ${cards.length - MAX_VISIBLE} 张`}
        </button>
      )}
    </div>
  );
}

/** 合并 result.cards 与流里 tool_end 携带的 card，按调用序号去重。 */
export function mergeCards(fromResult: ResultCard[] | undefined, events: StreamEvent[] | undefined): ResultCard[] {
  const out = new Map<string, ResultCard>();
  for (const e of events || []) {
    if (e.type === "tool_end" && e.card) out.set(`${e.card.tool}-${e.card.seq ?? e.step}`, e.card);
  }
  for (const c of fromResult || []) out.set(`${c.tool}-${c.seq}`, c);
  return [...out.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}
