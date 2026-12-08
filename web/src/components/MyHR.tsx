"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ApiError, listApprovals, listPayslips, listTimeOff, myReports,
  type EmployeeProfile, type EmployeePublic, type OARequest, type Payslip, type TimeOffRecord, type TimeOffSummary,
} from "@/lib/api";
import { APPROVER_ROLES } from "@/lib/requests";
import Icon from "./Icon";
import { ApprovalsTab, RequestsTab } from "./Requests";
import styles from "./MyHR.module.css";

type Tab = "payslips" | "timeoff" | "team" | "requests" | "approvals";

const num = (v: number, d = 2) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const money = (cur: string, v: number) => `${cur} ${num(v)}`;
const compact = (v: number) => (v >= 1e6 ? `${num(v / 1e6, 2)}M` : v >= 1e4 ? `${num(v / 1000, 1)}k` : num(v, 0));
const label = (k: string) => k.replace(/_/g, " ");
const initials = (name: string) => name.split(/\s+/).map(s => s[0]).join("").slice(0, 2).toUpperCase();
const EARNINGS: Record<string, string> = { base: "基本工资", annual_bonus: "年度奖金", on_call: "值班补贴", spot_bonus: "即时奖励" };
const MONTHS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"];
const TYPE_LABELS: Record<string, string> = {
  vacation: "年假", sick: "病假", parental: "育儿假", public_holiday_swap: "公共假日调休", unpaid: "无薪假",
  bereavement: "丧假", family: "家事假", compassionate: "关怀假", study: "学习假", jury_duty: "陪审假", personal: "事假",
};
const TYPE_COLORS = ["#0052ff", "#5c8fff", "#0a0b0d", "#8a919e", "#b8ccff", "#3b3f47", "#cfd3d9"];

/** 每月休假天数（按开始日期归月）。 */
function byMonth(records: TimeOffRecord[]) {
  const out = Array(12).fill(0) as number[];
  for (const r of records) out[Number(r.start.slice(5, 7)) - 1] += r.days;
  return out;
}

function MonthStrip({ records, small }: { records: TimeOffRecord[]; small?: boolean }) {
  const m = byMonth(records);
  const max = Math.max(1, ...m);
  return (
    <div className={`${styles.strip} ${small ? styles.stripSmall : ""}`}>
      {m.map((d, i) => (
        <div key={i} className={styles.stripCell} title={`${i + 1} 月 · ${d} 天`}>
          <span style={{ opacity: d ? 0.25 + 0.75 * (d / max) : 1 }} className={d ? styles.stripOn : ""}>{!small && d ? d : ""}</span>
          {!small && <small>{MONTHS[i]}</small>}
        </div>
      ))}
    </div>
  );
}

function PayChart({ slips, selected, onSelect }: { slips: Payslip[]; selected: string | null; onSelect: (p: string) => void }) {
  const max = Math.max(...slips.map(s => s.gross));
  const [hover, setHover] = useState<string | null>(null);
  const focus = slips.find(s => s.period === (hover || selected));
  return (
    <div className={styles.chart}>
      <div className={styles.chartTop}>
        {focus && <><b>{money(focus.currency, focus.net)}</b><span>{focus.period} 到手 · 税前 {money(focus.currency, focus.gross)}</span></>}
      </div>
      <div className={styles.bars} onMouseLeave={() => setHover(null)}>
        {slips.map(s => (
          <button key={s.period} className={`${styles.barCol} ${s.period === selected ? styles.barSel : ""}`}
            onMouseEnter={() => setHover(s.period)} onClick={() => onSelect(s.period)} aria-label={s.period}>
            <span className={styles.barGross} style={{ height: `${(s.gross / max) * 100}%` }}>
              <span className={styles.barNet} style={{ height: `${(s.net / s.gross) * 100}%` }} />
            </span>
            {s.unpaid_leave_days > 0 && <i className={styles.barFlag} title={`无薪假 ${s.unpaid_leave_days} 天`} />}
            <small>{s.period.slice(5)}</small>
          </button>
        ))}
      </div>
      <div className={styles.legend}><span><i className={styles.lgNet} />到手</span><span><i className={styles.lgGross} />扣除</span><span><i className={styles.lgFlag} />有无薪假</span></div>
    </div>
  );
}

function Breakdown({ s }: { s: Payslip }) {
  const items = Object.entries(s.deductions).sort((a, b) => b[1] - a[1]);
  const earn = Object.entries(s.earnings || {});
  return (
    <div className={styles.breakdown}>
      {earn.length > 1 && earn.map(([k, v]) => (
        <div key={k} className={styles.bdRow}>
          <span>+ {EARNINGS[k] || label(k)}</span>
          <div className={styles.bdTrack}><i className={styles.bdGross} style={{ width: `${Math.max(1.5, (v / s.gross) * 100)}%`, opacity: .55 }} /></div>
          <b>{num(v)}</b>
        </div>
      ))}
      <div className={styles.bdRow}>
        <span>税前</span>
        <div className={styles.bdTrack}><i className={styles.bdGross} style={{ width: "100%" }} /></div>
        <b>{money(s.currency, s.gross)}</b>
      </div>
      {items.map(([k, v]) => (
        <div key={k} className={styles.bdRow}>
          <span>− {label(k)}</span>
          <div className={styles.bdTrack}><i className={styles.bdDed} style={{ width: `${Math.max(1.5, (v / s.gross) * 100)}%` }} /></div>
          <b>{num(v)}<em>{((v / s.gross) * 100).toFixed(1)}%</em></b>
        </div>
      ))}
      <div className={`${styles.bdRow} ${styles.bdNetRow}`}>
        <span>到手</span>
        <div className={styles.bdTrack}><i className={styles.bdNet} style={{ width: `${(s.net / s.gross) * 100}%` }} /></div>
        <b>{money(s.currency, s.net)}</b>
      </div>
      {s.unpaid_leave_days > 0 && <p className={styles.bdNote}><Icon name="clock" size={13} />本月有 {s.unpaid_leave_days} 天无薪假，已从税前工资中扣除</p>}
    </div>
  );
}

/** 我的人事：直接调用 /hr、/org 接口（与问答里的工具走同一套 HRService 权限）。 */
export default function MyHR({ profile, onClose, onAsk }: { profile: EmployeeProfile; onClose: () => void; onAsk?: (q: string) => void }) {
  const isManager = profile.direct_reports.length > 0;
  const [tab, setTab] = useState<Tab>("payslips");
  const [slips, setSlips] = useState<Payslip[] | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [timeOff, setTimeOff] = useState<TimeOffSummary | null>(null);
  const [reports, setReports] = useState<EmployeePublic[] | null>(null);
  const [reportOff, setReportOff] = useState<Record<string, TimeOffSummary | string>>({});
  const [error, setError] = useState("");
  const year = 2026;

  // 审批：有审批角色才显示；没有角色但队列里确有待办（如系统负责人）也显示。403 视为无权限。
  const hasApproverRole = profile.roles.some(r => APPROVER_ROLES.includes(r)) || profile.capabilities.includes("approvals:inbox");
  const [approvals, setApprovals] = useState<OARequest[] | null>(null);
  const [approvalsError, setApprovalsError] = useState("");
  const [approvalsDenied, setApprovalsDenied] = useState(false);
  useEffect(() => {
    listApprovals().then(setApprovals).catch(e => {
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) setApprovalsDenied(true);
      else setApprovalsError(e instanceof Error ? e.message : String(e));
    });
  }, []);
  const showApprovals = !approvalsDenied && (hasApproverRole || (approvals?.length ?? 0) > 0);

  useEffect(() => {
    setError("");
    const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
    if (tab === "payslips" && !slips) listPayslips().then(s => { setSlips(s); setPeriod(s.at(-1)?.period ?? null); }).catch(fail);
    if (tab === "timeoff" && !timeOff) listTimeOff(undefined, year).then(setTimeOff).catch(fail);
    if (tab === "team" && !reports) myReports().then(rs => {
      setReports(rs);
      rs.forEach(r => listTimeOff(r.emp_id, year)
        .then(d => setReportOff(o => ({ ...o, [r.emp_id]: d })))
        .catch(e => setReportOff(o => ({ ...o, [r.emp_id]: e instanceof Error ? e.message : String(e) }))));
    }).catch(fail);
  }, [tab, slips, timeOff, reports]);

  const slip = slips?.find(s => s.period === period) || null;
  const ytd = useMemo(() => {
    if (!slips?.length) return null;
    const inYear = slips.filter(s => s.period.startsWith(String(year)));
    return { gross: inYear.reduce((a, s) => a + s.gross, 0), net: inYear.reduce((a, s) => a + s.net, 0), n: inYear.length, cur: slips[0].currency };
  }, [slips]);
  const types = useMemo(() => {
    const m = new Map<string, number>();
    timeOff?.records.forEach(r => m.set(r.type, (m.get(r.type) || 0) + r.days));
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [timeOff]);

  const ask = (q: string) => { onAsk?.(q); onClose(); };

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <section className={styles.panel} onClick={e => e.stopPropagation()}>
        <header className={styles.head}>
          <span className={styles.avatar}>{initials(profile.name)}</span>
          <div className={styles.headText}>
            <h2>{profile.name}</h2>
            <p>{profile.title} · {profile.level}</p>
            <p>{profile.country} · {profile.entity} · {profile.emp_id}</p>
          </div>
          <button className={styles.close} onClick={onClose} aria-label="关闭">×</button>
        </header>
        <div className={styles.roles}>{profile.roles.map(r => <em key={r}>{r}</em>)}</div>

        <nav className={styles.tabs}>
          <button className={tab === "payslips" ? styles.active : ""} onClick={() => setTab("payslips")}><Icon name="file" size={15} />工资条</button>
          <button className={tab === "timeoff" ? styles.active : ""} onClick={() => setTab("timeoff")}><Icon name="clock" size={15} />休假</button>
          {isManager && <button className={tab === "team" ? styles.active : ""} onClick={() => setTab("team")}><Icon name="agent" size={15} />团队<b>{profile.direct_reports.length}</b></button>}
          <button className={tab === "requests" ? styles.active : ""} onClick={() => setTab("requests")}><Icon name="file" size={15} />申请</button>
          {showApprovals && (
            <button className={tab === "approvals" ? styles.active : ""} onClick={() => setTab("approvals")}>
              <Icon name="inbox" size={15} />审批{approvals && approvals.length > 0 && <b key={approvals.length} className={styles.countBadge}>{approvals.length}</b>}
            </button>
          )}
        </nav>

        {error && <div className={styles.error}>{error}</div>}

        {tab === "payslips" && (
          !slips ? <div className={styles.loading}><i /><i /><i /></div> : slips.length === 0 ? <div className={styles.empty}>没有工资条记录</div> : (
            <div className={styles.body} key="pay">
              {ytd && (
                <div className={styles.kpis}>
                  <div><small>{year} 年累计到手</small><b>{compact(ytd.net)}</b><span>{ytd.cur} · {ytd.n} 个月</span></div>
                  <div><small>累计税前</small><b>{compact(ytd.gross)}</b><span>{ytd.cur}</span></div>
                  <div><small>平均扣除率</small><b>{(100 - (ytd.net / ytd.gross) * 100).toFixed(1)}%</b><span>税 + 社保 + 福利</span></div>
                </div>
              )}
              <PayChart slips={slips} selected={period} onSelect={setPeriod} />
              {slip && (
                <div className={styles.card}>
                  <div className={styles.cardHead}><b>{slip.period} 明细</b><small>点击柱状图切换月份</small></div>
                  <Breakdown s={slip} />
                </div>
              )}
              {onAsk && slip && (
                <div className={styles.askRow}>
                  <button onClick={() => ask(`${slip.period} 的工资为什么扣了这么多？各项扣除是怎么算的？`)}><Icon name="chat" size={14} />问助手：这个月的扣除怎么算的</button>
                </div>
              )}
            </div>
          )
        )}

        {tab === "timeoff" && (
          !timeOff ? <div className={styles.loading}><i /><i /><i /></div> : (
            <div className={styles.body} key="off">
              <div className={styles.kpis}>
                <div><small>{year} 年已休</small><b>{timeOff.total_days}</b><span>天 · {timeOff.records.length} 次</span></div>
                <div className={styles.kpiWide}>
                  <small>按类型</small>
                  {types.length ? <>
                    <div className={styles.typeBar}>{types.map(([t, d], i) => <i key={t} style={{ flex: d, background: TYPE_COLORS[i % TYPE_COLORS.length] }} title={`${TYPE_LABELS[t] || t} ${d} 天`} />)}</div>
                    <div className={styles.typeLegend}>{types.map(([t, d], i) => <span key={t}><i style={{ background: TYPE_COLORS[i % TYPE_COLORS.length] }} />{TYPE_LABELS[t] || label(t)} {d}</span>)}</div>
                  </> : <span>暂无</span>}
                </div>
              </div>
              <div className={styles.card}>
                <div className={styles.cardHead}><b>按月分布</b><small>颜色越深休得越多</small></div>
                <MonthStrip records={timeOff.records} />
              </div>
              {timeOff.records.length > 0 && (
                <div className={styles.records}>
                  {timeOff.records.map(r => (
                    <div key={r.id} className={styles.record}>
                      <span className={styles.recDate}><b>{r.start.slice(5).replace("-", "/")}</b>{r.end !== r.start && <small>→ {r.end.slice(5).replace("-", "/")}</small>}</span>
                      <span className={styles.recType}>{TYPE_LABELS[r.type] || label(r.type)}</span>
                      <span className={styles.recDays}>{r.days} 天</span>
                      <span className={r.status === "approved" ? styles.stOk : styles.stWait}>{r.status === "approved" ? "已批准" : r.status}</span>
                    </div>
                  ))}
                </div>
              )}
              {onAsk && (
                <div className={styles.askRow}>
                  <button onClick={() => ask(`按公司在 ${profile.country} 的政策，我今年还剩几天年假？`)}><Icon name="chat" size={14} />问助手：我还剩几天年假</button>
                </div>
              )}
            </div>
          )
        )}

        {tab === "team" && (
          <div className={styles.body} key="team">
            <p className={styles.note}><Icon name="shield" size={14} />经理可以查看直属下属的休假，但不能查看下属工资条。</p>
            {!reports ? <div className={styles.loading}><i /><i /><i /></div> : reports.map(r => {
              const off = reportOff[r.emp_id];
              return (
                <div key={r.emp_id} className={styles.member}>
                  <span className={styles.mAvatar}>{initials(r.name)}</span>
                  <div className={styles.mText}>
                    <b>{r.name}</b>
                    <small>{r.title} · {r.country}</small>
                    {off && typeof off !== "string" ? <MonthStrip records={off.records} small /> : null}
                  </div>
                  <div className={styles.mDays}>
                    {!off ? <span className={styles.dotLoad} /> : typeof off === "string" ? <small>无权限</small> : <><b>{off.total_days}</b><small>天</small></>}
                  </div>
                  {onAsk && <button className={styles.mAsk} onClick={() => ask(`${r.name} 今年休了哪些假？`)} aria-label={`询问 ${r.name}`}><Icon name="chat" size={14} /></button>}
                </div>
              );
            })}
          </div>
        )}
        {tab === "requests" && <RequestsTab onAsk={onAsk ? ask : undefined} />}

        {tab === "approvals" && showApprovals && (
          <ApprovalsTab items={approvals} error={approvalsError}
            onDecided={id => setApprovals(xs => xs?.filter(x => x._id !== id) ?? xs)} />
        )}
      </section>
    </div>
  );
}
