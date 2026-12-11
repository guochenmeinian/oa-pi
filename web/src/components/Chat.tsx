"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Link from "next/link";
import {
  confirmChat, createChat, deleteChat, getChat, gymStatus, listChats, listEnvs, setIdentity, startTask, streamChat,
  type AssistantMessage, type Chat as ChatT, type ChatEvent, type ChatSummary, type EnvInfo, type GymServer,
  type Identity, type TaskUser,
} from "@/lib/api";
import { fmtMs, num } from "@/lib/tools";
import Avatar, { userLabel, userSeed } from "./Avatar";
import Confirm from "./Confirm";
import EnvPanel, { type PanelJump, type PanelTab } from "./EnvPanel";
import Icon from "./Icon";
import Markdown from "./Markdown";
import Mascot from "./Mascot";
import ModelPicker, { useModelChoice } from "./ModelPicker";
import RunTrace, { stepsOf, type Step } from "./RunTrace";
import Sidebar from "./Sidebar";
import TaskDetail from "./TaskDetail";
import TaskPicker from "./TaskPicker";
import TeamTrace, { delegationsOf, orchestratorSteps, type LiveDelegation, type PendingConfirm } from "./TeamTrace";
import Transcript from "./Transcript";
import styles from "./Chat.module.css";

/* 对话 = 一个环境会话。
 *   左：新对话、评测和最近的会话。只有一个环境：一家公司，员工登录 HR / ITSM / CSM / Calendar 四个系统
 *   中：对话流。可以直接提问，也可以“选一道基准题”（按题目重建库）
 *   右：环境面板——数据（表、行、每轮改动）、检查（做题时的 verifiers）、题目
 * 点开一个环境只是草稿（不建库、不存会话），第一次发送或选题时才真正创建。 */

/** 只有一个环境：公司（HR、ITSM、CSM、日历四个系统，同一批员工） */
const HQ = "hq";

/** 进行中的一轮。team：steps 是调度的步骤，dels 是各次分派（业务 agent 的步骤在里面），confirms 是等你答复的写操作 */
type Pending = { steps: Step[]; started: number; final: AssistantMessage | null; after: string; team: boolean;
  dels: LiveDelegation[]; confirms: PendingConfirm[] };
const blank = (started: number, team: boolean, after = ""): Pending =>
  ({ steps: [], started, final: null, after, team, dels: [], confirms: [] });
type Draft = { domain: string; identity: number };

/** 公司员工在各系统的角色：HR admin · ITSM admin · CSM admin（停用的系统标出来） */
const SYSTEM_LABEL: Record<string, string> = { hr: "HR", itsm: "ITSM", csm: "CSM" };
const rolesOf = (x?: Identity) => (x?.roles
  ? Object.entries(SYSTEM_LABEL).map(([k, l]) => `${l} ${x.roles![k as "hr"] ?? "—"}${x.inactive?.includes(k) ? "（停用）" : ""}`).join(" · ")
  : "");

function setUrl(id: string) {
  const url = id ? `/?chat=${id}` : "/";
  if (window.location.pathname + window.location.search !== url) window.history.replaceState(null, "", url);
}

/* ---------- 一轮回答：执行过程（逐步）→ 答案（流式）→ 库的改动、verifiers ---------- */
export function AssistantTurn({ m, steps, team, dels = [], confirms, live, pendingSince, after, onLog, onGrow, onChange, onChecks, onConfirm }: {
  m: AssistantMessage | null;          // null = 还在跑
  steps: Step[];
  team?: boolean;                      // 调度 + 业务 agent
  dels?: LiveDelegation[];
  confirms?: PendingConfirm[];
  onConfirm?: (id: string, approve: boolean, all?: boolean) => void;
  live: boolean;
  pendingSince?: number;
  after?: string;                      // 模型答完之后在做的事（比对库、跑 verifiers）
  onLog: () => void;
  onGrow: () => void;
  onChange: () => void;                // 点改动标记：在右侧“改动”里展开这一轮
  onChecks: () => void;
}) {
  const done = !!m;
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (done) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [done]);

  const last = steps[steps.length - 1];
  const streaming = !done && last && !last.toolNames.length ? last.text : "";
  useEffect(() => { if (streaming) onGrow(); }, [streaming, onGrow]);

  const calls = [...steps, ...dels.flatMap(d => d.steps)].flatMap(s => s.calls);
  const errors = calls.filter(c => !c.pending && !c.ok).length;
  const mood = !done ? "think" : m.error ? "sorry" : "happy";
  const elapsed = done ? m.ms : now - (pendingSince ?? now);
  const changed = m?.changes ?? [];
  const passN = m?.checks ? m.checks.checks.filter(c => c.passed).length : 0;

  return (
    <article className={`${styles.answer} ${m?.error ? styles.answerError : ""}`}>
      <div className={styles.answerHead}>
        <span className={styles.answerMark}><Mascot size={22} mood={mood} /></span>
        {!done ? <span className={styles.thinking}>{after || (confirms?.length ? "等你确认" : streaming ? "正在回答" : "正在处理")}</span>
          : m.error ? <span className={`${styles.badge} ${styles.badgeWarn}`}><Icon name="alert" size={12} />运行出错</span>
          : errors ? <span className={`${styles.badge} ${styles.badgeWarn}`}>{errors} 次工具调用出错</span>
          : null}
      </div>

      {team
        ? <TeamTrace steps={steps} delegations={dels} confirms={confirms} decided={m?.confirmations} done={done} live={live}
            elapsed={elapsed} onGrow={onGrow} onConfirm={onConfirm} />
        : <RunTrace steps={steps} done={done} live={live} elapsed={elapsed} onGrow={onGrow} />}

      {!done && streaming && <div className={styles.answerBody}><Markdown text={streaming} /><i className={styles.caret} /></div>}
      {done && (
        <div className={live ? "" : styles.reveal}>
          {m.text && <div className={styles.answerBody}><Markdown text={m.text} /></div>}
          {m.error && <div className={styles.errBox}>{m.error}</div>}
          {(changed.length > 0 || m.checks) && (
            <div className={styles.effects}>
              {changed.map(c => (
                <button key={`${c.server}/${c.table}`} className={styles.effect} onClick={onChange}>
                  <Icon name="table" size={12} /><code>{c.table}</code>
                  {c.counts.added > 0 && <em className={styles.add}>+{c.counts.added}</em>}
                  {c.counts.changed > 0 && <em className={styles.mod}>~{c.counts.changed}</em>}
                  {c.counts.removed > 0 && <em className={styles.del}>−{c.counts.removed}</em>}
                </button>
              ))}
              {m.checks && (
                <button className={`${styles.effect} ${m.checks.passed ? styles.effectOk : styles.effectBad}`} onClick={onChecks}>
                  <Icon name={m.checks.passed ? "check" : "alert"} size={12} />verifiers {passN}/{m.checks.checks.length}
                </button>
              )}
            </div>
          )}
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

/* ---------- session id：显示前 8 位，点一下复制完整的 ---------- */
function SessionId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button className={styles.sid} title={`session ${id}（点击复制）`}
      onClick={async () => { await navigator.clipboard.writeText(id); setCopied(true); setTimeout(() => setCopied(false), 1200); }}>
      {copied ? <><Icon name="check" size={11} />已复制</> : <>session {id.slice(0, 8)}</>}
    </button>
  );
}

/* ---------- 身份切换：环境里出现过的用户 ---------- */
function IdentityMenu({ user, current, locked, env, disabled, onPick }: {
  user?: TaskUser; current: number; locked: boolean; env?: EnvInfo; disabled: boolean; onPick: (i: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  const fixed = locked || !env || env.identities.length < 2;
  return (
    <div className={styles.who} ref={ref}>
      <button className={styles.whoBtn} onClick={() => !fixed && setOpen(v => !v)} disabled={disabled} data-fixed={fixed || undefined}
        title={locked ? "做题时身份由题目决定" : "切换身份"}>
        <Avatar seed={userSeed(user)} size={22} />
        <span>{userLabel(user) || "未知用户"}</span>
        {!fixed && <Icon name="arrow" size={12} className={styles.chevDown} />}
      </button>
      {open && env && (
        <div className={styles.whoPop} role="menu">
          {env.identities.map(x => (
            <button key={x.index} className={x.index === current ? styles.whoOn : ""}
              onClick={() => { setOpen(false); if (x.index !== current) onPick(x.index); }}>
              <Avatar seed={userSeed(x.user)} size={26} />
              <span><b>{x.user?.name || x.user?.email || "未知用户"}</b>{x.user?.name && x.user.email && <small>{x.user.email}</small>}
                {x.roles && <small>{rolesOf(x)}</small>}</span>
              {x.tasks > 0 && <small className={styles.whoCount}>{x.tasks} 道题</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Chat() {
  const [envs, setEnvs] = useState<EnvInfo[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chat, setChat] = useState<ChatT | null>(null);
  const [chatId, setChatId] = useState("");
  const [draft, setDraft] = useState<Draft | null>({ domain: HQ, identity: 0 });   // 新对话：还没发消息
  const [opening, setOpening] = useState("");                  // 草稿里第一条消息：会话建好之前先显示出来
  const [servers, setServers] = useState<GymServer[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState("");                         // 正在开的 task id，或 delete / identity
  const [err, setErr] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [panelOpen, setPanelOpen] = useState(true);
  const [panelTab, setPanelTab] = useState<PanelTab>("changes");
  const [jump, setJump] = useState<PanelJump | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [taskDrawer, setTaskDrawer] = useState<{ id: string; start: boolean } | null>(null);
  const [ask, setAsk] = useState<{ ids: string[] } | null>(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [log, setLog] = useState<{ focus: number | null } | null>(null);
  const { models, model, choose } = useModelChoice();
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const adopted = useRef("");                                  // 刚由草稿建出的会话：已经在手上，不用再拉

  const refreshList = useCallback(() => listChats().then(setChats).catch(() => undefined), []);
  useEffect(() => {
    refreshList();
    listEnvs().then(setEnvs).catch(e => setErr(String(e instanceof Error ? e.message : e)));
    gymStatus().then(setServers).catch(() => setServers([]));
    const q = new URLSearchParams(window.location.search);
    const id = q.get("chat"), run = q.get("run");
    // 评测运行的回放在评测页
    if (run) { window.location.replace(`/eval?replay=${run}`); return; }
    if (id) { setChatId(id); setDraft(null); }
  }, [refreshList]);

  useEffect(() => { setUrl(chatId); }, [chatId]);

  useEffect(() => {
    if (chatId && adopted.current === chatId) { adopted.current = ""; return; }
    setPending(null); setJump(null);
    if (!chatId) { setChat(null); return; }
    let stale = false;
    getChat(chatId).then(c => {
      if (stale) return;
      setChat(c); setInput(c.draft || "");
      setPanelTab(c.task_id ? "checks" : "changes");
      setTimeout(() => inputRef.current?.focus(), 0);
    }).catch(e => { if (!stale) { setErr(String(e instanceof Error ? e.message : e)); home(); } });
    return () => { stale = true; };
  }, [chatId]);

  // 只有停在底部附近时才跟随新内容滚动；用户往上翻了就不打扰
  const stick = useRef(true);
  const onScroll = useCallback(() => {
    const el = listRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }, []);
  const scrollDown = useCallback(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, []);
  useEffect(() => { scrollDown(); }, [chat?.messages.length, scrollDown]);
  useEffect(() => { stick.current = true; }, [chatId]);
  useEffect(() => {
    const el = inputRef.current;
    if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 200)}px`; }
  }, [input, chat?.id]);

  const home = useCallback(() => {
    setChatId(""); setChat(null); setDraft({ domain: HQ, identity: 0 });
    setTimeout(() => inputRef.current?.focus(), 0);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest("input, textarea, select");
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); home(); }
      else if (e.key === "/" && !typing && (chat || draft)) { e.preventDefault(); inputRef.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [home, chat, draft]);

  const domain = chat?.domain ?? draft?.domain ?? "";
  const env = useMemo(() => envs.find(e => e.domain === domain), [envs, domain]);
  const draftWho = draft ? env?.identities.find(x => x.index === draft.identity) : undefined;
  const draftUser = draftWho?.user;
  const user = chat ? chat.user : draftUser;

  /** 新对话：只是草稿，发第一条消息时才建库、存会话 */
  function newChat() {
    if (pending) return;
    setErr(""); setOpening("");
    home();
  }
  const openChat = (id: string) => { setDraft(null); setChatId(id); };

  /** 在当前会话里开始一道题；不在会话里就直接开一个这道题的会话 */
  async function doTask(taskId: string) {
    if (busy) return;
    setBusy(taskId); setErr("");
    try {
      const c = chat ? await startTask(chat.id, taskId)
        : await createChat({ task_id: taskId }, model);
      setTaskDrawer(null); setPickerOpen(false); setDraft(null);
      if (chat && c.id === chat.id) {
        setChat(c); setInput(c.draft || ""); setPanelTab("checks"); setJump(null);
        setTimeout(() => inputRef.current?.focus(), 0);
      } else setChatId(c.id);
      refreshList();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); }
    setBusy("");
  }

  async function changeIdentity(i: number) {
    if (draft && !chat) { setDraft({ ...draft, identity: i }); return; }
    if (!chat || busy || pending) return;
    setBusy("identity"); setErr("");
    try { setChat(await setIdentity(chat.id, i)); refreshList(); } catch (e) { setErr(String(e instanceof Error ? e.message : e)); }
    setBusy("");
  }

  async function send(forced?: string) {
    const text = (forced ?? input).trim();
    if (!text || pending || (!chat && !draft)) return;
    setErr(""); setInput("");
    stick.current = true;
    const started = Date.now();
    let target = chat;
    if (!target) {                                         // 草稿：现在才建库、存会话
      setOpening(text);
      setPending(blank(started, true, "正在建环境"));
      try {
        target = await createChat({ domain: draft!.domain, identity: draft!.identity }, model);
      } catch (e) {
        setErr(String(e instanceof Error ? e.message : e));
        setPending(null); setOpening(""); setInput(text);
        return;
      }
      adopted.current = target.id;
      setDraft(null); setChatId(target.id); setOpening("");
      setPanelTab("changes");
    }
    const c0 = target;
    setChat({ ...c0, draft: "", messages: [...c0.messages, { role: "user", text, at: new Date().toISOString() }] });
    setPending(blank(started, true));
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let failed = "";
    // 事件带 delegation（d1、d2…）就是某个业务 agent 的，落到那次分派的步骤里；否则是调度 / 单 agent 的
    const onSteps = (p: Pending, who: string | undefined, f: (steps: Step[]) => Step[]): Pending =>
      who?.endsWith(".check")   // 检查 agent：挂在它检查的那次分派下面
        ? { ...p, dels: p.dels.map(d => (`${d.id}.check` === who ? { ...d, check: f(d.check ?? []) } : d)) }
        : who && who !== "main"
        ? { ...p, dels: p.dels.map(d => (d.id === who ? { ...d, steps: f(d.steps) } : d)) }
        : { ...p, steps: f(p.steps) };
    const at = (n: number, f: (s: Step) => Step) => (steps: Step[]) => steps.map(s => (s.n === n ? f(s) : s));
    const onEvent = (e: ChatEvent) => {
      setPending(p => {
        if (!p) return p;
        switch (e.type) {
          case "step_start": return onSteps(p, e.delegation, st => [...st, { n: e.step, text: "", toolNames: [], calls: [], done: false }]);
          case "text": return onSteps(p, e.delegation, at(e.step, s => ({ ...s, text: s.text + e.delta })));
          case "step_end": return onSteps(p, e.delegation, at(e.step, s => ({ ...s, done: true, toolNames: e.toolCalls, usage: e.usage })));
          case "tool_start": return onSteps(p, e.delegation, st => {
            const n = st.some(s => s.n === e.turn) ? e.turn : st[st.length - 1]?.n;
            return at(n, s => ({ ...s, calls: [...s.calls, { seq: e.seq, turn: n, tool: e.tool, args: e.args, ok: true, ms: 0, result: "", pending: true,
              agent: e.agent, delegation: e.delegation }] }))(st);
          });
          case "tool_end": return onSteps(p, e.delegation, st => st.map(s => ({ ...s,
            calls: s.calls.map(c => c.seq === e.seq ? { ...c, ok: e.ok, ms: e.ms, result: e.preview, pending: false } : c) })));
          case "delegate_start":
            return { ...p, dels: [...p.dels, { id: e.id, agent: e.agent, step: e.step, task: e.task, context: e.context, steps: [] }] };
          case "delegate_end":
            return { ...p, dels: p.dels.map(d => d.id === e.id ? { ...d, status: e.status, summary: e.summary, facts: e.facts, question: e.question, ms: e.ms } : d) };
          case "confirm":
            return { ...p, confirms: [...p.confirms, { id: e.id, tool: e.tool, args: e.args, agent: e.agent, delegation: e.delegation }] };
          case "confirm_end": return { ...p, confirms: p.confirms.filter(c => c.id !== e.id) };
          case "status": return e.stage === "verify" ? { ...p, after: "跑 verifiers" } : p;
          case "message": return { ...p, final: e.message };
          default: return p;
        }
      });
      if (e.type === "error") failed = e.message;
    };
    try {
      await streamChat(c0.id, text, model, onEvent, ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted) failed = String(e instanceof Error ? e.message : e);
    }
    abortRef.current = null;
    if (failed) setErr(failed);
    try { setChat(await getChat(c0.id)); } catch { /* 留着本地的 */ }
    setPending(null);
    refreshList();
  }

  /** 答复一次写操作确认；确认框在后端发 confirm_end 时消失 */
  async function answerConfirm(id: string, approve: boolean, all = false) {
    if (!chat) return;
    setPending(p => p && { ...p, confirms: p.confirms.map(c => (c.id === id ? { ...c, answering: true } : c)) });
    try { await confirmChat(chat.id, id, approve, all); } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
      setPending(p => p && { ...p, confirms: p.confirms.filter(c => c.id !== id) });
    }
  }

  /** 停止：断开连接；还在等确认的写操作一并拒绝，免得后端那一轮一直等到超时 */
  function stop() {
    if (chat) for (const c of pending?.confirms ?? []) confirmChat(chat.id, c.id, false).catch(() => undefined);
    abortRef.current?.abort();
  }

  function onComposerKey(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  }

  async function remove(ids: string[]) {
    if (!ids.length || busy || pending) return;
    setBusy("delete"); setErr("");
    const res = await Promise.allSettled(ids.map(id => deleteChat(id)));
    const failed = res.filter(r => r.status === "rejected").length;
    if (failed) setErr(`${failed} 个会话删除失败`);
    if (ids.includes(chatId)) home();
    setPicked(new Set()); setPicking(false);
    refreshList();
    setBusy(""); setAsk(null);
  }
  const togglePick = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const showChange = useCallback((turn: number) => {
    setPanelOpen(true); setPanelTab("changes"); setJump(j => ({ tab: "changes", turn, n: (j?.n ?? 0) + 1 }));
  }, []);
  const showChecks = useCallback(() => { setPanelOpen(true); setPanelTab("checks"); }, []);

  const hasMessages = !!pending || !!chat?.messages.some(m => m.role !== "event");
  const pendingIdx = chat ? chat.messages.length : 1;
  const placeholder = chat?.task_id ? "发送题目指令，或自己提问" : `以 ${userLabel(user) || "当前身份"} 的身份提问`;
  const active = !!chat || !!draft;

  return (
    <div className={`${styles.app} ${sidebarOpen ? "" : styles.appCollapsed}`}>
      <Sidebar open={sidebarOpen} onToggle={() => setSidebarOpen(v => !v)} servers={servers} nav={<>
          <button onClick={newChat} disabled={!!pending} className={!chat ? styles.envOn : ""}>
            <Icon name="plus" size={16} />新对话
          </button>
          <Link href="/eval" className={styles.evalLink}><Icon name="chart" size={16} />评测</Link>
        </>}>
        <div className={styles.history}>
          <div className={styles.historyTitle}>
            <span>最近</span>
            {chats.length > 0 && (picking
              ? <button onClick={() => setPicked(picked.size === chats.length ? new Set() : new Set(chats.map(c => c.id)))}>
                  {picked.size === chats.length ? "全不选" : "全选"}</button>
              : <button onClick={() => setPicking(true)}>选择</button>)}
          </div>
          {chats.length === 0 && <div className={styles.historyEmpty}>还没有会话</div>}
          {chats.map(c => (
            <div key={c.id}
              className={`${styles.historyItem} ${c.id === chatId && !picking ? styles.historyActive : ""} ${picking && picked.has(c.id) ? styles.historyPicked : ""}`}
              onClick={() => (picking ? togglePick(c.id) : openChat(c.id))} title={`session ${c.id}`}>
              {picking
                ? <i className={`${styles.check} ${picked.has(c.id) ? styles.checkOn : ""}`}>{picked.has(c.id) && <Icon name="check" size={11} />}</i>
                : <Icon name="chat" size={15} className={styles.historyIcon} />}
              <span>{c.title || "新对话"}</span>
              {c.task_id && <i className={styles.taskDot} title="在做基准题" />}
              {!picking && <button aria-label="删除会话" onClick={e => { e.stopPropagation(); setAsk({ ids: [c.id] }); }}><Icon name="trash" size={14} /></button>}
            </div>
          ))}
        </div>
        {picking && (
          <div className={styles.pickBar}>
            <button onClick={() => { setPicking(false); setPicked(new Set()); }}>取消</button>
            <button className={styles.pickDelete} disabled={!picked.size} onClick={() => setAsk({ ids: [...picked] })}>
              <Icon name="trash" size={14} />删除{picked.size ? ` ${picked.size} 个` : ""}
            </button>
          </div>
        )}
      </Sidebar>

      <section className={styles.main}>
        <header className={styles.header}>
          {active ? (
            <>
              <IdentityMenu user={user} current={chat ? chat.identity : draft!.identity} locked={!!chat?.task_id} env={env}
                disabled={!!busy || !!pending} onPick={changeIdentity} />
              {chat?.task_id && (
                <button className={styles.taskTag} onClick={() => { setPanelOpen(true); setPanelTab("task"); }} title={chat.prompt}>
                  <Icon name="flag" size={12} />{chat.source === "custom" ? "自定义题" : "基准题"} <code>{chat.task_id.slice(-8)}</code>
                </button>
              )}
              {chat && <SessionId id={chat.id} />}
            </>
          ) : null}
          <span className={styles.grow} />
          {chat && (
            <>
              <button className={styles.iconBtn} onClick={() => setLog({ focus: null })} title="完整上下文" aria-label="完整上下文"><Icon name="layers" size={16} /></button>
              <button className={`${styles.iconBtn} ${panelOpen ? styles.iconOn : ""}`} onClick={() => setPanelOpen(v => !v)} title="环境面板" aria-label="环境面板">
                <Icon name="database" size={16} />
              </button>
            </>
          )}
        </header>

        {err && <div className={styles.toast} onClick={() => setErr("")}><Icon name="alert" size={14} />{err}</div>}

        <main className={`${styles.thread} ${!active ? styles.threadWide : hasMessages ? "" : styles.threadEmpty}`} ref={listRef} onScroll={onScroll}>
          {active && !hasMessages && (
            <div className={styles.hero}>
              <div className={styles.identity}>
                <div className={styles.idMain}>
                  <Avatar seed={userSeed(user)} size={40} />
                  <div>
                    <b>{userLabel(user) || "未知用户"}{user?.name && user.email ? <em> {user.email}</em> : null}</b>
                    <small>{rolesOf(env?.identities.find(x => x.user?.email === user?.email))}</small>
                  </div>
                </div>
                {chat && (
                  <div className={styles.idCaps}>
                    <span className={styles.capQuiet}>{chat.tools.length} 个工具</span>
                    {chat.task_id && <span className={styles.capQuiet}>{chat.verifiers.length} 个 verifier</span>}
                  </div>
                )}
              </div>
              {!chat?.task_id && (
                <div className={styles.startRow}>
                  <button className={styles.startBtn} onClick={() => inputRef.current?.focus()}>
                    <Icon name="chat" size={16} /><span><b>直接提问</b></span>
                  </button>
                  <button className={styles.startBtn} onClick={() => setPickerOpen(true)}>
                    <Icon name="flag" size={16} /><span><b>选一道基准题</b></span>
                  </button>
                </div>
              )}
            </div>
          )}

          {!chat && opening && <div className={styles.userRow}><div className={styles.userBubble}>{opening}</div></div>}
          {chat?.messages.map((m, i) => m.role === "user" ? (
            <div key={i} className={styles.userRow}><div className={styles.userBubble}>{m.text}</div></div>
          ) : m.role === "event" ? (
            !hasMessages ? null : (       // 还没开始对话时，开题 / 换身份 / 重置已经体现在上面的卡片里
              <div key={i} className={`${styles.event} ${m.kind === "task" ? styles.eventTask : ""}`}>
                <Icon name={m.kind === "task" ? "flag" : m.kind === "identity" ? "user" : "refresh"} size={12} />
                {m.text}{m.task_id && <code>{m.task_id.slice(-8)}</code>}
              </div>
            )
          ) : (
            <AssistantTurn key={i} m={m} live={false} team
              steps={orchestratorSteps(m)} dels={delegationsOf(m)}
              onLog={() => setLog({ focus: i })} onGrow={scrollDown} onChange={() => showChange(i)} onChecks={showChecks} />
          ))}
          {pending && (
            <AssistantTurn key={pendingIdx} m={pending.final} steps={pending.steps} live pendingSince={pending.started} after={pending.after}
              team={pending.team} dels={pending.dels} confirms={pending.confirms} onConfirm={answerConfirm}
              onLog={() => setLog({ focus: pendingIdx })} onGrow={scrollDown} onChange={() => showChange(pendingIdx)} onChecks={showChecks} />
          )}
        </main>

        {active && (
          <footer className={styles.composer}>
            <div className={styles.inputBox}>
              <div className={styles.field}>
                <textarea ref={inputRef} value={input} rows={1} onChange={e => setInput(e.target.value)} onKeyDown={onComposerKey}
                  placeholder={placeholder} />
              </div>
              <ModelPicker models={models} value={model} onChange={choose} disabled={!!pending} up />
              {pending
                ? <button className={styles.sendBtn} aria-label="停止" onClick={stop}><Icon name="stop" size={15} /></button>
                : <button className={styles.sendBtn} aria-label="发送" onClick={() => send()} disabled={!input.trim()}><Icon name="send" size={17} /></button>}
            </div>
            <p className={styles.footnote}>Enter 发送 · Shift+Enter 换行 · ⌘K 新对话</p>
          </footer>
        )}
      </section>

      {chat && panelOpen && (
        <EnvPanel chat={chat} tab={panelTab} onTab={setPanelTab} jump={jump}
          onChecks={checks => setChat(c => c && { ...c, checks })}
          onOpenTask={() => chat.task_id && setTaskDrawer({ id: chat.task_id, start: false })}
          onPick={() => setPickerOpen(true)} onClose={() => setPanelOpen(false)} />
      )}

      {pickerOpen && active && (
        <TaskPicker current={chat?.task_id ?? null}
          onPreview={id => setTaskDrawer({ id, start: true })} onClose={() => setPickerOpen(false)} />
      )}
      {taskDrawer && (
        <TaskDetail taskId={taskDrawer.id} servers={servers} onClose={() => setTaskDrawer(null)}
          onStart={taskDrawer.start ? doTask : undefined} starting={busy === taskDrawer.id}
          startLabel={chat?.task_id === taskDrawer.id ? "重新做这道题" : "做这道题"} />
      )}
      {ask && (
        <Confirm danger busy={!!busy}
          title={ask.ids.length > 1 ? `删除 ${ask.ids.length} 个会话？` : "删除这个会话？"}
          confirmLabel="删除" onCancel={() => setAsk(null)} onConfirm={() => remove(ask.ids)}>
          会话记录和它的库会一起删掉，无法恢复。
        </Confirm>
      )}
      {log && chat && <Transcript chat={chat} focus={log.focus} onClose={() => setLog(null)} />}
    </div>
  );
}
