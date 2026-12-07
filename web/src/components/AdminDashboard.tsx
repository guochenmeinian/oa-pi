"use client";

import { useCallback, useEffect, useState } from "react";
import { dashboard, type Dashboard, type User } from "@/lib/api";
import Icon, { type IconName } from "./Icon";
import styles from "./admin/admin.module.css";
import OverviewPanel from "./admin/OverviewPanel";
import DeptPanel from "./admin/DeptPanel";
import ReviewPanel from "./admin/ReviewPanel";
import LoopPanel from "./admin/LoopPanel";
import AgentPanel from "./admin/AgentPanel";
import InsightsPanel from "./admin/InsightsPanel";

import StructurePanel from "./admin/StructurePanel";
import UsagePanel from "./admin/UsagePanel";

type Tab = "structure" | "overview" | "usage" | "dept" | "review" | "loop" | "insights" | "agent";
const TABS: { key: Tab; label: string; sub: string; icon: IconName }[] = [
  { key: "dept", label: "制度文档", sub: "助手可引用已启用的文档。展开标题可查看详情或更改状态。", icon: "building" },
  { key: "review", label: "回答审核", sub: "系统根据新文档出题。请对照制度，逐题判断助手是否答对。", icon: "review" },
  { key: "structure", label: "系统结构", sub: "按业务查看 Skill 和工具，按集合查看数据库字段", icon: "grid" },
  { key: "overview", label: "运行统计", sub: "查看问答量和各部门的审核进度", icon: "grid" },
  { key: "usage", label: "Token 用量", sub: "模型调用的 token、缓存命中和估算费用，按来源、轮次、工具和实验变体拆分", icon: "activity" },
  { key: "loop", label: "反馈与改进", sub: "追查答错的原因，查看策略更新", icon: "loop" },
  { key: "insights", label: "记忆与实验", sub: "查看记忆使用和策略试用情况", icon: "brain" },
  { key: "agent", label: "部门助手", sub: "查看各部门助手的配置和使用情况", icon: "agent" },
];

export default function AdminDashboard({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [tab, setTab] = useState<Tab | null>(null);
  const [deptId, setDeptId] = useState(user.dept_id || "");
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [sideOpen, setSideOpen] = useState(false);
  const filter = { deptId, setDeptId };

  const refresh = useCallback(async () => {
    try {
      const next = await dashboard();
      setData(next);
      setTab(current => current ?? (next.pending_review_count ? "review" : "dept"));
      setError("");
    }
    catch (e) { setError(String(e instanceof Error ? e.message : e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const current = TABS.find(t => t.key === tab);

  function renderTab(t: (typeof TABS)[number]) {
    return <button key={t.key} aria-current={tab === t.key ? "page" : undefined} className={`${styles.navItem} ${tab === t.key ? styles.navActive : ""}`} onClick={() => {setTab(t.key);setSideOpen(false)}}>
        <span className={styles.navIcon}><Icon name={t.icon} size={18}/></span><span><b>{t.label}</b></span>
        {t.key === "review" && (data?.pending_review_count || 0) > 0 && <em title="全部待审核单">{data!.pending_review_count}</em>}
      </button>;
  }

  return <div className={styles.wrap}>
    <aside className={`${styles.sidebar} ${sideOpen ? styles.sidebarMobileOpen : ""}`}>
      <div className={styles.brand}><span className={styles.brandSeal}>OA</span><span><b>oa-pi</b><small>管理控制台</small></span></div>
      <nav className={styles.nav} aria-label="管理导航">
        {TABS.slice(0, 3).map(renderTab)}
        <details className={styles.advancedNav}>
          <summary>更多管理工具</summary>
          {TABS.slice(3).map(renderTab)}
        </details>
      </nav>
      <div className={styles.sidebarFoot}><button onClick={onLogout}><Icon name="logout" size={16}/>退出系统</button></div>
    </aside>
    {sideOpen && <button className={styles.backdrop} onClick={() => setSideOpen(false)} aria-label="关闭菜单"/>}
    <section className={styles.workspace}>
      <header className={styles.header}>
        <button aria-label="打开导航" className={styles.mobileMenu} onClick={() => setSideOpen(true)}><Icon name="menu"/></button>
        <div><h1>{current?.label || "管理台"}</h1><p>{current?.sub}</p></div>
        <div className={styles.headerRight}>
          <button className={styles.refreshBtn} onClick={refresh} aria-label="刷新数据"><Icon name="refresh" size={16}/>刷新</button>
          <div className={styles.userInfo}>{user.dept_id ? user.name : "Admin"}</div>
        </div>
      </header>
      <main className={styles.body}>
        {error && <div className={styles.errorBanner}><Icon name="shield" size={17}/>{error}</div>}
        {loading ? <div className={styles.loading}><span/><b>正在加载…</b></div> : data && <>
          {tab === "structure" && <StructurePanel systemAdmin={!user.dept_id} revision={data}/>}
          {tab === "overview" && <OverviewPanel data={data}/>}
          {tab === "usage" && <UsagePanel/>}
          {tab === "dept" && <DeptPanel {...filter} data={data} refresh={refresh} user={user}/>}
          {tab === "review" && <ReviewPanel {...filter} data={data} refresh={refresh}/>}
          {tab === "loop" && <LoopPanel data={data} refresh={refresh} user={user}/>}
          {tab === "insights" && <InsightsPanel user={user}/>}
          {tab === "agent" && <AgentPanel data={data}/>}
        </>}
      </main>
    </section>
  </div>;
}
