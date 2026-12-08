"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Link from "next/link";
import {
  checkChat, createChat, deleteChat, getChat, gymStatus, listChats, listTasks, resetChat, streamChat,
  type AssistantMessage, type Chat as ChatT, type ChatEvent, type ChatSummary, type GymServer, type TaskRow,
} from "@/lib/api";
import { fmtMs, num } from "@/lib/tools";
import Avatar, { userLabel, userSeed } from "./Avatar";
import Confirm from "./Confirm";
import Icon, { type IconName } from "./Icon";
import Markdown from "./Markdown";
import Mascot from "./Mascot";
import ModelPicker, { useModelChoice } from "./ModelPicker";
import RunTrace, { stepsOf, type Step } from "./RunTrace";
import TaskDetail, { MODE_LABEL, MODE_TIP } from "./TaskDetail";
import Transcript from "./Transcript";
import styles from "./Chat.module.css";

/* 对话：用一道 EnterpriseOps-Gym 题目的原样配置（system_prompt、mode 下的工具、种子库、context）和 Agent 多轮对话。
 *   左：最近对话
 *   中：选题（按领域）/ 对话流（每条回答 = 逐步的执行过程 → 流式答案）
 *   右：抽屉——题目详情、完整记录 */

const DOMAIN_META: Record<string, { label: string; icon: IconName }> = {
  hr: { label: "HR", icon: "users" }, itsm: { label: "ITSM", icon: "ticket" }, csm: { label: "CSM", icon: "inbox" },
  email: { label: "Email", icon: "mail" }, calendar: { label: "Calendar", icon: "calendar" }, drive: { label: "Drive", icon: "file" },
  teams: { label: "Teams", icon: "chat" }, hybrid: { label: "Hybrid", icon: "layers" },
};
const dm = (d: string) => DOMAIN_META[d] ?? { label: d, icon: "server" as IconName };
const PAGE = 48;

type Pending = { steps: Step[]; started: number; final: AssistantMessage | null };

function setUrl(id: string) {
  const url = id ? `/?chat=${id}` : "/";
  if (window.location.pathname + window.location.search !== url) window.history.replaceState(null, "", url);
}

/* ---------- 一轮回答：执行过程（逐步）→ 答案（流式）→ 操作 ---------- */
function AssistantTurn({ m, steps, live, pendingSince, chips, onLog, onGrow }: {
  m: AssistantMessage | null;          // null = 还在跑
  steps: Step[];
  live: boolean;
  pendingSince?: number;
  chips: string[];
  onLog: () => void;
  onGrow: () => void;
}) {
  const done = !!m;
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (done) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [done]);

  // 还在跑时：最后一步还没决定调工具，它的文字就是正在输出的答案
  const last = steps[steps.length - 1];
  const streaming = !done && last && !last.toolNames.length ? last.text : "";
  useEffect(() => { if (streaming) onGrow(); }, [streaming, onGrow]);

  const calls = steps.flatMap(s => s.calls);
  const errors = calls.filter(c => !c.pending && !c.ok).length;
  const mood = !done ? "think" : m.error ? "sorry" : "happy";
  const elapsed = done ? m.ms : now - (pendingSince ?? now);

  return (
    <article className={`${styles.answer} ${m?.error ? styles.answerError : ""}`}>
      <div className={styles.answerHead}>
        <span className={styles.answerMark}><Mascot size={22} mood={mood} /></span>
        {!done ? <span className={styles.thinking}>{streaming ? "正在回答" : "正在处理"}</span>
          : m.error ? <span className={`${styles.badge} ${styles.badgeWarn}`}><Icon name="alert" size={12} />运行出错</span>
          : errors ? <span className={`${styles.badge} ${styles.badgeWarn}`}>{errors} 次工具调用出错</span>
          : calls.length ? <span className={`${styles.badge} ${styles.badgeOk}`}><Icon name="check" size={12} />{calls.length} 次工具调用</span>
          : <span className={`${styles.badge} ${styles.badgeQuiet}`}>未调用工具</span>}
      </div>

      <RunTrace steps={steps} chips={chips} done={done} live={live} elapsed={elapsed} onGrow={onGrow} />

      {!done && streaming && <div className={styles.answerBody}><Markdown text={streaming} /><i className={styles.caret} /></div>}
      {done && (
        <div className={live ? "" : styles.reveal}>
          {m.text && <div className={styles.answerBody}><Markdown text={m.text} /></div>}
          {m.error && <div className={styles.errBox}>{m.error}</div>}
          <div className={styles.actions}>
            <button onClick={async () => { await navigator.clipboard.writeText(m.text); setCopied(true); setTimeout(() => setCopied(false), 1400); }}
              disabled={!m.text}><Icon name={copied ? "check" : "copy"} size={14} />{copied ? "已复制" : "复制"}</button>
            <button onClick={onLog}><Icon name="layers" size={14} />完整上下文</button>
            <small className={styles.elapsed}>
              {[fmtMs(m.ms), m.tokens ? `${num(m.tokens.prompt + m.tokens.output)} tokens` : "", m.cost != null ? `$${m.cost.toFixed(4)}` : ""]
                .filter(Boolean).join(" · ")}
            </small>
          </div>
        </div>
      )}
    </article>
  );
}

export default function Chat() {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chat, setChat] = useState<ChatT | null>(null);
  const [chatId, setChatId] = useState("");
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [domains, setDomains] = useState<string[]>([]);
  const [modes, setModes] = useState<string[]>([]);
  const [mode, setMode] = useState("oracle");
  const [servers, setServers] = useState<GymServer[]>([]);
  const [domain, setDomain] = useState("hr");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState("");                         // 正在开的 task id，或 reset / check / delete
  const [err, setErr] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [statusOpen, setStatusOpen] = useState(false);
  const [taskDrawer, setTaskDrawer] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ kind: "reset" | "delete"; ids: string[] } | null>(null);   // 待确认的操作
  const [picking, setPicking] = useState(false);                                               // 最近对话多选
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [log, setLog] = useState<{ focus: number | null } | null>(null);
  const { models, model, choose } = useModelChoice();
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const meRef = useRef<HTMLDivElement>(null);

  const refreshList = useCallback(() => listChats().then(setChats).catch(() => undefined), []);
  useEffect(() => {
    refreshList();
    listTasks().then(d => { setTasks(d.tasks); setDomains(d.domains); setModes(d.modes); setMode(d.mode); })
      .catch(e => setErr(String(e)));
    gymStatus().then(setServers).catch(() => setServers([]));
    const id = new URLSearchParams(window.location.search).get("chat");
    if (id) setChatId(id);
  }, [refreshList]);

  useEffect(() => {
    setUrl(chatId);
    setPending(null);
    if (!chatId) { setChat(null); return; }
    let stale = false;
    getChat(chatId).then(c => {
      if (stale) return;
      setChat(c); setInput(c.draft || "");
      setTimeout(() => inputRef.current?.focus(), 0);
    }).catch(e => { if (!stale) { setErr(String(e instanceof Error ? e.message : e)); setChatId(""); } });
    return () => { stale = true; };
  }, [chatId]);

  const scrollDown = useCallback(() => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);
  useEffect(() => { scrollDown(); }, [chat?.messages.length, chat?.checks, scrollDown]);
  useEffect(() => {
    const el = inputRef.current;
    if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 200)}px`; }
  }, [input, chat?.id]);

  useEffect(() => {
    if (!statusOpen) return;
    const onDown = (e: MouseEvent) => { if (!meRef.current?.contains(e.target as Node)) setStatusOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [statusOpen]);

  const newChat = useCallback(() => { setChatId(""); setStatusOpen(false); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest("input, textarea");
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); newChat(); }
      else if (e.key === "/" && !typing && chat) { e.preventDefault(); inputRef.current?.focus(); }
      else if (e.key === "Escape") setStatusOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newChat, chat]);
  useEffect(() => { setLimit(PAGE); }, [domain, q]);

  const counts = useMemo(() => Object.fromEntries(domains.map(d => [d, tasks.filter(t => t.domain === d).length])), [domains, tasks]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return tasks.filter(t => t.domain === domain && (!needle || t.prompt.toLowerCase().includes(needle) || t.task_id.includes(needle)));
  }, [tasks, domain, q]);
  const upCount = servers.filter(x => x.up).length;

  async function open(taskId: string, m: string) {
    if (busy) return;
    setBusy(taskId); setErr("");
    try {
      const c = await createChat(taskId, m, model);
      setTaskDrawer(null);
      setChatId(c.id);
      refreshList();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); }
    setBusy("");
  }

  async function send(forced?: string) {
    const text = (forced ?? input).trim();
    if (!chat || !text || pending || !chat.live) return;
    setErr(""); setInput("");
    setChat(c => c && { ...c, draft: "", messages: [...c.messages, { role: "user", text, at: new Date().toISOString() }] });
    setPending({ steps: [], started: Date.now(), final: null });
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let failed = "";
    const step = (p: Pending, n: number, f: (s: Step) => Step): Pending =>
      ({ ...p, steps: p.steps.map(s => (s.n === n ? f(s) : s)) });
    const onEvent = (e: ChatEvent) => {
      setPending(p => {
        if (!p) return p;
        switch (e.type) {
          case "step_start": return { ...p, steps: [...p.steps, { n: e.step, text: "", toolNames: [], calls: [], done: false }] };
          case "text": return step(p, e.step, s => ({ ...s, text: s.text + e.delta }));
          case "step_end": return step(p, e.step, s => ({ ...s, done: true, toolNames: e.toolCalls, usage: e.usage }));
          case "tool_start": {
            const n = p.steps.some(s => s.n === e.turn) ? e.turn : p.steps[p.steps.length - 1]?.n;
            return step(p, n, s => ({ ...s, calls: [...s.calls, { seq: e.seq, turn: n, tool: e.tool, args: e.args, ok: true, ms: 0, result: "", pending: true }] }));
          }
          case "tool_end":
            return { ...p, steps: p.steps.map(s => ({ ...s, calls: s.calls.map(c => c.seq === e.seq ? { ...c, ok: e.ok, ms: e.ms, result: e.preview, pending: false } : c) })) };
          case "message": return { ...p, final: e.message };
          default: return p;
        }
      });
      if (e.type === "error") failed = e.message;
    };
    try {
      await streamChat(chat.id, text, model, onEvent, ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted) failed = String(e instanceof Error ? e.message : e);
    }
    abortRef.current = null;
    if (failed) setErr(failed);
    // 换成服务端保存的版本（工具结果不截断、带完整上下文）
    try { setChat(await getChat(chat.id)); } catch { /* 留着本地的 */ }
    setPending(null);
    refreshList();
  }

  function onComposerKey(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  }

  async function act(kind: "reset" | "check" | "delete", ids: string[] = chat ? [chat.id] : []) {
    if (!ids.length || busy || pending) return;
    setBusy(kind); setErr("");
    try {
      if (kind === "reset") setChat(await resetChat(ids[0]));
      if (kind === "check") { const checks = await checkChat(ids[0]); setChat(c => c && { ...c, checks }); }
      if (kind === "delete") {
        const res = await Promise.allSettled(ids.map(id => deleteChat(id)));
        const failed = res.filter(r => r.status === "rejected").length;
        if (failed) setErr(`${failed} 个对话删除失败`);
        if (ids.includes(chatId)) setChatId("");
        setPicked(new Set()); setPicking(false);
      }
      refreshList();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); }
    setBusy(""); setAsk(null);
  }
  const togglePick = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  /* 每轮带给模型的上下文 */
  function chipsFor(idx: number): string[] {
    if (!chat) return [];
    const a = chat.messages[idx];
    let ctx: number | null = a && a.role === "assistant" && a.context != null ? a.context : null;
    if (ctx == null) {
      let earlier = 0;
      for (let i = idx - 1; i >= 0 && chat.messages[i].role !== "event"; i--) if (chat.messages[i].role === "assistant") earlier++;
      if (!earlier) ctx = 0;
    }
    return [
      `system prompt ${num(chat.system_prompt.length)} 字`,
      `${chat.tools.length} 个工具`,
      ctx === 0 ? "第一轮" : ctx == null ? "带上之前的对话" : `之前的 ${ctx} 条消息`,
    ];
  }

  const hasMessages = !!chat && (chat.messages.length > 0 || !!pending);
  const pendingIdx = chat ? chat.messages.length : 0;

  return (
    <div className={styles.app}>
      <aside className={`${styles.sidebar} ${sidebarOpen ? "" : styles.sidebarClosed}`}>
        <div className={styles.me} ref={meRef}>
          <button className={styles.account} onClick={() => setStatusOpen(v => !v)} aria-expanded={statusOpen}>
            <span className={styles.brandMark}><Mascot size={28} /></span>
            <span className={styles.accountText}>
              <b>oa-gym-pi</b>
              <small>EnterpriseOps-Gym · {upCount}/{servers.length} 在线</small>
            </span>
            <Icon name="arrow" size={14} className={statusOpen ? styles.chevUp : styles.chevDown} />
          </button>
          {statusOpen && (
            <div className={styles.userPop} role="dialog">
              <dl className={styles.fields}>
                {servers.map(x => (
                  <div key={x.server}><dt><code>{x.server}</code></dt><dd className={x.up ? styles.okText : styles.warnText}>{x.up ? "在线" : "离线"}</dd></div>
                ))}
              </dl>
            </div>
          )}
        </div>

        <button className={styles.newChat} onClick={newChat}><Icon name="plus" size={16} />新对话<kbd>⌘K</kbd></button>

        <nav className={styles.sideNav}>
          <button onClick={newChat} className={!chatId ? styles.navOn : ""}><Icon name="grid" size={17} />选题</button>
          <Link href="/eval"><Icon name="chart" size={17} />评测</Link>
        </nav>

        <div className={styles.history}>
          <div className={styles.historyTitle}>
            <span>最近</span>
            {chats.length > 0 && (picking
              ? <button onClick={() => setPicked(picked.size === chats.length ? new Set() : new Set(chats.map(c => c.id)))}>
                  {picked.size === chats.length ? "全不选" : "全选"}</button>
              : <button onClick={() => setPicking(true)}>选择</button>)}
          </div>
          {chats.length === 0 && <div className={styles.historyEmpty}>还没有对话</div>}
          {chats.map(c => (
            <div key={c.id}
              className={`${styles.historyItem} ${c.id === chatId && !picking ? styles.historyActive : ""} ${picking && picked.has(c.id) ? styles.historyPicked : ""}`}
              onClick={() => (picking ? togglePick(c.id) : setChatId(c.id))}>
              {picking
                ? <i className={`${styles.check} ${picked.has(c.id) ? styles.checkOn : ""}`}>{picked.has(c.id) && <Icon name="check" size={11} />}</i>
                : <Avatar seed={userSeed(c.user)} size={20} />}
              <span>{c.title || c.id.slice(0, 8)}</span>
              {!c.live && <i className={styles.deadDot} title="库已失效" />}
              {!picking && <button aria-label="删除对话" onClick={e => { e.stopPropagation(); setAsk({ kind: "delete", ids: [c.id] }); }}><Icon name="trash" size={14} /></button>}
            </div>
          ))}
        </div>
        {picking && (
          <div className={styles.pickBar}>
            <button onClick={() => { setPicking(false); setPicked(new Set()); }}>取消</button>
            <button className={styles.pickDelete} disabled={!picked.size} onClick={() => setAsk({ kind: "delete", ids: [...picked] })}>
              <Icon name="trash" size={14} />删除{picked.size ? ` ${picked.size} 个` : ""}
            </button>
          </div>
        )}
      </aside>

      <section className={styles.main}>
        <header className={styles.header}>
          <button className={styles.iconBtn} aria-label="切换侧栏" onClick={() => setSidebarOpen(v => !v)}><Icon name="menu" size={18} /></button>
          {chat && <Avatar seed={userSeed(chat.user)} size={24} />}
          <span className={styles.headerTitle}>{chat ? chat.title : "选题"}</span>
          {chat && <span className={styles.tag}><Icon name={dm(chat.domain).icon} size={12} />{dm(chat.domain).label}</span>}
          {chat && <span className={styles.tag}>{chat.source.mode}</span>}
          {chat && !chat.live && <span className={`${styles.tag} ${styles.tagWarn}`}>库已失效</span>}
          <span className={styles.grow} />
          {chat && (
            <>
              <button className={styles.logBtn} onClick={() => act("check")} disabled={!!busy || !!pending || !chat.live}>
                <Icon name="check" size={15} />{busy === "check" ? "检查中…" : "跑 verifiers"}
              </button>
              {chat.source.task_id && <button className={styles.logBtn} onClick={() => setTaskDrawer(chat.source.task_id)}><Icon name="file" size={15} />题目</button>}
              <button className={styles.logBtn} onClick={() => setLog({ focus: null })}><Icon name="layers" size={15} />完整记录</button>
              <button className={styles.iconBtn} onClick={() => setAsk({ kind: "reset", ids: [chat.id] })} disabled={!!busy || !!pending} title="重置" aria-label="重置">
                <Icon name="refresh" size={16} />
              </button>
            </>
          )}
        </header>

        {err && <div className={styles.toast} onClick={() => setErr("")}><Icon name="alert" size={14} />{err}</div>}

        <main className={`${styles.thread} ${!chatId ? styles.threadWide : hasMessages ? "" : styles.threadEmpty}`} ref={listRef}>
          {!chatId && (
            <div className={styles.hero}>
              <div className={styles.heroKicker}>EnterpriseOps-Gym · {tasks.length} tasks · {servers.length} MCP servers</div>
              <h1>选一道题</h1>
              <div className={styles.tabs}>
                {domains.map(d => (
                  <button key={d} className={d === domain ? styles.tabOn : ""} onClick={() => setDomain(d)}>
                    <Icon name={dm(d).icon} size={14} />{dm(d).label}<small>{counts[d]}</small>
                  </button>
                ))}
              </div>
              <div className={styles.toolbar}>
                <label className={styles.search}>
                  <Icon name="search" size={15} />
                  <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜索 user_prompt 或 task_id" />
                </label>
                <div className={styles.modes} role="radiogroup" aria-label="mode">
                  {modes.map(m => (
                    <button key={m} className={m === mode ? styles.modeOn : ""} onClick={() => setMode(m)} title={MODE_TIP[m]} role="radio" aria-checked={m === mode}>
                      {MODE_LABEL[m] ?? m}
                    </button>
                  ))}
                </div>
              </div>
              <div className={styles.taskGrid} key={domain}>
                {shown.slice(0, limit).map((t, i) => (
                  <button key={t.task_id} className={styles.taskCard} onClick={() => setTaskDrawer(t.task_id)}
                    style={{ animationDelay: `${Math.min(i, 16) * 25}ms` }}>
                    <span className={styles.taskWho}>
                      <Avatar seed={userSeed(t.user)} size={22} />
                      <b>{userLabel(t.user) || "未指定用户"}</b>
                      {t.user?.name && t.user.email && <small>{t.user.email}</small>}
                    </span>
                    <p>{t.prompt}</p>
                    <span className={styles.taskMeta}>
                      <code>{t.task_id.slice(-8)}</code>
                      <span>{t.tools} tools</span>
                      <span>{t.checks} verifiers</span>
                      {t.servers.length > 1 && <span>{t.servers.length} servers</span>}
                      {t.flags.length > 0 && <span className={styles.flagTag} title={t.flags.join(", ")}>flag</span>}
                      <span className={styles.grow} />
                      {t.last_run && (
                        <span className={t.last_run.passed ? styles.passTag : styles.failTag}>{t.last_run.checks_passed}/{t.last_run.checks_total}</span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
              {shown.length === 0 && tasks.length > 0 && <p className={styles.empty}>没有匹配的题目</p>}
              {shown.length > limit && (
                <button className={styles.more} onClick={() => setLimit(l => l + PAGE)}>再显示 {Math.min(PAGE, shown.length - limit)} 道（共 {shown.length}）</button>
              )}
            </div>
          )}

          {chat && !hasMessages && (
            <div className={styles.hero}>
              <div className={styles.heroKicker}>{chat.domain} · {chat.source.mode} · {chat.source.task_id}</div>
              <div className={styles.identity}>
                <div className={styles.idMain}>
                  <Avatar seed={userSeed(chat.user)} size={40} />
                  <div>
                    <b>{userLabel(chat.user) || "未指定用户"}{chat.user?.name && chat.user.email ? <em> {chat.user.email}</em> : null}</b>
                    <small>{chat.servers.map(x => `${x.server} · ${x.seed}`).join("  ·  ")}</small>
                  </div>
                  <button className={styles.idMore} onClick={() => setTaskDrawer(chat.source.task_id)}>题目详情<Icon name="arrow" size={13} /></button>
                </div>
                <div className={styles.idCaps}>
                  <span className={chat.live ? styles.capYes : styles.capNo}>{chat.live ? <><Icon name="check" size={11} />库已建好</> : "库已失效"}</span>
                  <span className={styles.capQuiet}>tools {chat.tools.length}</span>
                  <span className={styles.capQuiet}>system_prompt {num(chat.system_prompt.length)} 字</span>
                </div>
              </div>
            </div>
          )}

          {chat?.messages.map((m, i) => m.role === "user" ? (
            <div key={i} className={styles.userRow}><div className={styles.userBubble}>{m.text}</div></div>
          ) : m.role === "event" ? (
            <div key={i} className={styles.event}><Icon name="refresh" size={12} />{m.text}</div>
          ) : (
            <AssistantTurn key={i} m={m} steps={stepsOf(m)} live={false} chips={chipsFor(i)}
              onLog={() => setLog({ focus: i })} onGrow={scrollDown} />
          ))}
          {chat && pending && (
            <AssistantTurn key={pendingIdx} m={pending.final} steps={pending.steps} live pendingSince={pending.started}
              chips={chipsFor(pendingIdx)} onLog={() => setLog({ focus: pendingIdx })} onGrow={scrollDown} />
          )}

          {chat?.checks && (
            <div className={`${styles.checks} ${chat.checks.passed ? styles.checksOk : ""}`}>
              <header>
                <span className={styles.cardIcon}><Icon name={chat.checks.passed ? "check" : "alert"} size={16} /></span>
                <div>
                  <b>{chat.checks.passed ? "verifiers 全部通过" : "verifiers 未通过"}</b>
                  <small>{chat.checks.checks.filter(c => c.passed).length}/{chat.checks.checks.length} · {new Date(chat.checks.at).toLocaleTimeString()}</small>
                </div>
              </header>
              <ul>
                {chat.checks.checks.map((c, i) => (
                  <li key={i} style={{ animationDelay: `${i * 60}ms` }}>
                    <i className={c.passed ? styles.liveDot : styles.badDot} />
                    <span>{c.name}</span>
                    <code title={JSON.stringify(c.expected)}>{c.how} {JSON.stringify(c.expected)}</code>
                    <code className={c.passed ? "" : styles.bad} title={c.error || JSON.stringify(c.actual)}>{c.error || JSON.stringify(c.actual)}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </main>

        {chat && (
          <footer className={styles.composer}>
            <div className={styles.inputBox}>
              <div className={styles.field}>
                <textarea ref={inputRef} value={input} rows={1} onChange={e => setInput(e.target.value)} onKeyDown={onComposerKey}
                  disabled={!chat.live} placeholder={chat.live ? "发消息" : "库已失效（后端重启过），点右上角重置"} />
              </div>
              <ModelPicker models={models} value={model} onChange={choose} disabled={!!pending} up />
              {pending
                ? <button className={styles.sendBtn} aria-label="停止" onClick={() => abortRef.current?.abort()}><Icon name="stop" size={15} /></button>
                : <button className={styles.sendBtn} aria-label="发送" onClick={() => send()} disabled={!input.trim() || !chat.live}><Icon name="send" size={17} /></button>}
            </div>
            <p className={styles.footnote}>Enter 发送 · Shift+Enter 换行 · ⌘K 新对话</p>
          </footer>
        )}
      </section>

      {taskDrawer && (
        chat && taskDrawer === chat.source.task_id
          ? <TaskDetail taskId={taskDrawer} mode={chat.source.mode} servers={servers} onClose={() => setTaskDrawer(null)} />
          : <TaskDetail taskId={taskDrawer} mode={mode} servers={servers} onClose={() => setTaskDrawer(null)}
              onMode={setMode} onStart={open} starting={busy === taskDrawer} />
      )}
      {ask && (
        <Confirm danger={ask.kind === "delete"} busy={!!busy}
          title={ask.kind === "reset" ? "重置这个对话？" : ask.ids.length > 1 ? `删除 ${ask.ids.length} 个对话？` : "删除这个对话？"}
          confirmLabel={ask.kind === "reset" ? "重置" : "删除"}
          onCancel={() => setAsk(null)} onConfirm={() => act(ask.kind, ask.ids)}>
          {ask.kind === "reset" ? "重新建库，Agent 的上下文会清空。" : "对话记录和它的库会一起删掉，无法恢复。"}
        </Confirm>
      )}
      {log && chat && <Transcript chat={chat} focus={log.focus} onClose={() => setLog(null)} />}
    </div>
  );
}
