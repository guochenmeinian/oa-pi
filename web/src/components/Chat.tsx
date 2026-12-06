"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  askQuestionStream, checkHealth, clearToken, deleteSession, forgetMemory, listSessions, login, myMemories, myProfile,
  rememberForMe, sessionHistory, setToken, submitFeedback, submitImplicitFeedback,
  type AgentRoute, type ChatResult, type Citation, type DeptRoute, type EmployeeProfile, type MetaRoute,
  type SessionSummary, type StreamEvent, type ToolRoute, type User, type UserMemoryItem,
} from "@/lib/api";
import { DEPT_NAMES, PERSONAS } from "@/lib/demo";
import Icon, { type IconName } from "./Icon";
import MyHR from "./MyHR";
import styles from "./Chat.module.css";

interface Message {
  role: "user" | "assistant";
  content: string;
  citations?: ChatResult["citations"];
  error?: boolean;
  query?: string;
  rated?: "up" | "down";
  route?: DeptRoute | ToolRoute | MetaRoute | AgentRoute | null;
  meta?: Pick<ChatResult, "confidence" | "intent_type" | "verification" | "retrieved_count">;
  events?: StreamEvent[];
  elapsed?: number;
}

const TOOL_LABELS: Record<string, string> = {
  search_policies: "检索员工手册", get_payslip: "查询工资条", list_time_off: "查询休假记录",
  list_direct_reports: "查询直属下属", find_employee: "查找同事", get_fiscal_calendar: "查询财年日历",
  lookup_glossary: "查询术语",
};
const TOOL_ICONS: Record<string, IconName> = {
  search_policies: "search", get_payslip: "file", list_time_off: "clock", list_direct_reports: "agent",
  find_employee: "agent", get_fiscal_calendar: "clock", lookup_glossary: "layers",
};
const STATUS_LABELS: Record<string, string> = {
  ok: "成功", permission_denied: "无权限", not_found: "未找到", not_allowed: "不可用", tool_error: "出错",
  bad_arguments: "参数错误",
};
const REFUSAL_LABELS: Record<string, string> = {
  permission_denied: "无权限", not_in_whitelist: "无权限", no_evidence: "手册未覆盖", not_found: "未找到",
  agent_error: "出错", verify_failed: "未通过校验",
};

type Suggestion = { icon: IconName; title: string };
function suggestionGroups(p: EmployeeProfile | null): { key: string; label: string; items: Suggestion[] }[] {
  const manager = !!p?.direct_reports?.length;
  return [
    { key: "data", label: "我的数据", items: [
      { icon: "file", title: "上个月工资到手多少？扣了哪些项？" },
      { icon: "clock", title: "我今年休了几天假？还剩几天年假？" },
      manager ? { icon: "agent", title: "我的团队有谁？今年各休了几天假？" } : { icon: "agent", title: "我的经理是谁？" },
    ] },
    { key: "policy", label: "公司制度", items: [
      { icon: "search", title: "出差酒店每晚上限是多少？" },
      { icon: "shield", title: "我所在国家的陪产假怎么规定？" },
      { icon: "layers", title: "笔记本电脑丢了应该怎么处理？" },
    ] },
    { key: "acl", label: "权限边界", items: [
      { icon: "shield", title: "帮我查一下我经理的工资条" },
      manager ? { icon: "file", title: "看看我下属上个月的工资条" } : { icon: "agent", title: "列出我的直属下属" },
      { icon: "clock", title: "Zara Singh 今年休了几天假？" },
    ] },
  ];
}

function argText(args: Record<string, unknown> = {}) {
  if (Array.isArray(args.queries)) return (args.queries as string[]).join("  ·  ");
  const parts = Object.entries(args).filter(([, v]) => v !== "" && v != null && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`);
  return parts.join("   ") || "当前用户";
}

function makeSessionId() {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString();
}

function fmtMs(ms: number) { return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`; }

/* ---------- 执行过程：由流式事件拼成时间线（进行中和完成后共用） ---------- */
interface Row { key: string; icon: IconName; title: string; mono?: boolean; detail?: string; status?: string; ms?: number;
  hits?: { title: string; dept: string }[]; note?: string; chips?: string[] }

function buildRows(events: StreamEvent[]): Row[] {
  const rows: Row[] = [];
  const toolRow = new Map<number, Row>();
  for (const e of events) {
    if (e.type === "stage" && e.stage === "plan") {
      const chips = (e.suggested_depts || []).map(d => DEPT_NAMES[d] || d.replace("dept_", ""));
      rows.push({ key: `plan${rows.length}`, icon: "layers", title: "组装上下文", detail: e.skills?.length ? `命中经验：${e.skills.join("、")}` : "用户画像 + 规则 + 会话记忆",
        chips: chips.length ? chips.map(c => `可能相关 · ${c}`) : undefined });
    } else if (e.type === "stage" && e.stage === "agent") {
      rows.push({ key: `agent${rows.length}`, icon: "agent", title: "模型规划调用", detail: e.runtime === "pi" ? "pi-agent runtime" : "python runtime" });
    } else if (e.type === "tool_start") {
      const r: Row = { key: `t${e.step}`, icon: TOOL_ICONS[e.tool] || "activity", title: TOOL_LABELS[e.tool] || e.tool, mono: false,
        detail: argText(e.args) };
      toolRow.set(e.step, r); rows.push(r);
    } else if (e.type === "tool_end") {
      const r = toolRow.get(e.step);
      if (r) {
        r.status = e.status; r.ms = e.ms; r.hits = e.hits;
        if (e.widened_from?.length) r.note = `${e.widened_from.map(d => DEPT_NAMES[d] || d).join("、")} 内无结果，已扩大到全部门`;
      }
    } else if (e.type === "stage" && e.stage === "verify") {
      rows.push({ key: `verify${rows.length}`, icon: "check", title: "校验答案", detail: e.evidence ? `对照 ${e.evidence} 条证据` : "无可对照证据" });
    } else if (e.type === "stage" && e.stage === "rewrite") {
      rows.push({ key: `rewrite${rows.length}`, icon: "refresh", title: "按审查意见重写", detail: (e.issues || []).join("；") });
    }
  }
  return rows;
}

function Timeline({ rows, live }: { rows: Row[]; live?: boolean }) {
  return (
    <ol className={styles.timeline}>
      {rows.map((r, i) => {
        const active = live && i === rows.length - 1;
        const bad = r.status && r.status !== "ok";
        return (
          <li key={r.key} className={`${styles.tlRow} ${active ? styles.tlActive : ""}`}>
            <span className={`${styles.tlIcon} ${bad ? styles.tlBad : ""}`}>{active ? <span className={styles.ring} /> : <Icon name={r.icon} size={13} />}</span>
            <div className={styles.tlBody}>
              <div className={styles.tlHead}>
                <b>{r.title}</b>
                {r.status && <span className={bad ? styles.tagBad : styles.tagOk}>{STATUS_LABELS[r.status] || r.status}</span>}
                {r.ms != null && <small>{fmtMs(r.ms)}</small>}
              </div>
              {r.detail && <p>{r.detail}</p>}
              {r.chips && <div className={styles.tlChips}>{r.chips.map(c => <span key={c}>{c}</span>)}</div>}
              {r.note && <div className={styles.tlNote}><Icon name="arrow" size={11} />{r.note}</div>}
              {r.hits?.length ? (
                <ul className={styles.hits}>
                  {r.hits.map((h, j) => <li key={j}><span>S{j + 1}</span>{h.title}<em>{DEPT_NAMES[h.dept] || h.dept}</em></li>)}
                </ul>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function LiveRun({ events, startedAt }: { events: StreamEvent[]; startedAt: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 100); return () => clearInterval(t); }, []);
  const rows = buildRows(events);
  const last = rows[rows.length - 1];
  if (last?.status) rows.push({ key: "think", icon: "agent", title: "模型整理结果", detail: "根据工具返回决定下一步" });
  return (
    <div className={styles.live}>
      <div className={styles.liveHead}>
        <span className={styles.answerMark}>OA</span>
        <b>{rows.length ? "正在处理" : "正在理解问题"}</b>
        <small>{((now - startedAt) / 1000).toFixed(1)} s</small>
      </div>
      {rows.length ? <Timeline rows={rows} live /> : <div className={styles.shimmer}><i /><i /><i /></div>}
    </div>
  );
}

/* ---------- 答案正文：**加粗** + 可悬停的引用标记 ---------- */
function AnswerText({ text, citations, onCite }: { text: string; citations?: Citation[]; onCite: (n: number) => void }) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|\[\d+\])/g);
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
        const m = part.match(/^\[(\d+)\]$/);
        if (m) {
          const n = Number(m[1]);
          const c = citations?.[n - 1];
          if (!c) return null;
          return (
            <span key={i} className={styles.citeWrap}>
              <button className={styles.cite} onClick={() => onCite(n)} aria-label={`来源 ${n}`}>{n}</button>
              <span className={styles.citePop} role="tooltip">
                <b>{c.doc_title || c.doc_id}</b>
                <small>{[DEPT_NAMES[c.dept_id] || c.dept_id, ...(c.section_path || []).slice(-2)].filter(Boolean).join(" › ")}</small>
                <span>{c.snippet}</span>
              </span>
            </span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

function StatusBadge({ m }: { m: Message }) {
  const v = m.meta?.verification;
  if (!m.meta || !v) return null;
  if (v.refused) return <span className={`${styles.badge} ${styles.badgeWarn}`}><Icon name="shield" size={12} />{REFUSAL_LABELS[v.reason || ""] || "已拒答"}</span>;
  if ((v as { kind?: string }).kind === "clarify") return <span className={`${styles.badge} ${styles.badgeQuiet}`}>需要补充信息</span>;
  if (m.route?.type === "meta") return <span className={`${styles.badge} ${styles.badgeQuiet}`}>直接回答 · 未调用模型</span>;
  if (m.route?.type === "tool") return <span className={`${styles.badge} ${styles.badgeOk}`}><Icon name="database" size={12} />HR 系统</span>;
  if (v.mode === "extractive") return <span className={`${styles.badge} ${styles.badgeWarn}`}>原文摘录 · 未校验</span>;
  return v.passed
    ? <span className={`${styles.badge} ${styles.badgeOk}`}><Icon name="check" size={12} />已校验{v.score ? ` · ${Math.round(v.score * 100)}%` : ""}</span>
    : <span className={`${styles.badge} ${styles.badgeWarn}`}>需复核</span>;
}

function traceRows(m: Message): Row[] {
  if (m.events?.length) return buildRows(m.events);
  if (m.route?.type !== "agent") return [];
  return m.route.tools.map((c, i) => ({ key: `h${i}`, icon: TOOL_ICONS[c.tool] || "activity", title: TOOL_LABELS[c.tool] || c.tool,
    detail: argText(c.args), status: c.status, ms: c.ms }));
}

export default function Chat({ user, onLogout, onSwitch }: { user: User; onLogout: () => void; onSwitch: (u: User) => void }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [liveEvents, setLiveEvents] = useState<StreamEvent[]>([]);
  const [startedAt, setStartedAt] = useState(0);
  const [online, setOnline] = useState<boolean | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memories, setMemories] = useState<UserMemoryItem[]>([]);
  const [memoryKey, setMemoryKey] = useState("answer_style");
  const [memoryValue, setMemoryValue] = useState("简洁、分点回答");
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [profile, setProfile] = useState<EmployeeProfile | null>(null);
  const [hrOpen, setHrOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [group, setGroup] = useState("data");
  const [openSrc, setOpenSrc] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const latestUnratedRef = useRef<{ query: string; answer: string } | null>(null);

  const firstName = user.name.split(" ")[0] || user.name;
  const persona = PERSONAS.find(p => p.user === user.username);
  const groups = useMemo(() => suggestionGroups(profile), [profile]);

  useEffect(() => { myProfile().then(setProfile).catch(() => setProfile(null)); }, []);
  useEffect(() => { checkHealth().then(setOnline); }, []);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }); }, [messages, busy, liveEvents.length]);
  useEffect(() => {
    const el = inputRef.current;
    if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 160)}px`; }
  }, [input]);

  const refreshSessions = useCallback(() => listSessions().then(setSessions).catch(() => undefined), []);
  useEffect(() => { refreshSessions(); }, [refreshSessions]);
  const loadMemories = useCallback(() => myMemories().then(setMemories).catch(() => undefined), []);
  useEffect(() => { if (memoryOpen) loadMemories(); }, [memoryOpen, loadMemories]);

  const startNewChat = useCallback(() => {
    setSessionId(makeSessionId()); setActiveSession(null); setMessages([]); setTimeout(() => inputRef.current?.focus(), 0);
  }, []);
  const loadSession = useCallback(async (sid: string) => {
    try {
      const h = await sessionHistory(sid);
      setSessionId(sid); setActiveSession(sid); setMessages(h as Message[]);
    } catch { /* ignore */ }
  }, []);
  const removeSession = useCallback(async (sid: string) => {
    try { await deleteSession(sid); } catch { /* ignore */ }
    setSessions(s => s.filter(x => x.session_id !== sid));
    if (sid === sessionId) startNewChat();
  }, [sessionId, startNewChat]);

  // 快捷键：⌘K 新对话，/ 聚焦输入框，Esc 关闭抽屉
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest("input, textarea");
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); startNewChat(); }
      else if (e.key === "/" && !typing) { e.preventDefault(); inputRef.current?.focus(); }
      else if (e.key === "Escape") { setMemoryOpen(false); setHrOpen(false); setSwitchOpen(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [startNewChat]);

  const send = useCallback(async (forced?: string) => {
    const query = (forced ?? input).trim();
    if (!query || busy) return;
    const sid = sessionId ?? makeSessionId();
    setMessages(m => [...m, { role: "user", content: query }]);
    setInput(""); setBusy(true); setLiveEvents([]);
    const t0 = Date.now(); setStartedAt(t0);
    const events: StreamEvent[] = [];
    try {
      const r = await askQuestionStream({ query, session_id: sid, dept_ids: null }, e => {
        if (e.type !== "result") { events.push(e); setLiveEvents([...events]); }
      });
      const finalSid = r.session_id || sid;
      setSessionId(finalSid); setActiveSession(finalSid);
      setMessages(m => [...m, {
        role: "assistant", content: r.answer, citations: r.citations, query, route: r.route, events, elapsed: Date.now() - t0,
        meta: { confidence: r.confidence, intent_type: r.intent_type, verification: r.verification, retrieved_count: r.retrieved_count },
      }]);
      latestUnratedRef.current = { query, answer: r.answer };
      refreshSessions();
    } catch (e) {
      setMessages(m => [...m, { role: "assistant", content: `请求失败：${e instanceof Error ? e.message : String(e)}`, error: true }]);
    } finally { setBusy(false); setLiveEvents([]); }
  }, [input, busy, sessionId, refreshSessions]);

  const rate = useCallback(async (i: number, signal: "up" | "down") => {
    const msg = messages[i];
    if (!msg || msg.role !== "assistant" || msg.rated || !msg.query) return;
    setMessages(m => m.map((x, j) => (j === i ? { ...x, rated: signal } : x)));
    latestUnratedRef.current = null;
    try { await submitFeedback({ session_id: sessionId || "", query: msg.query, answer: msg.content, signal }); } catch { /* ignore */ }
  }, [messages, sessionId]);

  const [copied, setCopied] = useState<number | null>(null);
  const copyAnswer = useCallback(async (m: Message, i: number) => {
    await navigator.clipboard.writeText(m.content);
    setCopied(i); setTimeout(() => setCopied(c => (c === i ? null : c)), 1400);
    if (sessionId && m.query) submitImplicitFeedback({ session_id: sessionId, signal: "copy", query: m.query, answer: m.content }).catch(() => undefined);
  }, [sessionId]);

  useEffect(() => () => {
    const p = latestUnratedRef.current;
    if (sessionId && p) submitImplicitFeedback({ session_id: sessionId, signal: "abandon", query: p.query, answer: p.answer }).catch(() => undefined);
  }, [sessionId]);

  function focusSource(i: number, n: number) {
    const id = `${i}-${n - 1}`;
    setOpenSrc(id);
    document.getElementById(`src-${id}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function switchTo(username: string, pass: string) {
    setSwitching(username);
    try {
      const res = await login(username, pass);
      clearToken(); setToken(res.token); onSwitch(res.user);
    } catch { setSwitching(null); }
  }

  async function addMemory() {
    if (!memoryKey.trim() || !memoryValue.trim()) return;
    setMemoryBusy(true);
    try { await rememberForMe({ key: memoryKey.trim(), value: memoryValue.trim(), category: "preference", consent: true }); await loadMemories(); }
    finally { setMemoryBusy(false); }
  }
  async function removeMemory(id: string) { await forgetMemory(id); await loadMemories(); }

  const hasConversation = messages.length > 0;
  const activeGroup = groups.find(g => g.key === group) || groups[0];

  return (
    <div className={styles.app}>
      <aside className={`${styles.sidebar} ${sidebarOpen ? "" : styles.sidebarClosed}`}>
        <div className={styles.brand}>
          <span className={styles.logo}>OA</span>
          <b>oa-pi</b>
          <span className={styles.brandTag}>原型</span>
        </div>
        <button className={styles.newChat} onClick={startNewChat}>
          <Icon name="plus" size={16} />新对话<kbd>⌘K</kbd>
        </button>

        <nav className={styles.sideNav}>
          {profile?.emp_id && (
            <button onClick={() => setHrOpen(true)}><Icon name="file" size={17} />我的人事</button>
          )}
          <button onClick={() => setMemoryOpen(true)}><Icon name="memory" size={17} />偏好记忆</button>
        </nav>

        <div className={styles.history}>
          <div className={styles.historyTitle}>最近</div>
          {sessions.length === 0 && <div className={styles.historyEmpty}>还没有对话</div>}
          {sessions.map(s => (
            <div key={s.session_id} className={`${styles.historyItem} ${activeSession === s.session_id ? styles.historyActive : ""}`}
              onClick={() => loadSession(s.session_id)}>
              <span>{s.title || "新对话"}</span>
              <button aria-label="删除对话" onClick={e => { e.stopPropagation(); removeSession(s.session_id); }}><Icon name="trash" size={14} /></button>
            </div>
          ))}
        </div>

        <div className={styles.accountWrap}>
          {switchOpen && (
            <div className={styles.switchMenu}>
              <div className={styles.switchTitle}>切换演示身份</div>
              {PERSONAS.filter(p => p.user !== user.username).map(p => (
                <button key={p.user} onClick={() => switchTo(p.user, p.pass)} disabled={!!switching}>
                  <span className={styles.swAvatar}>{p.initials}</span>
                  <span><b>{p.name}</b><small>{p.role} · {p.admin ? "管理控制台" : p.detail.split(" · ")[1]}</small></span>
                  {switching === p.user ? <span className={styles.spin} /> : null}
                </button>
              ))}
              <button className={styles.switchOut} onClick={onLogout}><Icon name="logout" size={15} />退出到首页</button>
            </div>
          )}
          <button className={styles.account} onClick={() => setSwitchOpen(v => !v)} aria-expanded={switchOpen}>
            <span className={styles.avatar}>{persona?.initials || user.name.slice(0, 1)}</span>
            <span className={styles.accountText}>
              <b>{user.name}</b>
              <small>{profile?.emp_id ? `${persona?.role || profile.title} · ${profile.country}` : "员工"}</small>
            </span>
            <Icon name="arrow" size={14} className={switchOpen ? styles.chevUp : styles.chevDown} />
          </button>
        </div>
      </aside>

      <section className={styles.main}>
        <header className={styles.header}>
          <button className={styles.iconBtn} aria-label="切换侧栏" onClick={() => setSidebarOpen(v => !v)}><Icon name="menu" size={18} /></button>
          <span className={styles.headerTitle}>{activeSession ? sessions.find(s => s.session_id === activeSession)?.title || "对话" : "新对话"}</span>
          <span className={`${styles.status} ${online ? styles.statusOk : online === false ? styles.statusErr : ""}`}>
            <i />{online === null ? "连接中" : online ? "服务正常" : "服务不可用"}
          </span>
        </header>

        <main className={`${styles.thread} ${hasConversation ? "" : styles.threadEmpty}`} ref={listRef}>
          {!hasConversation && (
            <div className={styles.hero}>
              <div className={styles.heroKicker}>以 {persona?.role || "员工"} 身份登录</div>
              <h1>你好，{firstName}</h1>
              {profile?.emp_id && (
                <div className={styles.identity}>
                  <div className={styles.idMain}>
                    <span className={styles.idAvatar}>{persona?.initials || user.name.slice(0, 1)}</span>
                    <div>
                      <b>{profile.name}</b>
                      <small>{profile.title} · {profile.country} · {profile.entity}</small>
                    </div>
                  </div>
                  {persona && (
                    <div className={styles.idCaps}>
                      {persona.can.map(c => <span key={c} className={styles.capYes}><Icon name="check" size={11} />{c}</span>)}
                      {persona.cannot.map(c => <span key={c} className={styles.capNo}>× {c}</span>)}
                    </div>
                  )}
                </div>
              )}
              <div className={styles.tabs}>
                {groups.map(g => (
                  <button key={g.key} className={g.key === activeGroup.key ? styles.tabOn : ""} onClick={() => setGroup(g.key)}>{g.label}</button>
                ))}
              </div>
              <div className={styles.cards} key={activeGroup.key}>
                {activeGroup.items.map((s, i) => (
                  <button key={s.title} onClick={() => send(s.title)} style={{ animationDelay: `${i * 50}ms` }}>
                    <span className={styles.cardIcon}><Icon name={s.icon} size={17} /></span>
                    <b>{s.title}</b>
                    <Icon name="arrow" size={15} className={styles.cardGo} />
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m, i) => m.role === "user" ? (
            <div key={i} className={styles.userRow}><div className={styles.userBubble}>{m.content}</div></div>
          ) : (
            <article key={i} className={`${styles.answer} ${m.error ? styles.answerError : ""}`}>
              <div className={styles.answerHead}>
                <span className={styles.answerMark}>OA</span>
                <StatusBadge m={m} />
                {m.elapsed ? <small className={styles.elapsed}>{fmtMs(m.elapsed)}</small> : null}
              </div>
              <div className={styles.answerBody}>
                <AnswerText text={m.content} citations={m.citations} onCite={n => focusSource(i, n)} />
              </div>

              {traceRows(m).length > 0 && (
                <details className={styles.trace}>
                  <summary>
                    <Icon name="activity" size={14} />
                    <span>执行过程 · {traceRows(m).filter(r => r.status).length} 次工具调用</span>
                    {(m.meta?.verification as { retries?: number } | undefined)?.retries ? <em>重写 1 次</em> : null}
                    <Icon name="arrow" size={13} className={styles.chev} />
                  </summary>
                  <Timeline rows={traceRows(m)} />
                </details>
              )}

              {m.citations?.length ? (
                <div className={styles.sources}>
                  {m.citations.map((c, j) => {
                    const id = `${i}-${j}`;
                    const open = openSrc === id;
                    return (
                      <div key={id} id={`src-${id}`} className={`${styles.source} ${open ? styles.sourceOpen : ""}`}>
                        <button onClick={() => setOpenSrc(open ? null : id)}>
                          <span className={styles.sourceNum}>{j + 1}</span>
                          <b>{c.doc_title || c.doc_id}</b>
                          <small>{DEPT_NAMES[c.dept_id] || c.dept_id}{c.section_path?.length ? ` › ${c.section_path.slice(-1)[0]}` : ""}</small>
                          <Icon name="arrow" size={13} className={styles.chev} />
                        </button>
                        {open && <p>{c.snippet}</p>}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {m.query && !m.error && (
                <div className={styles.actions}>
                  <button className={m.rated === "up" ? styles.actOn : ""} onClick={() => rate(i, "up")} disabled={!!m.rated} aria-label="有帮助">
                    <Icon name="check" size={14} />{m.rated === "up" ? "已反馈" : "有帮助"}
                  </button>
                  <button className={m.rated === "down" ? styles.actOff : ""} onClick={() => rate(i, "down")} disabled={!!m.rated}>
                    {m.rated === "down" ? "已记录，会进入改进队列" : "需改进"}
                  </button>
                  <button onClick={() => copyAnswer(m, i)}><Icon name={copied === i ? "check" : "copy"} size={14} />{copied === i ? "已复制" : "复制"}</button>
                </div>
              )}
            </article>
          ))}

          {busy && <LiveRun events={liveEvents} startedAt={startedAt} />}
        </main>

        <footer className={styles.composer}>
          <div className={styles.inputBox}>
            <textarea ref={inputRef} value={input} rows={1} placeholder="问制度或查人事数据，按 / 聚焦"
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
            <button className={styles.sendBtn} aria-label="发送" onClick={() => send()} disabled={busy || !input.trim()}><Icon name="send" size={17} /></button>
          </div>
          <p className={styles.footnote}>研究原型：制度来自 GitLab 公开手册，人事数据为合成数据。Enter 发送 · Shift+Enter 换行</p>
        </footer>
      </section>

      {hrOpen && profile && <MyHR profile={profile} onClose={() => setHrOpen(false)} onAsk={q => send(q)} />}

      {memoryOpen && (
        <div className={styles.backdrop} onClick={() => setMemoryOpen(false)}>
          <section className={styles.drawer} onClick={e => e.stopPropagation()}>
            <header className={styles.drawerHead}>
              <div>
                <h2>偏好记忆</h2>
                <p>只保存你明确同意的低敏偏好（例如回答风格），可随时删除。</p>
              </div>
              <button className={styles.iconBtn} aria-label="关闭" onClick={() => setMemoryOpen(false)}>×</button>
            </header>
            <div className={styles.memoryForm}>
              <label><span>名称</span><input value={memoryKey} onChange={e => setMemoryKey(e.target.value)} /></label>
              <label><span>内容</span><input value={memoryValue} onChange={e => setMemoryValue(e.target.value)} /></label>
              <button className={styles.primaryBtn} onClick={addMemory} disabled={memoryBusy}>{memoryBusy ? "保存中…" : "保存"}</button>
            </div>
            <p className={styles.notice}><Icon name="shield" size={14} />证件号、密码、联系方式等敏感信息不会被保存。</p>
            <div className={styles.memoryList}>
              {memories.length === 0 ? <div className={styles.memoryEmpty}>还没有保存的偏好</div> : memories.map(mm => (
                <div key={mm._id} className={styles.memoryItem}>
                  <div><b>{mm.key}</b><p>{String(mm.value)}</p></div>
                  <button className={styles.iconBtn} aria-label="删除" onClick={() => removeMemory(mm._id)}><Icon name="trash" size={15} /></button>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
