"""审批引擎：待确认单（pending action）→ 申请单（request）→ 逐级审批。

- prepare_*  工具只做校验并生成待确认单，模型不能提交；
- 用户在界面上点「确认」（POST /actions/{id}/confirm）才会生成申请单；
- 申请单按审批矩阵逐级流转，审批人通过/驳回；每一步记入 history（审计）。
规则见 docs/business-spec.md §4。
"""
from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Optional

from app.oa.context import UserContext
from app.oa.hr_service import NotFound, PermissionDenied
from app.storage.store import DataStore

ACTION_TTL = timedelta(minutes=30)
OPEN_STATUSES = {"pending", "returned"}               # 还能修改 / 撤回的申请状态
WITHDRAWABLE = {"pending", "returned", "open", "submitted"}

TYPE_LABELS = {
    "leave": "请假", "expense": "报销", "travel": "出差", "purchase": "采购", "access": "系统权限",
    "equipment": "设备", "it_ticket": "IT 工单", "security_report": "安全上报", "letter": "证明信",
    "contract": "合同", "disclosure": "申报", "training": "成长基金", "referral": "内推",
    "profile_change": "信息变更", "relocation": "搬迁", "offboarding": "离职",
}
PREFIX = {
    "leave": "LV", "expense": "EXP", "travel": "TRV", "purchase": "PO", "access": "AR", "equipment": "EQ",
    "it_ticket": "IT", "security_report": "SEC", "letter": "LTR", "contract": "CTR", "disclosure": "DSC",
    "training": "GD", "referral": "REF", "profile_change": "PRF", "relocation": "REL", "offboarding": "OFF",
}
ROLE_LABELS = {
    "manager": "直属经理", "dept_head": "部门负责人", "finance_ops": "财务", "people_ops": "People Ops",
    "legal": "法务", "security": "安全团队", "system_owner": "系统负责人", "it_ops": "IT",
}
DECISIONS = {"approve": "通过", "reject": "驳回", "return": "退回修改"}
QUEUE_ROLES = {"finance_ops", "people_ops", "legal", "security"}
# 无审批、直接进入处理队列的类型
NO_APPROVAL = {"it_ticket": ("open", "it_ops"), "security_report": ("open", "security"),
               "referral": ("submitted", "people_ops")}
LEAVE_LABELS = {"vacation": "年假", "sick": "病假", "family": "家事假", "parental": "育儿假",
                "unpaid": "无薪假", "public_holiday_swap": "公共假日调休"}
EXPENSE_LABELS = {"lodging": "住宿", "travel_meals": "出差餐费", "client_meals": "客户招待",
                  "ground_transport": "市内交通", "internet_travel": "出差上网", "books": "书籍",
                  "business_cards": "名片", "coworking": "共享办公", "home_office": "居家办公设备",
                  "home_office_equipment": "居家办公设备", "home_internet": "家庭宽带", "office_supplies": "办公耗材",
                  "training": "培训", "other": "其他"}
SENIORITY = ["CEO", "VP", "Senior Director", "Director", "Senior Manager", "Manager", "Principal", "Staff",
             "Senior", "Intermediate", "Associate"]
SYMBOL = {"USD": "$", "GBP": "£", "EUR": "€", "INR": "₹", "JPY": "¥", "CAD": "C$", "AUD": "A$", "NZD": "NZ$",
          "SGD": "S$", "KRW": "₩", "BRL": "R$"}

# 额度缺省值（与 data/org/policy_limits.json 一致；数据缺失时兜底）
DEFAULTS = {"single_item_usd": 5000, "late_days": 90, "monthly_cap_usd": 10000, "us_receipt_threshold_usd": 50,
            "training_annual_usd": 10000, "training_vp_threshold_usd": 1000, "training_lead_days": 30,
            "laptop_refresh_years": 3, "gift_manager_only_usd": 100, "gift_return_usd": 250,
            "relocation_lead_days": 60, "flight_domestic_days": 14, "flight_international_days": 21,
            "lodging_usd": 300}


class WorkflowError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass
class Draft:
    type: str
    title: str
    payload: dict[str, Any]
    summary: list[dict[str, str]] = field(default_factory=list)
    checks: list[dict[str, str]] = field(default_factory=list)
    chain: list[str] = field(default_factory=list)   # 审批角色，按顺序
    amount_usd: Optional[float] = None
    owner: Optional[str] = None                       # system_owner 的员工号

    def ok(self, text: str) -> None:
        self.checks.append({"level": "ok", "text": text})

    def warn(self, text: str) -> None:
        self.checks.append({"level": "warn", "text": text})

    def block(self, text: str) -> None:
        self.checks.append({"level": "block", "text": text})

    def add(self, label: str, value: Any) -> None:
        if value not in (None, "", []):
            self.summary.append({"label": label, "value": str(value)})

    def need(self, role: str) -> None:
        if role not in self.chain:
            self.chain.append(role)

    @property
    def blocking(self) -> bool:
        return any(c["level"] == "block" for c in self.checks)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: Optional[datetime] = None) -> str:
    return (dt or _now()).isoformat()


def parse_date(value: Any, field_name: str) -> date:
    try:
        return date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        raise WorkflowError("bad_arguments", f"{field_name} must be a date like 2026-12-15") from None


def business_days(start: date, end: date) -> int:
    days, d = 0, start
    while d <= end:
        if d.weekday() < 5:
            days += 1
        d += timedelta(days=1)
    return days


def money(amount: float, currency: str) -> str:
    sym = SYMBOL.get(currency, "")
    if currency in {"JPY", "KRW"}:
        return f"{sym}{amount:,.0f}" if sym else f"{amount:,.0f} {currency}"
    return f"{sym}{amount:,.2f}" if sym else f"{amount:,.2f} {currency}"


def _num(value: Any, name: str, required: bool = True) -> Optional[float]:
    if value in (None, ""):
        if required:
            raise WorkflowError("bad_arguments", f"{name} is required")
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        raise WorkflowError("bad_arguments", f"{name} must be a number") from None


def _text(args: dict[str, Any], name: str, required: bool = True) -> str:
    value = str(args.get(name) or "").strip()
    if required and not value:
        raise WorkflowError("bad_arguments", f"{name} is required")
    return value


class Workflow:
    def __init__(self, store: DataStore, today: Optional[Callable[[], date]] = None) -> None:
        self.store = store
        self.today = today or date.today

    # ------------------------------------------------------------------ 基础数据
    async def limits(self) -> dict[str, Any]:
        return await self.store.get("policy_limits", "default") or {}

    async def category(self, name: str) -> dict[str, Any]:
        return ((await self.limits()).get("categories") or {}).get(name) or {}

    async def limit(self, category: str, key: str, default: float) -> float:
        value = (await self.category(category)).get(key)
        return float(value) if isinstance(value, (int, float)) else float(default)

    async def fx(self, currency: str) -> float:
        rate = ((await self.limits()).get("fx_per_usd") or {}).get(currency)
        return float(rate) if rate else 1.0

    async def to_usd(self, amount: float, currency: str) -> float:
        return round(amount / await self.fx(currency), 2)

    async def employee(self, emp_id: str) -> dict[str, Any]:
        emp = await self.store.get("employees", emp_id) if emp_id else None
        if emp is None:
            raise NotFound(f"员工不存在: {emp_id}")
        return emp

    async def _currency(self, ctx: UserContext, args: dict[str, Any]) -> str:
        cur = str(args.get("currency") or "").upper().strip()
        if cur:
            return cur
        emp = await self.store.get("employees", ctx.emp_id) or {}
        return emp.get("currency") or "USD"

    # ------------------------------------------------------------------ 审批人
    @staticmethod
    def _rank(emp: dict[str, Any]) -> int:
        level = emp.get("level") or ""
        return SENIORITY.index(level) if level in SENIORITY else len(SENIORITY)

    async def _queue_display(self, role: str, exclude: str) -> Optional[dict[str, Any]]:
        members = [e for e in await self.store.find("employees") if role in (e.get("roles") or [])
                   and e.get("emp_id") != exclude]
        return min(members, key=self._rank) if members else None

    async def resolve_step(self, role: str, requester: dict[str, Any], owner: Optional[str] = None
                           ) -> Optional[dict[str, Any]]:
        step = {"role": role, "label": ROLE_LABELS.get(role, role), "approver_id": None, "approver_name": None,
                "queue": None, "status": "waiting", "decided_by": None, "decided_at": None, "comment": None}
        me = requester["emp_id"]
        if role == "manager":
            if not requester.get("manager_id"):
                return None
            mgr = await self.store.get("employees", requester["manager_id"])
            step.update(approver_id=requester["manager_id"], approver_name=(mgr or {}).get("name"))
        elif role == "dept_head":
            emps = await self.store.find("employees")
            heads = [e for e in emps if e.get("dept_id") == requester.get("dept_id") and e.get("level") == "VP"]
            head = heads[0] if heads else next((e for e in emps if e.get("level") == "CEO"), None)
            if head is None or head["emp_id"] == me:
                return None
            step.update(approver_id=head["emp_id"], approver_name=head.get("name"))
        elif role == "system_owner":
            if not owner or owner == me:
                return None
            emp = await self.store.get("employees", owner)
            step.update(approver_id=owner, approver_name=(emp or {}).get("name"))
        elif role == "it_ops":
            emps = [e for e in await self.store.find("employees")
                    if e.get("dept_id") == "dept_it" and "manager" in (e.get("roles") or [])
                    and e.get("level") not in {"VP", "CEO"} and e["emp_id"] != me]
            if not emps:
                return None
            head = min(emps, key=self._rank)
            step.update(approver_id=head["emp_id"], approver_name=head.get("name"))
        elif role in QUEUE_ROLES:
            shown = await self._queue_display(role, me)
            step.update(queue=role, approver_name=(shown or {}).get("name"))
        else:
            return None
        return step

    async def resolve_chain(self, draft: Draft, requester: dict[str, Any]) -> list[dict[str, Any]]:
        steps: list[dict[str, Any]] = []
        seen: set[str] = set()
        for role in draft.chain:
            step = await self.resolve_step(role, requester, draft.owner)
            key = step and (step["approver_id"] or f"queue:{step['queue']}")
            if step and key not in seen:  # 同一个人不重复审批（如经理同时是部门负责人）
                seen.add(key)
                steps.append(step)
        return steps

    # ------------------------------------------------------------------ 各类型校验
    async def _leave(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        kind = _text(a, "leave_type")
        if kind not in LEAVE_LABELS:
            raise WorkflowError("bad_arguments", f"leave_type must be one of {', '.join(LEAVE_LABELS)}")
        start, end = parse_date(a.get("start"), "start"), parse_date(a.get("end") or a.get("start"), "end")
        today = self.today()
        days = business_days(start, end) if end >= start else 0
        d = Draft("leave", f"请假 · {LEAVE_LABELS[kind]} {start:%m-%d} 至 {end:%m-%d}（{days} 个工作日）",
                  {"leave_type": kind, "start": start.isoformat(), "end": end.isoformat(), "days": days,
                   "note": str(a.get("note") or "").strip()})
        d.add("类型", LEAVE_LABELS[kind])
        d.add("日期", f"{start.isoformat()} 至 {end.isoformat()}")
        d.add("工作日", f"{days} 天")
        d.add("备注", d.payload["note"])
        if end < start:
            d.block("结束日期早于开始日期")
        if kind == "sick":
            if start < today - timedelta(days=14):
                d.block("病假只能补报 14 天内的")
        elif start < today:
            d.block("开始日期已经过去，只有病假可以补报")
        for r in await self.store.find("time_off", {"emp_id": ctx.emp_id}):
            if r.get("status") != "cancelled" and r.get("start", "") <= end.isoformat() \
                    and (r.get("end") or r.get("start", "")) >= start.isoformat():
                d.block(f"与已登记的假期重叠：{r.get('start')} 至 {r.get('end') or r.get('start')}")
        for r in await self.store.find("requests", {"requester": ctx.emp_id, "type": "leave"}):
            if r.get("status") not in OPEN_STATUSES or r["_id"] == a.get("_amending"):
                continue
            p = r.get("payload") or {}
            if p.get("start", "") <= end.isoformat() and p.get("end", "") >= start.isoformat():
                d.block(f"与审批中的请假申请 {r['_id']} 重叠")
        if kind == "vacation" and days >= 10:
            d.warn("连续 10 个工作日以上，建议至少提前 4 周告知团队并安排交接")
        d.need("manager")
        if kind in {"parental", "unpaid"} or (kind == "sick" and days > 5):
            d.need("people_ops")
            if kind == "sick":
                d.warn("病假超过 5 个工作日，People Ops 可能需要医生证明")
        if not d.blocking and not any(c["level"] == "warn" for c in d.checks):
            d.ok("日期有效，与已有假期不冲突")
        return d

    async def _expense(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        cat = _text(a, "category")
        if cat not in EXPENSE_LABELS:
            raise WorkflowError("bad_arguments", f"category must be one of {', '.join(EXPENSE_LABELS)}")
        amount = _num(a.get("amount"), "amount") or 0.0
        cur = await self._currency(ctx, a)
        usd = await self.to_usd(amount, cur)
        when = parse_date(a.get("expense_date"), "expense_date")
        desc = _text(a, "description")
        emp = await self.employee(ctx.emp_id)
        label = EXPENSE_LABELS.get(cat, cat)
        d = Draft("expense", f"报销 · {label} {money(amount, cur)}",
                  {"category": cat, "amount": amount, "currency": cur, "amount_usd": usd,
                   "expense_date": when.isoformat(), "description": desc, "has_receipt": bool(a.get("has_receipt")),
                   "nights": a.get("nights"), "days": a.get("days"), "attendees": a.get("attendees")},
                  amount_usd=usd)
        d.add("类目", label)
        d.add("金额", money(amount, cur) + ("" if cur == "USD" else f"（约 ${usd:,.2f}）"))
        d.add("日期", when.isoformat())
        d.add("说明", desc)
        if a.get("attendees"):
            d.add("参与人数", a.get("attendees"))
        general = await self.category("expense_general")
        single = float(general.get("max_single_item_usd") or DEFAULTS["single_item_usd"])
        late = int(general.get("late_claim_days") or DEFAULTS["late_days"])
        cap = float(general.get("monthly_limit_usd") or DEFAULTS["monthly_cap_usd"])
        if usd > single:
            d.block(f"单笔超过 ${single:,.0f}，需要走采购流程（prepare_purchase_request），不能报销")
        if when > self.today():
            d.block("支出日期在未来")
        elif (self.today() - when).days > late:
            d.warn(f"支出已超过 {late} 天，需要经理特批才能报销")
        receipt_needed = emp.get("country") != "United States" or usd > DEFAULTS["us_receipt_threshold_usd"]
        if receipt_needed and not a.get("has_receipt"):
            d.block("缺少凭证：非美国员工所有支出都需要凭证，美国员工超过 $50 需要凭证")
        # 按类目单位换算后比较额度
        rule = await self.category(cat)
        limit_usd = rule.get("limit_usd")
        unit = str(rule.get("unit") or "")
        if isinstance(limit_usd, (int, float)):
            divisor, unit_label = 1.0, "每笔"
            if "night" in unit:
                divisor, unit_label = float(a.get("nights") or 1), "每晚"
            elif "person" in unit:
                divisor, unit_label = float(a.get("attendees") or 1), "每人"
            elif "day" in unit:
                divisor, unit_label = float(a.get("days") or 1), "每天"
            per = usd / max(divisor, 1.0)
            if "year" in unit or "quarter" in unit:
                period_start = when.replace(month=1, day=1) if "year" in unit else \
                    when.replace(month=((when.month - 1) // 3) * 3 + 1, day=1)
                used = sum(float(c.get("amount_usd") or 0) for c in await self.store.find(
                    "expense_claims", {"emp_id": ctx.emp_id, "category": cat})
                    if c.get("status") != "rejected" and c.get("expense_date", "") >= period_start.isoformat())
                if used + usd > limit_usd:
                    d.warn(f"{label}额度 ${limit_usd:,.0f}/{'年' if 'year' in unit else '季度'}，"
                           f"已用 ${used:,.2f}，本笔后超出，需要经理复核")
                else:
                    d.ok(f"在{label}额度内（${limit_usd:,.0f}/{'年' if 'year' in unit else '季度'}，已用 ${used:,.2f}）")
            elif per > limit_usd:
                d.warn(f"超出{label}标准：{unit_label} ${per:,.2f}，上限 ${limit_usd:,.0f}，会提交经理复核")
            else:
                d.ok(f"符合{label}标准（{unit_label} ${per:,.2f} ≤ ${limit_usd:,.0f}）")
        month_start = self.today().replace(day=1).isoformat()
        month_used = sum(float(c.get("amount_usd") or 0) for c in await self.store.find(
            "expense_claims", {"emp_id": ctx.emp_id}) if c.get("status") != "rejected"
            and (c.get("submitted_at") or c.get("expense_date", ""))[:10] >= month_start)
        d.need("manager")
        if month_used + usd > cap:
            d.warn(f"本月已报销 ${month_used:,.2f}，加上本笔超过月上限 ${cap:,.0f}，需要财务审批")
            d.need("finance_ops")
        if usd > 500 or any(c["level"] == "warn" for c in d.checks):
            d.need("finance_ops")
        if cat == "client_meals" and usd > 1000:
            d.need("dept_head")
        return d

    async def _travel(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        city, country = _text(a, "destination_city"), _text(a, "destination_country")
        start, end = parse_date(a.get("start"), "start"), parse_date(a.get("end"), "end")
        cur = await self._currency(ctx, a)
        flight = _num(a.get("est_flight"), "est_flight", False) or 0.0
        lodging = _num(a.get("est_lodging_per_night"), "est_lodging_per_night", False) or 0.0
        other = _num(a.get("est_other"), "est_other", False) or 0.0
        nights = max((end - start).days, 0)
        total = flight + lodging * nights + other
        usd = await self.to_usd(total, cur)
        emp = await self.employee(ctx.emp_id)
        international = country.strip().lower() != (emp.get("country") or "").lower()
        purpose = str(a.get("purpose") or "other")
        d = Draft("travel", f"出差 · {city} {start:%m-%d} 至 {end:%m-%d}",
                  {"destination_city": city, "destination_country": country, "start": start.isoformat(),
                   "end": end.isoformat(), "purpose": purpose, "currency": cur, "est_flight": flight,
                   "est_lodging_per_night": lodging, "est_other": other, "nights": nights, "est_total": total,
                   "international": international}, amount_usd=usd)
        d.add("目的地", f"{city}, {country}")
        d.add("日期", f"{start.isoformat()} 至 {end.isoformat()}（{nights} 晚）")
        d.add("事由", {"customer": "拜访客户", "conference": "参加会议", "team": "团队活动"}.get(purpose, "其他"))
        d.add("预估费用", money(total, cur) + ("" if cur == "USD" else f"（约 ${usd:,.2f}）"))
        if end < start:
            d.block("返回日期早于出发日期")
        lead = (start - self.today()).days
        need_days = int(await self.limit("flight_booking", "international_advance_days" if international else "domestic_advance_days",
                                          DEFAULTS["flight_international_days" if international else "flight_domestic_days"]))
        if lead < 0:
            d.block("出发日期已经过去")
        elif lead < need_days:
            d.warn(f"{'国际' if international else '国内'}机票建议提前 {need_days} 天预订，现在只提前 {lead} 天，票价可能被标记超标")
        cap = await self.limit("lodging", "limit_usd", DEFAULTS["lodging_usd"])
        lodging_usd = await self.to_usd(lodging, cur)
        if lodging and lodging_usd > cap:
            d.warn(f"住宿每晚约 ${lodging_usd:,.0f}，超过 ${cap:,.0f} 标准，需要经理复核")
        d.need("manager")
        if international or usd > 3000:
            d.need("dept_head")
        budget = await self._budget_row(emp.get("dept_id"), "travel")
        if budget:
            remaining = float(budget.get("allocated_usd", 0)) - float(budget.get("spent_usd", 0)) \
                - float(budget.get("committed_usd", 0))
            if remaining < usd:
                d.warn(f"部门本季度差旅预算剩余约 ${remaining:,.0f}，不足以覆盖本次预估，需要部门负责人批准")
                d.need("dept_head")
            else:
                d.ok(f"部门本季度差旅预算剩余约 ${remaining:,.0f}")
        return d

    async def _budget_row(self, dept_id: Optional[str], category: str) -> Optional[dict[str, Any]]:
        rows = [b for b in await self.store.find("budgets", {"dept_id": dept_id, "category": category})]
        return max(rows, key=lambda b: str(b.get("fiscal_quarter"))) if rows else None

    async def _purchase(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        vendor_name = _text(a, "vendor_name")
        desc = _text(a, "description")
        amount = _num(a.get("amount"), "amount") or 0.0
        cur = await self._currency(ctx, a)
        usd = await self.to_usd(amount, cur)
        cat = str(a.get("category") or "other")
        sensitive = bool(a.get("handles_customer_or_personal_data"))
        vendors = await self.store.find("vendors")
        vendor = next((v for v in vendors if v.get("name", "").lower() == vendor_name.lower()), None) or \
            next((v for v in vendors if vendor_name.lower() in v.get("name", "").lower()), None)
        d = Draft("purchase", f"采购 · {vendor.get('name') if vendor else vendor_name} {money(amount, cur)}",
                  {"vendor_name": vendor.get("name") if vendor else vendor_name,
                   "vendor_id": vendor.get("vendor_id") if vendor else None, "description": desc, "amount": amount,
                   "currency": cur, "amount_usd": usd, "category": cat, "handles_customer_or_personal_data": sensitive,
                   "term_months": a.get("term_months")}, amount_usd=usd)
        d.add("供应商", d.payload["vendor_name"])
        d.add("内容", desc)
        d.add("金额", money(amount, cur) + ("" if cur == "USD" else f"（约 ${usd:,.2f}）"))
        if a.get("term_months"):
            d.add("期限", f"{a.get('term_months')} 个月")
        d.add("涉及客户/个人数据", "是" if sensitive else "否")
        d.need("manager")
        d.need("finance_ops")
        if usd >= 25000:
            d.need("dept_head")
        if sensitive:
            d.need("security")
            d.warn("涉及客户或个人数据，需要安全团队做供应商安全评估")
        approved = bool(vendor and vendor.get("status") == "approved")
        if not approved:
            d.warn("该供应商尚未完成准入（vendor onboarding），法务和财务会先做准入审核")
        if not approved or usd >= 25000:
            d.need("legal")
        if cat == "software" and usd <= 5000:
            d.warn("个人使用的软件不能报销，也不必走采购：按手册走 Individual Use Software 申请，用一次性虚拟卡支付")
        if approved and not any(c["level"] == "warn" for c in d.checks):
            d.ok("供应商已准入" + ("，合同在档" if vendor.get("contract_on_file") else ""))
        return d

    async def _check_access_target(self, ctx: UserContext, action: str, target: str) -> None:
        if target == ctx.emp_id:
            return
        if action != "revoke":
            raise PermissionDenied("只能为自己申请权限")
        employee = await self.store.get("employees", target)
        if not employee or not (ctx.is_admin or "security" in ctx.roles
                                or (ctx.can("access:review") and employee.get("manager_id") == ctx.emp_id)):
            raise PermissionDenied("经理只能撤销直属下属的权限")

    async def _access(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        system_id = _text(a, "system_id")
        role = _text(a, "role")
        action = str(a.get("action") or "grant")
        target = str(a.get("employee_id") or ctx.emp_id)
        await self._check_access_target(ctx, action, target)
        systems = await self.store.find("systems")
        system = next((s for s in systems if s.get("system_id") == system_id
                       or s.get("name", "").lower() == system_id.lower()), None)
        name = system.get("name") if system else system_id
        d = Draft("access", f"{'撤销' if action == 'revoke' else '申请'}权限 · {name} {role}",
                  {"system_id": system.get("system_id") if system else system_id, "system_name": name, "role": role,
                   "action": action, "employee_id": target, "justification": str(a.get("justification") or ""),
                   "duration_days": a.get("duration_days")},
                  owner=(system or {}).get("owner_emp_id"))
        d.add("系统", name)
        d.add("角色", role)
        if target != ctx.emp_id:
            emp = await self.store.get("employees", target) or {}
            d.add("对象", emp.get("name", target))
        d.add("理由", d.payload["justification"])
        if a.get("duration_days"):
            d.add("期限", f"{a.get('duration_days')} 天")
        if system is None:
            d.block(f"系统目录里没有 {system_id}，先用 list_systems 确认系统名")
            return d
        if system.get("roles") and role not in system["roles"]:
            d.block(f"{name} 没有 {role} 这个角色，可选：{', '.join(system['roles'])}")
        grants = await self.store.find("access_grants", {"emp_id": target, "system_id": system["system_id"]})
        has_role = any(g.get("role") == role for g in grants)
        if action == "revoke":
            if not has_role:
                d.block(f"对方在 {name} 没有 {role} 权限")
            d.need("system_owner")
            return d
        if has_role:
            d.block(f"你已经有 {name} 的 {role} 权限")
        d.add("敏感级别", {"standard": "普通", "confidential": "机密", "restricted": "受限"}.get(
            system.get("sensitivity"), system.get("sensitivity")))
        d.need("manager")
        d.need("system_owner")
        if system.get("sensitivity") == "restricted":
            dur = a.get("duration_days")
            if not dur or int(dur) > 90:
                d.block("受限系统只能申请临时权限，duration_days 必填且不超过 90 天")
            d.need("security")
        if not d.blocking:
            d.ok(f"{name} 负责人会在经理批准后开通")
        return d

    async def _equipment(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        item = _text(a, "item")
        reason = _text(a, "reason")
        labels = {"laptop_refresh": "电脑换新", "monitor": "显示器", "headset": "耳机", "keyboard": "键盘", "other": "其他设备"}
        d = Draft("equipment", f"设备 · {labels.get(item, item)}",
                  {"item": item, "reason": reason, "asset_id": a.get("asset_id")})
        d.add("申请", labels.get(item, item))
        d.add("原因", reason)
        d.need("manager")
        assets = await self.store.find("assets", {"emp_id": ctx.emp_id})
        asset = None
        if a.get("asset_id"):
            asset = next((x for x in assets if x.get("asset_id") == a.get("asset_id")), None)
            if asset is None:
                d.block(f"设备 {a.get('asset_id')} 不在你名下")
        if item == "laptop_refresh":
            asset = asset or next((x for x in sorted(assets, key=lambda x: x.get("issued", ""))
                                   if x.get("type") == "laptop"), None)
            if asset:
                d.payload["asset_id"] = asset["asset_id"]
                d.add("当前电脑", f"{asset.get('model')}（{asset.get('issued')} 发放）")
                years = await self.limit("laptop", "refresh_years", DEFAULTS["laptop_refresh_years"])
                age = (self.today() - parse_date(asset.get("issued"), "issued")).days / 365.25
                if age < years:
                    d.warn(f"这台电脑使用约 {age:.1f} 年，未满 {years:.0f} 年换新期，需要 IT 例外批准")
                    d.need("it_ops")
                else:
                    d.ok(f"已使用约 {age:.1f} 年，符合 {years:.0f} 年换新条件")
        return d

    async def _it_ticket(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        title = _text(a, "title")
        urgency = str(a.get("urgency") or "normal")
        d = Draft("it_ticket", f"IT 工单 · {title}",
                  {"category": str(a.get("category") or "other"), "title": title,
                   "description": _text(a, "description"), "urgency": urgency})
        d.add("类别", d.payload["category"])
        d.add("标题", title)
        d.add("紧急程度", {"low": "低", "normal": "普通", "high": "高"}.get(urgency, urgency))
        d.ok("提交后进入 IT 服务台队列，不需要审批")
        return d

    async def _security_report(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        kind = _text(a, "kind")
        labels = {"phishing": "钓鱼邮件", "lost_device": "设备丢失", "suspicious_activity": "可疑活动",
                  "data_exposure": "数据泄露", "other": "其他"}
        d = Draft("security_report", f"安全上报 · {labels.get(kind, kind)}",
                  {"kind": kind, "description": _text(a, "description"), "occurred_at": a.get("occurred_at"),
                   "asset_id": a.get("asset_id")})
        d.add("类型", labels.get(kind, kind))
        d.add("经过", d.payload["description"])
        d.add("发生时间", a.get("occurred_at"))
        d.ok("提交后直接进入安全团队队列，不需要审批")
        if kind == "lost_device":
            d.warn("安全团队会通知 IT 远程锁定并擦除设备，请同时修改相关账号密码")
        return d

    async def _letter(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        kind = _text(a, "letter_type")
        labels = {"employment_verification": "在职证明", "income": "收入证明", "visa_support": "签证支持信"}
        include_salary = bool(a.get("include_salary"))
        d = Draft("letter", f"证明信 · {labels.get(kind, kind)}",
                  {"letter_type": kind, "addressee": _text(a, "addressee"), "purpose": _text(a, "purpose"),
                   "include_salary": include_salary})
        d.add("类型", labels.get(kind, kind))
        d.add("收件方", d.payload["addressee"])
        d.add("用途", d.payload["purpose"])
        d.add("包含薪资", "是" if include_salary else "否")
        if include_salary:
            d.warn("含薪资信息，People Ops 会核对后签发")
        d.need("people_ops")
        return d

    async def _contract(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        kind = _text(a, "contract_type")
        labels = {"nda": "保密协议 NDA", "vendor_agreement": "供应商合同", "customer_contract_review": "客户合同审核",
                  "other": "其他合同"}
        value = _num(a.get("value_usd"), "value_usd", False)
        d = Draft("contract", f"合同 · {labels.get(kind, kind)} · {_text(a, 'counterparty')}",
                  {"contract_type": kind, "counterparty": _text(a, "counterparty"),
                   "description": _text(a, "description"), "value_usd": value, "needed_by": a.get("needed_by")},
                  amount_usd=value)
        d.add("类型", labels.get(kind, kind))
        d.add("对方", d.payload["counterparty"])
        d.add("说明", d.payload["description"])
        if value:
            d.add("金额", f"${value:,.2f}")
        d.add("需要日期", a.get("needed_by"))
        d.need("legal")
        if value and value >= 25000:
            d.need("finance_ops")
        return d

    async def _disclosure(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        kind = _text(a, "kind")
        labels = {"conflict_of_interest": "利益冲突", "outside_employment": "外部兼职", "gift_received": "收到礼品",
                  "gift_given": "赠送礼品"}
        value = _num(a.get("value_usd"), "value_usd", False)
        d = Draft("disclosure", f"申报 · {labels.get(kind, kind)} · {_text(a, 'counterparty')}",
                  {"kind": kind, "counterparty": _text(a, "counterparty"), "description": _text(a, "description"),
                   "value_usd": value}, amount_usd=value)
        d.add("类型", labels.get(kind, kind))
        d.add("对方", d.payload["counterparty"])
        d.add("说明", d.payload["description"])
        if value is not None:
            d.add("价值", f"${value:,.2f}")
        d.need("manager")
        gift = kind.startswith("gift")
        if gift and value is not None and value > DEFAULTS["gift_return_usd"]:
            d.warn(f"礼品价值超过 ${DEFAULTS['gift_return_usd']}，通常需要退回或上交公司")
        if not (gift and value is not None and value < DEFAULTS["gift_manager_only_usd"]):
            d.need("legal")
        return d

    async def _training(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        cost = _num(a.get("cost"), "cost") or 0.0
        cur = await self._currency(ctx, a)
        usd = await self.to_usd(cost, cur)
        start = parse_date(a.get("start_date"), "start_date")
        title = _text(a, "title")
        d = Draft("training", f"成长基金 · {title}",
                  {"title": title, "provider": _text(a, "provider"), "kind": str(a.get("kind") or "course"),
                   "cost": cost, "currency": cur, "amount_usd": usd, "start_date": start.isoformat()}, amount_usd=usd)
        d.add("项目", title)
        d.add("机构", d.payload["provider"])
        d.add("费用", money(cost, cur) + ("" if cur == "USD" else f"（约 ${usd:,.2f}）"))
        d.add("开始日期", start.isoformat())
        annual = await self.limit("training_fund", "limit_usd", DEFAULTS["training_annual_usd"])
        vp_over = await self.limit("training_fund", "manager_approval_max_usd", DEFAULTS["training_vp_threshold_usd"])
        used = await self.training_used(ctx.emp_id, start.year)
        if used + usd > annual:
            d.block(f"本年成长基金已用 ${used:,.2f}，加上本笔超过 ${annual:,.0f} 年度上限")
        else:
            d.ok(f"本年已用 ${used:,.2f}，本笔后剩余 ${annual - used - usd:,.2f}")
        if (start - self.today()).days < DEFAULTS["training_lead_days"]:
            d.warn("建议在开始前至少 30 天申请")
        d.need("manager")
        if usd > vp_over:
            d.need("dept_head")
        return d

    async def training_used(self, emp_id: str, year: int) -> float:
        used = 0.0
        for r in await self.store.find("requests", {"requester": emp_id, "type": "training"}):
            if r.get("status") in {"approved", "pending"} and str((r.get("payload") or {}).get("start_date", ""))[:4] == str(year):
                used += float(r.get("amount_usd") or 0)
        for c in await self.store.find("expense_claims", {"emp_id": emp_id, "category": "training"}):
            if c.get("status") != "rejected" and str(c.get("expense_date", ""))[:4] == str(year) and not c.get("request_id"):
                used += float(c.get("amount_usd") or 0)
        return round(used, 2)

    async def _referral(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        email = _text(a, "candidate_email").lower()
        d = Draft("referral", f"内推 · {_text(a, 'candidate_name')} · {_text(a, 'role')}",
                  {"candidate_name": _text(a, "candidate_name"), "candidate_email": email, "role": _text(a, "role"),
                   "relationship": _text(a, "relationship"), "note": str(a.get("note") or "")})
        d.add("候选人", f"{d.payload['candidate_name']}（{email}）")
        d.add("岗位", d.payload["role"])
        d.add("关系", d.payload["relationship"])
        for r in await self.store.find("requests", {"type": "referral"}):
            if (r.get("payload") or {}).get("candidate_email", "").lower() == email and r.get("status") != "cancelled":
                d.block(f"这位候选人已经被推荐过（{r['_id']}）")
        if not d.blocking:
            d.ok("提交后进入招聘团队队列")
        return d

    async def _profile_change(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        field_name = _text(a, "field")
        labels = {"address": "地址", "legal_name": "法定姓名", "emergency_contact": "紧急联系人", "preferred_name": "常用名"}
        if field_name not in labels:
            raise WorkflowError("bad_arguments", f"field must be one of {', '.join(labels)}")
        d = Draft("profile_change", f"信息变更 · {labels[field_name]}",
                  {"field": field_name, "new_value": _text(a, "new_value")})
        d.add("字段", labels[field_name])
        d.add("新值", d.payload["new_value"])
        d.need("people_ops")
        return d

    async def _relocation(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        to_country = _text(a, "to_country")
        effective = parse_date(a.get("effective_date"), "effective_date")
        d = Draft("relocation", f"搬迁 · {_text(a, 'to_city')}, {to_country}",
                  {"to_country": to_country, "to_city": _text(a, "to_city"), "effective_date": effective.isoformat(),
                   "reason": _text(a, "reason")})
        d.add("目的地", f"{d.payload['to_city']}, {to_country}")
        d.add("生效日期", effective.isoformat())
        d.add("原因", d.payload["reason"])
        countries = {(e.get("country") or "").lower() for e in await self.store.find("employees")}
        if to_country.lower() not in countries:
            d.block(f"公司在 {to_country} 没有可雇佣的法律实体，无法直接搬迁")
        else:
            d.warn("跨地区搬迁后薪酬会按新地区系数重新核定")
        if (effective - self.today()).days < await self.limit("relocation", "advance_days", DEFAULTS["relocation_lead_days"]):
            d.warn("生效日期距今不足 60 天，People Ops 可能来不及办理")
        d.need("manager")
        d.need("people_ops")
        d.need("dept_head")
        return d

    async def _offboarding(self, ctx: UserContext, a: dict[str, Any]) -> Draft:
        emp = await self.employee(_text(a, "employee_id"))
        last_day = parse_date(a.get("last_day"), "last_day")
        reason = str(a.get("reason") or "voluntary")
        if emp.get("manager_id") != ctx.emp_id and not ctx.can("payslip:any"):
            raise PermissionDenied("只能为直属下属发起离职（People Ops 除外）")
        d = Draft("offboarding", f"离职 · {emp.get('name')} · 最后工作日 {last_day.isoformat()}",
                  {"employee_id": emp["emp_id"], "employee_name": emp.get("name"), "last_day": last_day.isoformat(),
                   "reason": reason, "notes": str(a.get("notes") or "")})
        d.add("员工", f"{emp.get('name')}（{emp['emp_id']}）")
        d.add("最后工作日", last_day.isoformat())
        d.add("类型", "主动离职" if reason == "voluntary" else "非主动离职")
        if last_day < self.today():
            d.block("最后工作日已经过去")
        d.warn("提交后 People Ops 会联系你确认交接、设备回收和权限关闭；请先不要在公开渠道告知")
        d.need("people_ops")
        return d

    VALIDATORS = {
        "leave": _leave, "expense": _expense, "travel": _travel, "purchase": _purchase, "access": _access,
        "equipment": _equipment, "it_ticket": _it_ticket, "security_report": _security_report, "letter": _letter,
        "contract": _contract, "disclosure": _disclosure, "training": _training, "referral": _referral,
        "profile_change": _profile_change, "relocation": _relocation, "offboarding": _offboarding,
    }

    # ------------------------------------------------------------------ 待确认单
    def _public(self, action: dict[str, Any]) -> dict[str, Any]:
        return {k: v for k, v in action.items() if k not in {"user_id"}} | {"id": action["_id"]}

    async def _save_action(self, ctx: UserContext, session_id: str, kind: str, type_: str, tool: str, title: str,
                           summary: list[dict[str, str]], payload: dict[str, Any], checks: list[dict[str, str]],
                           chain: list[dict[str, Any]], target: Optional[str] = None,
                           amount_usd: Optional[float] = None) -> dict[str, Any]:
        now = _now()
        action = {"_id": f"act_{uuid.uuid4().hex[:12]}", "kind": kind, "type": type_, "tool": tool,
                  "status": "pending", "user_id": ctx.user_id, "emp_id": ctx.emp_id, "session_id": session_id,
                  "title": title, "summary": summary, "payload": payload, "checks": checks,
                  "blocking": any(c["level"] == "block" for c in checks),
                  "approval_chain": [{k: s.get(k) for k in ("role", "label", "approver_id", "approver_name", "queue")}
                                     for s in chain],
                  "target_request_id": target, "result_request_id": None, "amount_usd": amount_usd,
                  "created_at": _iso(now), "expires_at": _iso(now + ACTION_TTL)}
        await self.store.upsert("pending_actions", action)
        return self._public(action)

    async def prepare(self, ctx: UserContext, type_: str, args: dict[str, Any], session_id: str = "",
                      tool: str = "") -> dict[str, Any]:
        if not ctx.emp_id:
            raise PermissionDenied("没有员工记录的账号不能发起申请")
        validator = self.VALIDATORS.get(type_)
        if validator is None:
            raise WorkflowError("bad_arguments", f"unknown request type {type_}")
        draft: Draft = await validator(self, ctx, args)
        requester = await self.employee(ctx.emp_id)
        chain = await self.resolve_chain(draft, requester)
        if type_ in NO_APPROVAL:
            _, queue = NO_APPROVAL[type_]
            draft.add("处理方", ROLE_LABELS.get(queue, queue))
        return await self._save_action(ctx, session_id, "create", type_, tool or f"prepare_{type_}", draft.title,
                                       draft.summary, draft.payload, draft.checks, chain,
                                       amount_usd=draft.amount_usd)

    async def prepare_cancel(self, ctx: UserContext, request_id: str, reason: str, session_id: str = "") -> dict[str, Any]:
        req = await self._request(request_id)
        checks: list[dict[str, str]] = []
        if req.get("requester") != ctx.emp_id:
            raise PermissionDenied("只能撤回自己的申请")
        if req.get("status") not in WITHDRAWABLE:
            checks.append({"level": "block", "text": f"申请当前状态为 {req.get('status')}，不能撤回"})
        else:
            checks.append({"level": "ok", "text": "撤回后审批人不会再收到这条申请"})
        summary = [{"label": "申请", "value": f"{req['_id']} · {req.get('title')}"},
                   {"label": "原因", "value": reason or "—"}]
        return await self._save_action(ctx, session_id, "cancel", req["type"], "prepare_cancellation",
                                       f"撤回 · {req.get('title')}", summary, {"reason": reason}, checks, [],
                                       target=req["_id"])

    async def prepare_update(self, ctx: UserContext, request_id: str, fields: dict[str, Any],
                             session_id: str = "") -> dict[str, Any]:
        """修改自己还在审批中 / 被退回的申请：合并新字段后整单重新校验，确认后审批从第一步重新开始。"""
        req = await self._request(request_id)
        if req.get("requester") != ctx.emp_id:
            raise PermissionDenied("只能修改自己的申请")
        old = dict(req.get("payload") or {})
        merged = {**old, **{k: v for k, v in fields.items() if v is not None}, "_amending": req["_id"]}
        validator = self.VALIDATORS[req["type"]]
        draft: Draft = await validator(self, ctx, merged)
        if req.get("status") not in OPEN_STATUSES:
            draft.block(f"申请当前状态为 {req.get('status')}，不能修改")
        requester = await self.employee(ctx.emp_id)
        chain = await self.resolve_chain(draft, requester)
        changed = [k for k in draft.payload if k in fields and str(old.get(k)) != str(draft.payload.get(k))]
        if not changed:
            draft.block("没有字段发生变化")
        summary = [{"label": "申请", "value": req["_id"]}] + [
            {"label": k, "value": f"{old.get(k) if old.get(k) not in (None, '') else '—'} → {draft.payload.get(k)}"}
            for k in changed]
        if req.get("status") == "pending" and (req.get("current_step") or 0) > 0:
            draft.warn("已有审批人通过，修改后审批会从第一步重新开始")
        return await self._save_action(ctx, session_id, "update", req["type"], "prepare_request",
                                       f"修改 · {draft.title}", summary, draft.payload, draft.checks, chain,
                                       target=req["_id"], amount_usd=draft.amount_usd)

    async def prepare_decision(self, ctx: UserContext, request_id: str, decision: str, comment: str,
                               session_id: str = "") -> dict[str, Any]:
        if decision not in DECISIONS:
            raise WorkflowError("bad_arguments", "decision must be approve, reject or return")
        req = await self._request(request_id)
        self._require_current_approver(ctx, req)
        checks = [{"level": "ok", "text": "当前审批步骤由你处理"}]
        if decision in {"reject", "return"} and not comment:
            checks.append({"level": "block" if decision == "return" else "warn",
                           "text": "退回修改必须写明要改什么" if decision == "return" else "驳回时最好写明原因，申请人会看到"})
        summary = [{"label": "申请", "value": f"{req['_id']} · {req.get('title')}"},
                   {"label": "申请人", "value": req.get("requester_name", req.get("requester"))},
                   {"label": "决定", "value": DECISIONS[decision]},
                   {"label": "意见", "value": comment or "—"}]
        return await self._save_action(ctx, session_id, "decision", req["type"], "prepare_approval_decision",
                                       f"{DECISIONS[decision]} · {req.get('title')}",
                                       summary, {"decision": decision, "comment": comment}, checks, [],
                                       target=req["_id"])

    async def _action(self, ctx: UserContext, action_id: str) -> dict[str, Any]:
        action = await self.store.get("pending_actions", action_id)
        if action is None or action.get("user_id") != ctx.user_id:
            raise NotFound("待确认单不存在")
        return action

    async def confirm(self, ctx: UserContext, action_id: str) -> dict[str, Any]:
        action = await self._action(ctx, action_id)
        if action["status"] != "pending":
            raise WorkflowError("conflict", f"这张单已经{ {'confirmed': '确认', 'cancelled': '取消', 'expired': '过期'}.get(action['status'], action['status']) }了")
        if datetime.fromisoformat(action["expires_at"]) < _now():
            action["status"] = "expired"
            await self.store.upsert("pending_actions", action)
            raise WorkflowError("conflict", "待确认单已过期，请让助手重新生成")
        if action.get("blocking"):
            raise WorkflowError("conflict", "存在不满足的条件，不能提交")
        request: Optional[dict[str, Any]] = None
        if action["kind"] == "create":
            request = await self._create_request(ctx, action)
            action["result_request_id"] = request["_id"]
        elif action["kind"] == "cancel":
            request = await self.cancel_request(ctx, action["target_request_id"], action["payload"].get("reason", ""))
        elif action["kind"] == "update":
            request = await self.update_request(ctx, action)
        elif action["kind"] == "decision":
            request = await self.decide(ctx, action["target_request_id"], action["payload"]["decision"],
                                        action["payload"].get("comment", ""))
        action["status"] = "confirmed"
        action["confirmed_at"] = _iso()
        await self.store.upsert("pending_actions", action)
        return {"action": self._public(action), "request": request}

    async def cancel_action(self, ctx: UserContext, action_id: str) -> dict[str, Any]:
        action = await self._action(ctx, action_id)
        if action["status"] == "pending":
            action["status"] = "cancelled"
            await self.store.upsert("pending_actions", action)
        return {"action": self._public(action)}

    # ------------------------------------------------------------------ 申请单
    async def _next_id(self, type_: str) -> str:
        year = self.today().year
        prefix = f"{PREFIX[type_]}-{year}-"
        seqs = [int(r["_id"][len(prefix):]) for r in await self.store.find("requests", {"type": type_})
                if str(r.get("_id", "")).startswith(prefix) and r["_id"][len(prefix):].isdigit()]
        return f"{prefix}{(max(seqs) + 1 if seqs else 1):04d}"

    async def _create_request(self, ctx: UserContext, action: dict[str, Any]) -> dict[str, Any]:
        type_ = action["type"]
        requester = await self.employee(ctx.emp_id)
        # 审批链在确认时重新解析，保证审批人是最新的组织关系
        draft = Draft(type_, action["title"], action["payload"], chain=[s["role"] for s in action["approval_chain"]])
        if type_ == "access":
            payload = action["payload"]
            await self._check_access_target(ctx, payload.get("action", "grant"),
                                            payload.get("employee_id") or ctx.emp_id)
            sys = await self.store.find("systems", {"system_id": action["payload"].get("system_id")})
            draft.owner = sys[0].get("owner_emp_id") if sys else None
        steps = await self.resolve_chain(draft, requester)
        now = _iso()
        status, queue = ("pending", None)
        if type_ in NO_APPROVAL:
            status, queue = NO_APPROVAL[type_]
        elif not steps:
            status = "approved"
        if steps:
            steps[0]["status"] = "pending"
        req = {"_id": await self._next_id(type_), "type": type_, "title": action["title"],
               "requester": ctx.emp_id, "requester_name": requester.get("name"), "dept_id": requester.get("dept_id"),
               "payload": action["payload"], "amount_usd": action.get("amount_usd"), "status": status,
               "assigned_queue": queue, "steps": steps, "current_step": 0 if steps else None,
               "checks": action.get("checks", []), "source": "assistant", "action_id": action["_id"],
               "history": [{"at": now, "by": ctx.emp_id, "by_name": requester.get("name"), "event": "submitted", "comment": None}],
               "created_at": now, "updated_at": now}
        await self.store.upsert("requests", req)
        if status == "approved":
            await self._apply(req)
        return req

    async def _request(self, request_id: str) -> dict[str, Any]:
        req = await self.store.get("requests", (request_id or "").strip().upper())
        if req is None:
            raise NotFound(f"申请不存在: {request_id}")
        return req

    @staticmethod
    def _current(req: dict[str, Any]) -> Optional[dict[str, Any]]:
        i = req.get("current_step")
        steps = req.get("steps") or []
        return steps[i] if isinstance(i, int) and 0 <= i < len(steps) else None

    def _is_current_approver(self, ctx: UserContext, req: dict[str, Any]) -> bool:
        step = self._current(req)
        if req.get("status") != "pending" or step is None or req.get("requester") == ctx.emp_id:
            return False
        return step.get("approver_id") == ctx.emp_id or (bool(step.get("queue")) and step["queue"] in ctx.roles)

    def _require_current_approver(self, ctx: UserContext, req: dict[str, Any]) -> None:
        if not self._is_current_approver(ctx, req):
            raise PermissionDenied("这条申请当前不在你的审批步骤上")

    def can_view(self, ctx: UserContext, req: dict[str, Any]) -> bool:
        if ctx.is_admin or req.get("requester") == ctx.emp_id:
            return True
        for s in req.get("steps") or []:
            if s.get("approver_id") == ctx.emp_id or (s.get("queue") and s["queue"] in ctx.roles):
                return True
        queue = req.get("assigned_queue") or (req.get("payload") or {}).get("queue")
        queue = {"it": "it_ops"}.get(queue, queue)
        if queue and (queue in ctx.roles or (queue == "it_ops" and ctx.dept_id == "dept_it" and "manager" in ctx.roles)):
            return True
        return False

    async def get(self, ctx: UserContext, request_id: str) -> dict[str, Any]:
        req = await self._request(request_id)
        if not self.can_view(ctx, req):
            raise PermissionDenied("只有申请人和审批人能查看这条申请")
        return req

    async def list_mine(self, ctx: UserContext, type_: Optional[str] = None, status: Optional[str] = None,
                        limit: int = 50) -> list[dict[str, Any]]:
        query: dict[str, Any] = {"requester": ctx.emp_id}
        if type_:
            query["type"] = type_
        if status:
            query["status"] = status
        rows = await self.store.find("requests", query)
        rows.sort(key=lambda r: str(r.get("created_at", "")), reverse=True)
        return rows[:limit]

    async def pending_for(self, ctx: UserContext, type_: Optional[str] = None) -> list[dict[str, Any]]:
        rows = await self.store.find("requests", {"status": "pending"})
        out = [r for r in rows if self._is_current_approver(ctx, r) and (not type_ or r.get("type") == type_)]
        out.sort(key=lambda r: str(r.get("created_at", "")))
        return out

    async def decide(self, ctx: UserContext, request_id: str, decision: str, comment: str = "") -> dict[str, Any]:
        if decision not in DECISIONS:
            raise WorkflowError("bad_arguments", "decision must be approve, reject or return")
        if decision == "return" and not comment.strip():
            raise WorkflowError("bad_arguments", "退回修改需要写明要改什么")
        req = await self._request(request_id)
        self._require_current_approver(ctx, req)
        now = _iso()
        step = self._current(req)
        assert step is not None
        step_status = {"approve": "approved", "reject": "rejected", "return": "returned"}[decision]
        step.update(status=step_status, decided_by=ctx.emp_id, decided_at=now, comment=comment or None)
        if step.get("queue"):
            step["approver_id"], step["approver_name"] = ctx.emp_id, ctx.name
        req["history"].append({"at": now, "by": ctx.emp_id, "by_name": ctx.name, "event": step_status,
                               "comment": comment or None, "step": req["current_step"]})
        if decision == "return":
            req["status"] = "returned"   # 回到申请人手里：修改后重新提交，或撤回
        elif decision == "reject":
            req["status"] = "rejected"
            for s in req["steps"][req["current_step"] + 1:]:
                s["status"] = "skipped"
        elif req["current_step"] + 1 < len(req["steps"]):
            req["current_step"] += 1
            req["steps"][req["current_step"]]["status"] = "pending"
        else:
            req["status"] = "approved"
            await self._apply(req)
        req["updated_at"] = now
        await self.store.upsert("requests", req)
        return req

    async def update_request(self, ctx: UserContext, action: dict[str, Any]) -> dict[str, Any]:
        req = await self._request(action["target_request_id"])
        if req.get("requester") != ctx.emp_id:
            raise PermissionDenied("只能修改自己的申请")
        if req.get("status") not in OPEN_STATUSES:
            raise WorkflowError("conflict", f"申请当前状态为 {req.get('status')}，不能修改")
        was = req["status"]
        requester = await self.employee(ctx.emp_id)
        draft = Draft(req["type"], action["title"].removeprefix("修改 · "), action["payload"],
                      chain=[s["role"] for s in action["approval_chain"]])
        if req["type"] == "access":
            sys = await self.store.find("systems", {"system_id": action["payload"].get("system_id")})
            draft.owner = sys[0].get("owner_emp_id") if sys else None
        steps = await self.resolve_chain(draft, requester)
        if steps:
            steps[0]["status"] = "pending"
        now = _iso()
        old = req.get("payload") or {}
        changes = {k: [old.get(k), v] for k, v in action["payload"].items() if str(old.get(k)) != str(v)}
        req.update(title=draft.title, payload=action["payload"], amount_usd=action.get("amount_usd"),
                   checks=action.get("checks", []), steps=steps, current_step=0 if steps else None,
                   status="pending" if steps else "approved", updated_at=now)
        req["history"].append({"at": now, "by": ctx.emp_id, "by_name": requester.get("name"),
                               "event": "resubmitted" if was == "returned" else "updated",
                               "comment": "、".join(changes) or None, "changes": changes})
        await self.store.upsert("requests", req)
        if req["status"] == "approved":
            await self._apply(req)
        return req

    async def cancel_request(self, ctx: UserContext, request_id: str, reason: str = "") -> dict[str, Any]:
        req = await self._request(request_id)
        if req.get("requester") != ctx.emp_id:
            raise PermissionDenied("只能撤回自己的申请")
        if req.get("status") not in WITHDRAWABLE:
            raise WorkflowError("conflict", f"申请当前状态为 {req.get('status')}，不能撤回")
        now = _iso()
        req["status"] = "cancelled"
        for s in req.get("steps") or []:
            if s.get("status") in {"pending", "waiting"}:
                s["status"] = "skipped"
        req["history"].append({"at": now, "by": ctx.emp_id, "by_name": ctx.name, "event": "cancelled", "comment": reason or None})
        req["updated_at"] = now
        await self.store.upsert("requests", req)
        return req

    async def _apply(self, req: dict[str, Any]) -> None:
        """审批通过后的落地动作：请假入假期表、权限生效、报销入报销记录。"""
        p = req.get("payload") or {}
        now = _iso()
        if req["type"] == "leave":
            await self.store.upsert("time_off", {"_id": f"TO-{req['_id']}", "id": f"TO-{req['_id']}",
                                                 "emp_id": req["requester"], "type": p.get("leave_type"),
                                                 "start": p.get("start"), "end": p.get("end"),
                                                 "days": p.get("days"), "status": "approved",
                                                 "request_id": req["_id"]})
        elif req["type"] == "access":
            target = p.get("employee_id") or req["requester"]
            if p.get("action") == "revoke":
                for g in await self.store.find("access_grants", {"emp_id": target, "system_id": p.get("system_id")}):
                    if g.get("role") == p.get("role"):
                        await self.store.delete("access_grants", g["_id"])
            else:
                expires = None
                if p.get("duration_days"):
                    expires = (self.today() + timedelta(days=int(p["duration_days"]))).isoformat()
                await self.store.upsert("access_grants", {
                    "_id": f"{target}:{p.get('system_id')}:{p.get('role')}", "emp_id": target,
                    "system_id": p.get("system_id"), "role": p.get("role"), "granted_at": now[:10],
                    "expires_at": expires, "granted_by": req["_id"]})
        elif req["type"] == "expense":
            await self.store.upsert("expense_claims", {
                "_id": f"CLM-{req['_id']}", "id": f"CLM-{req['_id']}", "emp_id": req["requester"],
                "category": p.get("category"), "amount": p.get("amount"), "currency": p.get("currency"),
                "amount_usd": p.get("amount_usd"), "expense_date": p.get("expense_date"),
                "description": p.get("description"), "status": "approved", "submitted_at": req["created_at"],
                "request_id": req["_id"]})


REQUEST_ID = re.compile(r"^[A-Z]{2,3}-\d{4}-\d{4}$")
