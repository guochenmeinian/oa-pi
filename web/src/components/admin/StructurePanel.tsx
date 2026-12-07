"use client";

import { useEffect, useState } from "react";
import {
  businessStructure, databaseStructure,
  type BusinessStructure, type DatabaseStructure, type Dashboard,
} from "@/lib/api";
import { TOOL_LABELS } from "@/lib/toolLabels";
import styles from "./structure.module.css";

function ToolList({ names }: { names: string[] }) {
  return <ul className={styles.children}>{names.map(name =>
    <li key={name}>{TOOL_LABELS[name] || name} <code>{name}</code></li>
  )}</ul>;
}

function BusinessTree({ data }: { data: BusinessStructure }) {
  return <>
    <h2>业务 <small>{data.domains.length} 个领域 · {data.domains.reduce((n, d) => n + d.skills.length, 0)} 个 Skill · {data.tool_count} 个工具</small></h2>
    {data.domains.map((domain, i) => <details className={styles.group} key={domain.name} open={i === 0}>
      <summary>{domain.name} <small>{domain.skills.length} 个 Skill</small></summary>
      <div className={styles.children}>{domain.skills.map((skill, j) =>
        <details key={skill.name} open={i === 0 && j === 0}>
          <summary>{skill.title} <code>{skill.name}</code></summary>
          <p>{skill.description}</p>
          <ToolList names={skill.tools}/>
          {skill.requests.length > 0 && <p>可起草申请 · {skill.requests.join("、")}</p>}
        </details>)}</div>
    </details>)}
    <details className={styles.group}><summary>共用基础工具 <small>{data.base_tools.length} 个</small></summary>
      <ToolList names={data.base_tools}/>
    </details>
  </>;
}

function DatabaseTree({ data }: { data: DatabaseStructure }) {
  return <>
    <h2>{data.storage} <small>{data.groups.reduce((n, g) => n + g.collections.length, 0)} 个集合</small></h2>
    <p>每个集合最多取 {data.sample_limit} 条记录，展示其中出现的顶层字段和类型。</p>
    {data.groups.map((group, i) => <details className={styles.group} open={i === 0} key={group.name}>
      <summary>{group.name} <small>{group.collections.length} 个集合</small></summary>
      <div className={styles.children}>{group.collections.map(collection =>
        <details key={collection.name}>
          <summary><code>{collection.name}</code> <small>{Object.keys(collection.fields).length || 0} 个采样字段</small></summary>
          {Object.keys(collection.fields).length ? <dl className={styles.fields}>
            {Object.entries(collection.fields).map(([name, types]) =>
              <div key={name}><dt>{name}</dt><dd>{types.join(" / ")}</dd></div>)}
          </dl> : <p>暂无样本记录</p>}
        </details>
      )}</div>
    </details>)}
  </>;
}

export default function StructurePanel({ systemAdmin, revision }: { systemAdmin: boolean; revision: Dashboard }) {
  const [view, setView] = useState<"business" | "database">("business");
  const [business, setBusiness] = useState<BusinessStructure>();
  const [database, setDatabase] = useState<DatabaseStructure>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const showDatabase = systemAdmin && view === "database";
  useEffect(() => {
    let current = true;
    setError("");
    const fetchView = async () => {
      if (showDatabase) {
        setDatabase(undefined);
        const value = await databaseStructure();
        if (current) setDatabase(value);
      } else {
        setBusiness(undefined);
        const value = await businessStructure();
        if (current) setBusiness(value);
      }
    };
    fetchView().catch(e => { if (current) setError(e instanceof Error ? e.message : String(e)); });
    return () => { current = false; };
  }, [showDatabase, revision, attempt]);

  return <section className={styles.panel}>
    <div className={styles.switcher} role="group" aria-label="结构视图">
      <button aria-pressed={!showDatabase} onClick={() => setView("business")}>业务结构</button>
      {systemAdmin && <button aria-pressed={showDatabase} onClick={() => setView("database")}>数据库结构</button>}
    </div>
    {error ? <p role="alert">{error} <button onClick={() => setAttempt(n => n + 1)}>重试</button></p>
      : showDatabase ? database ? <DatabaseTree data={database}/> : <p role="status">正在读取集合字段…</p>
      : business ? <BusinessTree data={business}/> : <p role="status">正在读取业务结构…</p>}
  </section>;
}
