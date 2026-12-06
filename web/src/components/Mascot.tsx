"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./Mascot.module.css";

export type Mood = "idle" | "think" | "happy" | "sorry";

/* oa-pi 的小形象：一张折角的纸。会眨眼，眼睛跟着鼠标走，按心情换嘴型。 */
export default function Mascot({ size = 48, mood = "idle", track = false, className = "" }:
  { size?: number; mood?: Mood; track?: boolean; className?: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const [gaze, setGaze] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (!track || mood === "think") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = ref.current?.getBoundingClientRect();
        if (!r) return;
        const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
        const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260);
        setGaze({ x: (dx / d) * 2.6 * k, y: (dy / d) * 2.2 * k });
      });
    };
    window.addEventListener("pointermove", onMove);
    return () => { window.removeEventListener("pointermove", onMove); cancelAnimationFrame(raf); };
  }, [track, mood]);

  const g = mood === "think" ? { x: 2.2, y: -2 } : track ? gaze : { x: 0, y: 0 };

  return (
    <svg ref={ref} width={size} height={size} viewBox="0 0 64 64" className={`${styles.m} ${styles[mood]} ${className}`} aria-hidden>
      <g className={styles.body}>
        <path className={styles.paper} d="M17 6.5h22.5L52 19v35.5a4.5 4.5 0 0 1-4.5 4.5h-31a4.5 4.5 0 0 1-4.5-4.5V11.5a5 5 0 0 1 5-5Z" />
        <path className={styles.fold} d="M39.5 6.8V15a4 4 0 0 0 4 4h8.2" />
        <ellipse className={styles.cheek} cx="21.5" cy="42" rx="3.2" ry="2" />
        <ellipse className={styles.cheek} cx="42.5" cy="42" rx="3.2" ry="2" />
        <g style={{ transform: `translate(${g.x}px, ${g.y}px)` }} className={styles.gaze}>
          <g className={styles.eyes}>
            <ellipse cx="26" cy="34" rx="2.5" ry="3.7" />
            <ellipse cx="38" cy="34" rx="2.5" ry="3.7" />
          </g>
        </g>
        {mood === "think" ? <circle className={styles.mouthO} cx="32" cy="43.5" r="1.7" />
          : <path className={styles.mouth} d={mood === "happy" ? "M28 41.5q4 4.2 8 0" : mood === "sorry" ? "M29 44q3-2.6 6 0" : "M29.2 42q2.8 2.4 5.6 0"} />}
      </g>
    </svg>
  );
}
