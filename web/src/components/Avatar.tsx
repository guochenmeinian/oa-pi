"use client";

import { useId } from "react";

/* 插画头像：纯 SVG，按 seed（邮箱或名字）稳定地挑底色、衣服、肤色、发型、胡子、眼镜。
 * 题目里没有用户身份（只有不透明 token）时 seed 为空，画一个中性的空头像。 */

const BG = ["#dfe8ff", "#fde7d6", "#dcf3e6", "#efe3fb", "#fdf1c7", "#dff4f7", "#fbe2e6", "#e7e7ea"];
const SHIRT = ["#3b5bdb", "#c2410c", "#15803d", "#7c3aed", "#b45309", "#0e7490", "#be123c", "#222326"];
const SKIN: [string, string][] = [["#f2cfb3", "#dcb595"], ["#f0c2a2", "#dca282"], ["#e2ad86", "#cc9670"], ["#c98d64", "#b37a54"], ["#8d5a3b", "#7a4c31"]];
const HAIR = ["#1f1612", "#3b2a22", "#6b4a2e", "#a0522d", "#d9b26f", "#6b6f76"];
const STYLES = ["short", "long", "bun", "none", "short", "long"] as const;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export default function Avatar({ seed, size = 32, className = "" }: { seed: string; size?: number; className?: string }) {
  const id = useId();
  const box = { display: "block", flex: "none", borderRadius: "50%" } as const;
  if (!seed) {
    return (
      <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className={className} style={box}>
        <circle cx="20" cy="20" r="20" fill="#ececea" />
        <circle cx="20" cy="16" r="6.5" fill="#c9cacc" />
        <path d="M8 36c1.6-7 6.2-10 12-10s10.4 3 12 10Z" fill="#c9cacc" />
      </svg>
    );
  }
  const h = hash(seed.toLowerCase());
  const pick = <T,>(a: readonly T[], shift: number) => a[(h >>> shift) % a.length];
  const [skin, neck] = pick(SKIN, 3);
  const hair = pick(HAIR, 7);
  const style = pick(STYLES, 11);
  const beard = style === "short" && ((h >>> 15) & 3) === 0;
  const glasses = ((h >>> 18) & 3) === 0;
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className={className} style={box}>
      <clipPath id={id}><circle cx="20" cy="20" r="20" /></clipPath>
      <g clipPath={`url(#${id})`}>
        <rect width="40" height="40" fill={pick(BG, 0)} />
        {style === "long" && <path d="M10.5 18c-.6-8 3.4-12.4 9.5-12.4S30.1 10 29.5 18l1.2 14H9.3Z" fill={hair} />}
        <path d="M5 41c1.2-8.4 7.2-12.6 15-12.6S33.8 32.6 35 41Z" fill={pick(SHIRT, 21)} />
        <path d="M16.4 28.6 20 32.4l3.6-3.8" fill="none" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
        <rect x="17" y="22" width="6" height="7" rx="2" fill={neck} />
        <ellipse cx="20" cy="17.2" rx="7.6" ry="8.6" fill={skin} />
        {style === "short" && <path d="M12.6 16.4c-.8-6.4 3-10.6 8-10.6 4.8 0 8.2 3.2 7.6 9.8-1.6-2.6-3.8-4.2-6.8-4.6-2.4 1.6-5.6 3.2-8.8 5.4Z" fill={hair} />}
        {style === "long" && <path d="M12.4 16.6c0-6.6 3.4-10 7.8-10 4.6 0 7.6 3.6 7.4 10-2.8-.6-6-2.6-7.6-5.4-1.4 2.6-4.4 4.8-7.6 5.4Z" fill={hair} />}
        {style === "bun" && <>
          <circle cx="20" cy="5.6" r="3.6" fill={hair} />
          <path d="M12.4 16c-.2-6 3.2-9.4 7.6-9.4s7.8 3.4 7.6 9.4c-2.4-2.8-5-4.2-7.6-4.2s-5.2 1.4-7.6 4.2Z" fill={hair} />
        </>}
        {style === "none" && <path d="M12.6 14.6c.6-4.6 3.6-7 7.4-7s6.8 2.4 7.4 7c-1.8-1.6-4.4-2.4-7.4-2.4s-5.6.8-7.4 2.4Z" fill={hair} />}
        {beard && <path d="M12.8 18.6c.4 5.4 3.6 8.2 7.2 8.2s6.8-2.8 7.2-8.2c-1 1.8-2.6 2.6-4.2 2.6h-6c-1.6 0-3.2-.8-4.2-2.6Z" fill={hair} opacity=".88" />}
        <circle cx="17.2" cy="17.4" r=".95" fill="#2a1d17" />
        <circle cx="22.8" cy="17.4" r=".95" fill="#2a1d17" />
        {glasses && <g fill="none" stroke="#2a1d17" strokeWidth=".8">
          <circle cx="17.2" cy="17.4" r="2.3" /><circle cx="22.8" cy="17.4" r="2.3" /><path d="M19.5 17.4h1" />
        </g>}
        <path d="M18.3 22.6q1.7.9 3.4 0" fill="none" stroke={beard ? "#f7d9c4" : "#9a4b3a"} strokeWidth="1" strokeLinecap="round" />
      </g>
    </svg>
  );
}

/** 题目里的用户 → 显示名和头像 seed。 */
export type User = { name: string; email: string } | null | undefined;
export const userLabel = (u: User) => u?.name || u?.email || "";
export const userSeed = (u: User) => u?.email || u?.name || "";
