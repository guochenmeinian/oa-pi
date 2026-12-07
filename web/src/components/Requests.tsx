"use client";

import { useEffect, useMemo, useState } from "react";
import { decideApproval, getRequest, listMyRequests, type OARequest } from "@/lib/api";
import {
  currentStep, fmtTime, fmtUsd, HISTORY_EVENTS, nameIndex, payloadFields, progressText, statusMeta, STATUS_GROUPS,
  STEP_STATUS, stepWho, typeMeta, type Tone,
} from "@/lib/requests";
import Icon, { type IconName } from "./Icon";
import styles from "./Requests.module.css";

const TONE: Record<Tone, string> = { ok: styles.tOk, warn: styles.tWarn, bad: styles.tBad, info: styles.tInfo, quiet: styles.tQuiet };
const CHECK_ICON: Record<string, IconName> = { ok: "check", warn: "alert", block: "x" };

function StatusPill({ status }: { status: string }) {
  const m = statusMeta(status);
  return <span className={`${styles.pill} ${TONE[m.tone]}`}>{m.label}</span>;
}

function Checks({ checks }: { checks: OARequest["checks"] }) {
  if (!checks?.length) return null;
  return (
    <ul className={styles.checks}>
      {checks.map((c, i) => (
        <li key={i} className={styles[`ck_${c.level}`]}><span><Icon name={CHECK_ICON[c.level] || "check"} size={10} /></span>{c.text}</li>
      ))}
    </ul>
  );
}

function Loading() {
  return <div className={styles.loading}><i /><i /><i /></div>;
}

/* ---------- 申请详情：审批步骤 + 操作记录 ---------- */
function RequestDetail({ r, onAsk }: { r: OARequest; onAsk?: (q: string) => void }) {
  const names = nameIndex(r);
  const fields = payloadFields(r.payload, 8);
  const returned = r.status === "returned" ? [...r.history].reverse().find(h => h.event === "returned") : null;
  return (
    <div className={styles.detail}>
      {returned && (
        <div className={styles.returnNote}>
          <Icon name="alert" size={13} />
          <span><b>{returned.by_name || names[returned.by] || returned.by}</b> 退回修改{returned.comment ? <q>{returned.comment}</q> : null}</span>
        </div>
      )}
      <dl className={styles.fields}>
        <div><dt>提交时间</dt><dd>{fmtTime(r.created_at)}</dd></div>
        {r.amount_usd != null && <div><dt>折合美元</dt><dd>{fmtUsd(r.amount_usd)}</dd></div>}
        {fields.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}
      </dl>
      <Checks checks={r.checks} />

      {r.steps.length > 0 && (
        <section>
          <h4>审批步骤</h4>
          <ol className={styles.vsteps}>
            {r.steps.map((s, i) => {
              const m = STEP_STATUS[s.status] || { label: s.status, tone: "quiet" as Tone };
              const isCurrent = r.status === "pending" && r.current_step === i;
              return (
                <li key={i} className={`${styles.vstep} ${styles[`vs_${s.status}`] || ""} ${isCurrent ? styles.vsCurrent : ""}`}>
                  <span className={styles.vDot}>
                    {s.status === "approved" ? <Icon name="check" size={11} /> : s.status === "rejected" ? <Icon name="x" size={11} />
                      : s.status === "returned" ? <Icon name="refresh" size={11} /> : i + 1}
                  </span>
                  <div className={styles.vBody}>
                    <div className={styles.vHead}>
                      <b>{s.label}</b><span>{stepWho(s)}</span>
                      <em className={`${styles.pill} ${TONE[m.tone]}`}>{m.label}</em>
                    </div>
                    {(s.decided_at || s.decided_by) && (
                      <small>{[s.decided_by ? names[s.decided_by] || s.decided_by : null, fmtTime(s.decided_at)].filter(Boolean).join(" · ")}</small>
                    )}
                    {s.comment && <p>{s.comment}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {r.history.length > 0 && (
        <section>
          <h4>操作记录</h4>
          <ul className={styles.history}>
            {r.history.map((h, i) => (
              <li key={i}>
                <time>{fmtTime(h.at)}</time>
                <span><b>{h.by_name || names[h.by] || h.by}</b> {HISTORY_EVENTS[h.event] || h.event}
                  {h.changes ? <q>{Object.entries(h.changes).map(([k, [a, b]]) => `${k} ${String(a ?? "—")} → ${String(b)}`).join("；")}</q>
                    : h.comment ? <q>{h.comment}</q> : null}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {onAsk && (r.status === "pending" || r.status === "returned") && (
        <div className={styles.detailActs}>
          <button onClick={() => onAsk(r.status === "returned" ? `按审批意见修改申请 ${r._id}` : `修改申请 ${r._id}：`)}>
            <Icon name="pen" size={13} />在对话里修改
          </button>
          <button onClick={() => onAsk(`撤回申请 ${r._id}`)}><Icon name="chat" size={13} />在对话里撤回</button>
        </div>
      )}
    </div>
  );
}

/* ---------- 「申请」：我发起的申请 ---------- */
export function RequestsTab({ onAsk }: { onAsk?: (q: string) => void }) {
  const [items, setItems] = useState<OARequest[] | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    listMyRequests()
      .then(rs => setItems([...rs].sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))))
      .catch(e => { setError(e instanceof Error ? e.message : String(e)); setItems([]); });
  }, []);

  const counts = useMemo(() => Object.fromEntries(STATUS_GROUPS.map(g => [g.key, items?.filter(r => g.match(r.status)).length ?? 0])), [items]);
  const group = STATUS_GROUPS.find(g => g.key === filter) || STATUS_GROUPS[0];
  const shown = items?.filter(r => group.match(r.status)) ?? [];

  function toggle(id: string) {
    const next = openId === id ? null : id;
    setOpenId(next);
    // 展开时取一次最新详情（审批可能在面板打开期间推进）
    if (next) getRequest(next).then(full => setItems(xs => xs?.map(x => (x._id === full._id ? full : x)) ?? xs)).catch(() => undefined);
  }

  if (!items) return <Loading />;
  return (
    <div className={styles.wrap}>
      {error && <div className={styles.error}>{error}</div>}
      <div className={styles.chips}>
        {STATUS_GROUPS.map(g => (
          <button key={g.key} className={g.key === filter ? styles.chipOn : ""} onClick={() => setFilter(g.key)}>
            {g.label}<span>{counts[g.key]}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? <div className={styles.empty}>{items.length ? "没有符合条件的申请" : "还没有申请"}</div> : (
        <div className={styles.list}>
          {shown.map(r => {
            const t = typeMeta(r.type);
            const open = openId === r._id;
            const step = currentStep(r);
            return (
              <div key={r._id} className={`${styles.item} ${open ? styles.itemOpen : ""}`}>
                <button className={styles.row} onClick={() => toggle(r._id)} aria-expanded={open}>
                  <span className={styles.typeIcon} title={t.label}><Icon name={t.icon} size={15} /></span>
                  <span className={styles.rowText}>
                    <b>{r.title}</b>
                    <small><code>{r._id}</code>{step ? ` · 等待 ${stepWho(step)}` : r.status === "returned" ? " · 待你修改" : ` · ${fmtTime(r.updated_at || r.created_at).slice(0, 10)}`}</small>
                  </span>
                  <StatusPill status={r.status} />
                  <Icon name="arrow" size={13} className={styles.chev} />
                </button>
                {open && <RequestDetail r={r} onAsk={onAsk} />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------- 「审批」：待我审批 ---------- */
type Decision = "approve" | "reject" | "return";
const DECIDED: Record<Decision, string> = { approve: "已通过", reject: "已驳回", return: "已退回修改" };

function ApprovalItem({ r, onDone }: { r: OARequest; onDone: (r: OARequest, decision: Decision) => void }) {
  const [rejecting, setRejecting] = useState<"reject" | "return" | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<Decision | null>(null);
  const [error, setError] = useState("");
  const [leaving, setLeaving] = useState(false);
  const t = typeMeta(r.type);
  const step = r.current_step != null ? r.steps[r.current_step] : null;
  const fields = payloadFields(r.payload, 4);

  async function decide(decision: Decision) {
    if (decision !== "approve" && !reason.trim()) return;
    setBusy(decision); setError("");
    try {
      const updated = await decideApproval(r._id, decision, decision !== "approve" ? reason.trim() : undefined);
      setLeaving(true);
      setTimeout(() => onDone(updated || r, decision), 280);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  }

  return (
    <div className={`${styles.appr} ${leaving ? styles.leaving : ""}`}>
      <div className={styles.apprHead}>
        <span className={styles.typeIcon} title={t.label}><Icon name={t.icon} size={15} /></span>
        <div className={styles.rowText}>
          <b>{r.title}</b>
          <small><code>{r._id}</code> · {r.requester_name} · {fmtTime(r.created_at)}</small>
        </div>
        {r.amount_usd != null && <span className={styles.amount}>{fmtUsd(r.amount_usd)}</span>}
      </div>
      {fields.length > 0 && (
        <dl className={styles.fields}>
          {fields.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}
        </dl>
      )}
      <Checks checks={r.checks} />
      {step && (
        <div className={styles.stepLine}>
          <span>第 {(r.current_step ?? 0) + 1}/{r.steps.length} 步 · {step.label}</span>
          {step.queue && <em>队列</em>}
        </div>
      )}
      {error && <div className={styles.error}>{error}</div>}
      {rejecting ? (
        <div className={styles.rejectBox}>
          <input autoFocus value={reason} maxLength={200}
            placeholder={rejecting === "return" ? "需要申请人修改什么（申请人可见）" : "驳回原因（申请人可见）"}
            onChange={e => setReason(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) decide(rejecting); if (e.key === "Escape") { e.stopPropagation(); setRejecting(null); } }} />
          <button className={rejecting === "return" ? styles.btnWarn : styles.btnBad} disabled={!reason.trim() || !!busy} onClick={() => decide(rejecting)}>
            {busy === rejecting ? <span className={styles.spin} /> : null}{rejecting === "return" ? "确认退回" : "确认驳回"}
          </button>
          <button className={styles.btnGhost} disabled={!!busy} onClick={() => setRejecting(null)}>返回</button>
        </div>
      ) : (
        <div className={styles.apprActs}>
          <button className={styles.btnOk} disabled={!!busy} onClick={() => decide("approve")}>
            {busy === "approve" ? <span className={styles.spin} /> : <Icon name="check" size={14} />}通过
          </button>
          <button className={styles.btnGhost} disabled={!!busy} onClick={() => setRejecting("return")}>退回修改</button>
          <button className={styles.btnGhost} disabled={!!busy} onClick={() => setRejecting("reject")}>驳回</button>
        </div>
      )}
    </div>
  );
}

export function ApprovalsTab({ items, error, onDecided }: {
  items: OARequest[] | null;
  error?: string;
  onDecided: (id: string) => void;
}) {
  const [last, setLast] = useState<{ id: string; decision: Decision; next: string | null } | null>(null);
  if (!items) return error ? <div className={styles.error}>{error}</div> : <Loading />;
  return (
    <div className={styles.wrap}>
      {last && (
        <div className={styles.lastNote}>
          <Icon name={last.decision === "approve" ? "check" : last.decision === "return" ? "refresh" : "x"} size={13} />
          <code>{last.id}</code> {DECIDED[last.decision]}{last.next ? ` · ${last.next}` : ""}
        </div>
      )}
      {items.length === 0 ? <div className={styles.empty}>没有待审批的申请</div> : (
        <div className={styles.list}>
          {items.map(r => (
            <ApprovalItem key={r._id} r={r} onDone={(updated, decision) => {
              setLast({ id: r._id, decision, next: decision === "approve" && updated.status === "pending" && updated.current_step !== r.current_step ? progressText(updated) : null });
              onDecided(r._id);
            }} />
          ))}
        </div>
      )}
    </div>
  );
}
