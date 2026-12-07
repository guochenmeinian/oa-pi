"use client";

import { useEffect, useState } from "react";
import {
  listReviewOrders,
  submitReview,
  type Dashboard,
  type ReviewOrder,
} from "@/lib/api";
import styles from "./admin.module.css";

type VerdictMap = Record<number, { correct: boolean; correction: string }>;

export default function ReviewPanel({ data, refresh, deptId, setDeptId }: {
  data: Dashboard;
  refresh: () => Promise<void>;
  deptId: string;
  setDeptId: (id: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState(data.pending_review_count > 0 ? "pending" : "");
  const [orders, setOrders] = useState<ReviewOrder[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [verdicts, setVerdicts] = useState<Record<string, VerdictMap>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    let current = true;
    setLoading(true);
    setErr("");
    listReviewOrders(deptId || undefined, status || undefined)
      .then(rows => { if (current) setOrders(rows); })
      .catch(error => {
        if (current) {
          setOrders([]);
          setErr(error.message);
        }
      })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [deptId, status, data]);

  const depts = data.departments || [];

  function setVerdict(orderId: string, index: number, correct: boolean) {
    setVerdicts((prev) => {
      const cur = prev[orderId] || {};
      return { ...prev, [orderId]: { ...cur, [index]: { correct, correction: cur[index]?.correction || "" } } };
    });
  }
  function setCorrection(orderId: string, index: number, correction: string) {
    setVerdicts((prev) => {
      const cur = prev[orderId] || {};
      return { ...prev, [orderId]: { ...cur, [index]: { correct: cur[index]?.correct ?? false, correction } } };
    });
  }

  async function onSubmit(order: ReviewOrder) {
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      const vmap = verdicts[order._id] || {};
      if (Object.keys(vmap).length !== order.qa_pairs.length) {
        setErr(`请逐题选择“正确”或“错误”（已审核 ${Object.keys(vmap).length}/${order.qa_pairs.length}）`);
        return;
      }
      const list = order.qa_pairs.map((_, i) => ({
        index: i,
        correct: vmap[i].correct,
        correction: vmap[i]?.correction || "",
      }));
      const res = await submitReview(order._id, list);
      setMsg(
        `审核完成：${res.correct}/${res.total} 正确（准确率 ${Math.round((res.accuracy ?? 0) * 100)}%）。`
      );
      setExpanded(null);
      await refresh();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className={styles.row} style={{ marginBottom: 16 }}>
        <select className={styles.select} aria-label="部门" value={deptId} onChange={(e) => setDeptId(e.target.value)}>
          <option value="">全部部门</option>
          {depts.map((d) => (
            <option key={d._id} value={d._id}>
              {d.name}
            </option>
          ))}
        </select>
        <select className={styles.select} aria-label="审核状态" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          <option value="pending">待审核</option>
          <option value="reviewed">已审核</option>
          <option value="auto_approved">自动通过</option>
        </select>
        <span className={styles.muted}>{loading ? "正在加载…" : `共 ${orders.length} 张审核单`}</span>
      </div>

      {msg && <div style={{ marginBottom: 12, color: "#003ecb", fontSize: 15 }}>{msg}</div>}
      {err && <div className={styles.error} style={{ marginBottom: 12 }}>{err}</div>}

      {loading ? null : orders.length === 0 ? (
        <div className={styles.empty}>{status === "pending" ? "当前没有待审核单。选择“全部状态”可查看审核记录。" : "当前筛选范围内没有审核单。"}</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {orders.map((order) => {
            const open = expanded === order._id;
            return (
              <div key={order._id} className={styles.card}>
                <div className={styles.rowBetween}>
                  <div>
                    <h3 style={{ marginBottom: 4 }}>{order.doc_title}</h3>
                    <div className={styles.muted}>
                      {depts.find(d => d._id === order.dept_id)?.name || order.dept_id} · {order.created_at?.slice(0, 10)} · {order.qa_pairs.length} 题
                    </div>
                  </div>
                  <div className={styles.row}>
                    {order.status === "reviewed" && order.accuracy != null && (
                      <span className={styles.badge + " " + styles.badgeBlue}>
                        准确率 {Math.round(order.accuracy * 100)}%
                      </span>
                    )}
                    <span
                      className={
                        styles.badge +
                        " " +
                        (order.status === "pending"
                          ? styles.badgeAmber
                          : order.status === "auto_approved"
                          ? styles.badgeGreen
                          : styles.badgeBlue)
                      }
                    >
                      {order.status === "pending"
                        ? "待审核"
                        : order.status === "reviewed"
                        ? "已审核"
                        : "自动通过"}
                    </span>
                    <button className={styles.btnGhost + " " + styles.btnSm} onClick={() => setExpanded(open ? null : order._id)}>
                      {open ? "收起" : order.status === "pending" ? "开始审核" : "查看详情"}
                    </button>
                  </div>
                </div>

                {open && (
                  <div style={{ marginTop: 12 }}>
                    {order.qa_pairs.map((qa, i) => {
                      const v = (verdicts[order._id] || {})[i];
                      const correct = v?.correct;
                      const isReviewed = order.status !== "pending";
                      return (
                        <div key={i} className={styles.qablock}>
                          <div className={styles.qaQuestion}>
                            {i + 1}. {qa.question}
                          </div>
                          {qa.expected && (
                            <div className={styles.muted} style={{ marginBottom: 6 }}>
                              参考答案要点：{qa.expected}
                            </div>
                          )}
                          <div className={styles.qaAnswer}>系统回答：{qa.answer}</div>
                          {qa.citations?.length > 0 && (
                            <div className={styles.qaMeta}>
                              <b>引用：</b>
                              {qa.citations.map((c, j) => (
                                <span key={j} className={styles.citation}>
                                  [{c.chunk_index != null ? c.chunk_index + 1 : "?"}] {c.doc_title || c.doc_id}
                                  {c.section_path?.length ? " · " + c.section_path.join(" > ") : ""}
                                </span>
                              ))}
                            </div>
                          )}

                          {!isReviewed ? (
                            <>
                              <div className={styles.verdictRow}>
                                <button
                                  className={`${styles.verdictBtn} ${correct === true ? styles.correctSel : ""}`}
                                  onClick={() => setVerdict(order._id, i, true)}
                                >
                                  ✓ 正确
                                </button>
                                <button
                                  className={`${styles.verdictBtn} ${correct === false ? styles.incorrectSel : ""}`}
                                  onClick={() => setVerdict(order._id, i, false)}
                                >
                                  ✗ 错误
                                </button>
                                {correct === false && (
                                  <input
                                    className={styles.input}
                                    style={{ flex: 1 }}
                                    placeholder="应该怎样回答？（选填）"
                                    value={v?.correction || ""}
                                    onChange={(e) => setCorrection(order._id, i, e.target.value)}
                                  />
                                )}
                              </div>
                            </>
                          ) : (
                            <div className={styles.qaMeta}>
                              审核结果：{order.status === "auto_approved" ? "自动通过" : qa.verdict === "rejected" ? "✗ 错误" : "✓ 正确"}
                              {qa.correction ? ` · 纠正：${qa.correction}` : ""}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {order.status === "pending" && (
                      <div className={styles.row}>
                        <button className={styles.btn} disabled={busy} onClick={() => onSubmit(order)}>
                          {busy ? "提交中…" : "提交审核结果"}
                        </button>
                        <span className={styles.muted}>已判断 {Object.keys(verdicts[order._id] || {}).length} / {order.qa_pairs.length} 题</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

    </div>
  );
}
