"use client";

import { useEffect, useState } from "react";
import {
  createDepartment,
  getUploadJob,
  listDocuments,
  updateDocumentStatus,
  uploadDocument,
  type Dashboard,
  type Document,
  type User,
} from "@/lib/api";
import DocReader from "./DocReader";
import styles from "./admin.module.css";

const PIPELINE_ORDER = ["upload", "parse", "clean", "chunk", "metadata", "vectorize", "index", "relations"];

export default function DeptPanel({ data, refresh, user, deptId, setDeptId }: {
  data: Dashboard;
  refresh: () => Promise<void>;
  user: User;
  deptId: string;
  setDeptId: (id: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [docs, setDocs] = useState<Document[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [readId, setReadId] = useState<string | null>(null);

  // 新建部门表单
  const [nid, setNid] = useState("");
  const [nname, setNname] = useState("");
  const [ncat, setNcat] = useState("general");

  useEffect(() => {
    let current = true;
    setLoading(true);
    listDocuments(deptId || undefined)
      .then(rows => { if (current) setDocs(rows); })
      .catch(error => {
        if (current) {
          setDocs([]);
          setErr(error.message);
        }
      })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [deptId, data]);

  async function onUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !deptId) {
      setErr("请先选择部门并选择文件");
      return;
    }
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      const res = await uploadDocument(file, deptId);
      setMsg(`《${res.file_name}》正在处理，完成后助手就可以引用。`);
      for (let i = 0; i < 60; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const job = await getUploadJob(res.job_id);
        if (job.status === "completed") {
          setMsg(`《${res.file_name}》已入库，可在“回答审核”查看测试结果。`);
          setUploadOpen(false);
          setSearch("");
          setPage(0);
          break;
        }
        if (job.status === "failed") {
          throw new Error(job.result?.error || "异步入库失败");
        }
      }
      await refresh();
    } catch (ex) {
      setErr(String(ex instanceof Error ? ex.message : ex));
    } finally {
      e.target.value = "";
      setBusy(false);
    }
  }

  async function onCreateDept() {
    if (!nid || !nname) return;
    setErr("");
    try {
      await createDepartment({ id: nid, name: nname, category: ncat });
      setDeptId(nid);
      setPage(0);
      setNid("");
      setNname("");
      await refresh();
    } catch (ex) {
      setErr(String(ex instanceof Error ? ex.message : ex));
    }
  }

  async function toggleStatus(doc: Document, status: string) {
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      await updateDocumentStatus(doc._id, status);
      await refresh();
    } catch (ex) {
      setErr(String(ex instanceof Error ? ex.message : ex));
    } finally {
      setBusy(false);
    }
  }

  const depts = data.departments || [];
  const isSuper = !user.dept_id;

  const term = search.trim().toLowerCase();
  const matches = docs.filter(doc =>
    [doc.title, doc.source?.file_name].some(value => value?.toLowerCase().includes(term))
  );
  const pageSize = 20;
  const pages = Math.ceil(matches.length / pageSize);
  const currentPage = Math.min(page, Math.max(0, pages - 1));
  const visible = matches.slice(currentPage * pageSize, (currentPage + 1) * pageSize);

  return (
    <div>
      <div className={styles.toolbar}>
        <select aria-label="部门" className={styles.select} disabled={busy || !isSuper}
          value={deptId} onChange={e => {
            setDeptId(e.target.value);
            setPage(0);
            setMsg("");
            setErr("");
          }}>
          {isSuper && <option value="">全部部门</option>}
          {depts.map(d => <option key={d._id} value={d._id}>{d.name}</option>)}
        </select>
        <input className={styles.input} type="search" aria-label="搜索文档"
          placeholder="搜索标题或文件名" value={search}
          onChange={e => { setSearch(e.target.value); setPage(0); }} />
        <button className={styles.btn} aria-expanded={uploadOpen}
          onClick={() => setUploadOpen(!uploadOpen)}>
          {uploadOpen ? "收起上传" : "上传文档"}
        </button>
      </div>
      {uploadOpen && <section className={styles.card}>
        <h3>{deptId ? `上传至 ${depts.find(d => d._id === deptId)?.name || deptId}` : "请先在上方选择所属部门"}</h3>
        <p className={styles.muted}>支持 PDF、Word、Markdown、TXT 和 HTML。文件处理完成后立即生效。</p>
        <input type="file" aria-label="选择制度文件" accept=".pdf,.docx,.md,.txt,.html"
          onChange={onUpload} disabled={busy || !deptId}/>
        {isSuper && <details className={styles.newDept}>
          <summary>新建部门</summary>
          <div className={styles.row} style={{ marginBottom: 8 }}>
            <input className={styles.input} placeholder="ID（如 dept_xxx）" value={nid} onChange={(e) => setNid(e.target.value)} />
            <input className={styles.input} placeholder="名称（如 Procurement）" value={nname} onChange={(e) => setNname(e.target.value)} />
          </div>
          <div className={styles.row}>
            <select className={styles.select} value={ncat} onChange={(e) => setNcat(e.target.value)}>
              <option value="general">通用</option>
              <option value="hr">人事</option>
              <option value="finance">财务</option>
              <option value="legal">法务</option>
              <option value="security">安全</option>
              <option value="it">IT</option>
              <option value="sales">业务</option>
            </select>
            <button className={styles.btn} onClick={onCreateDept} disabled={busy || !nid || !nname}>
              创建
            </button>
          </div>
        </details>}
      </section>}

      {msg && <p role="status">{msg}</p>}
      {err && <p className={styles.error} role="alert">{err}</p>}
      {loading ? <p className={styles.muted}>正在加载文档…</p> : !matches.length ? (
        <div className={styles.empty}>{term ? "没有找到匹配的文档" : "暂无文档，可点击“上传文档”添加制度。"}</div>
      ) : (
        <>
          <div className={styles.listHead}>
            <span>共 {matches.length} 份文档</span>
            {pages > 1 && <div className={styles.row}>
              <button className={styles.btnGhost} disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>上一页</button>
              {currentPage + 1} / {pages}
              <button className={styles.btnGhost} disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)}>下一页</button>
            </div>}
          </div>
          <div className={styles.documentList}>
            {visible.map(doc => {
              const active = doc.status === "active";
              const status = active ? "已启用" : doc.status === "review" ? "待审核" : "未启用";
              return (
                <article key={doc._id}>
                  <details>
                    <summary>{doc.title}
                      <button className={styles.readBtn} onClick={e => { e.preventDefault(); setReadId(doc._id); }}>查看内容</button>
                    </summary>
                    <p className={styles.muted}>{doc.source?.file_name || doc._id} · 版本 {doc.version || "1.0"} · {doc.chunk_count ?? 0} 个段落</p>
                    <PipelineStages doc={doc}/>
                  </details>
                  <span className={styles.muted}>{depts.find(d => d._id === doc.dept_id)?.name || doc.dept_id}</span>
                  <span className={active ? styles.enabled : styles.muted}>{status}</span>
                  <button className={styles.btnGhost} disabled={busy}
                    onClick={() => toggleStatus(doc, active ? "draft" : "active")}>
                    {active ? "停用" : "启用"}
                  </button>
                </article>
              );
            })}
          </div>
        </>
      )}
      {readId && <DocReader docId={readId} onClose={() => setReadId(null)} />}
    </div>
  );
}

function PipelineStages({ doc }: { doc: Document }) {
  const stages = doc.pipeline_stages || [];
  // Production documents persist the final ingestion facts rather than every
  // transient stage. A ready vector plus stored chunks means the synchronous
  // pipeline and relation scan completed successfully.
  const completedFromFacts = doc.vector_status === "ready" && (doc.chunk_count ?? 0) > 0;
  const ordered = PIPELINE_ORDER.map((key) => {
    const s = stages.find((x) => x.key === key);
    return s || { key, name: key, done: completedFromFacts };
  });
  return (
    <div className={styles.row} style={{ gap: 6 }}>
      {ordered.map((s, i) => (
        <span key={s.key} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span className={styles.badge + " " + (s.done ? styles.badgeGreen : styles.badgeGray)}>
            {s.name}
            {s.detail ? `（${s.detail}）` : ""}
          </span>
          {i < ordered.length - 1 && <span className={styles.muted}>→</span>}
        </span>
      ))}
    </div>
  );
}
