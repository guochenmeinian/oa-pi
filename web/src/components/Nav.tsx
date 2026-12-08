"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import s from "./Nav.module.css";

/* 顶栏左边：品牌 + 对话 / 评测 两个页签 */
export default function Nav() {
  const path = usePathname();
  return (
    <nav className={s.nav}>
      <b className={s.brand}>oa-gym-pi</b>
      <Link href="/" className={path === "/" ? s.on : s.tab}>对话</Link>
      <Link href="/eval" className={path.startsWith("/eval") ? s.on : s.tab}>评测</Link>
    </nav>
  );
}
