"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  checkChat, createChat, deleteChat, getChat, gymStatus, listChats, listEnvs, resetChat, streamChat,
  type Call, type Chat as ChatT, type ChatEvent, type ChatMessage, type ChatSummary, type Env, type GymServer,
} from "@/lib/api";
import ModelPicker, { useModelChoice } from "./ModelPicker";
import Markdown from "./Markdown";
import Icon from "./Icon";
import Nav from "./Nav";
import s from "./Chat.module.css";

/* 对话：在一个 gym 环境（专属的库 + 用户身份）里和 Agent 多轮对话。
   左边会话列表；中间对话，每条回答上方是这一轮调过的工具（参数、结果可展开）；库一直保留到重置或删除。 */

type Assistant = Extract<ChatMessage, { role: "assistant" }>;
type LiveCall = Call & { pending?: boolean };
type Live = { text: string; calls: LiveCall[]; step: number; started: number; error: string };

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const ago = (at: string) => {
  const d = (Date.now() - new Date(at).getTime()) / 1000;
  if (d < 60) return "刚刚";
  if (d < 3600) return `${Math.floor(d / 60)} 分钟前`;
  if (d < 86400) return `${Math.floor(d / 3600)} 小时前`;
  return new Date(at).toLocaleDateString();
};
const fmt = (v: unknown) => (typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v) ?? "null");

function setUrl(id: string) {
  const url = id ? `/?chat=${id}` : "/";
  if (window.location.pathname + window.location.search !== url) window.history.replaceState(null, "", url);
}

export default function Chat() {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chat, setChat] = useState<ChatT | null>(null);
  const [chatId, setChatId] = useState("");
  const [envs, setEnvs] = useState<Env[]>([]);
  const [servers, setServers] = useState<GymServer[]>([]);
  const [domain, setDomain] = useState("hr");
  const [envId, setEnvId] = useState("");
  const [input, setInput] = useState("");
  const [live, setLive] = useState<Live | null>(null);
  const [busy, setBusy] = useState("");          // creating | reset | check | delete
  const [err, setErr] = useState("");
  const [now, setNow] = useState(0);
  const { models, model, choose } = useModelChoice();
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const refreshList = useCallback(() => listChats().then(setChats).catch(() => undefined), []);

  useEffect(() => {
    refreshList();
    listEnvs().then(setEnvs).catch(e => setErr(String(e)));
    gymStatus().then(setServers).catch(() => setServers([]));
    const id = new URLSearchParams(window.location.search).get("chat");
    if (id) setChatId(id);
  }, [refreshList]);

  useEffect(() => {
    setUrl(chatId);
    if (!chatId) { setChat(null); return; }
    let stale = false;
    getChat(chatId).then(c => {
      if (stale) return;
      setChat(c);
      setInput(c.draft || "");
    }).catch(e => { if (!stale) { setErr(String(e instanceof Error ? e.message : e)); setChatId(""); } });
    return () => { stale = true; };
  }, [chatId]);

  // 跟着新内容滚到底
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat?.messages.length, live?.calls.length, live?.step, chatId]);

  // 运行中每秒刷新计时
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [live]);

  // 输入框随内容长高
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [input, chat?.id]);

  const domains = useMemo(() => [...new Set(envs.map(e => e.domain))], [envs]);
  const domainEnvs = useMemo(() => envs.filter(e => e.domain === domain), [envs, domain]);
  useEffect(() => { setEnvId(domainEnvs[0]?.env_id ?? ""); }, [domainEnvs]);
  const serverUp = (name: string) => servers.find(x => x.server === name)?.up;

  async function start() {
    if (!envId || busy) return;
    setBusy("creating"); setErr("");
    try {
      const c = await createChat({ env_id: envId }, model);
      setChat(c); setChatId(c.id); setInput("");
      refreshList();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); }
    setBusy("");
  }

  function onEvent(e: ChatEvent) {
    setLive(prev => {
      if (!prev) return prev;
      const l = { ...prev };
      switch (e.type) {
        case "turn": l.step = e.turn; break;
        case "tool_start":
          l.calls = [...l.calls, { seq: e.seq, turn: e.turn, tool: e.tool, args: e.args, ok: true, ms: 0, result: "", pending: true }];
          break;
        case "tool_end":
          l.calls = l.calls.map(c => c.seq === e.seq ? { ...c, ok: e.ok, ms: e.ms, result: e.preview, pending: false } : c);
          break;
        case "error": l.error = e.message; break;
      }
      return l;
    });
    if (e.type === "message") {
      setChat(c => c && { ...c, messages: [...c.messages, e.message] });
    }
  }

  async function sendMessage() {
    const text = input.trim();
    if (!chat || !text || live) return;
    setErr("");
    setInput("");
    setChat(c => c && { ...c, draft: "", messages: [...c.messages, { role: "user", text, at: new Date().toISOString() }] });
    setLive({ text, calls: [], step: 0, started: Date.now(), error: "" });
    const ctrl = new AbortController();
    abort.current = ctrl;
    let failed = "";
    try {
      await streamChat(chat.id, text, model, e => {
        if (e.type === "error") failed = e.message;
        onEvent(e);
      }, ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted) failed = String(e instanceof Error ? e.message : e);
    }
    abort.current = null;
    setLive(null);
    if (failed) setErr(failed);
    // 换成服务端保存的版本（工具结果不截断）
    getChat(chat.id).then(setChat).catch(() => undefined);
    refreshList();
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  }

  async function act(kind: "reset" | "check" | "delete") {
    if (!chat || busy || live) return;
    if (kind === "delete" && !window.confirm("删除这个会话？库会一起删掉。")) return;
    setBusy(kind); setErr("");
    try {
      if (kind === "reset") setChat(await resetChat(chat.id));
      if (kind === "check") {
        const checks = await checkChat(chat.id);
        setChat(c => c && { ...c, checks });
      }
      if (kind === "delete") {
        await deleteChat(chat.id);
        setChatId("");
      }
      refreshList();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); }
    setBusy("");
  }

  const fromTask = !!chat?.source.task_id;

  return (
    <div className={s.app}>
      <header className={s.top}>
        <Nav />
        <span className={s.grow} />
        <ModelPicker models={models} value={model} onChange={choose} disabled={!!live} />
      </header>

      <aside className={s.side}>
        <button className={s.newChat} onClick={() => setChatId("")}>+ 新对话</button>
        <ul className={s.list}>
          {chats.map(c => (
            <li key={c.id}>
              <button className={c.id === chatId ? s.rowOn : s.row} onClick={() => setChatId(c.id)}>
                <span className={s.rowTitle}>{c.title || "新对话"}</span>
                <span className={s.rowMeta}>
                  <i className={c.live ? s.dotOk : s.dot} title={c.live ? "环境在线" : "环境已失效"} />
                  <em>{c.domain}</em>
                  {c.source.task_id && <span>题目</span>}
                  <span>{c.turns} 轮</span>
                  <span className={s.grow} />
                  <span>{ago(c.updated_at)}</span>
                </span>
              </button>
            </li>
          ))}
          {chats.length === 0 && <li className={s.none}>还没有对话</li>}
        </ul>
      </aside>

      <main className={s.main}>
        {err && <div className={s.err} onClick={() => setErr("")}>{err}</div>}

        {!chatId ? (
          <div className={s.pick}>
            <h2>在哪个环境里对话？</h2>
            <p className={s.hint}>每个对话有一个专属的库，从种子数据新建，Agent 用这个环境的全部工具，以下面的用户身份操作。库保留到你重置或删除对话。</p>
            <div className={s.chips}>
              {domains.map(d => (
                <button key={d} className={d === domain ? s.chipOn : s.chip} onClick={() => setDomain(d)}>{d}</button>
              ))}
            </div>
            <ul className={s.envs}>
              {domainEnvs.map(e => (
                <li key={e.env_id}>
                  <button className={e.env_id === envId ? s.envOn : s.env} onClick={() => setEnvId(e.env_id)}>
                    {e.servers.map(x => (
                      <span key={x.server} className={s.envLine}>
                        <i className={serverUp(x.server) ? s.dotOk : s.dotBad} title={serverUp(x.server) ? "服务在线" : "服务离线"} />
                        <code>{x.server}</code>
                        <span className={s.who}>{x.identity || "—"}</span>
                        <small>{x.seed}</small>
                      </span>
                    ))}
                    <small className={s.envUse}>{e.tasks} 道题用这个环境</small>
                  </button>
                </li>
              ))}
            </ul>
            <div className={s.pickFoot}>
              <button className={s.primary} onClick={start} disabled={!envId || !!busy}>
                {busy === "creating" ? "建库中…" : "开始对话"}
              </button>
              <small className={s.hint}>也可以在“评测”里打开一道题，用它的规则、库和工具对话，随时检查。</small>
            </div>
          </div>
        ) : !chat ? (
          <div className={s.empty}>加载中…</div>
        ) : (
          <>
            <section className={s.head}>
              <div className={s.headMain}>
                <b className={s.title}>{chat.title}</b>
                <div className={s.tags}>
                  <span className={s.tag}>{chat.domain}</span>
                  {chat.servers.map(x => (
                    <span key={x.server} className={s.tag} title={`${x.server} · 种子库 ${x.seed}`}>{x.identity || x.server}</span>
                  ))}
                  <span className={chat.live ? s.tagOk : s.tagWarn}>{chat.live ? "环境在线" : "环境已失效"}</span>
                  <details className={s.pop}>
                    <summary>工具 {chat.tools.length}</summary>
                    <div className={s.popBody}>{chat.tools.map(t => <code key={t}>{t}</code>)}</div>
                  </details>
                  <details className={s.pop}>
                    <summary>领域规则</summary>
                    <pre className={s.popBody}>{chat.system_prompt}</pre>
                  </details>
                  {fromTask && <a className={s.tag} href="/eval" title={chat.source.task_id}>题目 {chat.source.task_id!.slice(-8)}</a>}
                </div>
              </div>
              <div className={s.actions}>
                {fromTask && <button onClick={() => act("check")} disabled={!!busy || !!live || !chat.live}>{busy === "check" ? "检查中…" : "检查"}</button>}
                <button onClick={() => act("reset")} disabled={!!busy || !!live} title="删库重建，Agent 不再记得之前的对话">
                  {busy === "reset" ? "重建中…" : "重置环境"}
                </button>
                <button onClick={() => act("delete")} disabled={!!busy || !!live}>删除</button>
              </div>
            </section>

            {chat.checks && (
              <section className={s.checks}>
                <b className={chat.checks.passed ? s.pass : s.fail}>{chat.checks.passed ? "检查全部通过" : "检查未通过"}</b>
                <small>{chat.checks.checks.filter(c => c.passed).length}/{chat.checks.checks.length} · {new Date(chat.checks.at).toLocaleTimeString()}</small>
                <ul>
                  {chat.checks.checks.map((c, i) => (
                    <li key={i}>
                      <i className={c.passed ? s.dotOk : s.dotBad} />
                      <span>{c.name}</span>
                      <code>期望 {c.how === "equals" ? "" : `${c.how} `}{fmt(c.expected)}</code>
                      <code className={c.passed ? "" : s.bad}>实际 {c.error ? c.error : fmt(c.actual)}</code>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <div className={s.thread} ref={scroller}>
              <div className={s.inner}>
                {chat.messages.length === 0 && !live && (
                  <div className={s.empty}>
                    {fromTask ? "题目指令已经填在输入框里，可以直接发送，也可以先改一改。" : "说点什么。比如：我是谁？我能做哪些操作？"}
                  </div>
                )}
                {chat.messages.map((m, i) =>
                  m.role === "user" ? (
                    <div key={i} className={s.user}><p>{m.text}</p></div>
                  ) : m.role === "event" ? (
                    <div key={i} className={s.event}><span>{m.text}</span></div>
                  ) : (
                    <AssistantMsg key={i} m={m} />
                  ),
                )}
                {live && (
                  <div className={s.assistant}>
                    <Calls calls={live.calls} />
                    <div className={s.thinking}>
                      <i className={s.spin} />
                      {live.calls.some(c => c.pending) ? "执行工具…" : "思考中…"}
                      <small>{secs((now || Date.now()) - live.started)}</small>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className={s.composer}>
              <div className={s.inputBox}>
                <textarea ref={box} rows={1} value={input} onChange={e => setInput(e.target.value)} onKeyDown={onKey}
                  disabled={!chat.live} placeholder={chat.live ? "发消息（Enter 发送，Shift+Enter 换行）" : "环境已失效（后端重启过），先重置环境"} />
                {live ? (
                  <button className={s.send} onClick={() => abort.current?.abort()} title="停止观看（这一轮会在后台跑完）"><Icon name="stop" size={16} /></button>
                ) : (
                  <button className={s.send} onClick={sendMessage} disabled={!input.trim() || !chat.live} title="发送">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 19V5M5 12l7-7 7 7" /></svg>
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function AssistantMsg({ m }: { m: Assistant }) {
  const tokens = m.tokens ? `${((m.tokens.prompt + m.tokens.output) / 1000).toFixed(1)}k tokens` : "";
  return (
    <div className={s.assistant}>
      <Calls calls={m.calls} />
      {m.text && <Markdown text={m.text} />}
      {m.error && <div className={s.err}>{m.error}</div>}
      <small className={s.meta}>
        {[m.model.split("/").pop(), m.calls.length ? `${m.calls.length} 次工具调用` : "", secs(m.ms), tokens,
          m.cost != null ? `$${m.cost.toFixed(4)}` : ""].filter(Boolean).join(" · ")}
      </small>
    </div>
  );
}

function Calls({ calls }: { calls: LiveCall[] }) {
  if (!calls.length) return null;
  return (
    <ol className={s.calls}>
      {calls.map(c => (
        <li key={c.seq} className={c.pending ? s.callPending : c.ok ? "" : s.callErr}>
          <details>
            <summary>
              <i className={c.pending ? s.dot : c.ok ? s.dotOk : s.dotBad} />
              <code className={s.tool}>{c.tool}</code>
              <code className={s.args}>{JSON.stringify(c.args)}</code>
              <small>{c.pending ? "…" : `${c.ms}ms`}</small>
            </summary>
            <pre>{JSON.stringify(c.args, null, 2)}</pre>
            <pre className={s.result}>{c.result || (c.pending ? "执行中…" : "")}</pre>
          </details>
        </li>
      ))}
    </ol>
  );
}
