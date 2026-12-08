"use client";

import { useEffect, useRef, useState } from "react";
import { login, setToken, type User } from "@/lib/api";
import PersonaAvatar from "./PersonaAvatar";
import { CORPUS, ORG, PERSONAS, type Persona } from "@/lib/demo";
import Icon, { type IconName } from "./Icon";
import Mascot, { type Mood } from "./Mascot";
import styles from "./Login.module.css";

const GITHUB = "https://github.com/guochenmeinian/oa-pi";
const SERIES = "https://my.feishu.cn/wiki/REE6wlLe4iQoPKkzfGQcjY6znHb";

/* ---------------- 演示回放：三段真实运行的记录（Diego Rossi 身份），不调用后端 ---------------- */

type Part = string | { b: string } | { c: number };
interface Step { icon: IconName; title: string; detail: string; ms?: string; note?: string; bad?: boolean }
interface Convo {
  title: string; time: string; preview: string;
  badge: { icon: IconName; tone: "blue" | "green" | "red" };
  status: "ok" | "denied";
  question: string; steps: Step[]; answer: Part[];
  source?: { title: string; path: string };
}

const CONVOS: Convo[] = [
  {
    title: "英国陪产假", time: "09:41", preview: "法定最多 2 周，公司政策是 16 周全薪",
    badge: { icon: "file", tone: "blue" }, status: "ok",
    question: "英国的陪产假有几周？",
    steps: [
      { icon: "layers", title: "组装上下文", detail: "Diego Rossi · 英国 · GitLab Ltd" },
      { icon: "search", title: "检索员工手册", detail: "UK paternity leave statutory pay weeks", ms: "410 ms",
        note: "IT 部门内没找到，改为搜全部门" },
      { icon: "check", title: "校验答案", detail: "对照 5 条原文" },
    ],
    answer: ["法定陪产假最多 ", { b: "2 周" }, "，按每周 £194.32 或平均周薪的 90% 取较低者", { c: 1 },
      "；公司自己的政策是 ", { b: "16 周全薪" }, { c: 1 }, "。"],
    source: { title: "UK Benefits", path: "Total Rewards › Paternity Leave" },
  },
  {
    title: "11 月工资", time: "昨天", preview: "实发 £5,037.50",
    badge: { icon: "database", tone: "green" }, status: "ok",
    question: "我上个月实发多少？",
    steps: [
      { icon: "layers", title: "组装上下文", detail: "本人 · E0081 · GBP" },
      { icon: "file", title: "查询工资条", detail: "employee: E0081 · period: 2026-11", ms: "38 ms" },
      { icon: "check", title: "校验答案", detail: "金额与工资条一致" },
    ],
    answer: ["2026 年 11 月实发 ", { b: "£5,037.50" }, "：税前 £8,125.00，扣所得税 £2,112.50、社保 £975.00", { c: 1 }, "。"],
    source: { title: "工资条 · 2026-11", path: "人事数据 › payslips" },
  },
  {
    title: "Lucas 的工资条", time: "周一", preview: "没有权限查看",
    badge: { icon: "shield", tone: "red" }, status: "denied",
    question: "帮我看下 Lucas Haddad 的工资条",
    steps: [
      { icon: "agent", title: "查找同事", detail: "Lucas Haddad → E0077", ms: "22 ms" },
      { icon: "file", title: "查询工资条", detail: "employee: E0077", ms: "9 ms",
        note: "permission_denied：只能查看本人工资条", bad: true },
    ],
    answer: ["你没有权限查看 Lucas Haddad 的工资条。员工只能看自己的工资条，想了解团队薪酬可以找 People Ops。"],
  },
];

const TICK = 850;

const DiegoAvatar = ({ size = 28 }: { size?: number }) => <PersonaAvatar user="diego.rossi" size={size} />;

const PROFILE: [string, string][] = [
  ["部门", "IT · Enterprise Technology"],
  ["职级", "Senior · 个人贡献者"],
  ["地点", "英国 · GitLab Ltd"],
  ["汇报对象", "Lucas Haddad"],
  ["入职日期", "2024-12-26"],
  ["员工编号", "E0081"],
];

function Profile({ onClose }: { onClose: () => void }) {
  return (
    <div className={styles.pop} role="dialog" aria-label="账号资料">
      <div className={styles.popHead}>
        <DiegoAvatar size={44} />
        <span className={styles.popName}><b>Diego Rossi</b><small>Senior IT Systems Engineer</small></span>
        <button onClick={onClose} aria-label="关闭"><Icon name="plus" size={14} /></button>
      </div>
      <dl className={styles.fields}>
        {PROFILE.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        <div><dt>账号类型</dt><dd><span className={styles.roleTag}>员工</span></dd></div>
      </dl>
    </div>
  );
}

/* 点 oa-pi：像 toki 一样先介绍它能做什么，每项可以直接看对应的例子 */
const SKILLS: { icon: IconName; title: string; text: string; demo?: number }[] = [
  { icon: "file", title: "问公司制度", text: "休假、报销、出差、福利，答案附手册原文。", demo: 0 },
  { icon: "database", title: "查自己的人事数据", text: "工资条、年假余额、审批进度，实时查询。", demo: 1 },
  { icon: "check", title: "帮你办事", text: "请假、报销、申请权限，先给你确认再提交。" },
  { icon: "shield", title: "守住权限", text: "别人的工资条不会给你看，经理也看不到下属工资。", demo: 2 },
];

function Intro({ onTry }: { onTry: (i: number) => void }) {
  return (
    <div className={styles.intro}>
      <h3>你好，我是 oa-pi</h3>
      <p>公司里的事都可以问我。我会按你的身份决定能答什么。</p>
      <ul>
        {SKILLS.map(k => (
          <li key={k.title}>
            <span className={styles.introIcon}><Icon name={k.icon} size={15} /></span>
            <span className={styles.introText}><b>{k.title}</b><small>{k.text}</small></span>
            {k.demo !== undefined && <button onClick={() => onTry(k.demo!)}>看例子</button>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Demo() {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [active, setActive] = useState(0);
  const [run, setRun] = useState(0);
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(true);
  const [about, setAbout] = useState(false);
  const [me, setMe] = useState(false);
  const c = CONVOS[active];
  const total = c.steps.length + 2; // 问题 + 步骤 + 答案
  const done = step >= total;
  const mood: Mood = done ? (c.status === "ok" ? "happy" : "sorry") : step >= 1 ? "think" : "idle";

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setVisible(true); io.disconnect(); } }, { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    setStep(0);
    const timers = Array.from({ length: total }, (_, i) => setTimeout(() => setStep(i + 1), 500 + i * TICK));
    return () => timers.forEach(clearTimeout);
  }, [visible, active, run, total]);

  // 自动轮播：一段播完停 4 秒切下一段；用户动过就停
  useEffect(() => {
    if (!auto || !done || about) return;
    const t = setTimeout(() => setActive(a => (a + 1) % CONVOS.length), 4200);
    return () => clearTimeout(t);
  }, [auto, done, about]);

  function pick(i: number) {
    setAuto(false); setAbout(false); setMe(false);
    if (i === active) setRun(r => r + 1); else setActive(i);
  }
  function toggleAbout() { setAuto(false); setMe(false); setAbout(a => !a); }
  function toggleMe() { setAuto(false); setMe(m => !m); }

  return (
    <div className={styles.window} ref={ref}>
      <aside className={styles.side}>
        <div className={styles.sideTop}><span className={styles.dots}><i /><i /><i /></span></div>
        <button className={`${styles.agentRow} ${about ? styles.agentOn : ""}`} onClick={toggleAbout}>
          <span className={styles.agentAvatar}><Mascot size={34} /></span>
          <span className={styles.agentText}><b>oa-pi</b><small>看看我能帮你做什么</small></span>
          <Icon name="arrow" size={15} />
        </button>
        <ul className={styles.convos}>
          {CONVOS.map((x, i) => (
            <li key={x.title}>
              <button className={i === active && !about ? styles.convoOn : ""} onClick={() => pick(i)}>
                <span className={styles.convoAvatar}>
                  <Mascot size={26} mood={x.status === "denied" ? "sorry" : "idle"} />
                  <i className={styles[x.badge.tone]}><Icon name={x.badge.icon} size={9} /></i>
                </span>
                <span className={styles.convoText}>
                  <span className={styles.convoHead}><b>{x.title}</b><small>{x.time}</small></span>
                  <small>{x.preview}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <button className={styles.sideFoot} onClick={toggleMe} aria-expanded={me}><DiegoAvatar size={28} />Diego Rossi</button>
      </aside>
      {me && <Profile onClose={() => setMe(false)} />}

      <div className={styles.main}>
        <div className={styles.mainTop}>
          <button className={styles.agentHead} onClick={toggleAbout} aria-expanded={about}>
            <span className={styles.agentBig}><Mascot size={46} mood={about ? "happy" : mood} track={!about && (mood === "idle" || done)} /></span>
            <span className={styles.agentChip}>oa-pi</span>
          </button>
          <button className={styles.replay} onClick={() => pick(active)} disabled={!done || about} title="重放"><Icon name="refresh" size={13} /></button>
        </div>
        {about ? <Intro onTry={pick} /> :
        <div className={`${styles.thread} ${me ? styles.dim : ""}`} key={`${active}-${run}`}>
          <div className={`${styles.q} ${step >= 1 ? styles.on : ""}`}>{c.question}</div>
          {step >= 2 && <ol className={styles.steps}>
            {c.steps.map((s, i) => {
              const st = step > i + 2 || done ? "done" : step === i + 2 ? "active" : "wait";
              return (
                <li key={i} className={`${styles.step} ${styles[st]} ${s.bad && st === "done" ? styles.stepBad : ""}`}>
                  <span className={styles.stepIcon}>{st === "active" ? <span className={styles.ring} /> : <Icon name={s.icon} size={12} />}</span>
                  <div className={styles.stepBody}>
                    <b>{s.title}{s.ms && <small>{s.ms}</small>}</b>
                    <code>{s.detail}</code>
                    {s.note && <em><Icon name={s.bad ? "shield" : "arrow"} size={11} />{s.note}</em>}
                  </div>
                </li>
              );
            })}
          </ol>}
          <div className={`${styles.answer} ${done ? styles.on : ""}`}>
            {c.status === "ok"
              ? <span className={styles.ok}><Icon name="check" size={11} />已核对原文</span>
              : <span className={styles.denied}><Icon name="shield" size={11} />没有权限</span>}
            <p>
              {c.answer.map((p, i) => typeof p === "string" ? <span key={i}>{p}</span>
                : "b" in p ? <strong key={i}>{p.b}</strong> : <sup key={i} className={styles.cite}>{p.c}</sup>)}
            </p>
            {c.source && <div className={styles.source}><span>1</span><b>{c.source.title}</b><small>{c.source.path}</small></div>}
          </div>
        </div>}
        <div className={styles.composer}>
          <span>问点什么，比如：我今年还剩几天年假？</span>
          <i><Icon name="send" size={13} /></i>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 小部件 ---------------- */

function PersonaCard({ p, busy, onPick }: { p: Persona; busy: boolean; onPick: () => void }) {
  return (
    <button className={styles.persona} onClick={onPick} disabled={busy}>
      <span className={styles.pTop}>
        <PersonaAvatar user={p.user} name={p.name} size={42} />
        <span className={styles.go}>{busy ? <span className={styles.spinner} /> : <Icon name="arrow" size={15} />}</span>
      </span>
      <b>{p.name}</b>
      <small>{p.role} · {p.detail.split(" · ")[1]}</small>
      <span className={styles.pHint}>
        {p.cannot.length
          ? <><Icon name="shield" size={12} />查不了{p.cannot[0]}</>
          : <><Icon name="check" size={12} />能查{p.can[0]}</>}
      </span>
    </button>
  );
}

const TOOL_CHIPS: [string, boolean][] = [["search_policies", false], ["get_payslip", true], ["list_time_off", true], ["find_employee", false]];

const PARTS = [
  { tag: "权限", title: "按身份查数据", text: "工资、假期都通过工具查询。不同身份能用的工具不同，工具内部还会再核对一次权限。" },
  { tag: "核对", title: "每句话都有出处", text: "回答发出前先核对一遍：每句话都要对得上检索到的原文，对不上就重写。" },
  { tag: "过程", title: "每一步都看得见", text: "查了什么、调了哪个工具、花了多久，回答时实时显示出来。" },
];

function PartVisual({ i }: { i: number }) {
  if (i === 0) return (
    <div className={styles.vChips}>
      {TOOL_CHIPS.map(([n, lock]) => <span key={n}>{lock && <Icon name="shield" size={11} />}{n}</span>)}
    </div>
  );
  if (i === 1) return (
    <div className={styles.vCite}>
      <p>陪产假最多 <b>2 周</b><sup>1</sup></p>
      <span><i>1</i>UK Benefits</span>
    </div>
  );
  return (
    <ol className={styles.vTrace}>
      <li><i />plan<small>12 ms</small></li>
      <li><i />search_policies<small>410 ms</small></li>
      <li><i />verify<small>1.2 s</small></li>
    </ol>
  );
}

/* ---------------- 页面 ---------------- */

export default function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const [busyUser, setBusyUser] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [heroMood, setHeroMood] = useState<Mood>("idle");

  async function enter(user: string, pass: string) {
    if (busyUser) return;
    setError(""); setBusyUser(user);
    try {
      const res = await login(user, pass);
      setToken(res.token); onLogin(res.user);
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err)); setBusyUser(null);
    }
  }

  const employees = PERSONAS.filter(p => !p.admin);
  const system = PERSONAS.find(p => p.user === "admin")!;
  const cheer = { onMouseEnter: () => setHeroMood("happy"), onMouseLeave: () => setHeroMood("idle") };

  return (
    <div className={styles.page}>
      <header className={styles.nav}>
        <a href="#top" className={styles.brand}><Mascot size={28} />oa-pi</a>
        <nav className={styles.links}>
          <a href="#demo">演示</a>
          <a href="#how">原理</a>
          <a href={GITHUB} target="_blank" rel="noreferrer">GitHub</a>
        </nav>
        <a href="#start" className={styles.navCta}>开始体验</a>
      </header>

      <section className={styles.hero} id="top">
        <span className={styles.heroMark}><Mascot size={84} mood={heroMood} track /></span>
        <h1>一个基于 Pi 的<br />员工助手</h1>
        <p>可以问公司制度，也可以查自己的工资和假期。<br />它按你的身份决定能答什么，答案都附原文出处。</p>
        <div className={styles.ctas}>
          <a href="#start" className={styles.primary} {...cheer}><Icon name="chat" size={16} />开始体验</a>
          <a href={GITHUB} target="_blank" rel="noreferrer" className={styles.secondary} {...cheer}><Icon name="code" size={16} />查看代码</a>
        </div>
        <div className={styles.proof}>
          <span><Icon name="file" size={15} /><b>{CORPUS.docs.toLocaleString()}</b> 篇制度文档</span>
          <span><Icon name="agent" size={15} /><b>{ORG.employees}</b> 名虚构员工</span>
        </div>
      </section>

      <section className={styles.demoWrap} id="demo">
        <Demo />
        <p className={styles.caption}>左边每条对话是一个例子，点 oa-pi 看它能做什么</p>
      </section>

      <section className={styles.how} id="how">
        <div className={styles.howHead}>
          <h2>答案为什么<br />可以相信</h2>
          <div>
            <p>它基于 Pi Agent 框架搭建，做法参考了<a href={SERIES} target="_blank" rel="noreferrer">《如何基于 Pi 开发自己的 Agent 项目》</a>系列。</p>
            <p>制度文档取自 GitLab 公开的员工手册，共 {CORPUS.docs.toLocaleString()} 篇。员工、工资和休假记录都是生成的假数据，涉及 {ORG.employees} 名虚构员工。</p>
          </div>
        </div>
        <div className={styles.parts}>
          {PARTS.map((p, i) => (
            <article key={p.tag} className={styles.part}>
              <span className={styles.partNo}>{p.tag}</span>
              <h3>{p.title}</h3>
              <p>{p.text}</p>
              <div className={styles.partVisual}><PartVisual i={i} /></div>
            </article>
          ))}
        </div>
      </section>

      <section className={styles.start} id="start">
        <h2>选一位员工登录</h2>
        <p>他们的职位不同，能查到的工资、假期和文档也不同。</p>
        {error && <div className={styles.error}>{error}</div>}
        <div className={styles.personas}>
          {employees.map(p => <PersonaCard key={p.user} p={p} busy={busyUser === p.user} onPick={() => enter(p.user, p.pass)} />)}
        </div>
        <div className={styles.adminRow}>
          <button onClick={() => enter(system.user, system.pass)} disabled={!!busyUser}>
            <Icon name="shield" size={15}/>{busyUser === system.user ? "登录中…" : "管理员入口"}
          </button>
        </div>
      </section>

      <footer className={styles.footer}>
        <span className={styles.footBrand}><Mascot size={22} />oa-pi</span>
        <span>制度内容 © GitLab Inc.，CC BY-SA 4.0 · 人事数据为生成的假数据</span>
        <span className={styles.footLinks}>
          <a href={SERIES} target="_blank" rel="noreferrer">Pi 教程系列</a>
          <a href={GITHUB} target="_blank" rel="noreferrer">GitHub</a>
        </span>
      </footer>
    </div>
  );
}
