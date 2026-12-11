"use client";

import { useEffect, useState, type ReactNode } from "react";
import { panelWidth } from "@/lib/panel";
import Icon from "./Icon";
import s from "./Drawer.module.css";

/* 右侧抽屉：完整上下文、题目详情共用。点遮罩或 Esc 关闭。 */
export default function Drawer({ title, sub, head, aside, onClose, children, foot, wide = false, panel = false }: {
  title: ReactNode; sub?: ReactNode; head?: ReactNode; aside?: ReactNode; onClose: () => void; children: ReactNode; foot?: ReactNode; wide?: boolean;
  panel?: boolean;                     // 和右侧环境面板一样宽（盖在面板上，换题、看题干、看库不跳尺寸）
}) {
  const [w] = useState(() => (panel ? panelWidth() : 0));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className={s.backdrop} onClick={onClose}>
      <section className={`${s.drawer} ${wide ? s.wide : ""}`} style={w ? { width: `min(${w}px, 100%)` } : undefined} onClick={e => e.stopPropagation()} role="dialog">
        <header className={s.head}>
          {head}
          <div className={s.headText}>
            <h2>{title}</h2>
            {sub && <small>{sub}</small>}
          </div>
          {aside && <div className={s.aside}>{aside}</div>}
          <button className={s.close} aria-label="关闭" onClick={onClose}><Icon name="x" size={16} /></button>
        </header>
        <div className={s.body}>{children}</div>
        {foot && <footer className={s.foot}>{foot}</footer>}
      </section>
    </div>
  );
}

export function Fold({ title, hint, children, open: initial = false }: {
  title: ReactNode; hint?: ReactNode; children: ReactNode; open?: boolean;
}) {
  const [open, setOpen] = useState(initial);
  return (
    <div className={`${s.fold} ${open ? s.foldOpen : ""}`}>
      <button className={s.foldHead} onClick={() => setOpen(v => !v)} aria-expanded={open}>
        <Icon name="arrow" size={12} className={s.chev} />
        <b>{title}</b>
        {hint && <small>{hint}</small>}
      </button>
      {open && <div className={s.foldBody}>{children}</div>}
    </div>
  );
}

export function Pre({ text, max = 1600 }: { text: string; max?: number }) {
  const [all, setAll] = useState(false);
  const long = text.length > max;
  return (
    <>
      <pre className={s.pre}>{all || !long ? text : text.slice(0, max) + "\n…"}</pre>
      {long && <button className={s.more} onClick={() => setAll(v => !v)}>{all ? "收起" : `展开全部（${text.length.toLocaleString()} 字）`}</button>}
    </>
  );
}

export function Stats({ items }: { items: [string, ReactNode][] }) {
  return <div className={s.stats}>{items.map(([k, v]) => <div key={k}><small>{k}</small><b>{v}</b></div>)}</div>;
}

export function Loading() {
  return <div className={s.loading}><i /><i /><i /></div>;
}

export const drawerStyles = s;
