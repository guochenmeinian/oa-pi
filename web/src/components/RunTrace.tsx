"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentToolCall, StreamEvent } from "@/lib/api";
import { DEPT_NAMES } from "@/lib/demo";
import { typeMeta } from "@/lib/requests";
import Icon, { type IconName } from "./Icon";
import styles from "./RunTrace.module.css";

/* Agent 执行过程。无论哪种运行时都整理成同样的阶段（重写时在末尾追加"按意见重写 / 再次核对"）：
 *   1 理解问题  组装上下文（画像、规则、技能目录、日历、记忆）
 *   2 调用工具  按轮次列出模型发出的请求：tool + 参数，返回状态和耗时
 *   3 生成回答  模型根据工具结果写答案
 *   4 核对事实  校验器对照证据；不通过时按意见重写再核对
 * 进行中时严格自上而下逐条出现：上一步完成后间隔 REVEAL_MS 才出下一步；等待事件时只在最底部显示"正在…"。
 * 完成后收起为一行摘要，放在答案上方。 */

const REVEAL_MS = 380;

const LABELS: Record<string, string> = {
  search_policies: "检索员工手册", find_employee: "查通讯录", load_skill: "加载技能",
  get_time_off: "查询假期", get_compensation: "查询薪酬", get_team: "查询团队", get_requests: "查询申请",
  get_policy_limits: "查询费用标准", get_expenses: "查询报销", get_budget: "查询部门预算",
  search_vendors: "查询供应商", get_it_info: "查询 IT 信息", prepare_request: "起草申请", decide_request: "起草决定",
};
const ICONS: Record<string, IconName> = {
  search_policies: "search", find_employee: "user", load_skill: "bolt", get_time_off: "calendar",
  get_compensation: "wallet", get_team: "users", get_requests: "inbox", get_policy_limits: "shield",
  get_expenses: "receipt", get_budget: "chart", search_vendors: "cart", get_it_info: "laptop",
  prepare_request: "pen", decide_request: "check",
};
const FAIL: Record<string, string> = {
  permission_denied: "无权限", not_found: "未找到", not_allowed: "不可用", tool_error: "出错", bad_arguments: "参数有误",
};
const DECISIONS: Record<string, string> = { cancel: "撤回", approve: "通过", reject: "驳回", return: "退回修改" };

type Status = "wait" | "active" | "done" | "bad";

export interface Call {
  step: number; tool: string; label: string; icon: IconName; params: [string, string][];
  status?: string; ms?: number; preview?: string; args: Record<string, unknown>;
  hits?: { title: string; dept: string; source_id?: string }[]; note?: string;
  unlock?: { tools: string[]; types: string[] };
}
interface Check { passed?: boolean; score?: number | null; issues: string[]; skipped?: boolean; evidence?: number; ms?: number }

/* 事件按到达顺序整理成"步骤"，只追加、不回插。每一步有 complete：
 * 上一步没完成，下一步不出现，所以界面上永远是自上而下、一步接一步。 */
type Step =
  | { k: "ctx"; key: string; chips: string[]; runtime?: string; ms?: number }
  | { k: "round"; key: string; turn: number; thinkMs?: number }
  | { k: "call"; key: string; call: Call }
  | { k: "rewrite"; key: string; issues: string[] }
  | { k: "answer"; key: string; ms?: number }
  | { k: "check"; key: string; check: Check };

const complete = (st: Step) => st.k === "call" ? !!st.call.status
  : st.k === "check" ? st.check.passed !== undefined || !!st.check.skipped : true;

function fmtMs(ms?: number) { return ms == null ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`; }

function val(v: unknown): string {
  if (Array.isArray(v)) return v.map(val).join(", ");
  if (v && typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** 工具调用 → 一行请求：可读的标题 + 参数（key=value），不展示空参数。 */
export function describeCall(tool: string, args: Record<string, unknown> = {}): Pick<Call, "label" | "icon" | "params"> {
  const icon = ICONS[tool] || "activity";
  if (tool === "search_policies") {
    const qs = Array.isArray(args.queries) ? (args.queries as string[]) : [];
    return { label: LABELS[tool], icon, params: qs.map(q => ["q", q] as [string, string]) };
  }
  if (tool === "find_employee" && args.relation) {
    const rel: Record<string, string> = { peers: "同组同事", my_department: "本部门成员", my_reports: "我的下属", my_manager: "我的经理" };
    const rest = Object.entries(args).filter(([k, v]) => k !== "relation" && v !== "" && v != null).map(([k, v]) => [k, val(v)] as [string, string]);
    return { label: `查通讯录 · ${rel[val(args.relation)] || val(args.relation)}`, icon: "users", params: [["relation", val(args.relation)], ...rest] };
  }
  if (tool === "load_skill") {
    return args.reference
      ? { label: "查看技能参考", icon: "book", params: [["skill", val(args.name)], ["file", val(args.reference)]] }
      : { label: "加载技能", icon, params: [["name", val(args.name)]] };
  }
  if (tool === "prepare_request") {
    const fields = (args.fields && typeof args.fields === "object" ? args.fields : {}) as Record<string, unknown>;
    const head: [string, string][] = args.request_id ? [["修改", val(args.request_id)]] : [["type", typeMeta(val(args.type)).label]];
    return { label: args.request_id ? "起草修改" : `起草${typeMeta(val(args.type)).label}申请`, icon,
      params: [...head, ...Object.entries(fields).filter(([, v]) => v !== "" && v != null).map(([k, v]) => [k, val(v)] as [string, string])] };
  }
  if (tool === "decide_request") {
    return { label: `起草决定 · ${DECISIONS[val(args.decision)] || val(args.decision)}`, icon,
      params: [["id", val(args.request_id)], ...(args.comment ? [["意见", val(args.comment)] as [string, string]] : [])] };
  }
  const params = Object.entries(args).filter(([, v]) => v !== "" && v != null && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => [k, val(v)] as [string, string]);
  return { label: LABELS[tool] || tool, icon, params };
}

function buildSteps(events: StreamEvent[]): Step[] {
  const steps: Step[] = [];
  const calls = new Map<number, Call>();
  let ctx: Extract<Step, { k: "ctx" }> | null = null;
  let pendingTurn: number | null = null, roundOpen = false;
  let thinkFrom = 0, lastT = 0, lastToolEnd = 0, answerFrom = 0, check: Check | null = null, n = 0;
  for (const e of events) {
    const t = e.t ?? lastT;
    if (e.type === "stage" && e.stage === "plan") {
      ctx = { k: "ctx", key: "ctx", ms: t, chips: [
        "用户画像",
        e.org ? "组织关系" : null,
        e.rules ? `规则 ${e.rules} 条` : null,
        e.catalog?.length ? `技能目录 ${e.catalog.length} 个` : null,
        e.calendar ? "日期与财年日历" : null,
        e.memory_chars ? `会话记忆 ${e.memory_chars} 字` : null,
        ...(e.suggested_depts || []).map(d => `可能相关：${DEPT_NAMES[d] || d.replace("dept_", "")}`),
      ].filter(Boolean) as string[] };
      steps.push(ctx);
      thinkFrom = answerFrom = t;
    } else if (e.type === "stage" && e.stage === "agent") {
      if (ctx) ctx.runtime = e.runtime === "pi" ? "pi-agent" : "Python";
    } else if (e.type === "turn") {
      pendingTurn = e.turn; roundOpen = false;
    } else if (e.type === "tool_start") {
      if (!roundOpen) {
        steps.push({ k: "round", key: `r${n++}`, turn: pendingTurn ?? 1, thinkMs: Math.max(0, t - thinkFrom) });
        roundOpen = true;
      }
      const c: Call = { step: e.step, tool: e.tool, args: e.args, ...describeCall(e.tool, e.args) };
      calls.set(e.step, c);
      steps.push({ k: "call", key: `c${e.step}`, call: c });
    } else if (e.type === "tool_end") {
      const c = calls.get(e.step);
      if (c) {
        c.status = e.status; c.ms = e.ms; c.preview = e.preview; c.hits = e.hits;
        if (e.skill) {
          c.label = `加载技能 · ${e.skill.title}`;
          c.unlock = { tools: e.skill.unlocked_tools || [], types: (e.skill.request_types || []).map(x => typeMeta(x).label) };
        }
        if (e.expanded?.length) c.note = `同义词补全：${e.expanded.map(x => `${x.term} → ${x.canonical}`).join("，")}`;
        if (e.widened_from?.length) c.note = `${e.widened_from.map(d => DEPT_NAMES[d] || d).join("、")} 内无结果，已扩大到全部门`;
        if (e.error && e.status !== "ok") c.note = e.error;
      }
      lastToolEnd = thinkFrom = answerFrom = t;
    } else if (e.type === "stage" && e.stage === "verify") {
      steps.push({ k: "answer", key: `a${n++}`, ms: Math.max(0, t - (lastToolEnd > answerFrom ? lastToolEnd : answerFrom)) });
      check = { issues: [], evidence: e.evidence };
      steps.push({ k: "check", key: `k${n++}`, check });
      roundOpen = false;
    } else if (e.type === "verdict") {
      if (check) Object.assign(check, { passed: e.passed, score: e.score, issues: e.issues || [], skipped: e.skipped, ms: t - lastT });
    } else if (e.type === "stage" && e.stage === "rewrite") {
      steps.push({ k: "rewrite", key: `w${n++}`, issues: e.issues || [] });
      thinkFrom = answerFrom = t; roundOpen = false;
    }
    lastT = t;
  }
  return steps;
}

/** 历史会话没有事件流：用 route.tools（带轮次）还原同样的结构。 */
export function eventsFromTools(tools: AgentToolCall[]): StreamEvent[] {
  const evs: StreamEvent[] = [];
  let turn = 0;
  tools.forEach((c, i) => {
    if ((c.turn || 1) !== turn) { turn = c.turn || 1; evs.push({ type: "turn", turn }); }
    evs.push({ type: "tool_start", tool: c.tool, args: c.args, step: i + 1 });
    evs.push({ type: "tool_end", tool: c.tool, args: c.args, step: i + 1, status: c.status, ms: c.ms });
  });
  return evs;
}

/* ---------------------------------------------------------------- 渲染 */

function CallRow({ c, active }: { c: Call; active: boolean }) {
  const [open, setOpen] = useState(false);
  const failed = c.status && c.status !== "ok";
  return (
    <li className={`${styles.call} ${failed ? styles.callBad : ""}`}>
      <button className={styles.callHead} onClick={() => setOpen(v => !v)} aria-expanded={open}>
        <span className={styles.callIcon}>{active && !c.status ? <i className={styles.ring} /> : <Icon name={c.icon} size={12} />}</span>
        <b>{c.label}</b>
        {failed ? <em className={styles.fail}>{FAIL[c.status!] || c.status}</em> : c.status ? <i className={styles.okDot} /> : null}
        <small>{fmtMs(c.ms)}</small>
      </button>
      <div className={styles.request}>
        <code>{c.tool}</code>
        {c.params.length ? c.params.map(([k, v], i) => (
          <span key={i} className={styles.param}>{k !== "q" && <i>{k}</i>}{v}</span>
        )) : <span className={styles.paramQuiet}>当前用户</span>}
      </div>
      {c.unlock && (c.unlock.tools.length > 0 || c.unlock.types.length > 0) && (
        <div className={styles.unlock}>
          {c.unlock.tools.length > 0 && <span><label>开放工具</label>{c.unlock.tools.join(" · ")}</span>}
          {c.unlock.types.length > 0 && <span><label>可办理</label>{c.unlock.types.map(t => `${t}申请`).join(" · ")}</span>}
        </div>
      )}
      {c.hits?.length ? (
        <ul className={styles.hits}>
          {c.hits.map((h, j) => <li key={j}><span>{h.source_id ? `S${j + 1}` : j + 1}</span>{h.title}<em>{DEPT_NAMES[h.dept] || h.dept}</em></li>)}
        </ul>
      ) : null}
      {c.note && <div className={failed ? styles.noteBad : styles.note}>{c.note}</div>}
      {open && (
        <div className={styles.detail}>
          <label>请求参数</label><pre>{JSON.stringify(c.args, null, 1)}</pre>
          {c.preview ? <><label>返回</label><pre>{c.preview}</pre></> : null}
        </div>
      )}
    </li>
  );
}

function Phase({ n, title, status, ms, children, summary }: {
  n: number; title: string; status: Status; ms?: number; summary?: string; children?: React.ReactNode;
}) {
  return (
    <li className={`${styles.phase} ${styles[`p_${status}`]}`}>
      <span className={styles.phaseDot}>
        {status === "active" ? <i className={styles.ring} /> : status === "done" ? <Icon name="check" size={11} />
          : status === "bad" ? <Icon name="x" size={11} /> : n}
      </span>
      <div className={styles.phaseBody}>
        <div className={styles.phaseHead}>
          <b>{title}</b>
          {summary && <span>{summary}</span>}
          <small>{fmtMs(ms)}</small>
        </div>
        {children}
      </div>
    </li>
  );
}

/* 可见步骤 → 阶段块（顺序生成）：理解问题 → 调用工具 → 生成回答 → 核对事实 →（按意见重写 → 再次核对）。 */
type Block =
  | { k: "ctx"; s: Extract<Step, { k: "ctx" }> }
  | { k: "tools"; rounds: { r: Extract<Step, { k: "round" }>; calls: Call[] }[]; rewrite?: string[]; answerMs?: number; answered: boolean }
  | { k: "answer"; ms?: number }
  | { k: "check"; c: Check; attempt: number };

function toBlocks(steps: Step[]): Block[] {
  const out: Block[] = [];
  let attempt = 0;
  const tools = () => {
    const last = out[out.length - 1];
    if (last?.k === "tools" && !last.answered) return last;
    const b: Block = { k: "tools", rounds: [], answered: false };
    out.push(b);
    return b;
  };
  for (const st of steps) {
    if (st.k === "ctx") out.push({ k: "ctx", s: st });
    else if (st.k === "round") tools().rounds.push({ r: st, calls: [] });
    else if (st.k === "call") { const b = tools(); if (!b.rounds.length) b.rounds.push({ r: { k: "round", key: "r", turn: 1 }, calls: [] }); b.rounds[b.rounds.length - 1].calls.push(st.call); }
    else if (st.k === "rewrite") out.push({ k: "tools", rounds: [], rewrite: st.issues, answered: false });
    else if (st.k === "answer") {
      const last = out[out.length - 1];
      if (last?.k === "tools" && last.rewrite && !last.answered) { last.answered = true; last.answerMs = st.ms; }
      else {
        if (!(last?.k === "tools" && !last.answered)) out.push({ k: "tools", rounds: [], answered: false });
        (out[out.length - 1] as Extract<Block, { k: "tools" }>).answered = true;
        out.push({ k: "answer", ms: st.ms });
      }
    } else if (st.k === "check") out.push({ k: "check", c: st.check, attempt: ++attempt });
  }
  return out;
}

export default function RunTrace({ events, done, animate, elapsed, cacheRate, model, onReady, onGrow }: {
  events: StreamEvent[];
  done: boolean;
  animate: boolean;          // 本次会话里实时产生的回答才逐条出现；历史记录直接完整展示
  elapsed?: number;
  cacheRate?: number | null; // 本次回答的缓存命中率
  model?: string;            // 本次回答用的模型
  onReady?: () => void;      // 过程全部展示完：可以展示答案了
  onGrow?: () => void;       // 新的一条出现：滚动到底部
}) {
  const steps = useMemo(() => buildSteps(events), [events]);

  // 逐步展示：上一步完成后，间隔 REVEAL_MS 再出下一步；历史记录一次全部展示
  const [shown, setShown] = useState(animate ? 0 : Number.MAX_SAFE_INTEGER);
  const isComplete = useCallback((st: Step) => done || complete(st), [done]);  // 运行已结束：缺结束事件的步骤也不再等
  const prevDone = shown === 0 || (shown <= steps.length && isComplete(steps[shown - 1]));
  useEffect(() => {
    if (shown >= steps.length || !prevDone) return;
    const id = setTimeout(() => setShown(s => s + 1), shown === 0 ? 150 : REVEAL_MS);
    return () => clearTimeout(id);
  }, [shown, steps.length, prevDone]);
  const visible = useMemo(() => steps.slice(0, shown), [steps, shown]);
  const allShown = shown >= steps.length;
  const ready = done && allShown;

  const readyRef = useRef(false);
  useEffect(() => { if (ready && !readyRef.current) { readyRef.current = true; onReady?.(); } }, [ready, onReady]);
  useEffect(() => { onGrow?.(); }, [visible.length, onGrow]);

  // 完成后收起为一行摘要（可展开）；进行中始终展开
  const [open, setOpen] = useState(!done);
  const wasDone = useRef(done);
  useEffect(() => {
    if (ready && !wasDone.current) { const id = setTimeout(() => setOpen(false), 800); wasDone.current = true; return () => clearTimeout(id); }
  }, [ready]);

  const blocks = toBlocks(visible);
  const lastStep = visible[visible.length - 1];
  // 等待下一个事件时，在最底部显示一行"正在…"（永远在最下面，不会出现在已展示内容的上方）
  const waiting = !ready && (!lastStep || (complete(lastStep) && allShown && !done));
  const lastBlock = blocks[blocks.length - 1];
  const ghost = !lastStep ? "正在理解问题"
    : lastStep.k === "ctx" ? "模型正在决定调用哪些工具"
    : lastStep.k === "call" ? "模型正在阅读结果，决定下一步"
    : lastStep.k === "rewrite" ? "模型正在按意见重写"
    : lastStep.k === "check" && lastStep.check.passed === false ? "准备重写" : "处理中";

  const calls = steps.flatMap(st => st.k === "call" ? [st.call] : []);
  const checks = steps.flatMap(st => st.k === "check" ? [st.check] : []);
  const lastCheck = checks[checks.length - 1];
  const rounds = steps.filter(st => st.k === "round").length;
  const summary = [
    model ? model.split("/").pop() : null,
    calls.length ? `${calls.length} 次工具调用` : "未调用工具",
    rounds > 1 ? `${rounds} 轮` : null,
    lastCheck ? (lastCheck.skipped ? "无需核对" : lastCheck.passed ? "核对通过" : "核对未通过") : null,
    steps.some(st => st.k === "rewrite") ? "重写 1 次" : null,
    cacheRate != null ? `缓存命中 ${Math.round(cacheRate * 100)}%` : null,
  ].filter(Boolean).join(" · ");

  if (!events.length && done) return null;

  return (
    <section className={`${styles.trace} ${open ? styles.open : ""}`}>
      <button className={styles.bar} onClick={() => setOpen(v => !v)} aria-expanded={open}>
        <Icon name="activity" size={13} />
        <span>{ready ? `执行过程 · ${summary}` : "正在处理"}</span>
        {elapsed != null && <small>{fmtMs(elapsed)}</small>}
        <Icon name="arrow" size={12} className={styles.chev} />
      </button>
      <div className={styles.collapse}>
        <div>
          <ol className={styles.phases}>
            {blocks.map((b, i) => {
              const isLast = i === blocks.length - 1;
              const n = i + 1;
              if (b.k === "ctx") {
                return (
                  <Phase key={i} n={n} title="理解问题" status="done" ms={b.s.ms}
                    summary={b.s.runtime ? `交给 ${b.s.runtime} 执行` : undefined}>
                    <div className={styles.chips}>{b.s.chips.map(c => <span key={c}>{c}</span>)}</div>
                  </Phase>
                );
              }
              if (b.k === "tools") {
                const cs = b.rounds.flatMap(r => r.calls);
                const active = isLast && !ready && (!b.answered);
                return (
                  <Phase key={i} n={n} title={b.rewrite ? "按意见重写" : "调用工具"} status={active ? "active" : "done"}
                    ms={b.answerMs}
                    summary={b.rewrite ? (cs.length ? `补充 ${cs.length} 次调用` : "根据已有结果改写")
                      : cs.length ? `${cs.length} 次` : b.answered ? "未调用，直接作答" : undefined}>
                    {b.rewrite && b.rewrite.length > 0 && <div className={styles.note}>{b.rewrite.join("；")}</div>}
                    {b.rounds.map((r, j) => (
                      <div key={j} className={styles.round}>
                        <div className={styles.roundHead}>
                          <span>第 {r.r.turn} 轮</span>
                          <small>{r.r.thinkMs != null ? `思考 ${fmtMs(r.r.thinkMs)}` : ""}</small>
                        </div>
                        <ol className={styles.calls}>
                          {r.calls.map(c => <CallRow key={c.step} c={c} active={!c.status} />)}
                        </ol>
                      </div>
                    ))}
                  </Phase>
                );
              }
              if (b.k === "answer") {
                return <Phase key={i} n={n} title="生成回答" status="done" ms={b.ms} summary="按工具结果和手册原文作答" />;
              }
              const c = b.c;
              const status: Status = c.passed === undefined && !c.skipped ? "active" : c.passed === false ? "bad" : "done";
              return (
                <Phase key={i} n={n} title={b.attempt > 1 ? "再次核对" : "核对事实"} status={status} ms={c.ms}
                  summary={c.skipped ? "没有可对照的证据，跳过" : c.passed === undefined ? `对照 ${c.evidence ?? 0} 条证据`
                    : c.passed ? `通过 · 一致性 ${Math.round(Number(c.score ?? 0) * 100)}%` : "未通过"}>
                  {c.issues.length > 0 && <div className={c.passed ? styles.note : styles.noteBad}>{c.issues.join("；")}</div>}
                </Phase>
              );
            })}
            {waiting && (
              <li className={styles.ghost} key={`ghost-${visible.length}`}>
                <span className={styles.ghostDot}><i className={styles.ring} /></span>
                <span>{ghost}</span>
                {lastBlock === undefined && <div className={styles.shimmer}><i /><i /></div>}
              </li>
            )}
          </ol>
        </div>
      </div>
    </section>
  );
}
