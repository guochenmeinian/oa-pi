"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createChat, getRunChat, type AssistantMessage, type Chat } from "@/lib/api";
import { AssistantTurn } from "./Chat";
import EnvPanel, { type PanelTab } from "./EnvPanel";
import Icon from "./Icon";
import { stepsOf } from "./RunTrace";
import { delegationsOf, orchestratorSteps } from "./TeamTrace";
import Transcript from "./Transcript";
import cs from "./Chat.module.css";
import s from "./Eval.module.css";

/* 评测页里回放一次运行：上面是这次评测的结果（对错、检查、用量，上一题 / 下一题），
   下面和对话页同一套组件画出 Agent 的每一步，右边是检查和题目。只读。 */

const noop = () => undefined;

export default function RunReplay({ runId, record, order, model, onBack }: {
  runId: string;
  record: { title: string; href: string } | null;   // 属于哪次评测；null = 不属于任何评测记录
  order: string[];                                   // 那次评测里的运行，按列表顺序（上一题 / 下一题）
  model: string;
  onBack: () => void;
}) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<PanelTab>("checks");
  const [log, setLog] = useState<number | null | undefined>(undefined);
  const [opening, setOpening] = useState(false);
  const router = useRouter();

  useEffect(() => {
    setChat(null); setErr("");
    getRunChat(runId).then(setChat).catch(e => setErr(String(e instanceof Error ? e.message : e)));
  }, [runId]);

  const i = order.indexOf(runId);
  const prev = i > 0 ? order[i - 1] : "", next = i >= 0 && i < order.length - 1 ? order[i + 1] : "";
  const a = chat?.messages.find(m => m.role === "assistant") as AssistantMessage | undefined;
  const passed = chat?.checks?.passed ?? false;
  const nOk = chat?.checks?.checks.filter(c => c.passed).length ?? 0;
  const nAll = chat?.checks?.checks.length ?? 0;

  async function redo() {
    if (!chat?.task_id || opening) return;
    setOpening(true);
    try {
      const c = await createChat({ task_id: chat.task_id }, model);
      router.push(`/?chat=${c.id}`);
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); setOpening(false); }
  }

  return (
    <div className={s.replay}>
      <div className={s.replayMain}>
        <div className={s.replayHead}>
          <div className={s.replayNav}>
            <button className={s.back} onClick={onBack}><Icon name="arrow" size={13} className={s.backIcon} />{record ? record.title : "返回"}</button>
            <span className={s.grow} />
            {order.length > 1 && i >= 0 && (
              <span className={s.pager}>
                {prev ? <Link href={`/eval?replay=${prev}`} aria-label="上一题"><Icon name="arrow" size={13} className={s.backIcon} /></Link> : <span />}
                <small>{i + 1} / {order.length}</small>
                {next ? <Link href={`/eval?replay=${next}`} aria-label="下一题"><Icon name="arrow" size={13} /></Link> : <span />}
              </span>
            )}
          </div>
          {chat && (
            <div className={s.replayResult}>
              <span className={`${s.verdictBig} ${a?.error ? s.vErr : passed ? s.vOk : s.vBad}`}>{a?.error ? "出错" : passed ? "做对" : "做错"}</span>
              <span className={s.replayNums}>
                <b>检查 {nOk}/{nAll}</b>
                {a && <span>{a.calls.length} 次调用 · {(a.ms / 1000).toFixed(1)}s{a.cost ? ` · $${a.cost.toFixed(3)}` : ""} · {chat.model}</span>}
              </span>
              {chat.source === "custom" && <span className={s.tagCustom}>自定义</span>}
              <span className={s.grow} />
              <button className={s.ghostBtn} onClick={redo} disabled={opening}>{opening ? "建库中…" : "在对话里重做"}</button>
            </div>
          )}
        </div>

        {err && <div className={s.err} onClick={() => setErr("")}>{err}</div>}
        {!chat && !err && <div className={s.none}>加载中…</div>}
        {chat && (
          <main className={cs.thread}>
            {chat.messages.map((m, k) => m.role === "user" ? (
              <div key={k} className={cs.userRow}><div className={cs.userBubble}>{m.text}</div></div>
            ) : m.role === "assistant" ? (
              <AssistantTurn key={k} m={m} live={false} team
                steps={orchestratorSteps(m)} dels={delegationsOf(m)}
                onLog={() => setLog(k)} onGrow={noop} onChange={noop} onChecks={() => setTab("checks")} />
            ) : null)}
          </main>
        )}
      </div>

      {chat && (
        <EnvPanel chat={chat} tab={tab} onTab={setTab} jump={null} onChecks={noop}
          onOpenTask={() => setTab("task")} onPick={noop} onClose={onBack} />
      )}
      {chat && log !== undefined && <Transcript chat={chat} focus={log} onClose={() => setLog(undefined)} />}
    </div>
  );
}
