"use client";

import { useCallback, useEffect, useState } from "react";
import { usageStats, type TokenTotals, type UsageStats } from "@/lib/api";
import Icon from "../Icon";
import styles from "./UsagePanel.module.css";

/* Token 用量：总量、缓存命中、按来源 / 天 / 工具 / 轮次 / 实验变体拆分，以及每次调用、每个回答、每个会话的平均值。
 * 数据来自 llm_calls（每次模型调用一条，Python 与 pi 两条通道都记）和 run_logs（每个回答一条）。 */

const RANGES = [1, 7, 30];
const n = (v: number) => v.toLocaleString();
const k = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `${(v / 1e3).toFixed(1)}k` : n(Math.round(v)));
const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);

function HitBar({ t }: { t: Pick<TokenTotals, "prompt" | "cache_read"> }) {
  const r = t.prompt ? t.cache_read / t.prompt : 0;
  return <span className={styles.hit}><i style={{ width: `${Math.round(r * 100)}%` }} /></span>;
}

export default function UsagePanel() {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<UsageStats | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    setError("");
    usageStats(days).then(setData).catch(e => setError(e instanceof Error ? e.message : String(e)));
  }, [days]);
  useEffect(() => { load(); }, [load]);

  if (error) return <div className={styles.error}>{error}</div>;
  if (!data) return <div className={styles.loading}><i /><i /><i /></div>;
  const t = data.totals, a = data.averages;
  const maxDay = Math.max(1, ...data.by_day.map(d => d.prompt + d.output));
  const saved = t.cost_without_cache - t.cost;

  return (
    <div className={styles.wrap}>
      <div className={styles.toolbar}>
        <div className={styles.seg}>
          {RANGES.map(r => (
            <button key={r} className={r === days ? styles.segOn : ""} onClick={() => setDays(r)}>
              {r === 1 ? "今天" : `近 ${r} 天`}
            </button>
          ))}
        </div>
        <button className={styles.refresh} onClick={load}><Icon name="refresh" size={14} />刷新</button>
      </div>

      <section className={styles.kpis}>
        <div><small>总 token</small><b>{k(t.prompt + t.output)}</b><em>输入 {k(t.prompt)} · 输出 {k(t.output)}</em></div>
        <div><small>缓存命中率</small><b>{pct(t.hit_rate)}</b><em>命中 {k(t.cache_read)} / 输入 {k(t.prompt)}</em></div>
        <div><small>模型调用</small><b>{n(t.calls)}</b><em>{n(t.answers)} 个回答 · {n(t.sessions)} 个会话</em></div>
        {data.pricing.priced_models ? (
          <div><small>估算费用</small><b>{data.pricing.currency}{t.cost.toFixed(4)}</b>
            <em>缓存省下 {data.pricing.currency}{saved.toFixed(4)}（{t.cost_without_cache ? pct(saved / t.cost_without_cache) : "—"}）
              {data.pricing.unpriced_tokens ? ` · ${k(data.pricing.unpriced_tokens)} token 未计价` : ""}</em></div>
        ) : (
          <div><small>未命中缓存的输入</small><b>{k(t.uncached)}</b><em>按实际计费的输入；配置 MODEL_PRICES 后显示费用</em></div>
        )}
      </section>

      <section className={styles.card}>
        <header><b>平均值</b><small>每次模型调用 / 每个回答 / 每个会话 / 每次工具返回</small></header>
        <div className={styles.avgs}>
          <div><small>每次模型调用</small><b>{k(a.per_call.prompt)}</b><em>输入 · 输出 {k(a.per_call.output)}</em></div>
          <div><small>每个回答</small><b>{k(a.per_answer.prompt)}</b>
            <em>{a.per_answer.calls} 次调用 · {a.per_answer.tool_calls} 次工具 · {a.per_answer.latency_s} s</em></div>
          <div><small>每个会话</small><b>{k(a.per_session.prompt)}</b><em>{a.per_session.answers} 个回答</em></div>
          <div><small>每次工具返回</small><b>{k(a.per_tool_result)}</b><em>按字符估算的 token</em></div>
        </div>
        <p className={styles.note}>
          单个回答输入 token：P50 {k(data.percentiles.answer_prompt_p50)} · P90 {k(data.percentiles.answer_prompt_p90)}；
          耗时 P50 {data.percentiles.answer_latency_p50} s · P90 {data.percentiles.answer_latency_p90} s
        </p>
      </section>

      <section className={styles.card}>
        <header><b>每天</b><small>深色 = 未命中缓存的输入，浅色 = 命中缓存，灰 = 输出</small></header>
        {data.by_day.length === 0 ? <p className={styles.empty}>这段时间没有模型调用。</p> : (
          <div className={styles.days}>
            {data.by_day.map(d => (
              <div key={d.day} className={styles.day} title={`${d.day} 输入 ${n(d.prompt)}，命中 ${n(d.cache_read)}，输出 ${n(d.output)}`}>
                <div className={styles.stack} style={{ height: `${((d.prompt + d.output) / maxDay) * 100}%` }}>
                  <i className={styles.sOut} style={{ flex: d.output }} />
                  <i className={styles.sHit} style={{ flex: d.cache_read }} />
                  <i className={styles.sMiss} style={{ flex: d.uncached }} />
                </div>
                <small>{d.day.slice(5)}</small>
                <em>{pct(d.hit_rate)}</em>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className={styles.card}>
        <header><b>按模型</b><small>输入框右下角切换的模型；费用按各自单价</small></header>
        <table className={styles.table}>
          <thead><tr><th>模型</th><th>调用</th><th>回答</th><th>输入</th><th>命中率</th><th>输出</th><th>每个回答</th><th>耗时</th><th>费用</th></tr></thead>
          <tbody>
            {data.by_model.map(m => (
              <tr key={m.model}>
                <td><code className={styles.toolName}>{m.label}</code>{m.vendor && <code>{m.vendor}</code>}</td>
                <td>{n(m.calls)}</td><td>{n(m.answers)}</td><td>{k(m.prompt)}</td>
                <td><HitBar t={m} />{pct(m.hit_rate)}</td><td>{k(m.output)}</td>
                <td>{m.per_answer_prompt != null ? k(m.per_answer_prompt) : "—"}</td>
                <td>{m.latency_s != null ? `${m.latency_s} s` : "—"}</td>
                <td>{m.cost != null ? `${data.pricing.currency}${m.cost.toFixed(4)}` : "未配单价"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className={styles.grid2}>
        <section className={styles.card}>
          <header><b>按来源</b><small>每次模型调用属于哪个环节</small></header>
          <table className={styles.table}>
            <thead><tr><th>来源</th><th>调用</th><th>输入</th><th>命中率</th><th>输出</th></tr></thead>
            <tbody>
              {data.by_source.map(s => (
                <tr key={s.source}>
                  <td>{s.label}<code>{s.source}</code></td><td>{n(s.calls)}</td><td>{k(s.prompt)}</td>
                  <td><HitBar t={s} />{pct(s.hit_rate)}</td><td>{k(s.output)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className={styles.card}>
          <header><b>按轮次</b><small>一个回答里第 N 次模型调用（作答 / 重写）</small></header>
          <table className={styles.table}>
            <thead><tr><th>轮次</th><th>调用</th><th>平均输入</th><th>命中率</th></tr></thead>
            <tbody>
              {data.by_round.map(r => (
                <tr key={r.round}>
                  <td>第 {r.round} 轮</td><td>{n(r.calls)}</td><td>{k(r.prompt / (r.calls || 1))}</td>
                  <td><HitBar t={{ prompt: 1, cache_read: r.hit_rate ?? 0 }} />{pct(r.hit_rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      <div className={styles.grid2}>
        <section className={styles.card}>
          <header><b>按工具</b><small>工具返回进入上下文的大小（按字符估算 token）</small></header>
          <table className={styles.table}>
            <thead><tr><th>工具</th><th>调用</th><th>出错</th><th>平均返回</th><th>合计</th></tr></thead>
            <tbody>
              {data.by_tool.map(x => (
                <tr key={x.tool}>
                  <td><code className={styles.toolName}>{x.tool}</code></td><td>{n(x.calls)}</td>
                  <td className={x.errors ? styles.bad : ""}>{x.errors}</td><td>{k(x.avg_result_tokens)}</td><td>{k(x.total_result_tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className={styles.card}>
          <header><b>按实验变体</b><small>工具列表方式 · 系统提示排序</small></header>
          {data.by_variant.length === 0 ? <p className={styles.empty}>还没有带变体标记的回答。</p> : (
            <table className={styles.table}>
              <thead><tr><th>变体</th><th>回答</th><th>平均输入</th><th>命中率</th></tr></thead>
              <tbody>
                {data.by_variant.map(v => (
                  <tr key={v.variant}>
                    <td><code className={styles.toolName}>{v.variant}</code></td><td>{n(v.answers)}</td>
                    <td>{k(v.prompt / (v.answers || 1))}</td><td><HitBar t={v} />{pct(v.hit_rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <p className={styles.note}>
        费用 = 未命中输入 × 单价 + 命中缓存的输入 × 缓存单价 + 输出 × 单价，单价在 MODEL_PRICES 里按模型配置（每百万 token），
        没配的模型只统计 token。统计起点 {data.since.slice(0, 10)}；只包含开始记录之后的调用。
      </p>
    </div>
  );
}
