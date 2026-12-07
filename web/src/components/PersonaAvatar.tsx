"use client";

import { useId } from "react";

/* 演示身份的插画头像：纯 SVG，不用外部图片。没有对应样式的账号回退到首字母。 */
interface Look { bg: string; shirt: string; skin: string; neck: string; hair: string; style: "short" | "long" | "bun" | "none"; beard?: boolean; glasses?: boolean }

const LOOKS: Record<string, Look> = {
  "diego.rossi": { bg: "#dfe8ff", shirt: "#3b5bdb", skin: "#f0c2a2", neck: "#dca282", hair: "#3b2a22", style: "short", beard: true },
  "grace.patel": { bg: "#fde7d6", shirt: "#c2410c", skin: "#c98d64", neck: "#b37a54", hair: "#1f1612", style: "long", glasses: true },
  "zara.singh": { bg: "#dcf3e6", shirt: "#15803d", skin: "#e2ad86", neck: "#cc9670", hair: "#2b1d16", style: "bun" },
  "admin": { bg: "#e7e7ea", shirt: "#222326", skin: "#f2cfb3", neck: "#dcb595", hair: "#6b6f76", style: "none", glasses: true },
};

export default function PersonaAvatar({ user, name = "", size = 32, className = "" }:
  { user: string; name?: string; size?: number; className?: string }) {
  const id = useId();
  const l = LOOKS[user];
  if (!l) {
    const ini = name.split(/\s+/).map(s => s[0]).join("").slice(0, 2).toUpperCase() || "?";
    return (
      <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className={className} style={{ display: "block", flex: "none", borderRadius: "50%" }}>
        <circle cx="20" cy="20" r="20" fill="#e4e5e8" />
        <text x="20" y="24.5" textAnchor="middle" fontSize="13" fontWeight="700" fill="#222326">{ini}</text>
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className={className} style={{ display: "block", flex: "none", borderRadius: "50%" }}>
      <clipPath id={id}><circle cx="20" cy="20" r="20" /></clipPath>
      <g clipPath={`url(#${id})`}>
        <rect width="40" height="40" fill={l.bg} />
        {l.style === "long" && <path d="M10.5 18c-.6-8 3.4-12.4 9.5-12.4S30.1 10 29.5 18l1.2 14H9.3Z" fill={l.hair} />}
        <path d="M5 41c1.2-8.4 7.2-12.6 15-12.6S33.8 32.6 35 41Z" fill={l.shirt} />
        <path d="M16.4 28.6 20 32.4l3.6-3.8" fill="none" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
        <rect x="17" y="22" width="6" height="7" rx="2" fill={l.neck} />
        <ellipse cx="20" cy="17.2" rx="7.6" ry="8.6" fill={l.skin} />
        {l.style === "short" && <path d="M12.6 16.4c-.8-6.4 3-10.6 8-10.6 4.8 0 8.2 3.2 7.6 9.8-1.6-2.6-3.8-4.2-6.8-4.6-2.4 1.6-5.6 3.2-8.8 5.4Z" fill={l.hair} />}
        {l.style === "long" && <path d="M12.4 16.6c0-6.6 3.4-10 7.8-10 4.6 0 7.6 3.6 7.4 10-2.8-.6-6-2.6-7.6-5.4-1.4 2.6-4.4 4.8-7.6 5.4Z" fill={l.hair} />}
        {l.style === "bun" && <>
          <circle cx="20" cy="5.6" r="3.6" fill={l.hair} />
          <path d="M12.4 16c-.2-6 3.2-9.4 7.6-9.4s7.8 3.4 7.6 9.4c-2.4-2.8-5-4.2-7.6-4.2s-5.2 1.4-7.6 4.2Z" fill={l.hair} />
        </>}
        {l.style === "none" && <path d="M12.6 14.6c.6-4.6 3.6-7 7.4-7s6.8 2.4 7.4 7c-1.8-1.6-4.4-2.4-7.4-2.4s-5.6.8-7.4 2.4Z" fill={l.hair} />}
        {l.beard && <path d="M12.8 18.6c.4 5.4 3.6 8.2 7.2 8.2s6.8-2.8 7.2-8.2c-1 1.8-2.6 2.6-4.2 2.6h-6c-1.6 0-3.2-.8-4.2-2.6Z" fill={l.hair} opacity=".88" />}
        <circle cx="17.2" cy="17.4" r=".95" fill="#2a1d17" />
        <circle cx="22.8" cy="17.4" r=".95" fill="#2a1d17" />
        {l.glasses && <g fill="none" stroke="#2a1d17" strokeWidth=".8">
          <circle cx="17.2" cy="17.4" r="2.3" /><circle cx="22.8" cy="17.4" r="2.3" /><path d="M19.5 17.4h1" />
        </g>}
        <path d="M18.3 22.6q1.7.9 3.4 0" fill="none" stroke={l.beard ? "#f7d9c4" : "#9a4b3a"} strokeWidth="1" strokeLinecap="round" />
      </g>
    </svg>
  );
}
