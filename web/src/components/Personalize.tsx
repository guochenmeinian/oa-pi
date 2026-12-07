"use client";

import { useEffect, useState } from "react";
import { forgetMemory, memorySettings, myMemories, rememberForMe, saveMemorySettings, type UserMemoryItem } from "@/lib/api";
import Icon from "./Icon";
import styles from "./Personalize.module.css";

const PLACEHOLDER = "例如：先给结论再展开；涉及金额用表格；英文术语保留原文。";

function memoText(m: UserMemoryItem) {
  return m.category === "note" ? String(m.value) : `${m.key}：${String(m.value)}`;
}
function when(s?: string) {
  if (!s) return "";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? "" : `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 个性化：回复偏好（自己写）+ 记忆（对话里自动记下，或让助手记住）。 */
export default function Personalize({ onClose }: { onClose: () => void }) {
  const [instructions, setInstructions] = useState("");
  const [saved, setSaved] = useState("");
  const [auto, setAuto] = useState(true);
  const [items, setItems] = useState<UserMemoryItem[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [flash, setFlash] = useState(false);

  const load = () => myMemories().then(setItems).catch(() => undefined);
  useEffect(() => {
    memorySettings().then(s => { setInstructions(s.instructions); setSaved(s.instructions); setAuto(s.auto_memory); }).catch(() => undefined);
    load();
  }, []);

  async function saveInstructions() {
    setBusy(true); setError("");
    try {
      const s = await saveMemorySettings({ instructions });
      setSaved(s.instructions); setFlash(true); setTimeout(() => setFlash(false), 1600);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function toggleAuto() {
    const next = !auto;
    setAuto(next);
    try { await saveMemorySettings({ auto_memory: next }); } catch { setAuto(!next); }
  }
  async function add() {
    if (!draft.trim()) return;
    setError("");
    try { await rememberForMe({ text: draft.trim() }); setDraft(""); load(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function remove(id: string) {
    setItems(xs => xs.filter(x => x._id !== id));
    await forgetMemory(id).catch(load);
  }

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <section className={styles.drawer} onClick={e => e.stopPropagation()} role="dialog" aria-label="个性化">
        <header className={styles.head}>
          <h2>个性化</h2>
          <button className={styles.close} aria-label="关闭" onClick={onClose}><Icon name="x" size={16} /></button>
        </header>

        <section className={styles.block}>
          <div className={styles.label}>
            <b>希望我怎么回复</b>
            <small>每次回答都会参考，只影响语气和格式，不改变你能看到的数据。</small>
          </div>
          <textarea className={styles.textarea} value={instructions} maxLength={1500} rows={4}
            placeholder={PLACEHOLDER} onChange={e => setInstructions(e.target.value)} />
          <div className={styles.row}>
            <span className={styles.count}>{instructions.length} / 1500</span>
            {flash && <span className={styles.ok}><Icon name="check" size={13} />已保存</span>}
            <button className={styles.primary} onClick={saveInstructions} disabled={busy || instructions === saved}>保存</button>
          </div>
        </section>

        <section className={styles.block}>
          <div className={styles.labelRow}>
            <div className={styles.label}>
              <b>记忆</b>
              <small>聊天时提到的偏好和工作背景会自动记下，之后的回答会用上。</small>
            </div>
            <button role="switch" aria-checked={auto} aria-label="自动记忆" className={`${styles.switch} ${auto ? styles.switchOn : ""}`} onClick={toggleAuto}><i /></button>
          </div>

          <div className={styles.addRow}>
            <input value={draft} placeholder="让我记住一件事，例如：我负责 APAC 区的客户续约" maxLength={300}
              onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) add(); }} />
            <button onClick={add} disabled={!draft.trim()} aria-label="添加"><Icon name="plus" size={15} /></button>
          </div>
          {error && <p className={styles.error}>{error}</p>}

          <ul className={styles.list}>
            {items.length === 0 && <li className={styles.empty}>{auto ? "还没有记忆" : "自动记忆已关闭，只会保存你手动添加的内容"}</li>}
            {items.map(m => (
              <li key={m._id}>
                <p>{memoText(m)}</p>
                <small>{m.source_type === "conversation" ? "从对话中记下" : "你让我记住的"}{when(m.last_confirmed_at || m.created_at) && ` · ${when(m.last_confirmed_at || m.created_at)}`}</small>
                <button aria-label="删除这条记忆" onClick={() => remove(m._id)}><Icon name="trash" size={14} /></button>
              </li>
            ))}
          </ul>
          <p className={styles.notice}><Icon name="shield" size={13} />不会记住证件、健康、密码、薪资金额等信息；工资、假期这类数据每次都实时查询。</p>
        </section>
      </section>
    </div>
  );
}
