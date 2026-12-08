"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  actionId, ApiError, askQuestionStream, cancelAction, clearToken, confirmAction, deleteSession,
  listSessions, login, myProfile, rememberForMe, sessionHistory, setToken, submitFeedback, submitImplicitFeedback,
  type AgentRoute, type ChatResult, type Citation, type DeptRoute, type EmployeeProfile, type MetaRoute, type PendingAction,
  type ResultCard, type SessionSummary, type StreamEvent, type ToolRoute, type User,
} from "@/lib/api";
import { DEPT_NAMES, PERSONAS } from "@/lib/demo";
import { APPROVER_ROLES } from "@/lib/requests";
import ActionCard, { type ActionLocal } from "./ActionCard";
import ResultCards, { mergeCards } from "./ResultCards";
import RunTrace, { eventsFromTools } from "./RunTrace";
import Transcript from "./Transcript";
import ModelPicker, { useModelChoice } from "./ModelPicker";
import Icon, { type IconName } from "./Icon";
import Mascot from "./Mascot";
import PersonaAvatar from "./PersonaAvatar";
import MyHR from "./MyHR";
import Personalize from "./Personalize";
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
  actions?: PendingAction[];
  cards?: ResultCard[];
  usage?: ChatResult["usage"];
  pending?: boolean;     // 仍在运行
  live?: boolean;        // 本次会话里实时产生：过程逐条出现
  startedAt?: number;
}

const REFUSAL_LABELS: Record<string, string> = {
  permission_denied: "无权限", not_in_whitelist: "无权限", no_evidence: "手册未覆盖", not_found: "未找到",
  agent_error: "出错", verify_failed: "未通过校验",
};

type Suggestion = { icon: IconName; title: string };
function suggestionGroups(p: EmployeeProfile | null): { key: string; label: string; items: Suggestion[] }[] {
  const manager = !!p?.direct_reports?.length;
  const approver = manager || !!p?.roles?.some(r => APPROVER_ROLES.includes(r)) || !!p?.capabilities?.includes("approvals:inbox");
  return [
    { key: "data", label: "我的数据", items: [
      { icon: "file", title: "上个月工资到手多少？扣了哪些项？" },
      { icon: "clock", title: "我今年休了几天假？还剩几天年假？" },
      manager ? { icon: "agent", title: "我的团队有谁？今年各休了几天假？" } : { icon: "agent", title: "我的经理是谁？" },
    ] },
    { key: "do", label: "办事", items: approver ? [
      { icon: "inbox", title: "我有哪些待审批" },
      { icon: "receipt", title: "帮我报销昨天的客户晚餐 £180" },
      { icon: "calendar", title: "下周三到周五请年假" },
    ] : [
      { icon: "receipt", title: "帮我报销昨天的客户晚餐 £180" },
      { icon: "calendar", title: "下周三到周五请年假" },
      { icon: "key", title: "申请 Salesforce 只读权限" },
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

type Command = { name: string; label: string; icon: IconName; run?: () => void; example?: string; arg?: (a: string) => unknown };

/** 补全候选：除了首页卡片上的问题，再补一些常见问法。 */
const EXTRA_PROMPTS = [
  "我的工资条里个税扣了多少？", "我还剩几天年假？", "我的经理是谁？", "我的入职日期是哪天？",
  "帮我请病假一天", "帮我报销打车费 £35", "帮我查一下报销政策", "出差住宿标准是什么？",
  "试用期多长？", "公司的远程办公政策是什么？", "新员工入职需要准备什么？",
];

function makeSessionId() {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString();
}

/* ---------- 答案正文：**加粗** + 可悬停的引用标记 ---------- */
function AnswerText({ text, citations, onCite }: { text: string; citations?: Citation[]; onCite: (n: number) => void }) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[\d+\])/g);
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
        if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) return <code key={i} className={styles.inlineCode}>{part.slice(1, -1)}</code>;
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

/** 合并 result.actions 与流里推送的 action 事件，按 id 去重，后到的覆盖先到的。 */
function mergeActions(fromResult: PendingAction[], events: StreamEvent[]): PendingAction[] {
  const byId = new Map<string, PendingAction>();
  for (const e of events) if (e.type === "action" && e.action) byId.set(actionId(e.action), e.action);
  for (const a of fromResult) byId.set(actionId(a), { ...byId.get(actionId(a)), ...a });
  return [...byId.values()];
}

function fmtSec(ms: number) { return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`; }

/* ---------- 一轮回答：从上到下 = 头部 → 执行过程 → 结果卡片 → 答案 → 待确认单 → 来源 → 反馈 ----------
 * 实时回答时过程逐条出现；过程全部展示完（ready）后答案再淡入，过程收起为摘要但仍留在答案上方。 */
function AssistantTurn({ m, i, actionState, runAction, openSrc, setOpenSrc, onCite, rate, copy, copied, onGrow }: {
  m: Message; i: number;
  actionState: Record<string, ActionLocal>;
  runAction: (a: PendingAction, op: "confirm" | "cancel") => void;
  openSrc: string | null; setOpenSrc: (id: string | null) => void;
  onCite: (i: number, n: number) => void;
  rate: (i: number, s: "up" | "down") => void;
  copy: (m: Message, i: number) => void; copied: number | null;
  onGrow: () => void;
}) {
  const [ready, setReady] = useState(!m.live);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!m.pending) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [m.pending]);

  const events = useMemo(
    () => (m.events?.length ? m.events : m.route?.type === "agent" ? eventsFromTools(m.route.tools) : []),
    [m.events, m.route],
  );
  const done = !m.pending;
  const showAnswer = done && (ready || !events.length);
  const elapsed = m.pending ? now - (m.startedAt || now) : m.elapsed;

  const onReady = useCallback(() => setReady(true), []);
  useEffect(() => { if (showAnswer && m.live) onGrow(); }, [showAnswer, m.live, onGrow]);

  // 结果卡片和答案一起出现：过程（含核对）没走完之前不展示任何"结果"
  const cards = useMemo(() => (m.cards?.length ? m.cards : mergeCards([], m.events)), [m.cards, m.events]);

  const mood = m.pending ? "think" : m.error || m.meta?.verification?.refused ? "sorry" : "happy";
  return (
    <article className={`${styles.answer} ${m.error ? styles.answerError : ""}`}>
      <div className={styles.answerHead}>
        <span className={styles.answerMark}><Mascot size={22} mood={mood} /></span>
        {showAnswer ? <StatusBadge m={m} /> : <span className={styles.thinking}>{m.pending ? "正在处理" : "整理结果"}</span>}
      </div>

      {(events.length > 0 || m.pending) && (
        <RunTrace events={events} done={done} animate={!!m.live} elapsed={elapsed} cacheRate={m.usage?.hit_rate} model={m.usage?.model}
          onReady={onReady} onGrow={onGrow} />
      )}

      {showAnswer && (
        <div className={styles.reveal}>
          {cards.length ? <ResultCards cards={cards} /> : null}
          <div className={styles.answerBody}>
            <AnswerText text={m.content} citations={m.citations} onCite={n => onCite(i, n)} />
          </div>

          {m.actions?.length ? (
            <div className={styles.actionCards}>
              {m.actions.map(a => (
                <ActionCard key={actionId(a)} action={a} local={actionState[actionId(a)]}
                  onConfirm={x => runAction(x, "confirm")} onCancel={x => runAction(x, "cancel")} />
              ))}
            </div>
          ) : null}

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
              <button onClick={() => copy(m, i)}><Icon name={copied === i ? "check" : "copy"} size={14} />{copied === i ? "已复制" : "复制"}</button>
              {!events.length && m.elapsed ? <small className={styles.elapsed}>{fmtSec(m.elapsed)}</small> : null}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export default function Chat({ user, onLogout, onSwitch }: { user: User; onLogout: () => void; onSwitch: (u: User) => void }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const { models, model, choose: chooseModel } = useModelChoice();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [logOpen, setLogOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [profile, setProfile] = useState<EmployeeProfile | null>(null);
  const [hrOpen, setHrOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);   // 左上角用户卡片
  const [showSwitch, setShowSwitch] = useState(false);   // 卡片里展开身份列表
  const meRef = useRef<HTMLDivElement>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const [group, setGroup] = useState("data");
  const [openSrc, setOpenSrc] = useState<string | null>(null);
  const [slashIdx, setSlashIdx] = useState(0);
  const [tip, setTip] = useState(0);
  const [actionState, setActionState] = useState<Record<string, ActionLocal>>({});
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const latestUnratedRef = useRef<{ query: string; answer: string } | null>(null);

  const firstName = user.name.split(" ")[0] || user.name;
  const persona = PERSONAS.find(p => p.user === user.username);
  const groups = useMemo(() => suggestionGroups(profile), [profile]);

  useEffect(() => { myProfile().then(setProfile).catch(() => setProfile(null)); }, []);
  const scrollDown = useCallback(() => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);
  useEffect(() => { scrollDown(); }, [messages.length, scrollDown]);
  useEffect(() => {
    const el = inputRef.current;
    if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 160)}px`; }
  }, [input]);

  const refreshSessions = useCallback(() => listSessions().then(setSessions).catch(() => undefined), []);
  useEffect(() => { refreshSessions(); }, [refreshSessions]);
  useEffect(() => {
    if (!switchOpen) { setShowSwitch(false); return; }
    const onDown = (e: MouseEvent) => { if (!meRef.current?.contains(e.target as Node)) setSwitchOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [switchOpen]);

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
      else if (e.key === "/" && !typing) { e.preventDefault(); setInput(v => v || "/"); inputRef.current?.focus(); }
      else if (e.key === "Escape") { setLogOpen(false); setMemoryOpen(false); setHrOpen(false); setSwitchOpen(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [startNewChat]);

  const abortRef = useRef<AbortController | null>(null);
  const stop = useCallback(() => abortRef.current?.abort(), []);

  const send = useCallback(async (forced?: string) => {
    const query = (forced ?? input).trim();
    if (!query || busy) return;
    const sid = sessionId ?? makeSessionId();
    const t0 = Date.now();
    // 先放一个占位回答：过程在它里面逐条长出来，结束后答案接在过程下面
    setMessages(m => [...m, { role: "user", content: query },
      { role: "assistant", content: "", query, pending: true, live: true, events: [], startedAt: t0 }]);
    setInput(""); setBusy(true);
    const patch = (fn: (x: Message) => Message) => setMessages(m => {
      const last = m.length - 1;
      return last >= 0 && m[last].role === "assistant" ? [...m.slice(0, last), fn(m[last])] : m;
    });
    const events: StreamEvent[] = [];
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const r = await askQuestionStream({ query, session_id: sid, dept_ids: null, model }, e => {
        if (e.type !== "result") { events.push(e); patch(x => ({ ...x, events: [...events] })); }
      }, controller.signal);
      const finalSid = r.session_id || sid;
      setSessionId(finalSid); setActiveSession(finalSid);
      patch(x => ({
        ...x, pending: false, content: r.answer, citations: r.citations, route: r.route, events: [...events],
        elapsed: Date.now() - t0,
        actions: mergeActions(r.actions || [], events),
        cards: mergeCards(r.cards, events), usage: r.usage,
        meta: { confidence: r.confidence, intent_type: r.intent_type, verification: r.verification, retrieved_count: r.retrieved_count },
      }));
      latestUnratedRef.current = { query, answer: r.answer };
      refreshSessions();
    } catch (e) {
      const stopped = controller.signal.aborted;
      patch(x => ({ ...x, pending: false, error: true, elapsed: Date.now() - t0,
        content: stopped ? "已停止回答" : `请求失败：${e instanceof Error ? e.message : String(e)}` }));
    } finally { abortRef.current = null; setBusy(false); }
  }, [input, busy, sessionId, refreshSessions, model]);

  /** 确认 / 放弃待确认单。结果按 action id 记在 actionState，卡片据此切换状态。 */
  const runAction = useCallback(async (a: PendingAction, op: "confirm" | "cancel") => {
    const id = actionId(a);
    if (!id) return;
    setActionState(s => ({ ...s, [id]: { ...s[id], busy: op, error: undefined } }));
    try {
      const r = op === "confirm" ? await confirmAction(id) : await cancelAction(id);
      const next = { ...a, ...(r.action || {}), status: r.action?.status || (op === "confirm" ? "confirmed" : "cancelled") } as PendingAction;
      setActionState(s => ({ ...s, [id]: { action: next, request: r.request ?? s[id]?.request ?? null } }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (e instanceof ApiError && e.status === 409) {
        const expired = /expire|过期/i.test(msg);
        setActionState(s => ({ ...s, [id]: {
          ...s[id], busy: undefined,
          action: expired ? { ...a, status: "expired" } : s[id]?.action,
          error: expired ? undefined : (msg && !/^HTTP \d+$/.test(msg) ? msg : "存在阻断项，不能提交"),
        } }));
      } else {
        setActionState(s => ({ ...s, [id]: { ...s[id], busy: undefined, error: `操作失败：${msg}` } }));
      }
    }
  }, []);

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


  /* ---------- / 指令 ---------- */
  const isEmployee = !!profile?.emp_id;
  const approver = !!profile?.direct_reports?.length || !!profile?.roles?.some(r => APPROVER_ROLES.includes(r)) || !!profile?.capabilities?.includes("approvals:inbox");
  const commands: Command[] = [
    { name: "new", label: "新对话", icon: "plus", run: startNewChat },
    ...(isEmployee ? [
      { name: "payslip", label: "看工资条", icon: "file", run: () => send("上个月工资到手多少？扣了哪些项？") },
      { name: "leave", label: "请假", icon: "calendar", example: "下周三到周五", arg: (a: string) => send(`帮我请年假：${a}`) },
      { name: "expense", label: "报销", icon: "receipt", example: "昨天的客户晚餐 £180", arg: (a: string) => send(`帮我报销${a}`) },
      { name: "access", label: "申请系统权限", icon: "key", example: "Salesforce 只读", arg: (a: string) => send(`申请 ${a} 权限`) },
    ] as Command[] : []),
    ...(approver ? [{ name: "approvals", label: "待我审批", icon: "inbox", run: () => send("我有哪些待审批") } as Command] : []),
    { name: "policy", label: "查公司制度", icon: "search", example: "出差酒店每晚上限是多少？", arg: (a: string) => send(`按公司制度：${a}`) },
    ...(isEmployee ? [{ name: "hr", label: "打开我的人事", icon: "user", run: () => setHrOpen(true) } as Command] : []),
    { name: "remember", label: "让我记住一件事", icon: "memory", example: "我负责 APAC 区的客户续约",
      arg: async (a: string) => {
        await rememberForMe({ text: a }).catch(() => undefined);
        setMemoryOpen(true);
      } },
    { name: "memory", label: "个性化与记忆", icon: "memory", run: () => setMemoryOpen(true) },
    { name: "switch", label: "切换演示身份", icon: "agent", run: () => { setSwitchOpen(true); setShowSwitch(true); } },
  ];
  const slashQuery = /^\/\S*$/.test(input) ? input.slice(1).toLowerCase() : null;
  const slashItems = slashQuery === null ? [] : commands.filter(c => c.name.startsWith(slashQuery) || c.label.includes(slashQuery));
  const slashOpen = slashItems.length > 0;
  const argCmd = commands.find(c => c.arg && input.startsWith(`/${c.name} `));

  function pickCommand(c: Command) {
    setSlashIdx(0);
    if (c.arg) { setInput(`/${c.name} `); inputRef.current?.focus(); return; }
    setInput(""); c.run?.();
  }

  /* ---------- 灰色补全：空输入时给一条推荐，打字时按前缀补全，Tab 接受 ---------- */
  const pool = useMemo(() => {
    const seen = new Set<string>();
    return [...groups.flatMap(g => g.items.map(x => x.title)), ...EXTRA_PROMPTS, ...sessions.map(x => x.title || "")]
      .filter(t => t && !seen.has(t) && (seen.add(t), true));
  }, [groups, sessions]);
  const ghost = (() => {
    if (input.includes("\n")) return "";
    if (argCmd) return input === `/${argCmd.name} ` ? argCmd.example || "" : "";
    if (input.startsWith("/")) return "";
    if (!input) return pool.length ? pool[tip % pool.length] : "";
    const hit = pool.find(t => t.length > input.length && t.startsWith(input));
    return hit ? hit.slice(input.length) : "";
  })();

  function onComposerKey(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (slashOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const d = e.key === "ArrowDown" ? 1 : -1;
        setSlashIdx(i => (i + d + slashItems.length) % slashItems.length); return;
      }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickCommand(slashItems[Math.min(slashIdx, slashItems.length - 1)]); return; }
      if (e.key === "Escape") { e.preventDefault(); setInput(""); return; }
    }
    if (e.key === "Tab" && !e.shiftKey && ghost) { e.preventDefault(); setInput(input + ghost); return; }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (argCmd) {
        const a = input.slice(argCmd.name.length + 2).trim();
        if (a) { setInput(""); argCmd.arg!(a); }
        return;
      }
      send(); setTip(t => t + 1);
    }
  }

  const hasConversation = messages.length > 0;
  const activeGroup = groups.find(g => g.key === group) || groups[0];

  return (
    <div className={styles.app}>
      <aside className={`${styles.sidebar} ${sidebarOpen ? "" : styles.sidebarClosed}`}>
        <div className={styles.me} ref={meRef}>
          <button className={styles.account} onClick={() => setSwitchOpen(v => !v)} aria-expanded={switchOpen} aria-haspopup="dialog">
            <PersonaAvatar user={user.username} name={user.name} size={34} />
            <span className={styles.accountText}>
              <b>{user.name}</b>
              <small>{profile?.emp_id ? `${persona?.role || profile.title} · ${profile.country}` : persona?.role || "员工"}</small>
            </span>
            <Icon name="arrow" size={14} className={switchOpen ? styles.chevUp : styles.chevDown} />
          </button>
          {switchOpen && (
            <div className={styles.userPop} role="dialog" aria-label="我的信息">
              <div className={styles.popHead}>
                <PersonaAvatar user={user.username} name={user.name} size={44} />
                <span><b>{profile?.name || user.name}</b><small>{profile?.title || persona?.role || "员工"}</small></span>
              </div>
              {profile?.emp_id ? (
                <dl className={styles.fields}>
                  <div><dt>员工编号</dt><dd>{profile.emp_id}</dd></div>
                  <div><dt>部门</dt><dd>{DEPT_NAMES[profile.dept_id] || profile.dept_id}</dd></div>
                  <div><dt>职级</dt><dd>{profile.level || "—"}</dd></div>
                  <div><dt>地点</dt><dd>{profile.country} · {profile.entity}</dd></div>
                  <div><dt>汇报对象</dt><dd>{profile.manager_id || "—"}</dd></div>
                  <div><dt>直属下属</dt><dd>{profile.direct_reports.length ? `${profile.direct_reports.length} 人` : "无"}</dd></div>
                </dl>
              ) : (
                <dl className={styles.fields}><div><dt>账号类型</dt><dd>{persona?.role || "员工"}</dd></div></dl>
              )}
              <div className={styles.popActions}>
                {profile?.emp_id && <button onClick={() => { setSwitchOpen(false); setHrOpen(true); }}><Icon name="file" size={15} />我的人事</button>}
                <button onClick={() => { setSwitchOpen(false); setMemoryOpen(true); }}><Icon name="memory" size={15} />个性化</button>
                <button onClick={() => setShowSwitch(v => !v)} aria-expanded={showSwitch}><Icon name="agent" size={15} />切换演示身份
                  <Icon name="arrow" size={13} className={showSwitch ? styles.chevUp : styles.chevDown} /></button>
                {showSwitch && PERSONAS.filter(p => p.user !== user.username).map(p => (
                  <button key={p.user} className={styles.persona} onClick={() => switchTo(p.user, p.pass)} disabled={!!switching}>
                    <PersonaAvatar user={p.user} name={p.name} size={24} />
                    <span><b>{p.name}</b><small>{p.role}</small></span>
                    {switching === p.user ? <span className={styles.spin} /> : null}
                  </button>
                ))}
                <button onClick={onLogout}><Icon name="logout" size={15} />退出到首页</button>
              </div>
            </div>
          )}
        </div>
        <button className={styles.newChat} onClick={startNewChat}>
          <Icon name="plus" size={16} />新对话<kbd>⌘K</kbd>
        </button>

        <nav className={styles.sideNav}>
          {profile?.emp_id && (
            <button onClick={() => setHrOpen(true)}><Icon name="file" size={17} />我的人事</button>
          )}
          <button onClick={() => setMemoryOpen(true)}><Icon name="memory" size={17} />个性化</button>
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

      </aside>

      <section className={styles.main}>
        <header className={styles.header}>
          <button className={styles.iconBtn} aria-label="切换侧栏" onClick={() => setSidebarOpen(v => !v)}><Icon name="menu" size={18} /></button>
          <span className={styles.headerTitle}>{activeSession ? sessions.find(s => s.session_id === activeSession)?.title || "对话" : "新对话"}</span>
          <button className={styles.logBtn} onClick={() => setLogOpen(true)} disabled={!activeSession}
            title="查看这个会话发给模型的全部内容和 token 用量">
            <Icon name="layers" size={15} />完整记录
          </button>
        </header>

        <main className={`${styles.thread} ${hasConversation ? "" : styles.threadEmpty}`} ref={listRef}>
          {!hasConversation && (
            <div className={styles.hero}>
              <div className={styles.heroKicker}>以 {persona?.role || "员工"} 身份登录</div>
              <h1>你好，{firstName}</h1>
              {profile?.emp_id && (
                <div className={styles.identity}>
                  <div className={styles.idMain}>
                    <PersonaAvatar user={user.username} name={user.name} size={40} />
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
            <AssistantTurn key={i} m={m} i={i} actionState={actionState} runAction={runAction}
              openSrc={openSrc} setOpenSrc={setOpenSrc} onCite={focusSource} rate={rate}
              copy={copyAnswer} copied={copied} onGrow={scrollDown} />
          ))}
        </main>

        <footer className={styles.composer}>
          {slashOpen && (
            <div className={styles.slashMenu} role="listbox">
              {slashItems.map((c, i) => (
                <button key={c.name} role="option" aria-selected={i === slashIdx}
                  className={i === Math.min(slashIdx, slashItems.length - 1) ? styles.slashOn : ""}
                  onMouseEnter={() => setSlashIdx(i)} onMouseDown={e => { e.preventDefault(); pickCommand(c); }}>
                  <Icon name={c.icon} size={15} />
                  <code>/{c.name}</code>
                  <span>{c.label}</span>
                  {c.example && <small>{c.example}</small>}
                </button>
              ))}
            </div>
          )}
          <div className={styles.inputBox}>
            <div className={styles.field}>
              {ghost && (
                <div className={styles.ghost} aria-hidden>
                  <span className={styles.ghostTyped}>{input}</span>{ghost}<kbd>Tab</kbd>
                </div>
              )}
              <textarea ref={inputRef} value={input} rows={1} placeholder={ghost ? "" : "问制度、查人事数据或发起申请，输入 / 看指令"}
                onChange={e => { setInput(e.target.value); setSlashIdx(0); }}
                onKeyDown={onComposerKey} />
            </div>
            <ModelPicker models={models} value={model} onChange={chooseModel} disabled={busy} />
            {busy
              ? <button className={styles.sendBtn} aria-label="停止回答" title="停止" onClick={stop}><Icon name="stop" size={15} /></button>
              : <button className={styles.sendBtn} aria-label="发送" onClick={() => send()} disabled={!input.trim()}><Icon name="send" size={17} /></button>}
          </div>
          <p className={styles.footnote}>制度来自 GitLab 公开手册。Enter 发送 · Tab 采用推荐 · / 指令</p>
        </footer>
      </section>

      {hrOpen && profile && <MyHR profile={profile} onClose={() => setHrOpen(false)} onAsk={q => send(q)} />}

      {memoryOpen && <Personalize onClose={() => setMemoryOpen(false)} />}
      {logOpen && <Transcript sessionId={activeSession} onClose={() => setLogOpen(false)} />}
    </div>
  );
}
