/** 申请单 / 待确认单的展示用常量与格式化（聊天卡片和「申请」「审批」面板共用）。 */
import type { IconName } from "@/components/Icon";
import type { OARequest, PendingAction, RequestStatus, RequestStep } from "./api";

/** 有审批职责的角色（§2 approvals:inbox）。 */
export const APPROVER_ROLES = ["manager", "dept_head", "people_ops", "finance_ops", "legal", "security"];

export const REQUEST_TYPES: Record<string, { label: string; icon: IconName }> = {
  leave: { label: "请假", icon: "calendar" },
  expense: { label: "报销", icon: "receipt" },
  travel: { label: "出差", icon: "plane" },
  purchase: { label: "采购", icon: "cart" },
  access: { label: "系统权限", icon: "key" },
  equipment: { label: "设备", icon: "laptop" },
  it_ticket: { label: "IT 工单", icon: "ticket" },
  security_report: { label: "安全事件", icon: "alert" },
  letter: { label: "证明信", icon: "mail" },
  contract: { label: "合同", icon: "pen" },
  disclosure: { label: "利益申报", icon: "flag" },
  training: { label: "培训", icon: "award" },
  referral: { label: "内推", icon: "userPlus" },
  profile_change: { label: "资料变更", icon: "user" },
  relocation: { label: "调动", icon: "globe" },
  offboarding: { label: "离职", icon: "logout" },
};

export function typeMeta(type: string | null | undefined): { label: string; icon: IconName } {
  return (type && REQUEST_TYPES[type]) || { label: type || "申请", icon: "file" };
}

export type Tone = "ok" | "warn" | "bad" | "info" | "quiet";

export const REQUEST_STATUS: Record<RequestStatus, { label: string; tone: Tone }> = {
  pending: { label: "审批中", tone: "info" },
  returned: { label: "待修改", tone: "warn" },
  submitted: { label: "已提交", tone: "info" },
  open: { label: "待处理", tone: "info" },
  in_progress: { label: "处理中", tone: "info" },
  approved: { label: "已通过", tone: "ok" },
  resolved: { label: "已解决", tone: "ok" },
  rejected: { label: "已驳回", tone: "bad" },
  cancelled: { label: "已撤回", tone: "quiet" },
};

export function statusMeta(s: string): { label: string; tone: Tone } {
  return REQUEST_STATUS[s as RequestStatus] || { label: s, tone: "quiet" };
}

/** 面板筛选：全部 / 审批中 / 已完成 / 已撤回。 */
export const STATUS_GROUPS: { key: string; label: string; match: (s: string) => boolean }[] = [
  { key: "all", label: "全部", match: () => true },
  { key: "active", label: "进行中", match: s => ["pending", "returned", "submitted", "open", "in_progress"].includes(s) },
  { key: "done", label: "已完成", match: s => ["approved", "rejected", "resolved"].includes(s) },
  { key: "cancelled", label: "已撤回", match: s => s === "cancelled" },
];

export const STEP_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "审批中", tone: "info" },
  approved: { label: "已通过", tone: "ok" },
  rejected: { label: "已驳回", tone: "bad" },
  returned: { label: "已退回", tone: "warn" },
  waiting: { label: "未开始", tone: "quiet" },
  skipped: { label: "已跳过", tone: "quiet" },
};

export const HISTORY_EVENTS: Record<string, string> = {
  submitted: "提交申请", approved: "通过", rejected: "驳回", returned: "退回修改", updated: "修改申请",
  resubmitted: "修改后重新提交", cancelled: "撤回", commented: "备注",
};

/** 正在等待的审批步骤（只对 pending 申请有意义）。 */
export function currentStep(r: OARequest): RequestStep | null {
  if (r.status !== "pending" || r.current_step == null) return null;
  return r.steps[r.current_step] || null;
}

export function stepWho(s: { approver_name: string | null; label: string }): string {
  return s.approver_name || s.label;
}

/** 申请当前进展的一句话，例如「等待 Lucas Haddad 审批」。 */
export function progressText(r: OARequest): string {
  const step = currentStep(r);
  if (step) return `等待 ${stepWho(step)} 审批`;
  if (r.status === "returned") return "已退回，待你修改";
  if (r.status === "open" || r.status === "submitted") {
    const q = { it_ticket: "IT 队列", security_report: "Security 队列", referral: "招聘队列" }[r.type];
    return q ? `已分到${q}` : statusMeta(r.status).label;
  }
  return statusMeta(r.status).label;
}

/** 用于从 history.by（emp_id）反查姓名。 */
export function nameIndex(r: OARequest): Record<string, string> {
  const m: Record<string, string> = { [r.requester]: r.requester_name };
  for (const s of r.steps) {
    if (s.approver_id && s.approver_name) m[s.approver_id] = s.approver_name;
  }
  return m;
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtUsd(v: number | null | undefined): string {
  if (v == null) return "";
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** payload 里值得在审批列表展示的字段，按优先级。 */
const PAYLOAD_FIELDS: [string, string][] = [
  ["leave_type", "假期类型"], ["start", "开始"], ["end", "结束"], ["days", "天数"],
  ["category", "类目"], ["amount", "金额"], ["currency", "币种"], ["expense_date", "发生日期"],
  ["destination_city", "目的地"], ["purpose", "目的"], ["vendor_name", "供应商"],
  ["system_id", "系统"], ["role", "角色"], ["action", "操作"], ["duration_days", "期限（天）"],
  ["item", "物品"], ["letter_type", "类型"], ["contract_type", "类型"], ["counterparty", "对方"],
  ["kind", "类型"], ["title", "名称"], ["provider", "机构"], ["cost", "费用"], ["start_date", "开始"],
  ["candidate_name", "候选人"], ["field", "字段"], ["new_value", "新值"], ["to_city", "调往"],
  ["effective_date", "生效日期"], ["last_day", "最后工作日"], ["reason", "原因"],
  ["justification", "理由"], ["description", "说明"], ["note", "备注"],
];

const VALUE_LABELS: Record<string, string> = {
  vacation: "年假", sick: "病假", family: "家事假", parental: "育儿假", unpaid: "无薪假", public_holiday_swap: "公共假日调休",
  grant: "开通", revoke: "撤销", customer: "客户", conference: "会议", team: "团队", other: "其他",
  laptop_refresh: "笔记本换新", monitor: "显示器", headset: "耳机", keyboard: "键盘",
  employment_verification: "在职证明", income: "收入证明", visa_support: "签证支持函",
  voluntary: "主动离职", involuntary: "非主动离职",
};

export function payloadFields(payload: Record<string, unknown> | undefined, max = 4): { label: string; value: string }[] {
  if (!payload) return [];
  const out: { label: string; value: string }[] = [];
  for (const [k, label] of PAYLOAD_FIELDS) {
    const v = payload[k];
    if (v == null || v === "" || typeof v === "object") continue;
    if (k === "currency" && (payload.amount != null || payload.cost != null)) continue;
    let s = String(v);
    if ((k === "amount" || k === "cost") && typeof v === "number") {
      s = `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}${payload.currency ? ` ${String(payload.currency)}` : ""}`;
    }
    out.push({ label, value: VALUE_LABELS[s] || s });
    if (out.length >= max) break;
  }
  return out;
}

/** 待确认单是否已过期（服务端状态或 expires_at 已过）。 */
export function isExpired(a: PendingAction, now = Date.now()): boolean {
  if (a.status === "expired") return true;
  if (a.status !== "pending" || !a.expires_at) return false;
  const t = new Date(a.expires_at).getTime();
  return !Number.isNaN(t) && t < now;
}
