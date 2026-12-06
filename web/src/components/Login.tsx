"use client";

import { useEffect, useId, useRef, useState } from "react";
import { login, setToken, type User } from "@/lib/api";
import { CORPUS, ORG, PERSONAS, type Persona } from "@/lib/demo";
import Icon, { type IconName } from "./Icon";
import Mascot, { type Mood } from "./Mascot";
import styles from "./Login.module.css";

const GITHUB = "https://github.com/guochenmeinian/oa-agent";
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

/* Diego 的头像：随手画的插画头像，不用外部图片 */
function DiegoAvatar({ size = 28 }: { size?: number }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className={styles.face}>
      <clipPath id={id}><circle cx="20" cy="20" r="20" /></clipPath>
      <g clipPath={`url(#${id})`}>
        <rect width="40" height="40" fill="#dfe8ff" />
        <path d="M5 41c1.2-8.4 7.2-12.6 15-12.6S33.8 32.6 35 41Z" fill="#3b5bdb" />
        <path d="M16.4 28.6 20 32.4l3.6-3.8" fill="none" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
        <rect x="17" y="22" width="6" height="7" rx="2" fill="#dca282" />
        <ellipse cx="20" cy="17.2" rx="7.6" ry="8.6" fill="#f0c2a2" />
        <path d="M12.6 16.4c-.8-6.4 3-10.6 8-10.6 4.8 0 8.2 3.2 7.6 9.8-1.6-2.6-3.8-4.2-6.8-4.6-2.4 1.6-5.6 3.2-8.8 5.4Z" fill="#3b2a22" />
        <path d="M12.8 18.6c.4 5.4 3.6 8.2 7.2 8.2s6.8-2.8 7.2-8.2c-1 1.8-2.6 2.6-4.2 2.6h-6c-1.6 0-3.2-.8-4.2-2.6Z" fill="#3b2a22" opacity=".88" />
        <circle cx="17.2" cy="17.4" r=".95" fill="#2a1d17" />
        <circle cx="22.8" cy="17.4" r=".95" fill="#2a1d17" />
        <path d="M18.3 22.6q1.7.9 3.4 0" fill="none" stroke="#f7d9c4" strokeWidth="1" strokeLinecap="round" />
      </g>
    </svg>
  );
}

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

function Demo() {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [active, setActive] = useState(0);
  const [run, setRun] = useState(0);
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(true);
  const [about, setAbout] = useState(false);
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
    setAuto(false); setAbout(false);
    if (i === active) setRun(r => r + 1); else setActive(i);
  }
  function toggleAbout() { setAuto(false); setAbout(a => !a); }

  return (
    <div className={styles.window} ref={ref}>
      <aside className={styles.side}>
        <div className={styles.sideTop}><span className={styles.dots}><i /><i /><i /></span></div>
        <button className={`${styles.agentRow} ${about ? styles.agentOn : ""}`} onClick={toggleAbout}>
          <span className={styles.agentAvatar}><Mascot size={34} /></span>
          <span className={styles.agentText}><b>oa-pi</b><small>早上好 Diego，今天想问点什么？</small></span>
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
        <button className={styles.sideFoot} onClick={toggleAbout}><DiegoAvatar size={28} />Diego Rossi</button>
      </aside>
      {about && <Profile onClose={() => setAbout(false)} />}

      <div className={styles.main}>
        <div className={styles.mainTop}>
          <button className={styles.agentHead} onClick={toggleAbout} aria-expanded={about}>
            <span className={styles.agentBig}><Mascot size={46} mood={about ? "happy" : mood} track={!about && (mood === "idle" || done)} /></span>
            <span className={styles.agentChip}>oa-pi</span>
          </button>
          <button className={styles.replay} onClick={() => pick(active)} disabled={!done} title="重放"><Icon name="refresh" size={13} /></button>
        </div>
        <div className={`${styles.thread} ${about ? styles.dim : ""}`} key={`${active}-${run}`}>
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
        </div>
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
        <span className={styles.avatar}>{p.initials}</span>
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
  { no: "02", title: "工具", text: "模型通过工具查数据。不同身份能用的工具不同，工具内部还会再核对一次权限。" },
  { no: "03", title: "校验", text: "回答发出前先核对一遍：每句话都要对得上检索到的原文，对不上就重写。" },
  { no: "04", title: "过程", text: "查了什么、调了哪个工具、花了多久，回答时都会实时显示出来。" },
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
  const [adminOpen, setAdminOpen] = useState(false);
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
  const admins = PERSONAS.filter(p => p.admin);
  const cheer = { onMouseEnter: () => setHeroMood("happy"), onMouseLeave: () => setHeroMood("idle") };

  return (
    <div className={styles.page}>
      <header className={styles.nav}>
        <a href="#top" className={styles.brand}><Mascot size={28} />oa-pi</a>
        <nav className={styles.links}>
          <a href="#demo">演示</a>
          <a href="#how">怎么做的</a>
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
        <p className={styles.caption}>录好的演示，点左侧对话可以切换</p>
      </section>

      <section className={styles.how} id="how">
        <div className={styles.howHead}>
          <h2>怎么做的</h2>
          <div>
            <p>参照飞书上的<a href={SERIES} target="_blank" rel="noreferrer">《如何基于 Pi 开发自己的 Agent 项目》</a>一步步搭的，系列里讲到的工具、上下文、校验和 Trace 都用上了。</p>
            <p>制度文档取自 GitLab 公开的员工手册，共 {CORPUS.docs.toLocaleString()} 篇。员工、工资和休假记录都是生成的假数据，涉及 {ORG.employees} 名虚构员工。</p>
          </div>
        </div>
        <div className={styles.parts}>
          {PARTS.map((p, i) => (
            <article key={p.no} className={styles.part}>
              <span className={styles.partNo}>教程第 {p.no} 篇</span>
              <h3>{p.title}</h3>
              <p>{p.text}</p>
              <div className={styles.partVisual}><PartVisual i={i} /></div>
            </article>
          ))}
        </div>
      </section>

      <section className={styles.start} id="start">
        <h2>选个身份试试</h2>
        <p>不同身份能看到的数据不一样，可以换着身份问同一个问题。</p>
        {error && <div className={styles.error}>{error}</div>}
        <div className={styles.personas}>
          {employees.map(p => <PersonaCard key={p.user} p={p} busy={busyUser === p.user} onPick={() => enter(p.user, p.pass)} />)}
        </div>
        <div className={styles.adminRow}>
          {adminOpen ? admins.map(p => (
            <button key={p.user} onClick={() => enter(p.user, p.pass)} disabled={!!busyUser}>
              {busyUser === p.user ? <span className={styles.spinner} /> : <Icon name="shield" size={14} />}{p.name}
            </button>
          )) : <button className={styles.adminLink} onClick={() => setAdminOpen(true)}>管理员入口<Icon name="arrow" size={13} /></button>}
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
