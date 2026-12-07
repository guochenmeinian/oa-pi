"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { getDocument, type Document } from "@/lib/api";
import Icon from "../Icon";
import styles from "./DocReader.module.css";

interface Chunk { _id: string; chunk_index: number | string; section_path?: string[]; section_title?: string; content: string }

/** 管理端看文档内容：按入库后的段落顺序还原正文，同一章节合在一起，可搜索。 */
export default function DocReader({ docId, onClose }: { docId: string; onClose: () => void }) {
  const [doc, setDoc] = useState<Document | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [showIdx, setShowIdx] = useState(false);

  useEffect(() => {
    getDocument(docId).then(setDoc).catch(e => setErr(e instanceof Error ? e.message : String(e)));
  }, [docId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const chunks = useMemo(() => ((doc?.chunks || []) as Chunk[])
    .slice().sort((a, b) => Number(a.chunk_index) - Number(b.chunk_index)), [doc]);
  const term = q.trim().toLowerCase();
  const shown = term ? chunks.filter(c => c.content.toLowerCase().includes(term) || pathOf(c).toLowerCase().includes(term)) : chunks;
  const url = (doc?.source as { source_url?: string } | undefined)?.source_url;

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <section className={styles.panel} onClick={e => e.stopPropagation()} role="dialog" aria-label="文档内容">
        <header className={styles.head}>
          <div className={styles.titleRow}>
            <h2>{doc?.title || "加载中…"}</h2>
            <button className={styles.close} onClick={onClose} aria-label="关闭"><Icon name="x" size={16} /></button>
          </div>
          {doc && (
            <p className={styles.meta}>
              {doc.source?.file_name} · 版本 {doc.version || "1.0"} · {chunks.length} 个段落
              {doc.effective_date && ` · 生效 ${doc.effective_date}`}
              {url && <> · <a href={url} target="_blank" rel="noreferrer">原始页面</a></>}
            </p>
          )}
          <div className={styles.tools}>
            <label className={styles.search}>
              <Icon name="search" size={14} />
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="在文档内搜索" />
              {term && <small>{shown.length} 段</small>}
            </label>
            <label className={styles.check}><input type="checkbox" checked={showIdx} onChange={e => setShowIdx(e.target.checked)} />显示段落编号</label>
          </div>
        </header>

        <div className={styles.body}>
          {err && <p className={styles.error}>{err}</p>}
          {doc && !shown.length && <p className={styles.empty}>{term ? "没有匹配的段落" : "这份文档没有段落"}</p>}
          {shown.map((c, i) => {
            const path = pathOf(c);
            const newSection = i === 0 || pathOf(shown[i - 1]) !== path;
            return (
              <Fragment key={c._id}>
                {newSection && path && <h3 className={styles.section}>{path}</h3>}
                <div className={styles.chunk}>
                  {showIdx && <span className={styles.idx}>#{c.chunk_index}</span>}
                  <p><Highlight text={c.content} term={term} /></p>
                </div>
              </Fragment>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function pathOf(c: Chunk) {
  const p = c.section_path?.length ? c.section_path : c.section_title ? [c.section_title] : [];
  return p.slice(1).join(" › ") || p.join(" › ");
}

function Highlight({ text, term }: { text: string; term: string }) {
  if (!term) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  const low = text.toLowerCase();
  let at = 0;
  for (let i = low.indexOf(term); i >= 0; i = low.indexOf(term, i + term.length)) {
    parts.push(text.slice(at, i), <mark key={i}>{text.slice(i, i + term.length)}</mark>);
    at = i + term.length;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}
