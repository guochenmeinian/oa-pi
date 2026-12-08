"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Icon from "./Icon";
import s from "./Confirm.module.css";

/* 居中的小确认框：替代 window.confirm。Esc / 点遮罩取消，Enter 确认。 */
export default function Confirm({ title, children, confirmLabel = "确定", danger = false, busy = false, onConfirm, onCancel }: {
  title: ReactNode; children?: ReactNode; confirmLabel?: string; danger?: boolean; busy?: boolean;
  onConfirm: () => void; onCancel: () => void;
}) {
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className={s.backdrop} onClick={onCancel}>
      <section className={s.box} role="alertdialog" aria-modal="true" onClick={e => e.stopPropagation()}>
        {danger && <span className={s.icon}><Icon name="trash" size={18} /></span>}
        <h2>{title}</h2>
        {children && <p>{children}</p>}
        <div className={s.actions}>
          <button className={s.cancel} onClick={onCancel}>取消</button>
          <button ref={okRef} className={`${s.ok} ${danger ? s.danger : ""}`} onClick={onConfirm} disabled={busy}>{confirmLabel}</button>
        </div>
      </section>
    </div>
  );
}
