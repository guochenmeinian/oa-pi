"use client";

import type { OARequest, PendingAction } from "@/lib/api";
import { fmtTime, isExpired, progressText, typeMeta } from "@/lib/requests";
import Icon, { type IconName } from "./Icon";
import styles from "./ActionCard.module.css";

/** 每张待确认单在聊天页的本地状态，按 action id 存在 Chat 里，重渲染和切回会话都不丢。 */
export interface ActionLocal {
  action?: PendingAction;
  request?: OARequest | null;
  busy?: "confirm" | "cancel";
  error?: string;
}

const CHECK_ICON: Record<string, IconName> = { ok: "check", warn: "alert", block: "x" };

function confirmLabel(a: PendingAction) {
  if (a.kind === "cancel") return "确认撤回";
  if (a.kind === "update") return "确认修改";
  if (a.kind === "decision") return { reject: "确认驳回", return: "确认退回" }[String(a.payload?.decision)] || "确认通过";
  return "确认提交";
}

function kindTag(a: PendingAction) {
  if (a.kind === "cancel") return { label: "撤回申请", icon: "refresh" as IconName };
  if (a.kind === "update") return { label: `修改${typeMeta(a.type).label}`, icon: "pen" as IconName };
  if (a.kind === "decision") return { label: "审批决定", icon: "inbox" as IconName };
  return typeMeta(a.type);
}

function doneLine(a: PendingAction, req: OARequest | null | undefined): { text: string; tone: "ok" | "quiet" | "bad" } {
  if (a.kind === "cancel") return { text: ["已撤回", a.target_request_id || req?._id].filter(Boolean).join(" · "), tone: "quiet" };
  if (a.kind === "update") {
    return { text: ["已修改", a.target_request_id || req?._id, req ? progressText(req) : null].filter(Boolean).join(" · "), tone: "ok" };
  }
  if (a.kind === "decision") {
    const d = String(a.payload?.decision);
    const next = req && req.status === "pending" ? `下一步：${progressText(req)}` : null;
    const label = { reject: "已驳回", return: "已退回申请人修改" }[d] || "已通过";
    return { text: [label, a.target_request_id || req?._id, next].filter(Boolean).join(" · "), tone: d === "reject" ? "bad" : d === "return" ? "quiet" : "ok" };
  }
  const id = req?._id || a.result_request_id;
  return { text: ["已提交", id, req ? progressText(req) : null].filter(Boolean).join(" · "), tone: "ok" };
}

export default function ActionCard({ action, local, onConfirm, onCancel }: {
  action: PendingAction;
  local?: ActionLocal;
  onConfirm: (a: PendingAction) => void;
  onCancel: (a: PendingAction) => void;
}) {
  const a: PendingAction = { ...action, ...(local?.action || {}) };
  const expired = isExpired(a);
  const state = expired ? "expired" : a.status;
  const blocking = a.blocking || a.checks?.some(c => c.level === "block");
  const tag = kindTag(a);
  const busy = local?.busy;
  const done = state === "confirmed" ? doneLine(a, local?.request) : null;

  return (
    <section className={`${styles.card} ${state !== "pending" ? styles.settled : ""}`} aria-label={a.title}>
      <header className={styles.head}>
        <span className={styles.typeIcon}><Icon name={tag.icon} size={15} /></span>
        <div className={styles.headText}>
          <small>{tag.label}</small>
          <b>{a.title}</b>
        </div>
        {state === "pending" && <span className={styles.pill}>待确认</span>}
      </header>

      {a.summary?.length > 0 && (
        <dl className={styles.summary}>
          {a.summary.map((s, i) => (
            <div key={i}><dt>{s.label}</dt><dd>{s.value}</dd></div>
          ))}
        </dl>
      )}

      {state === "pending" && a.checks?.length > 0 && (
        <ul className={styles.checks}>
          {a.checks.map((c, i) => (
            <li key={i} className={styles[`ck_${c.level}`]}>
              <span><Icon name={CHECK_ICON[c.level] || "check"} size={11} /></span>{c.text}
            </li>
          ))}
        </ul>
      )}

      {a.kind === "update" && state === "pending" && (
        <div className={styles.noChain}>确认后审批从第一步重新开始</div>
      )}
      {a.approval_chain?.length > 0 && (a.kind === "create" || a.kind === "update") && (
        <ol className={styles.chain}>
          {a.approval_chain.map((s, i) => (
            <li key={i}>
              <span className={styles.chainDot}>{i + 1}</span>
              <div><small>{s.label}</small><b>{s.approver_name || "待指派"}</b></div>
            </li>
          ))}
        </ol>
      )}
      {a.kind === "create" && !a.approval_chain?.length && state === "pending" && (
        <div className={styles.noChain}>无需审批，提交后直接进入处理队列</div>
      )}

      {state === "pending" && (
        <footer className={styles.foot}>
          {local?.error && <div className={styles.err}><Icon name="alert" size={13} />{local.error}</div>}
          <div className={styles.btns}>
            <button className={styles.primary} disabled={blocking || !!busy} onClick={() => onConfirm(a)}>
              {busy === "confirm" ? <span className={styles.spin} /> : null}{confirmLabel(a)}
            </button>
            <button className={styles.ghost} disabled={!!busy} onClick={() => onCancel(a)}>
              {busy === "cancel" ? <span className={styles.spinDark} /> : null}取消
            </button>
            {blocking
              ? <small className={styles.hintBad}>存在阻断项，不能提交</small>
              : a.expires_at ? <small className={styles.hint}>{fmtTime(a.expires_at).slice(11)} 前有效</small> : null}
          </div>
        </footer>
      )}

      {done && (
        <div className={`${styles.done} ${styles[`done_${done.tone}`]}`}>
          <Icon name={done.tone === "bad" ? "x" : "check"} size={14} />{done.text}
        </div>
      )}
      {state === "cancelled" && <div className={`${styles.done} ${styles.done_quiet}`}>已取消 · 未提交</div>}
      {state === "expired" && (
        <div className={`${styles.done} ${styles.done_quiet}`}>
          <Icon name="clock" size={14} />已过期 · 未提交{local?.error ? ` · ${local.error}` : ""}
        </div>
      )}
    </section>
  );
}
