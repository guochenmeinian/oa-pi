"""合成业务数据：额度表、报销、申请单、设备、系统与权限、IT 工单、预算、股权、供应商、入职任务。

结构以 docs/business-spec.md §5.3 / §6 为准；额度数值取自 GitLab Handbook（Expenses、Growth and Development Fund），
手册里没有的项标 "synthetic": true。依赖 build_org 的输出（employees / departments / calendar / time_off），
固定随机种子，可复现。"今天"固定为 2026-12-06。

输出（data/org/）：
  policy_limits.json  expense_claims.jsonl  requests.jsonl  assets.jsonl  systems.json  access_grants.jsonl
  it_tickets.jsonl    budgets.json         equity_grants.jsonl  vendors.json  onboarding_tasks.jsonl

用法（在 backend/ 下）：python -m scripts.data.build_business
"""
from __future__ import annotations

import argparse
import json
import math
import random
import string
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta, timezone

from scripts.data.config import ENTITIES, ORG_DIR

TODAY = date(2026, 12, 6)
NOW = datetime(2026, 12, 6, 9, 0, tzinfo=timezone.utc)
WINDOW_START = TODAY - timedelta(days=365)

LEVEL_RANK = {"CEO": 11, "VP": 10, "Senior Director": 9, "Director": 8, "Senior Manager": 7, "Manager": 6,
              "Principal": 5, "Staff": 4, "Senior": 3, "Intermediate": 2, "Associate": 1}
CURRENCY_SYMBOL = {"USD": "$", "GBP": "£", "EUR": "€", "JPY": "¥", "CAD": "C$", "AUD": "A$", "NZD": "NZ$",
                   "KRW": "₩", "SGD": "S$", "INR": "₹", "BRL": "R$"}
ZERO_DECIMAL = {"JPY", "KRW"}
PREFIX = {"leave": "LV", "expense": "EXP", "travel": "TRV", "purchase": "PO", "access": "AR", "equipment": "EQ",
          "it_ticket": "IT", "security_report": "SEC", "letter": "LTR", "contract": "CTR", "disclosure": "DSC",
          "training": "GD", "referral": "REF", "profile_change": "PRF", "relocation": "REL", "offboarding": "OFF"}
STEP_LABEL = {"manager": "直属经理", "dept_head": "部门负责人", "finance_ops": "财务运营", "people_ops": "People Ops",
              "legal": "法务", "security": "安全团队", "system_owner": "系统负责人", "it_ops": "IT 运维"}
QUEUE_ROLES = ("finance_ops", "people_ops", "legal", "security")
LEAVE_CN = {"vacation": "年假", "sick": "病假", "family": "家庭假", "parental": "育儿假", "unpaid": "无薪假",
            "public_holiday_swap": "公共假日调休"}

# ---------------------------------------------------------------- 额度表（§6）

SRC_EXPENSES = {"source": "Expenses", "source_title": "Global Travel and Expense Policy",
                "source_url": "https://handbook.gitlab.com/handbook/finance/expenses/"}
SRC_GD = {"source": "Growth and Development", "source_title": "Growth and Development Fund",
          "source_url": "https://handbook.gitlab.com/handbook/people-group/learning-and-development/growth-and-development/"}
SRC_LAPTOP = {"source": "Laptop management", "source_title": "GitLab Laptop Management",
              "source_url": "https://handbook.gitlab.com/handbook/eta/corporate-it/end-user-services/laptop-management/"}
SRC_CONDUCT = {"source": "Code of Business Conduct", "source_title": "Policies related to Gifts and Contributions",
               "source_url": "https://handbook.gitlab.com/handbook/legal/policies/gifts-contributions/"}
SRC_RELOC = {"source": "Relocation", "source_title": "Relocation",
             "source_url": "https://handbook.gitlab.com/handbook/people-group/relocation/"}

# 法定最低年假（工作日，按 5 天工作周折算；合成数据，量级参考各国劳动法）
STATUTORY_MIN_LEAVE = {
    "United States": 0, "United Kingdom": 28, "Ireland": 20, "Netherlands": 20, "Belgium": 20, "Japan": 10,
    "Germany": 20, "France": 25, "Canada": 10, "Australia": 20, "New Zealand": 20, "South Korea": 15,
    "Singapore": 7, "India": 15, "Brazil": 22, "Spain": 22,
}


def policy_limits() -> dict:
    fx = {}
    for ent in ENTITIES:
        fx.setdefault(ent["currency"], ent["fx"])
    cats = {
        "expense_general": {
            **SRC_EXPENSES, "limit_usd": 5000, "unit": "per_item",
            "max_single_item_usd": 5000, "over_limit_route": "procurement (Zip)",
            "late_claim_days": 90, "monthly_limit_usd": 10000,
            "receipt_required": {"non_us": "all", "us_over_usd": 50},
            "text": "单笔 ≤ $5,000（超出走 Zip 采购流程）；购买日起超过 90 天需经理批准；每月报销上限 $10K；"
                    "非美国员工所有支出需凭证，美国员工 > $50 需凭证。",
        },
        "lodging": {**SRC_EXPENSES, "limit_usd": 300, "unit": "per_night", "tax_included": True,
                    "room": "standard", "booking_lead_days": 7,
                    "text": "酒店每晚 ≤ $300（含税，标准间），提前 7 天预订；经 Navan 预订。"},
        "travel_meals": {**SRC_EXPENSES, "limit_usd": 120, "unit": "per_day",
                         "text": "出差餐费每天 ≤ $120（或等值当地货币）。"},
        "client_meals": {**SRC_EXPENSES, "limit_usd": 80, "unit": "per_person_per_meal", "max_tip_pct": 20,
                         "text": "客户/合作伙伴餐每人每餐 ≤ $80，小费 ≤ 20% 且计入限额；需列出所有参与者；"
                                 "禁止招待政府官员。"},
        "ground_transport": {**SRC_EXPENSES, "limit_usd": 150, "unit": "per_single_trip", "round_trip_limit_usd": 300,
                             "parking_tolls_per_day_usd": 150,
                             "text": "出租车/网约车单程 ≤ $150，往返 ≤ $300；停车和过路费每天 ≤ $150。"},
        "internet_travel": {**SRC_EXPENSES, "limit_usd": 50, "unit": "per_day",
                            "text": "出差期间上网费每天 ≤ $50。"},
        "books": {**SRC_EXPENSES, "limit_usd": 60, "unit": "per_year",
                  "text": "与岗位相关的书籍（含有声书/电子书）每年 ≤ $60。"},
        "business_cards": {**SRC_EXPENSES, "limit_usd": 150, "unit": "per_quarter",
                           "text": "名片通过 Moo 订购，每季度 ≤ $150；超出需经理邮件批准。"},
        "flight_booking": {**SRC_EXPENSES, "limit_usd": None, "unit": "advance_days",
                           "domestic_advance_days": 14, "international_advance_days": 21,
                           "upgrade_min_flight_hours": 5, "max_class": "below business",
                           "text": "机票经 Navan 预订：国内至少提前 14 天，国际至少提前 21 天；"
                                   "单段连续飞行 > 5 小时可升一级（低于商务舱）。"},
        "training_fund": {**SRC_GD, "limit_usd": 10000, "unit": "per_calendar_year",
                          "manager_approval_max_usd": 1000, "vp_approval_above_usd": 1000,
                          "advance_days": 30,
                          "text": "G&D 基金每个自然年 ≤ $10,000；$0–$1,000 经理审批，$1,000.01–$10,000 经理 + VP 审批；"
                                  "尽量提前 30 天申请。"},
        "laptop": {**SRC_LAPTOP, "limit_usd": None, "unit": "refresh_years", "refresh_years": 3, "synthetic": True,
                   "text": "笔记本发放满 3 年可申请换新；未满 3 年需 IT 例外批准（合成配置）。"},
        "gifts": {**SRC_CONDUCT, "limit_usd": 100, "unit": "per_gift", "manager_only_below_usd": 100,
                  "return_above_usd": 250, "synthetic": True,
                  "text": "礼品折合 < $100 只需经理知悉；> $250 通常需要退回或上交；其余需经理 + 法务（合成配置）。"},
        "relocation": {**SRC_RELOC, "limit_usd": None, "unit": "advance_days", "advance_days": 60, "synthetic": True,
                       "text": "跨国/跨城调动需在生效日期前至少 60 天申请；目标国家必须有法律实体（合成配置）。"},
    }
    countries = sorted({e["country"] for e in ENTITIES})
    return {
        "fx_per_usd": fx,
        "fx_note": "1 美元等于多少当地货币；amount_usd = amount / fx_per_usd[currency]（合成汇率）",
        "statutory_min_leave_days": {c: STATUTORY_MIN_LEAVE[c] for c in countries},
        "statutory_min_leave_note": "按 5 天工作周折算的法定最低带薪年假工作日数（synthetic）；"
                                    "United States 无联邦法定最低年假，记为 0；UK 含 bank holidays。",
        "statutory_min_leave_synthetic": True,
        "categories": cats,
    }


# ---------------------------------------------------------------- 系统目录

SYSTEMS = [
    # system_id, name, category, owner_dept, sensitivity, roles, description
    ("okta", "Okta", "identity", "dept_it", "confidential", ["user", "helpdesk_admin", "app_admin", "super_admin"],
     "单点登录与身份管理（SSO / MFA）"),
    ("slack", "Slack", "collaboration", "dept_it", "standard", ["member", "workspace_admin"], "即时通讯"),
    ("google_workspace", "Google Workspace", "collaboration", "dept_it", "standard",
     ["user", "groups_admin", "super_admin"], "邮件、日历、文档"),
    ("zoom", "Zoom", "collaboration", "dept_it", "standard", ["licensed_user", "webinar_host", "admin"], "视频会议"),
    ("gitlab_com", "GitLab.com", "engineering", "dept_engineering", "standard",
     ["developer", "maintainer", "owner"], "公司自用的 GitLab SaaS 实例（gitlab-com / gitlab-org 群组）"),
    ("onepassword", "1Password", "security", "dept_security", "confidential", ["user", "vault_admin", "owner"],
     "团队密码管理"),
    ("lumos", "Lumos", "identity", "dept_it", "standard", ["requester", "approver", "admin"],
     "访问申请与权限审查平台"),
    ("workday", "Workday", "people", "dept_people", "confidential",
     ["employee", "hr_partner", "comp_admin", "admin"], "人事主数据、薪酬、绩效"),
    ("greenhouse", "Greenhouse", "people", "dept_people", "confidential",
     ["interviewer", "hiring_manager", "recruiter", "admin"], "招聘与候选人管理"),
    ("netsuite", "NetSuite", "finance", "dept_finance", "confidential",
     ["read_only", "ap_clerk", "accountant", "controller"], "ERP / 总账、应付"),
    ("coupa", "Coupa", "finance", "dept_finance", "confidential", ["requester", "approver", "ap_admin"],
     "付款与发票处理"),
    ("zip", "Zip", "finance", "dept_finance", "confidential", ["requester", "approver", "legal_reviewer", "admin"],
     "采购申请与供应商准入"),
    ("navan", "Navan", "finance", "dept_finance", "standard", ["traveler", "expense_approver", "travel_admin"],
     "差旅预订与费用报销"),
    ("adaptive", "Adaptive Insights", "finance", "dept_finance", "confidential", ["viewer", "planner", "admin"],
     "预算与财务计划（FP&A）"),
    ("salesforce", "Salesforce", "sales", "dept_sales", "confidential",
     ["read_only", "sales_user", "marketing_user", "sales_ops_admin"], "CRM：客户、商机、合同"),
    ("zendesk", "Zendesk", "support", "dept_support", "confidential", ["light_agent", "agent", "admin"],
     "客户支持工单"),
    ("marketo", "Marketo", "marketing", "dept_marketing", "confidential", ["user", "campaign_manager", "admin"],
     "营销自动化"),
    ("tableau", "Tableau", "data", "dept_data", "standard", ["viewer", "explorer", "creator"], "BI 报表"),
    ("snowflake", "Snowflake", "data", "dept_data", "confidential", ["analyst", "developer", "sysadmin"],
     "企业数据仓库"),
    ("aws_prod", "AWS production", "cloud", "dept_engineering", "restricted",
     ["read_only", "security_audit", "power_user", "admin"], "生产环境 AWS 账号（需限期授权）"),
    ("gcp_prod", "GCP production", "cloud", "dept_engineering", "restricted",
     ["viewer", "security_reviewer", "editor", "owner"], "生产环境 GCP 项目（需限期授权）"),
    ("docusign", "DocuSign", "legal", "dept_legal", "standard", ["sender", "admin"], "电子签署"),
]
BASELINE = [("okta", "user"), ("slack", "member"), ("google_workspace", "user"), ("zoom", "licensed_user"),
            ("gitlab_com", "developer"), ("onepassword", "user"), ("navan", "traveler"), ("workday", "employee")]
SYSTEM_SINCE = {"lumos": date(2023, 3, 1), "navan": date(2022, 6, 1), "zip": date(2023, 1, 1),
                "workday": date(2021, 2, 1), "onepassword": date(2017, 1, 1)}

# ---------------------------------------------------------------- 供应商

VENDORS = [
    # name, category, status, contract_on_file, data_access
    ("Salesforce", "software", "approved", True, "customer"),
    ("Zendesk", "software", "approved", True, "customer"),
    ("Okta", "software", "approved", True, "business"),
    ("Slack (Salesforce)", "software", "approved", True, "business"),
    ("Zoom Video Communications", "software", "approved", True, "business"),
    ("Navan", "services", "approved", True, "business"),
    ("Coupa Software", "software", "approved", True, "business"),
    ("Zip HQ", "software", "approved", True, "business"),
    ("Snowflake", "software", "approved", True, "customer"),
    ("Tableau (Salesforce)", "software", "approved", True, "business"),
    ("1Password (AgileBits)", "software", "approved", True, "business"),
    ("Datadog", "software", "approved", True, "customer"),
    ("PagerDuty", "software", "approved", True, "business"),
    ("Gong", "software", "approved", True, "customer"),
    ("Moo Print", "services", "approved", False, "none"),
    ("WeWork", "services", "approved", True, "none"),
    ("O'Reilly Media", "training", "approved", True, "none"),
    ("Udemy Business", "training", "approved", True, "business"),
    ("Coursera", "training", "pending_review", False, "business"),
    ("Figma", "software", "approved", True, "business"),
    ("Miro", "software", "pending_review", False, "business"),
    ("Notion Labs", "software", "pending_review", False, "business"),
    ("Grammarly", "software", "not_onboarded", False, "business"),
    ("Otter.ai", "software", "not_onboarded", False, "customer"),
    ("Calendly", "software", "not_onboarded", False, "business"),
    ("Canva", "software", "pending_review", False, "none"),
    ("Apple (CDW reseller)", "hardware", "approved", True, "none"),
    ("Cvent", "events", "approved", True, "customer"),
]

# ---------------------------------------------------------------- 工具函数

rng = random.Random(0)


def fmt_money(amount: float, currency: str) -> str:
    sym = CURRENCY_SYMBOL.get(currency, currency + " ")
    return f"{sym}{amount:,.0f}" if currency in ZERO_DECIMAL else f"{sym}{amount:,.2f}"


def round_local(amount: float, currency: str) -> float:
    return float(round(amount)) if currency in ZERO_DECIMAL else round(amount, 2)


def ts(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


def at_work_hour(d: date) -> datetime:
    return datetime.combine(d, time(rng.randint(7, 17), rng.randint(0, 59)), tzinfo=timezone.utc)


def rand_date(a: date, b: date) -> date:
    if b <= a:
        return a
    return a + timedelta(days=rng.randint(0, (b - a).days))


def workdays(a: date, b: date) -> int:
    return sum(1 for i in range((b - a).days + 1) if (a + timedelta(days=i)).weekday() < 5)


def next_weekday(d: date) -> date:
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d


def months_between(a: date, b: date) -> int:
    m = (b.year - a.year) * 12 + (b.month - a.month)
    return m - (1 if b.day < a.day else 0)


def serial(prefix: str, n: int = 8) -> str:
    return prefix + "".join(rng.choice(string.ascii_uppercase + string.digits) for _ in range(n))


def fiscal_quarter(d: date, cal: dict) -> str:
    """按 calendar.json 的季度末推算财年季度，形如 FY2027-Q4。"""
    fy_start = date.fromisoformat(cal["fiscal_year_start"])
    ends = [date.fromisoformat(x) for x in cal["fiscal_quarter_ends"]]
    fy = int(cal["fiscal_year"][2:])
    shift = 0
    while d < fy_start:  # 早于本财年：整体前移一年
        fy_start = fy_start.replace(year=fy_start.year - 1)
        ends = [e.replace(year=e.year - 1) for e in ends]
        shift -= 1
    while d > ends[-1]:
        fy_start = fy_start.replace(year=fy_start.year + 1)
        ends = [e.replace(year=e.year + 1) for e in ends]
        shift += 1
    q = next(i for i, e in enumerate(ends) if d <= e) + 1
    return f"FY{fy + shift}-Q{q}"


# ---------------------------------------------------------------- 主体

class Builder:
    def __init__(self, seed: int):
        global rng
        rng = random.Random(seed)
        self.emps: list[dict] = json.loads((ORG_DIR / "employees.json").read_text(encoding="utf-8"))
        self.depts: list[dict] = json.loads((ORG_DIR / "departments.json").read_text(encoding="utf-8"))
        self.cal: dict = json.loads((ORG_DIR / "calendar.json").read_text(encoding="utf-8"))
        self.time_off = [json.loads(l) for l in (ORG_DIR / "time_off.jsonl").read_text(encoding="utf-8").splitlines()
                         if l.strip()]
        self.by_id = {e["emp_id"]: e for e in self.emps}
        self.limits = policy_limits()
        self.fx = self.limits["fx_per_usd"]
        self.dept_name = {d["_id"]: d["name"] for d in self.depts}
        self.dept_head = {d["_id"]: d["head_emp_id"] for d in self.depts}
        self.ceo = next(e for e in self.emps if e["level"] == "CEO")
        self.requests: list[dict] = []
        self.leave_busy: dict[str, list[tuple[date, date]]] = defaultdict(list)
        for t in self.time_off:
            self.leave_busy[t["emp_id"]].append((date.fromisoformat(t["start"]), date.fromisoformat(t["end"])))

    # -------- 人员选择
    @staticmethod
    def seniority_key(e: dict):
        return (-LEVEL_RANK[e["level"]], e["hire_date"], e["emp_id"])

    def queue_members(self, role: str) -> list[dict]:
        return sorted((e for e in self.emps if role in e["roles"]), key=self.seniority_key)

    def it_ops(self) -> dict:
        # 「dept_it 里职级最高的 manager」：取有下属且非 VP（VP 已是 dept_head）的最高职级者
        cands = [e for e in self.emps if e["dept_id"] == "dept_it" and "manager" in e["roles"]
                 and "dept_head" not in e["roles"]]
        return sorted(cands, key=self.seniority_key)[0]

    def dept_manager(self, dept_id: str) -> dict:
        cands = sorted((e for e in self.emps if e["dept_id"] == dept_id and "manager" in e["roles"]
                        and "dept_head" not in e["roles"]), key=lambda e: e["emp_id"])
        if not cands:
            return self.by_id[self.dept_head[dept_id]]
        return cands[random.Random(dept_id).randrange(len(cands))]

    def money(self, emp: dict, usd: float) -> tuple[float, str, float]:
        cur = emp["currency"]
        amt = round_local(usd * self.fx[cur], cur)
        return amt, cur, round(amt / self.fx[cur], 2)

    # -------- 审批链
    def resolve_step(self, role: str, req: dict, system: dict | None = None) -> dict:
        step = {"role": role, "label": STEP_LABEL[role], "approver_id": None, "approver_name": None, "queue": None,
                "status": "waiting", "decided_by": None, "decided_at": None, "comment": None}
        if role in QUEUE_ROLES:
            head = self.queue_members(role)[0]
            step.update(queue=role, approver_name=head["name"])
            return step
        if role == "manager":
            ap = self.by_id.get(req["manager_id"] or "") or self.ceo
        elif role == "dept_head":
            head = self.by_id[self.dept_head[req["dept_id"]]]
            ap = self.ceo if head["emp_id"] == req["emp_id"] else head
        elif role == "system_owner":
            ap = self.by_id[system["owner_emp_id"]]
        elif role == "it_ops":
            ap = self.it_ops()
        else:
            raise ValueError(role)
        step.update(approver_id=ap["emp_id"], approver_name=ap["name"])
        return step

    def decider(self, step: dict, requester: dict) -> dict:
        if step["queue"]:
            members = [m for m in self.queue_members(step["queue"]) if m["emp_id"] != requester["emp_id"]]
            non_vp = [m for m in members if m["level"] != "VP"] or members
            return rng.choice(non_vp)
        return self.by_id[step["approver_id"]]

    def make_request(self, type_: str, req: dict, payload: dict, title: str, roles: list[str], created: datetime,
                     outcome: str, *, amount_usd: float | None = None, checks: list | None = None,
                     at_step: int | None = None, system: dict | None = None, comment: str | None = None,
                     resolution: str | None = None) -> dict:
        """outcome: approved / rejected / cancelled / pending（at_step = 当前步骤）
        / open / in_progress / resolved / submitted（无审批类型）。"""
        steps = [self.resolve_step(r, req, system) for r in roles]
        history = [{"at": ts(created), "by": req["emp_id"], "event": "submitted", "comment": None}]
        t = created
        current = 0

        def bump(hours_lo=1, hours_hi=40) -> datetime:
            nonlocal t
            cap = NOW - timedelta(minutes=rng.randint(5, 300))
            nxt = t + timedelta(hours=rng.uniform(hours_lo, hours_hi))
            if nxt > cap:  # 不晚于“现在”，也不早于上一事件
                nxt = t + (cap - t) / 2 if cap > t else t + timedelta(minutes=1)
            t = nxt
            return t

        def approve(i: int):
            s = steps[i]
            who = self.decider(s, req)
            at = bump()
            s.update(status="approved", decided_by=who["emp_id"], decided_at=ts(at))
            history.append({"at": ts(at), "by": who["emp_id"], "event": "approved", "comment": None})

        status = outcome
        if not steps:
            current = 0
            if outcome in ("in_progress", "resolved"):
                handler = rng.choice(self.handlers(type_))
                at = bump(0.5, 8)
                history.append({"at": ts(at), "by": handler["emp_id"], "event": "commented",
                                "comment": "已受理，正在处理。"})
                if outcome == "resolved":
                    at = bump(2, 72)
                    history.append({"at": ts(at), "by": handler["emp_id"], "event": "commented",
                                    "comment": resolution or "已解决，工单关闭。"})
        elif outcome == "approved":
            for i in range(len(steps)):
                approve(i)
            current = len(steps) - 1
        elif outcome == "rejected":
            k = at_step if at_step is not None else (len(steps) - 1 if rng.random() < 0.6 else rng.randrange(len(steps)))
            for i in range(k):
                approve(i)
            s = steps[k]
            who = self.decider(s, req)
            at = bump()
            s.update(status="rejected", decided_by=who["emp_id"], decided_at=ts(at), comment=comment)
            history.append({"at": ts(at), "by": who["emp_id"], "event": "rejected", "comment": comment})
            for s2 in steps[k + 1:]:
                s2["status"] = "skipped"
            current = k
        elif outcome == "cancelled":
            k = at_step if at_step is not None else rng.randrange(len(steps))
            for i in range(k):
                approve(i)
            at = bump(1, 30)
            history.append({"at": ts(at), "by": req["emp_id"], "event": "cancelled", "comment": comment})
            for s2 in steps[k:]:
                s2["status"] = "skipped"
            current = k
        elif outcome == "pending":
            k = at_step or 0
            for i in range(k):
                approve(i)
            steps[k]["status"] = "pending"
            current = k
        else:
            raise ValueError(outcome)

        doc = {"_id": None, "type": type_, "title": title, "requester": req["emp_id"], "requester_name": req["name"],
               "dept_id": req["dept_id"], "payload": payload, "amount_usd": amount_usd, "status": status,
               "steps": steps, "current_step": current, "checks": checks or [], "history": history,
               "created_at": ts(created), "updated_at": history[-1]["at"], "source": "seed"}
        self.requests.append(doc)
        return doc

    def handlers(self, type_: str) -> list[dict]:
        if type_ == "it_ticket":
            return [e for e in self.emps if e["dept_id"] == "dept_it" and e["track"] == "ic"]
        if type_ == "security_report":
            return [e for e in self.emps if e["dept_id"] == "dept_security" and e["track"] == "ic"]
        return [e for e in self.emps if "people_ops" in e["roles"] and e["track"] == "ic"]

    def hist_created(self, lo_days: int = 3, hi_days: int = 360) -> datetime:
        return at_work_hour(next_weekday(TODAY - timedelta(days=rng.randint(lo_days, hi_days))))

    def pend_created(self, lo: int = 1, hi: int = 9) -> datetime:
        d = TODAY - timedelta(days=rng.randint(lo, hi))
        dt = at_work_hour(next_weekday(d) if next_weekday(d) < TODAY else d)
        return dt if dt < NOW - timedelta(minutes=30) else NOW - timedelta(minutes=rng.randint(30, 120))

    # ================================================================ 报销
    EXPENSE_CATS = ["home_internet", "travel_meals", "ground_transport", "lodging", "client_meals", "office_supplies",
                    "internet_travel", "books", "cell_phone", "coworking", "business_cards"]
    EXPENSE_CN = {"lodging": "住宿", "travel_meals": "差旅餐费", "client_meals": "客户招待", "ground_transport": "地面交通",
                  "internet_travel": "差旅上网", "books": "书籍", "business_cards": "名片", "home_internet": "居家宽带",
                  "office_supplies": "办公用品", "coworking": "联合办公", "cell_phone": "手机话费"}
    CITIES = ["Berlin", "London", "Amsterdam", "San Francisco", "New York", "Austin", "Toronto", "Tokyo", "Singapore",
              "Sydney", "Dublin", "Paris", "Madrid", "São Paulo", "Bengaluru", "Seoul", "Chicago", "Denver"]
    CLIENTS = ["Acme Corp", "Globex", "Initech", "Umbrella Health", "Stark Logistics", "Wayne Financial",
               "Hooli", "Vandelay Industries", "Soylent Foods", "Tyrell Systems", "Cyberdyne Labs", "Wonka Retail"]
    BOOKS = ["《Accelerate》", "《The Phoenix Project》", "《Designing Data-Intensive Applications》",
             "《Staff Engineer》", "《The Manager's Path》", "《Crucial Conversations》", "《Radical Candor》",
             "《Site Reliability Engineering》", "《Never Split the Difference》"]

    def expense_weights(self, emp: dict) -> list[float]:
        w = {"home_internet": 10, "travel_meals": 7, "ground_transport": 6, "lodging": 5, "client_meals": 2,
             "office_supplies": 4, "internet_travel": 2, "books": 2, "cell_phone": 3, "coworking": 1, "business_cards": 0.6}
        if emp["dept_id"] in ("dept_sales", "dept_marketing"):
            w.update(client_meals=8, travel_meals=10, lodging=8, ground_transport=9, business_cards=2)
        if emp["dept_id"] == "dept_support":
            w.update(client_meals=3)
        if emp["level"] in ("VP", "CEO", "Director", "Senior Director"):
            w.update(client_meals=w["client_meals"] + 4, lodging=w["lodging"] + 3)
        return [w[c] for c in self.EXPENSE_CATS]

    def gen_expense_item(self, emp: dict, cat: str, d: date, over: bool | None = None) -> dict:
        """返回 {category, usd, description, extra, over_limit}。"""
        if over is None:
            over = rng.random() < 0.07
        city = rng.choice(self.CITIES)
        extra: dict = {}
        if cat == "lodging":
            nights = rng.choice([1, 2, 2, 3, 3, 4])
            rate = rng.uniform(310, 420) if over else rng.uniform(130, 295)
            usd = rate * nights
            extra["nights"] = nights
            desc = f"{city} 出差酒店 {nights} 晚（{rng.choice(self.CLIENTS)} 客户拜访）"
        elif cat == "travel_meals":
            days = rng.choice([1, 2, 3, 4])
            usd = days * (rng.uniform(125, 170) if over else rng.uniform(35, 115))
            extra["days"] = days
            desc = f"{city} 出差餐费 {days} 天"
        elif cat == "client_meals":
            n = rng.choice([2, 3, 4, 4, 5, 6])
            usd = n * (rng.uniform(85, 125) if over else rng.uniform(35, 78))
            extra["attendees"] = n
            desc = f"与 {rng.choice(self.CLIENTS)} 的{rng.choice(['工作午餐', '晚餐', '续约沟通晚餐', 'POC 复盘午餐'])}（{n} 人）"
        elif cat == "ground_transport":
            usd = rng.uniform(160, 230) if over else rng.uniform(14, 120)
            desc = f"{city} {rng.choice(['机场到酒店出租车', '客户现场往返 Uber', '机场快线', '会场接驳出租车'])}"
        elif cat == "internet_travel":
            days = rng.choice([1, 2, 3])
            usd = days * (rng.uniform(55, 70) if over else rng.uniform(8, 30))
            extra["days"] = days
            desc = f"出差期间酒店/机上 Wi-Fi {days} 天"
        elif cat == "books":
            usd = rng.uniform(65, 90) if over else rng.uniform(14, 55)
            desc = f"购书 {rng.choice(self.BOOKS)}"
        elif cat == "business_cards":
            usd = rng.uniform(40, 140)
            desc = "Moo 名片印刷"
            over = False
        elif cat == "home_internet":
            usd = rng.uniform(35, 90)
            desc = f"居家办公宽带 {d.strftime('%Y-%m')}"
            over = False
        elif cat == "office_supplies":
            usd = rng.uniform(20, 260)
            desc = rng.choice(["人体工学椅垫与脚踏", "USB-C 扩展坞", "降噪耳机替换耳罩", "笔记本支架", "白板与马克笔",
                               "外接键盘", "桌面台灯"])
            over = False
        elif cat == "cell_phone":
            usd = rng.uniform(30, 80)
            desc = f"工作手机月费 {d.strftime('%Y-%m')}"
            over = False
        else:  # coworking
            usd = rng.uniform(150, 450)
            desc = f"联合办公空间月费 {d.strftime('%Y-%m')}（已预先批准）"
            over = False
        return {"category": cat, "usd": usd, "description": desc, "extra": extra, "over_limit": over}

    def build_expenses(self) -> list[dict]:
        claims = []
        n = 0
        for e in self.emps:
            for _ in range(rng.randint(3, 6)):
                cat = rng.choices(self.EXPENSE_CATS, self.expense_weights(e))[0]
                lo = max(WINDOW_START, date.fromisoformat(e["hire_date"]))
                d = rand_date(lo, TODAY - timedelta(days=2))
                item = self.gen_expense_item(e, cat, d)
                amt, cur, usd = self.money(e, item["usd"])
                age = (TODAY - d).days
                if (item["over_limit"] and rng.random() < 0.35) or rng.random() < 0.02:
                    status = "rejected"
                elif age > 21:
                    status = "paid"
                else:
                    status = "approved"
                n += 1
                claims.append({"id": f"EC-{n:05d}", "emp_id": e["emp_id"], "category": cat, "amount": amt,
                               "currency": cur, "amount_usd": usd, "expense_date": d.isoformat(),
                               "description": item["description"], "status": status, "request_id": None,
                               **item["extra"], "_over": item["over_limit"]})
        claims.sort(key=lambda c: (c["expense_date"], c["id"]))
        # 近 6 个月的一部分报销在 OA 里有对应申请单（其余为 Navan 直接提交，request_id 为空）
        recent = [c for c in claims if c["expense_date"] >= (TODAY - timedelta(days=180)).isoformat()
                  and self.by_id[c["emp_id"]]["level"] != "CEO"]
        for c in sorted(rng.sample(recent, 110), key=lambda c: c["expense_date"]):
            e = self.by_id[c["emp_id"]]
            d = date.fromisoformat(c["expense_date"])
            created = at_work_hour(min(d + timedelta(days=rng.randint(0, 9)), TODAY - timedelta(days=1)))
            checks, roles = self.expense_checks(e, c["category"], c["amount_usd"], c, c["_over"])
            outcome = "rejected" if c["status"] == "rejected" else "approved"
            comment = rng.choice(["超出类目限额且没有说明理由，请拆分或补充说明后重新提交。",
                                  "缺少逐项明细的凭证，请补充后重新提交。",
                                  "与已报销的条目重复。"]) if outcome == "rejected" else None
            req = self.make_request("expense", e, self.expense_payload(c), self.expense_title(c), roles, created,
                                    outcome, amount_usd=c["amount_usd"], checks=checks, comment=comment)
            c["_req"] = req
        for c in claims:
            c.pop("_over", None)
        return claims

    def expense_payload(self, c: dict) -> dict:
        p = {"category": c["category"], "amount": c["amount"], "currency": c["currency"],
             "expense_date": c["expense_date"], "description": c["description"], "has_receipt": True}
        for k in ("nights", "days", "attendees"):
            if k in c:
                p[k] = c[k]
        if c.get("id"):
            p["claim_id"] = c["id"]
        return p

    def expense_title(self, c: dict) -> str:
        return f"报销 · {self.EXPENSE_CN[c['category']]} {fmt_money(c['amount'], c['currency'])}"

    def expense_checks(self, e: dict, cat: str, usd: float, c: dict, over: bool) -> tuple[list, list]:
        checks, roles = [], ["manager"]
        cats = self.limits["categories"]
        if over and cat in cats:
            lim = cats[cat]["limit_usd"]
            unit = {"per_night": "每晚", "per_day": "每天", "per_person_per_meal": "每人", "per_single_trip": "单程",
                    "per_year": "全年"}[cats[cat]["unit"]]
            checks.append({"level": "warn", "text": f"{self.EXPENSE_CN[cat]}{unit}超过 ${lim} 标准，需经理复核（超标）"})
        else:
            checks.append({"level": "ok", "text": "金额在类目限额内，凭证齐全"})
        if usd > 500 or over:
            roles.append("finance_ops")
        if cat == "client_meals" and usd > 1000:
            roles.append("dept_head")
        return checks, roles

    # ================================================================ 设备
    LAPTOP_MODELS = [  # (最早发放日期, 型号)
        (date(2016, 1, 1), 'MacBook Pro 13" (2016)'),
        (date(2018, 1, 1), 'MacBook Pro 13" (2018)'),
        (date(2020, 11, 20), 'MacBook Pro 13" M1 (2020)'),
        (date(2021, 11, 1), 'MacBook Pro 14" M1 Pro (2021)'),
        (date(2023, 2, 15), 'MacBook Pro 14" M2 Pro (2023)'),
        (date(2023, 11, 15), 'MacBook Pro 14" M3 Pro (2023)'),
        (date(2024, 11, 15), 'MacBook Pro 14" M4 Pro (2024)'),
    ]
    LINUX_MODELS = [(date(2016, 1, 1), "Dell XPS 13 (9360)"), (date(2020, 1, 1), "Dell XPS 13 (9310)"),
                    (date(2022, 6, 1), "Lenovo ThinkPad X1 Carbon Gen 10"),
                    (date(2023, 6, 1), "Lenovo ThinkPad X1 Carbon Gen 11"), (date(2025, 1, 1), "Dell XPS 13 (9350)")]

    def laptop_model(self, issued: date, linux: bool) -> str:
        models = self.LINUX_MODELS if linux else self.LAPTOP_MODELS
        return [m for d, m in models if d <= issued][-1]

    def build_assets(self) -> list[dict]:
        assets = []
        refresh_cut = TODAY - timedelta(days=3 * 365)
        self.laptop_of: dict[str, dict] = {}
        self.old_laptop_of: dict[str, dict] = {}

        def add(emp_id, type_, model, issued, status="in_use", prefix="C02"):
            a = {"asset_id": f"AST-{len(assets) + 1:05d}", "emp_id": emp_id, "type": type_, "model": model,
                 "serial": serial(prefix), "issued": issued.isoformat(), "status": status}
            assets.append(a)
            return a

        for e in self.emps:
            hire = date.fromisoformat(e["hire_date"])
            linux = e["dept_id"] in ("dept_engineering", "dept_security", "dept_data") and rng.random() < 0.2
            if hire < refresh_cut and rng.random() < 0.34:
                issued = rand_date(max(hire, refresh_cut - timedelta(days=900)), refresh_cut - timedelta(days=10))
            else:
                issued = rand_date(max(hire, refresh_cut + timedelta(days=5)), TODAY - timedelta(days=5))
                if hire < refresh_cut - timedelta(days=30):
                    # 本机是换新后的：补一台已归还的旧机
                    old_issued = rand_date(max(hire, issued - timedelta(days=5 * 365)),
                                           issued - timedelta(days=3 * 365 + 10)) \
                        if issued - timedelta(days=3 * 365 + 10) > hire else hire
                    self.old_laptop_of[e["emp_id"]] = add(e["emp_id"], "laptop", self.laptop_model(old_issued, linux),
                                                          old_issued, "returned", "C02" if not linux else "SN")
            self.laptop_of[e["emp_id"]] = add(e["emp_id"], "laptop", self.laptop_model(issued, linux), issued,
                                              prefix="C02" if not linux else "SN")
            if rng.random() < 0.4:
                add(e["emp_id"], "monitor", rng.choice(['Dell U2723QE 27" 4K', 'LG 27UK850-W 27" 4K',
                                                         'Dell P2423D 24"']),
                    rand_date(hire, TODAY - timedelta(days=5)), prefix="MN")
            if rng.random() < 0.5:
                add(e["emp_id"], "headset", rng.choice(["Jabra Evolve2 65", "Jabra Evolve2 85", "Sony WH-1000XM5",
                                                         "Poly Voyager Focus 2"]),
                    rand_date(hire, TODAY - timedelta(days=5)), prefix="HS")
            yk = 0.8 if e["dept_id"] in ("dept_security", "dept_it", "dept_engineering") else 0.25
            if rng.random() < yk:
                add(e["emp_id"], "yubikey", rng.choice(["YubiKey 5C NFC", "YubiKey 5 NFC", "YubiKey 5Ci"]),
                    rand_date(max(hire, date(2019, 6, 1)), TODAY - timedelta(days=5)), prefix="YK")
        return assets

    # ================================================================ 系统与权限
    def build_systems(self) -> list[dict]:
        out = []
        for sid, name, cat, dept, sens, roles, desc in SYSTEMS:
            owner = self.dept_manager(dept)
            out.append({"system_id": sid, "name": name, "category": cat, "owner_dept": dept,
                        "owner_emp_id": owner["emp_id"], "owner_name": owner["name"], "sensitivity": sens,
                        "roles": roles, "description": desc})
        self.systems = {s["system_id"]: s for s in out}
        return out

    def build_grants(self) -> list[dict]:
        grants: dict[tuple, dict] = {}

        def grant(emp, sid, role, granted: date, expires: date | None = None, by: str | None = None):
            key = (emp["emp_id"], sid, role)
            if key in grants:
                return
            hire = date.fromisoformat(emp["hire_date"])
            g = max(granted, hire, SYSTEM_SINCE.get(sid, date(2016, 1, 1)))
            grants[key] = {"emp_id": emp["emp_id"], "system_id": sid, "role": role, "granted_at": g.isoformat(),
                           "expires_at": expires.isoformat() if expires else None,
                           "granted_by": by or self.systems[sid]["owner_emp_id"]}

        def timed(emp, sid, role, days=90):
            g = TODAY - timedelta(days=rng.randint(3, days - 5))
            grant(emp, sid, role, g, g + timedelta(days=days))

        for e in self.emps:
            hire = date.fromisoformat(e["hire_date"])
            mgr = "manager" in e["roles"]
            for sid, role in BASELINE:
                grant(e, sid, role, hire, by=self.it_ops()["emp_id"])
            if mgr:
                grant(e, "navan", "expense_approver", hire)
                grant(e, "lumos", "approver", hire)
                grant(e, "greenhouse", "hiring_manager", hire)
            if rng.random() < 0.35:
                grant(e, "greenhouse", "interviewer", rand_date(hire, TODAY))
            d = e["dept_id"]
            if d == "dept_finance":
                grant(e, "netsuite", "controller" if mgr else rng.choice(["ap_clerk", "accountant", "read_only"]), hire)
                grant(e, "coupa", "approver" if mgr else rng.choice(["requester", "ap_admin"]), hire)
                grant(e, "adaptive", "admin" if e["level"] == "VP" else "planner", hire)
                grant(e, "zip", "approver" if mgr else "requester", hire)
            elif d in ("dept_people", "dept_total_rewards"):
                grant(e, "workday", "admin" if e["level"] == "VP" else
                      ("comp_admin" if d == "dept_total_rewards" else "hr_partner"), hire)
                if d == "dept_people":
                    grant(e, "greenhouse", "admin" if mgr else "recruiter", hire)
            elif d == "dept_sales":
                grant(e, "salesforce", "sales_ops_admin" if mgr and rng.random() < 0.3 else "sales_user", hire)
                grant(e, "tableau", "viewer", hire)
            elif d == "dept_marketing":
                grant(e, "salesforce", "marketing_user", hire)
                grant(e, "marketo", "campaign_manager" if mgr else "user", hire)
                grant(e, "tableau", "viewer", hire)
            elif d == "dept_support":
                grant(e, "zendesk", "admin" if mgr else "agent", hire)
                grant(e, "salesforce", "read_only", hire)
            elif d == "dept_engineering":
                if mgr:
                    grant(e, "gitlab_com", "maintainer", hire)
                if rng.random() < 0.35:
                    timed(e, "aws_prod", "read_only")
                if rng.random() < 0.25:
                    timed(e, "gcp_prod", "viewer")
                if rng.random() < 0.08:
                    grant(e, "snowflake", "analyst", rand_date(hire, TODAY))
            elif d == "dept_data":
                grant(e, "snowflake", "sysadmin" if mgr else "developer", hire)
                grant(e, "tableau", "creator", hire)
                if rng.random() < 0.3:
                    timed(e, "aws_prod", "read_only")
            elif d == "dept_it":
                grant(e, "okta", "super_admin" if mgr else rng.choice(["helpdesk_admin", "app_admin"]), hire)
                grant(e, "lumos", "admin", hire)
                grant(e, "google_workspace", "super_admin" if mgr else "groups_admin", hire)
                grant(e, "slack", "workspace_admin", hire)
                grant(e, "zoom", "admin", hire)
            elif d == "dept_security":
                grant(e, "onepassword", "owner" if e["level"] == "VP" else "vault_admin", hire)
                timed(e, "aws_prod", "security_audit")
                timed(e, "gcp_prod", "security_reviewer")
            elif d == "dept_legal":
                grant(e, "zip", "legal_reviewer", hire)
                grant(e, "docusign", "admin" if mgr else "sender", hire)
                grant(e, "salesforce", "read_only", hire)
            elif d == "dept_product":
                grant(e, "tableau", "explorer", hire)
                if rng.random() < 0.4:
                    grant(e, "salesforce", "read_only", hire)
            elif d == "dept_company":
                grant(e, "tableau", "viewer", hire)
                grant(e, "adaptive", "viewer", hire)
            if d in ("dept_sales", "dept_legal") and rng.random() < 0.5:
                grant(e, "docusign", "sender", hire)
        self.grants = grants
        return grants

    # ================================================================ 申请单：历史 + 在途
    def build_requests(self, claims: list[dict], assets: list[dict]) -> None:
        emps = [e for e in self.emps if e["level"] != "CEO"]
        self.hist_leave()
        self.hist_travel(emps)
        self.hist_purchase(emps)
        self.hist_access(emps)
        self.hist_equipment(emps)
        self.hist_tickets(emps)
        self.hist_security(emps)
        self.hist_letters(emps)
        self.hist_contracts(emps)
        self.hist_disclosures(emps)
        self.hist_training(emps)
        self.hist_referrals(emps)
        self.hist_profile(emps)
        self.hist_relocation(emps)
        self.hist_offboarding(emps)
        self.hist_expense_cancelled(emps)
        self.pending_all()

    def outcome(self, p_rej=0.12, p_can=0.07) -> str:
        r = rng.random()
        return "rejected" if r < p_rej else "cancelled" if r < p_rej + p_can else "approved"

    # -------- leave
    def leave_roles(self, lt: str, wd: int) -> list[str]:
        if lt in ("parental", "unpaid"):
            return ["manager", "people_ops"]
        if lt == "sick" and wd > 5:
            return ["manager", "people_ops"]
        return ["manager"]

    def leave_title(self, lt: str, s: date, e: date, wd: int) -> str:
        return f"请假 · {LEAVE_CN[lt]} {s.month}/{s.day}–{e.month}/{e.day}（{wd} 个工作日）"

    def leave_checks(self, lt: str, wd: int) -> list:
        if lt == "vacation" and wd >= 10:
            return [{"level": "warn", "text": "连续休假 ≥ 10 个工作日，建议提前 4 周告知团队"}]
        return [{"level": "ok", "text": "与已有假期无重叠"}]

    def free_range(self, emp_id: str, lo: date, hi: date, length: int) -> tuple[date, date] | None:
        for _ in range(40):
            s = next_weekday(rand_date(lo, hi))
            e_ = s + timedelta(days=length - 1)
            if all(e_ < a or s > b for a, b in self.leave_busy[emp_id]):
                self.leave_busy[emp_id].append((s, e_))
                return s, e_
        return None

    def hist_leave(self) -> None:
        pool = [t for t in self.time_off if self.by_id[t["emp_id"]]["level"] != "CEO"
                and t["start"] >= WINDOW_START.isoformat()]
        for t in rng.sample(pool, 70):
            e = self.by_id[t["emp_id"]]
            s, en = date.fromisoformat(t["start"]), date.fromisoformat(t["end"])
            wd = max(1, workdays(s, en))
            lead = rng.randint(1, 4) if t["type"] == "sick" else rng.randint(7, 35)
            cday = s + timedelta(days=rng.randint(0, 3)) if t["type"] == "sick" else s - timedelta(days=lead)
            cday = min(cday, TODAY - timedelta(days=1))
            payload = {"leave_type": t["type"], "start": t["start"], "end": t["end"], "days": wd,
                       "note": None, "time_off_id": t["id"]}
            self.make_request("leave", e, payload, self.leave_title(t["type"], s, en, wd),
                              self.leave_roles(t["type"], wd), at_work_hour(cday), "approved",
                              checks=self.leave_checks(t["type"], wd))
        # 驳回 / 撤回的请假（不在 time_off 里）
        for _ in range(14):
            e = rng.choice([x for x in self.emps if x["level"] != "CEO"])
            lt = rng.choice(["vacation", "vacation", "family", "unpaid"])
            length = rng.choice([2, 3, 5, 8])
            rg = self.free_range(e["emp_id"], date(2026, 1, 10), date(2026, 11, 20), length)
            if not rg:
                continue
            s, en = rg
            wd = workdays(s, en)
            oc = rng.choice(["rejected", "cancelled"])
            cm = ("与团队季度末交付冲突，建议改到下个月。" if oc == "rejected" else "计划有变，先撤回。")
            self.make_request("leave", e, {"leave_type": lt, "start": s.isoformat(), "end": en.isoformat(),
                                           "days": wd, "note": None},
                              self.leave_title(lt, s, en, wd), self.leave_roles(lt, wd),
                              at_work_hour(s - timedelta(days=rng.randint(10, 30))), oc, at_step=0, comment=cm,
                              checks=self.leave_checks(lt, wd))

    # -------- travel
    DESTS = [("Berlin", "Germany"), ("London", "United Kingdom"), ("Amsterdam", "Netherlands"),
             ("San Francisco", "United States"), ("New York", "United States"), ("Austin", "United States"),
             ("Toronto", "Canada"), ("Tokyo", "Japan"), ("Singapore", "Singapore"), ("Sydney", "Australia"),
             ("Dublin", "Ireland"), ("Paris", "France"), ("Madrid", "Spain"), ("São Paulo", "Brazil"),
             ("Bengaluru", "India"), ("Seoul", "South Korea")]
    PURPOSE_CN = {"customer": "客户拜访", "conference": "参加会议", "team": "团队聚会", "other": "其他"}

    def travel(self, e: dict, start: date, *, intl: bool | None = None, purpose: str | None = None,
               lodging_rate: float | None = None) -> tuple[dict, str, list[str], float, list]:
        cands = [d for d in self.DESTS if (d[1] != e["country"]) == intl] if intl is not None else self.DESTS
        city, country = rng.choice(cands or self.DESTS)
        international = country != e["country"]
        nights = rng.randint(2, 5)
        flight = rng.uniform(900, 2200) if international else rng.uniform(180, 650)
        rate = lodging_rate or rng.uniform(170, 290)
        other = rng.uniform(150, 600)
        total = flight + rate * nights + other
        fx = self.fx[e["currency"]]
        cur = e["currency"]
        purpose = purpose or rng.choices(list(self.PURPOSE_CN), [5, 3, 2, 1])[0]
        payload = {"destination_city": city, "destination_country": country, "start": start.isoformat(),
                   "end": (start + timedelta(days=nights)).isoformat(), "purpose": purpose,
                   "est_flight": round_local(flight * fx, cur), "est_lodging_per_night": round_local(rate * fx, cur),
                   "est_other": round_local(other * fx, cur), "currency": cur, "international": international}
        roles = ["manager"] + (["dept_head"] if international or total > 3000 else [])
        checks = [{"level": "ok", "text": "预估在部门本季度差旅预算内"}]
        if rate > 300:
            checks.append({"level": "warn", "text": "住宿每晚超过 $300 标准"})
        title = f"出差 · {city}（{self.PURPOSE_CN[purpose]}）{start.month}/{start.day} 起 {nights} 晚"
        return payload, title, roles, round(total, 2), checks

    def hist_travel(self, emps: list[dict]) -> None:
        w = [4 if e["dept_id"] in ("dept_sales", "dept_marketing", "dept_support") else 1 for e in emps]
        for _ in range(30):
            e = rng.choices(emps, w)[0]
            created = self.hist_created(10, 340)
            start = created.date() + timedelta(days=rng.randint(15, 40))
            payload, title, roles, usd, checks = self.travel(e, start)
            self.make_request("travel", e, payload, title, roles, created, self.outcome(0.1, 0.1),
                              amount_usd=usd, checks=checks,
                              comment=rng.choice(["本季度差旅预算紧张，请改为线上会议。", "行程有变。"]))

    # -------- purchase
    PURCHASES = [("Figma", "Figma Organization 席位扩容（10 席）", "software", 4800, False, 12),
                 ("Miro", "Miro Business 团队白板（25 席）", "software", 6900, False, 12),
                 ("Datadog", "Datadog APM 额外主机配额", "software", 38000, True, 12),
                 ("Gong", "Gong 销售通话分析扩容", "software", 27500, True, 12),
                 ("Cvent", "FY27 销售年会场地与注册服务", "events", 46000, True, None),
                 ("Udemy Business", "Udemy Business 团队订阅（30 席）", "software", 9000, False, 12),
                 ("Notion Labs", "Notion 团队知识库试点", "software", 3600, False, 12),
                 ("Apple (CDW reseller)", "测试用 Mac mini ×6", "hardware", 4500, False, None),
                 ("PagerDuty", "PagerDuty 值班席位续费", "software", 18000, False, 12),
                 ("Coursera", "Coursera 数据科学课程团队包", "software", 7500, False, 12),
                 ("Canva", "Canva Teams 营销设计", "software", 2400, False, 12),
                 ("Otter.ai", "Otter.ai 会议转写（销售团队）", "software", 5200, True, 12),
                 ("Snowflake", "Snowflake 额外计算额度", "software", 60000, True, 12),
                 ("WeWork", "柏林联合办公空间（季度）", "services", 8400, False, 3)]

    def purchase(self, e: dict, item: tuple | None = None) -> tuple[dict, str, list[str], float, list]:
        vname, desc, cat, usd, data, term = item or rng.choice(self.PURCHASES)
        usd = round(usd * rng.uniform(0.9, 1.1), -1)
        vendor = self.vendor_by_name[vname]
        roles = ["manager", "finance_ops"]
        if usd >= 25000:
            roles.append("dept_head")
        if data:
            roles.append("security")
        if vendor["status"] != "approved" or usd >= 25000:
            roles.append("legal")
        checks = []
        if vendor["status"] != "approved":
            checks.append({"level": "warn", "text": f"供应商 {vname} 尚未准入（{vendor['status']}），需先做供应商准入"})
        if usd <= 5000 and cat == "software":
            checks.append({"level": "warn", "text": "≤ $5,000 的个人使用软件可直接报销，不必采购"})
        payload = {"vendor_name": vname, "vendor_id": vendor["vendor_id"], "description": desc, "amount": usd,
                   "currency": "USD", "category": cat, "handles_customer_or_personal_data": data,
                   "term_months": term}
        return payload, f"采购 · {vname} {fmt_money(usd, 'USD')}", roles, usd, checks

    def hist_purchase(self, emps: list[dict]) -> None:
        mgrs = [e for e in emps if "manager" in e["roles"]]
        for _ in range(20):
            e = rng.choice(mgrs)
            payload, title, roles, usd, checks = self.purchase(e)
            self.make_request("purchase", e, payload, title, roles, self.hist_created(10, 350), self.outcome(0.15, 0.08),
                              amount_usd=usd, checks=checks,
                              comment=rng.choice(["已有同类工具，请先评估现有方案。", "预算不足，下季度再提。",
                                                  "需求合并到年度续约中。"]))

    # -------- access
    ACCESS_WANT = {"dept_engineering": [("aws_prod", "read_only"), ("gcp_prod", "viewer"), ("snowflake", "analyst"),
                                        ("tableau", "viewer"), ("zendesk", "light_agent")],
                   "dept_sales": [("tableau", "explorer"), ("zendesk", "light_agent"), ("snowflake", "analyst")],
                   "dept_marketing": [("snowflake", "analyst"), ("tableau", "creator")],
                   "dept_support": [("aws_prod", "read_only"), ("tableau", "viewer"), ("snowflake", "analyst")],
                   "dept_product": [("snowflake", "analyst"), ("zendesk", "light_agent"), ("tableau", "creator")],
                   "dept_finance": [("salesforce", "read_only"), ("tableau", "explorer"), ("snowflake", "analyst")],
                   "dept_data": [("salesforce", "read_only"), ("gcp_prod", "viewer")],
                   "dept_it": [("aws_prod", "read_only"), ("netsuite", "read_only"), ("salesforce", "read_only")],
                   "dept_security": [("netsuite", "read_only"), ("salesforce", "read_only")],
                   "dept_people": [("tableau", "viewer"), ("adaptive", "viewer")],
                   "dept_total_rewards": [("adaptive", "viewer"), ("tableau", "viewer")],
                   "dept_legal": [("netsuite", "read_only"), ("tableau", "viewer")],
                   "dept_company": [("salesforce", "read_only")]}
    JUSTIFY = {"aws_prod": "排查线上故障需要只读查看 CloudWatch 日志", "gcp_prod": "值班期间需要查看 GKE 工作负载状态",
               "snowflake": "季度分析需要直接查询数仓表", "tableau": "需要查看部门 KPI 看板",
               "zendesk": "需要查看客户工单上下文以复现问题", "salesforce": "需要查看客户合同与续约日期",
               "netsuite": "需要核对供应商付款状态", "adaptive": "需要查看本部门预算执行情况"}

    def access(self, e: dict, sid: str, role: str, action: str = "grant", target: dict | None = None):
        sysm = self.systems[sid]
        restricted = sysm["sensitivity"] == "restricted"
        dur = rng.choice([30, 60, 90]) if restricted else None
        payload = {"system_id": sid, "system_name": sysm["name"], "role": role, "action": action,
                   "justification": self.JUSTIFY.get(sid, "工作需要") if action == "grant" else "岗位调整，不再需要该权限",
                   "duration_days": dur, "employee_id": (target or e)["emp_id"]}
        if action == "grant":
            roles = ["manager", "system_owner"] + (["security"] if restricted else [])
            title = f"权限 · {sysm['name']} {role}" + (f"（{dur} 天）" if dur else "")
        else:
            roles = ["system_owner"]
            title = f"撤销权限 · {sysm['name']} {role}（{(target or e)['name']}）"
        checks = [{"level": "ok", "text": "当前无该角色"}] if action == "grant" else []
        if restricted:
            checks.append({"level": "ok", "text": f"受限系统，授权期限 {dur} 天"})
        return payload, title, roles, checks, sysm

    def hist_access(self, emps: list[dict]) -> None:
        done = 0
        while done < 36:
            e = rng.choice(emps)
            want = [w for w in self.ACCESS_WANT.get(e["dept_id"], []) if (e["emp_id"], *w) not in self.grants]
            if not want:
                continue
            sid, role = rng.choice(want)
            payload, title, roles, checks, sysm = self.access(e, sid, role)
            created = self.hist_created(5, 330)
            oc = self.outcome(0.12, 0.05)
            req = self.make_request("access", e, payload, title, roles, created, oc, checks=checks, system=sysm,
                                    comment="最小权限原则：请改用共享看板或找数据团队代查。")
            if oc == "approved":
                g = date.fromisoformat(req["updated_at"][:10])
                exp = g + timedelta(days=payload["duration_days"]) if payload["duration_days"] else None
                if exp is None or exp > TODAY:
                    self.grants[(e["emp_id"], sid, role)] = {
                        "emp_id": e["emp_id"], "system_id": sid, "role": role, "granted_at": g.isoformat(),
                        "expires_at": exp.isoformat() if exp else None, "granted_by": sysm["owner_emp_id"]}
            done += 1
        # 经理替下属撤销
        for _ in range(5):
            m = rng.choice([x for x in emps if x["direct_reports"]])
            rep = self.by_id[rng.choice(m["direct_reports"])]
            owned = [k for k in self.grants if k[0] == rep["emp_id"] and k[1] not in dict(BASELINE)]
            if not owned:
                continue
            _, sid, role = rng.choice(owned)
            payload, title, roles, checks, sysm = self.access(m, sid, role, "revoke", rep)
            self.make_request("access", m, payload, title, roles, self.hist_created(5, 300), "approved",
                              checks=checks, system=sysm)
            self.grants.pop((rep["emp_id"], sid, role), None)

    # -------- equipment
    def equipment(self, e: dict, item: str, asset: dict | None = None) -> tuple[dict, str, list[str], list]:
        reason = {"laptop_refresh": "笔记本电池老化、编译明显变慢", "monitor": "需要第二块显示器做数据对比",
                  "headset": "原耳机麦克风故障", "keyboard": "需要人体工学键盘（腕部不适）",
                  "other": "需要 USB-C 扩展坞"}[item]
        roles, checks = ["manager"], []
        if item == "laptop_refresh" and asset:
            age_days = (TODAY - date.fromisoformat(asset["issued"])).days
            if age_days < 3 * 365:
                roles.append("it_ops")
                checks.append({"level": "warn", "text": "未到换新年限（3 年），需 IT 例外批准"})
            else:
                checks.append({"level": "ok", "text": f"设备已使用 {age_days // 365} 年，符合换新条件"})
        cn = {"laptop_refresh": "笔记本换新", "monitor": "显示器", "headset": "耳机", "keyboard": "键盘",
              "other": "其他设备"}[item]
        payload = {"item": item, "reason": reason, "asset_id": asset["asset_id"] if asset else None}
        if asset:
            payload["asset_model"] = asset["model"]
        return payload, f"设备 · {cn}" + (f"（{asset['model']}）" if asset else ""), roles, checks

    def hist_equipment(self, emps: list[dict]) -> None:
        # 已换新的笔记本：旧机已归还，申请单引用旧机
        olds = [eid for eid, a in self.old_laptop_of.items()
                if self.laptop_of[eid]["issued"] >= WINDOW_START.isoformat() and self.by_id[eid]["level"] != "CEO"]
        for eid in rng.sample(olds, min(10, len(olds))):
            e = self.by_id[eid]
            old, new = self.old_laptop_of[eid], self.laptop_of[eid]
            issued_new = date.fromisoformat(new["issued"])
            created = at_work_hour(next_weekday(issued_new - timedelta(days=rng.randint(10, 25))))
            payload, title, roles, _ = self.equipment(e, "laptop_refresh", old)
            checks = [{"level": "ok", "text": "设备已使用满 3 年，符合换新条件"}]
            self.make_request("equipment", e, payload, title, ["manager"], created, "approved", checks=checks)
        for _ in range(12):
            e = rng.choice(emps)
            item = rng.choice(["monitor", "headset", "keyboard", "other", "laptop_refresh"])
            asset = self.laptop_of[e["emp_id"]] if item == "laptop_refresh" else None
            payload, title, roles, checks = self.equipment(e, item, asset)
            oc = "rejected" if item == "laptop_refresh" and "it_ops" in roles else self.outcome(0.08, 0.08)
            self.make_request("equipment", e, payload, title, roles, self.hist_created(5, 330), oc, checks=checks,
                              comment="未到换新年限，先送修更换电池。" if oc == "rejected" else "已从备用库存领取。")

    # -------- IT 工单 / 安全事件
    TICKETS = {"hardware": ["笔记本电池鼓包", "外接显示器无信号", "键盘部分按键失灵", "摄像头无法识别"],
               "software": ["Zoom 客户端频繁崩溃", "macOS 升级后 VPN 客户端无法启动", "Google Drive 同步卡住",
                            "Slack 通知不弹出"],
               "access": ["Okta 推送验证收不到", "无法访问 Tableau 部门看板", "GitLab 群组权限缺失"],
               "network": ["家庭网络下 VPN 频繁断线", "会议室 Wi-Fi 无法连接", "出差酒店网络无法访问内网"],
               "account": ["Okta 账号被锁定", "需要重置 YubiKey 绑定", "邮箱别名申请"],
               "other": ["申请共享日历", "打印机驱动安装"]}

    def ticket(self, cat: str | None = None) -> tuple[str, str, str]:
        cat = cat or rng.choices(list(self.TICKETS), [3, 4, 3, 2, 3, 1])[0]
        title = rng.choice(self.TICKETS[cat])
        return cat, title, rng.choices(["low", "normal", "high"], [3, 6, 1])[0]

    def hist_tickets(self, emps: list[dict]) -> None:
        for _ in range(28):
            e = rng.choice(emps)
            cat, t, urg = self.ticket()
            payload = {"category": cat, "title": t, "description": f"{t}，已尝试重启，问题仍在。", "urgency": urg,
                       "queue": "it"}
            self.make_request("it_ticket", e, payload, f"IT 工单 · {t}", [], self.hist_created(3, 340), "resolved",
                              resolution=rng.choice(["已远程修复，请确认。", "已更换配件，问题解决。",
                                                     "已重置账号并重新绑定 MFA。", "已推送配置更新。"]))

    SEC_KIND_CN = {"phishing": "钓鱼邮件", "lost_device": "设备丢失", "suspicious_activity": "可疑活动",
                   "data_exposure": "数据外泄风险", "other": "其他"}

    def security(self, e: dict, kind: str) -> tuple[dict, str]:
        desc = {"phishing": "收到冒充 CEO 的邮件，要求购买礼品卡并回复卡号。",
                "lost_device": "在机场丢失工作笔记本（已开启 FileVault）。",
                "suspicious_activity": "Okta 提示来自陌生地区的登录尝试。",
                "data_exposure": "发现一个公开分享的 Google Sheet 含客户联系人。",
                "other": "共享盘里发现无人认领的脚本文件。"}[kind]
        payload = {"kind": kind, "description": desc, "occurred_at": None, "asset_id": None, "queue": "security"}
        if kind == "lost_device":
            payload["asset_id"] = self.laptop_of[e["emp_id"]]["asset_id"]
            payload["it_notified"] = True
        return payload, f"安全事件 · {self.SEC_KIND_CN[kind]}"

    def hist_security(self, emps: list[dict]) -> None:
        for _ in range(8):
            e = rng.choice(emps)
            kind = rng.choices(list(self.SEC_KIND_CN), [5, 1, 2, 1, 1])[0]
            payload, title = self.security(e, kind)
            created = self.hist_created(5, 340)
            payload["occurred_at"] = ts(created - timedelta(hours=rng.randint(1, 20)))
            self.make_request("security_report", e, payload, title, [], created, "resolved",
                              resolution="已调查处置并关闭；感谢及时上报。")

    # -------- letter / contract / disclosure / training / referral / profile / relocation / offboarding
    LETTER_CN = {"employment_verification": "在职证明", "income": "收入证明", "visa_support": "签证支持信"}

    def letter(self, e: dict, lt: str | None = None) -> tuple[dict, str, list]:
        lt = lt or rng.choice(list(self.LETTER_CN))
        addr = {"employment_verification": rng.choice(["房屋租赁中介", "银行", "幼儿园"]),
                "income": rng.choice(["银行（房贷申请）", "租房中介"]),
                "visa_support": rng.choice(["德国驻当地使馆", "日本驻当地使馆", "美国驻当地使馆"])}[lt]
        inc = lt == "income" or (lt == "employment_verification" and rng.random() < 0.3)
        payload = {"letter_type": lt, "addressee": addr, "purpose": f"用于向{addr}提交材料", "include_salary": inc}
        checks = [{"level": "warn", "text": "含薪资信息，People Ops 会核对"}] if inc else []
        return payload, f"证明 · {self.LETTER_CN[lt]}（{addr}）", checks

    def hist_letters(self, emps):
        for _ in range(16):
            e = rng.choice(emps)
            payload, title, checks = self.letter(e)
            self.make_request("letter", e, payload, title, ["people_ops"], self.hist_created(3, 340),
                              self.outcome(0.04, 0.06), checks=checks, comment="地址信息不完整，请补充后再提交。")

    CT_CN = {"nda": "保密协议", "vendor_agreement": "供应商协议", "customer_contract_review": "客户合同审阅",
             "other": "其他合同"}

    def contract(self, e: dict, ct: str | None = None) -> tuple[dict, str, list[str], float | None]:
        ct = ct or rng.choice(list(self.CT_CN))
        cp = rng.choice(self.CLIENTS)
        val = None if ct == "nda" else round(rng.choice([8000, 15000, 30000, 60000, 120000]) * rng.uniform(0.9, 1.1), -2)
        roles = ["legal"] + (["finance_ops"] if val and val >= 25000 else [])
        payload = {"contract_type": ct, "counterparty": cp, "description": f"{self.CT_CN[ct]}：{cp}",
                   "value_usd": val, "needed_by": (TODAY + timedelta(days=rng.randint(7, 30))).isoformat()}
        return payload, f"合同 · {self.CT_CN[ct]} – {cp}", roles, val

    def hist_contracts(self, emps):
        pool = [e for e in emps if e["dept_id"] in ("dept_sales", "dept_marketing", "dept_finance", "dept_it",
                                                     "dept_engineering", "dept_support")]
        for _ in range(12):
            e = rng.choice(pool)
            payload, title, roles, val = self.contract(e)
            created = self.hist_created(10, 340)
            payload["needed_by"] = (created.date() + timedelta(days=rng.randint(7, 30))).isoformat()
            self.make_request("contract", e, payload, title, roles, created, self.outcome(0.08, 0.08),
                              amount_usd=val, comment="对方条款中的责任上限不可接受，已退回谈判。")

    DSC_CN = {"conflict_of_interest": "利益冲突", "outside_employment": "兼职", "gift_received": "收到礼品",
              "gift_given": "赠送礼品"}

    def disclosure(self, e: dict, kind: str | None = None) -> tuple[dict, str, list[str], float | None, list]:
        kind = kind or rng.choice(list(self.DSC_CN))
        cp = rng.choice(self.CLIENTS)
        val = round(rng.choice([45, 80, 150, 320]) * rng.uniform(0.9, 1.1), 2) if kind.startswith("gift") else None
        desc = {"conflict_of_interest": f"配偶在 {cp} 任采购经理，本人参与该客户的商务谈判",
                "outside_employment": "周末在社区大学兼职讲授编程课",
                "gift_received": f"{cp} 赠送节日礼盒", "gift_given": f"给 {cp} 项目组寄送感谢礼品"}[kind]
        roles = ["manager"] if kind.startswith("gift") and val is not None and val < 100 else ["manager", "legal"]
        checks = [{"level": "warn", "text": "礼品价值超过 $250，通常需要退回或上交"}] if val and val > 250 else []
        payload = {"kind": kind, "counterparty": cp, "description": desc, "value_usd": val}
        return payload, f"申报 · {self.DSC_CN[kind]} – {cp}", roles, val, checks

    def hist_disclosures(self, emps):
        for _ in range(8):
            e = rng.choice(emps)
            payload, title, roles, val, checks = self.disclosure(e)
            self.make_request("disclosure", e, payload, title, roles, self.hist_created(10, 340), "approved",
                              amount_usd=val, checks=checks)

    TRAININGS = [("AWS Certified Solutions Architect – Associate", "AWS Training", "certification", 300),
                 ("KubeCon + CloudNativeCon Europe", "CNCF", "conference", 1450),
                 ("Leadership Coaching（6 次）", "BetterUp", "coaching", 1800),
                 ("Advanced SQL for Analysts", "Coursera", "course", 79),
                 ("CPA 继续教育学分", "AICPA", "course", 450),
                 ("SANS SEC504", "SANS Institute", "course", 8500),
                 ("Certified Kubernetes Administrator", "Linux Foundation", "certification", 395),
                 ("Product Management Certificate", "Product School", "certification", 4000),
                 ("MBA 在职课程学费（本学期）", "University of Manchester", "degree", 6000),
                 ("SaaStr Annual", "SaaStr", "conference", 1100),
                 ("CIPP/E 隐私认证", "IAPP", "certification", 650)]

    def training(self, e: dict, item: tuple | None = None, start: date | None = None):
        title, prov, kind, usd = item or rng.choice(self.TRAININGS)
        amt, cur, usd = self.money(e, usd)
        start = start or TODAY + timedelta(days=40)
        roles = ["manager"] + (["dept_head"] if usd > 1000 else [])
        checks = [{"level": "ok", "text": "本年 G&D 余额充足"}]
        payload = {"title": title, "provider": prov, "kind": kind, "cost": amt, "currency": cur,
                   "start_date": start.isoformat()}
        return payload, f"培训 · {title} {fmt_money(amt, cur)}", roles, usd, checks

    def hist_training(self, emps):
        for _ in range(20):
            e = rng.choice(emps)
            created = self.hist_created(30, 340)
            payload, title, roles, usd, checks = self.training(e, start=created.date() + timedelta(days=rng.randint(30, 60)))
            self.make_request("training", e, payload, title, roles, created, self.outcome(0.08, 0.06),
                              amount_usd=usd, checks=checks, comment="与当前岗位发展计划关联不强，建议换一门课程。")

    ROLES_OPEN = ["Senior Backend Engineer", "Staff Site Reliability Engineer", "Account Executive, EMEA",
                  "Product Designer", "Senior Data Analyst", "Support Engineer, APAC", "Security Engineer"]
    CAND_FIRST = ["Alex", "Jordan", "Sam", "Taylor", "Robin", "Morgan", "Jamie", "Casey", "Riley", "Avery", "Quinn",
                  "Dana", "Kai", "Noor"]
    CAND_LAST = ["Lindqvist", "Okoye", "Barros", "Hartmann", "Yamada", "Delgado", "Fischer", "Mensah", "Romero",
                 "Kaur", "Sato", "Novak"]

    def referral(self, e: dict) -> tuple[dict, str]:
        while True:
            name = f"{rng.choice(self.CAND_FIRST)} {rng.choice(self.CAND_LAST)}"
            email = name.lower().replace(" ", ".") + "@mail.example.org"
            if email not in self.ref_emails:
                self.ref_emails.add(email)
                break
        role = rng.choice(self.ROLES_OPEN)
        payload = {"candidate_name": name, "candidate_email": email, "role": role,
                   "relationship": rng.choice(["前同事", "大学同学", "社区认识", "前公司下属"]), "note": None,
                   "queue": "people_ops"}
        return payload, f"内推 · {name}（{role}）"

    def hist_referrals(self, emps):
        self.ref_emails: set[str] = set()
        for _ in range(12):
            e = rng.choice(emps)
            payload, title = self.referral(e)
            self.make_request("referral", e, payload, title, [], self.hist_created(20, 340), "resolved",
                              resolution=rng.choice(["候选人已进入面试流程。", "候选人已入职，内推奖金将随工资发放。",
                                                     "岗位已关闭，候选人信息保留在人才库。"]))

    PRF_CN = {"address": "住址", "legal_name": "法定姓名", "emergency_contact": "紧急联系人", "preferred_name": "常用名"}

    def profile(self, e: dict, field: str | None = None) -> tuple[dict, str]:
        field = field or rng.choice(list(self.PRF_CN))
        val = {"address": f"{rng.randint(1, 200)} {rng.choice(['Elm Street', 'Kingsway', 'Rue de la Paix', 'Hauptstraße'])}",
               "legal_name": e["name"].split()[0] + " " + rng.choice(self.CAND_LAST),
               "emergency_contact": f"{rng.choice(self.CAND_FIRST)} {e['name'].split()[-1]}（配偶） +1-555-01{rng.randint(10, 99)}",
               "preferred_name": rng.choice(["Max", "Lee", "Bea", "Jo"])}[field]
        return {"field": field, "new_value": val}, f"资料变更 · {self.PRF_CN[field]}"

    def hist_profile(self, emps):
        for _ in range(10):
            e = rng.choice(emps)
            payload, title = self.profile(e)
            self.make_request("profile_change", e, payload, title, ["people_ops"], self.hist_created(3, 340), "approved")

    def relocation(self, e: dict, eff: date) -> tuple[dict, str, list]:
        to = rng.choice([x for x in ENTITIES if x["country"] != e["country"]])
        city = {"Germany": "Berlin", "Netherlands": "Amsterdam", "United Kingdom": "London", "Spain": "Barcelona",
                "Canada": "Vancouver", "Ireland": "Dublin", "Australia": "Melbourne", "Japan": "Tokyo",
                "United States": "Seattle", "France": "Lyon", "Singapore": "Singapore", "Belgium": "Brussels",
                "New Zealand": "Auckland", "South Korea": "Seoul", "India": "Bengaluru", "Brazil": "São Paulo"
                }.get(to["country"], "Capital")
        payload = {"to_country": to["country"], "to_city": city, "effective_date": eff.isoformat(),
                   "reason": rng.choice(["配偶工作调动", "家庭原因", "靠近主要客户所在地区"]), "to_entity": to["entity"]}
        return payload, f"调动 · 迁往 {to['country']} / {city}", []

    def hist_relocation(self, emps):
        for oc in ("approved", "approved", "rejected", "cancelled"):
            e = rng.choice(emps)
            created = self.hist_created(60, 330)
            payload, title, checks = self.relocation(e, created.date() + timedelta(days=rng.randint(70, 120)))
            self.make_request("relocation", e, payload, title, ["manager", "people_ops", "dept_head"], created, oc,
                              checks=checks, comment="目标地区的薪资带宽调整尚未确认，暂缓。" if oc != "approved" else None)

    def offboarding(self, m: dict, rep: dict, last: date) -> tuple[dict, str]:
        payload = {"employee_id": rep["emp_id"], "employee_name": rep["name"], "last_day": last.isoformat(),
                   "reason": "voluntary", "notes": "已提交书面辞职；需安排知识交接"}
        return payload, f"离职 · {rep['name']}（最后工作日 {last.isoformat()}）"

    def hist_offboarding(self, emps):
        mgrs = [e for e in emps if e["direct_reports"]]
        for _ in range(2):
            m = rng.choice(mgrs)
            rep = self.by_id[rng.choice(m["direct_reports"])]
            created = self.hist_created(30, 300)
            payload, title = self.offboarding(m, rep, created.date() + timedelta(days=30))
            self.make_request("offboarding", m, payload, title, ["people_ops"], created, "cancelled", at_step=0,
                              comment="员工已撤回辞职。")

    def hist_expense_cancelled(self, emps):
        for _ in range(8):
            e = rng.choice(emps)
            created = self.hist_created(5, 300)
            cat = rng.choices(self.EXPENSE_CATS, self.expense_weights(e))[0]
            item = self.gen_expense_item(e, cat, created.date(), over=False)
            amt, cur, usd = self.money(e, item["usd"])
            c = {"category": cat, "amount": amt, "currency": cur, "expense_date": created.date().isoformat(),
                 "description": item["description"], **item["extra"]}
            checks, roles = self.expense_checks(e, cat, usd, c, False)
            self.make_request("expense", e, self.expense_payload(c), self.expense_title(c), roles, created,
                              "cancelled", amount_usd=usd, checks=checks, at_step=0, comment="金额填错，撤回重提。")

    # ================================================================ 在途（pending）
    def pending_expense(self, e: dict, cat: str, usd_target: float | None = None, over: bool = False, at_step: int = 0):
        created = self.pend_created()
        d = created.date() - timedelta(days=rng.randint(1, 10))
        item = self.gen_expense_item(e, cat, d, over=over)
        if usd_target:
            item["usd"] = usd_target
            # 保持“每晚 / 每天 / 每人”在限额内，与 over=False 一致
            per = {"lodging": ("nights", 285, "晚"), "travel_meals": ("days", 115, "天"),
                   "client_meals": ("attendees", 78, "人")}.get(cat)
            if per:
                k, cap, unit = per
                old = item["extra"][k]
                item["extra"][k] = math.ceil(usd_target / cap)
                item["description"] = item["description"].replace(f"{old} {unit}", f"{item['extra'][k]} {unit}") \
                    .replace(f"{old} 晚", f"{item['extra'][k]} 晚").replace(f"（{old} 人）", f"（{item['extra'][k]} 人）")
        amt, cur, usd = self.money(e, item["usd"])
        c = {"category": cat, "amount": amt, "currency": cur, "expense_date": d.isoformat(),
             "description": item["description"], **item["extra"]}
        checks, roles = self.expense_checks(e, cat, usd, c, item["over_limit"])
        return self.make_request("expense", e, self.expense_payload(c), self.expense_title(c), roles, created,
                                 "pending", amount_usd=usd, checks=checks, at_step=at_step)

    def pending_leave(self, e: dict, lt: str, lo: date, hi: date, length: int, at_step: int = 0):
        rg = self.free_range(e["emp_id"], lo, hi, length)
        assert rg, e["emp_id"]
        s, en = rg
        wd = workdays(s, en)
        roles = self.leave_roles(lt, wd)
        payload = {"leave_type": lt, "start": s.isoformat(), "end": en.isoformat(), "days": wd,
                   "note": {"parental": "预产期 1 月中旬", "vacation": "回国探亲"}.get(lt)}
        return self.make_request("leave", e, payload, self.leave_title(lt, s, en, wd), roles, self.pend_created(),
                                 "pending", at_step=at_step, checks=self.leave_checks(lt, wd))

    def pending_all(self) -> None:
        B = self.by_id
        grace, zara, diego, lucas = B["E0023"], B["E0005"], B["E0081"], B["E0077"]
        assert grace["username"] == "grace.patel" and zara["username"] == "zara.singh"
        assert diego["username"] == "diego.rossi" and diego["manager_id"] == lucas["emp_id"]

        # --- Grace（财务经理）的下属：经理这一步等她批（5 条）
        rep = [B[x] for x in grace["direct_reports"]]
        self.pending_expense(rep[0], "client_meals", over=True)                       # 超标 → manager + finance_ops
        self.pending_expense(rep[1], "lodging")
        self.pending_leave(rep[2], "vacation", date(2027, 1, 4), date(2027, 1, 22), 14)  # ≥10 工作日 warn
        p, t, roles, usd, checks = self.training(rep[3], self.TRAININGS[4], TODAY + timedelta(days=45))
        self.make_request("training", rep[3], p, t, roles, self.pend_created(), "pending", amount_usd=usd,
                          checks=checks, at_step=0)
        p, t, roles, usd, checks = self.travel(rep[4], TODAY + timedelta(days=30), intl=True, purpose="conference")
        self.make_request("travel", rep[4], p, t, roles, self.pend_created(), "pending", amount_usd=usd,
                          checks=checks, at_step=0)

        # --- finance_ops 队列：经理已批，等财务（6 条，申请人不在财务部）
        others = [e for e in self.emps if e["dept_id"] in ("dept_sales", "dept_marketing", "dept_engineering")
                  and e["manager_id"] and "finance_ops" not in e["roles"]]
        for cat, usd in (("lodging", 1180.0), ("client_meals", 640.0), ("travel_meals", 560.0)):
            self.pending_expense(rng.choice(others), cat, usd_target=usd, at_step=1)
        mgrs = [e for e in self.emps if "manager" in e["roles"] and e["dept_id"] in ("dept_engineering",
                                                                                      "dept_marketing", "dept_product")]
        for item in (self.PURCHASES[0], self.PURCHASES[1], self.PURCHASES[8]):
            m = rng.choice(mgrs)
            p, t, roles, usd, checks = self.purchase(m, item)
            self.make_request("purchase", m, p, t, roles, self.pend_created(), "pending", amount_usd=usd,
                              checks=checks, at_step=1)

        # --- Diego（IT）自己的申请：混合状态，含 1 条在途（等 Lucas）
        self.pending_expense(diego, "ground_transport")
        p, t, roles, checks, sysm = self.access(diego, "aws_prod", "read_only")
        r = self.make_request("access", diego, p, t, roles, self.hist_created(40, 60), "approved", checks=checks,
                              system=sysm)
        g = date.fromisoformat(r["updated_at"][:10])
        self.grants[(diego["emp_id"], "aws_prod", "read_only")] = {
            "emp_id": diego["emp_id"], "system_id": "aws_prod", "role": "read_only", "granted_at": g.isoformat(),
            "expires_at": (g + timedelta(days=p["duration_days"])).isoformat(), "granted_by": sysm["owner_emp_id"]}
        p, t, roles, checks = self.equipment(diego, "laptop_refresh", self.laptop_of[diego["emp_id"]])
        self.make_request("equipment", diego, p, t, roles, self.hist_created(20, 35), "rejected", checks=checks,
                          at_step=0, comment="笔记本发放不到 3 年，先走保修换电池。")
        p, t, roles, usd, checks = self.travel(diego, TODAY - timedelta(days=40), intl=True, purpose="team")
        self.make_request("travel", diego, p, t, roles, self.hist_created(60, 75), "cancelled",
                          amount_usd=usd, checks=checks, at_step=0, comment="团队活动改为线上。")
        self.make_request("it_ticket", diego, {"category": "network", "title": "家庭网络下 VPN 频繁断线",
                                               "description": "晚上 8 点后 VPN 每 10 分钟断开一次。",
                                               "urgency": "normal", "queue": "it"},
                          "IT 工单 · 家庭网络下 VPN 频繁断线", [], self.hist_created(10, 20), "resolved",
                          resolution="已推送新的 VPN 配置文件，问题解决。")
        p, t, roles, usd, checks = self.training(diego, self.TRAININGS[6], TODAY - timedelta(days=60))
        self.make_request("training", diego, p, t, roles, self.hist_created(100, 120), "approved", amount_usd=usd,
                          checks=checks)
        # Lucas 的其他下属也有在途
        for rid in ("E0083", "E0088"):
            e = B[rid]
            if rid == "E0083":
                self.pending_leave(e, "vacation", date(2026, 12, 21), date(2027, 1, 8), 3)
            else:
                p, t, roles, checks = self.equipment(e, "monitor")
                self.make_request("equipment", e, p, t, roles, self.pend_created(), "pending", checks=checks)

        # --- people_ops 队列（Zara 能看到；申请人都不在 people_ops）
        non_po = [e for e in self.emps if "people_ops" not in e["roles"] and e["level"] != "CEO"]
        for lt in ("employment_verification", "visa_support", "income"):
            e = rng.choice(non_po)
            p, t, checks = self.letter(e, lt)
            self.make_request("letter", e, p, t, ["people_ops"], self.pend_created(), "pending", checks=checks)
        eng = [e for e in non_po if e["dept_id"] == "dept_engineering"]
        self.pending_leave(rng.choice(eng), "parental", date(2027, 1, 11), date(2027, 1, 22), 112, at_step=1)
        self.pending_leave(rng.choice(non_po), "unpaid", date(2027, 2, 1), date(2027, 2, 26), 10, at_step=1)
        for field in ("address", "emergency_contact"):
            e = rng.choice(non_po)
            p, t = self.profile(e, field)
            self.make_request("profile_change", e, p, t, ["people_ops"], self.pend_created(), "pending")
        m = rng.choice([e for e in non_po if e["direct_reports"] and e["dept_id"] == "dept_sales"])
        rep_ = B[m["direct_reports"][0]]
        p, t = self.offboarding(m, rep_, date(2027, 1, 15))
        self.make_request("offboarding", m, p, t, ["people_ops"], self.pend_created(), "pending")
        e = rng.choice([x for x in non_po if x["manager_id"]])
        p, t, checks = self.relocation(e, TODAY + timedelta(days=95))
        self.make_request("relocation", e, p, t, ["manager", "people_ops", "dept_head"], self.pend_created(),
                          "pending", checks=checks, at_step=1)
        for _ in range(2):
            e = rng.choice(non_po)
            p, t = self.referral(e)
            self.make_request("referral", e, p, t, [], self.pend_created(), "submitted")

        # --- legal 队列
        biz = [e for e in self.emps if e["dept_id"] in ("dept_sales", "dept_finance") and "legal" not in e["roles"]]
        for ct in ("nda", "customer_contract_review"):
            e = rng.choice(biz)
            p, t, roles, val = self.contract(e, ct)
            self.make_request("contract", e, p, t, roles, self.pend_created(), "pending", amount_usd=val)
        e = rng.choice([x for x in self.emps if x["dept_id"] == "dept_sales" and x["manager_id"]])
        p, t, roles, val, checks = self.disclosure(e, "conflict_of_interest")
        self.make_request("disclosure", e, p, t, roles, self.pend_created(), "pending", checks=checks, at_step=1)

        # --- 系统负责人 / 安全：权限申请
        for rid_dept, sid, role, step in (("dept_engineering", "aws_prod", "read_only", 2),
                                          ("dept_product", "snowflake", "analyst", 1),
                                          ("dept_sales", "tableau", "explorer", 1),
                                          ("dept_support", "aws_prod", "read_only", 0)):
            cands = [e for e in self.emps if e["dept_id"] == rid_dept and e["manager_id"]
                     and (e["emp_id"], sid, role) not in self.grants]
            e = rng.choice(cands)
            p, t, roles, checks, sysm = self.access(e, sid, role)
            self.make_request("access", e, p, t, roles, self.pend_created(), "pending", checks=checks, system=sysm,
                              at_step=step)

        # --- 部门负责人：国际出差
        for d in ("dept_sales", "dept_marketing"):
            e = rng.choice([x for x in self.emps if x["dept_id"] == d and x["track"] == "ic"])
            p, t, roles, usd, checks = self.travel(e, TODAY + timedelta(days=35), intl=True, purpose="customer")
            self.make_request("travel", e, p, t, roles, self.pend_created(), "pending", amount_usd=usd, checks=checks,
                              at_step=1)

        # --- IT 运维例外：未满 3 年的笔记本换新（经理已批）
        young = [e for e in self.emps if e["dept_id"] == "dept_engineering" and e["manager_id"]
                 and (TODAY - date.fromisoformat(self.laptop_of[e["emp_id"]]["issued"])).days < 2 * 365]
        e = rng.choice(young)
        p, t, roles, checks = self.equipment(e, "laptop_refresh", self.laptop_of[e["emp_id"]])
        self.make_request("equipment", e, p, t, roles, self.pend_created(), "pending", checks=checks, at_step=1)

        # --- 未结的 IT 工单 / 安全事件
        for st in ("open", "in_progress", "open"):
            e = rng.choice(non_po)
            cat, tt, urg = self.ticket()
            self.make_request("it_ticket", e, {"category": cat, "title": tt, "description": f"{tt}，影响日常工作。",
                                               "urgency": urg, "queue": "it"},
                              f"IT 工单 · {tt}", [], self.pend_created(0, 4), st)
        for kind in ("phishing", "lost_device"):
            e = rng.choice(non_po)
            p, t = self.security(e, kind)
            created = self.pend_created(0, 3)
            p["occurred_at"] = ts(created - timedelta(hours=3))
            self.make_request("security_report", e, p, t, [], created, "open")

        # --- 其他经理的零散待审批
        for _ in range(4):
            e = rng.choice([x for x in self.emps if x["manager_id"] and x["dept_id"] not in ("dept_finance", "dept_it")])
            self.pending_expense(e, rng.choice(["home_internet", "ground_transport", "books", "office_supplies"]))

    # ================================================================ 编号
    def assign_ids(self) -> None:
        self.requests.sort(key=lambda r: (r["created_at"], r["requester"], r["title"]))
        seq: Counter = Counter()
        for r in self.requests:
            year = r["created_at"][:4]
            p = PREFIX[r["type"]]
            seq[(p, year)] += 1
            r["_id"] = f"{p}-{year}-{seq[(p, year)]:04d}"

    # ================================================================ IT 工单表
    def build_tickets(self) -> list[dict]:
        rows = []
        n = 0
        for e in self.emps:
            k = rng.choices([0, 1, 2, 3], [30, 35, 22, 13])[0]
            hire = date.fromisoformat(e["hire_date"])
            for _ in range(k):
                cat, title, urg = self.ticket()
                c = at_work_hour(rand_date(max(WINDOW_START, hire), TODAY - timedelta(days=1)))
                age = (NOW - c).days
                if age <= 3 and rng.random() < 0.6:
                    status = rng.choice(["open", "in_progress"])
                elif age <= 14 and rng.random() < 0.12:
                    status = "in_progress"
                else:
                    status = "resolved"
                n += 1
                rows.append({"id": f"HD-{20000 + n}", "emp_id": e["emp_id"], "category": cat, "title": title,
                             "status": status, "urgency": urg, "created_at": ts(c),
                             "resolved_at": ts(min(c + timedelta(hours=rng.uniform(1, 96)), NOW))
                             if status == "resolved" else None, "request_id": None})
        # 申请单里的 IT 工单同步一份
        for r in self.requests:
            if r["type"] == "it_ticket":
                res = r["updated_at"] if r["status"] == "resolved" else None
                rows.append({"id": r["_id"], "emp_id": r["requester"], "category": r["payload"]["category"],
                             "title": r["payload"]["title"], "status": r["status"], "urgency": r["payload"]["urgency"],
                             "created_at": r["created_at"], "resolved_at": res, "request_id": r["_id"]})
        rows.sort(key=lambda x: x["created_at"])
        return rows

    # ================================================================ 预算
    def build_budgets(self) -> list[dict]:
        cur_q = fiscal_quarter(TODAY, self.cal)
        ends = [date.fromisoformat(x) for x in self.cal["fiscal_quarter_ends"]]
        qi = int(cur_q[-1]) - 1
        q_start = (ends[qi - 1] + timedelta(days=1)) if qi > 0 else date.fromisoformat(self.cal["fiscal_year_start"])
        prev_q = fiscal_quarter(q_start - timedelta(days=1), self.cal)
        elapsed = (TODAY - q_start).days / (ends[qi] - q_start).days
        per_head = {"travel": 900, "training": 600, "events": 250, "software": 450}
        boost = {"dept_sales": {"travel": 2.4, "events": 2.0}, "dept_marketing": {"travel": 1.7, "events": 6.0},
                 "dept_engineering": {"software": 1.6}, "dept_data": {"software": 2.2},
                 "dept_support": {"travel": 0.8}, "dept_company": {"travel": 3.0, "events": 4.0},
                 "dept_it": {"software": 3.0}, "dept_security": {"software": 2.0}}
        tight = {("dept_sales", "travel"), ("dept_finance", "travel"), ("dept_marketing", "events")}
        rows = []
        for d in self.depts:
            hc = d["headcount"]
            for q in (prev_q, cur_q):
                for cat, base in per_head.items():
                    alloc = max(2000, round(hc * base * boost.get(d["_id"], {}).get(cat, 1.0) * rng.uniform(0.9, 1.15), -3))
                    if q == prev_q:
                        spent = round(alloc * rng.uniform(0.78, 1.03), 2)
                        committed = 0.0
                    elif (d["_id"], cat) in tight:
                        spent = round(alloc * rng.uniform(0.66, 0.74), 2)
                        committed = round(alloc * rng.uniform(0.18, 0.24), 2)
                    else:
                        spent = round(alloc * elapsed * rng.uniform(0.6, 1.25), 2)
                        committed = round(alloc * rng.uniform(0.05, 0.2), 2)
                    rows.append({"dept_id": d["_id"], "fiscal_quarter": q, "category": cat, "allocated_usd": float(alloc),
                                 "spent_usd": spent, "committed_usd": committed})
        self.quarters = (prev_q, cur_q)
        return rows

    # ================================================================ 股权
    def build_equity(self) -> list[dict]:
        base = {"Associate": 800, "Intermediate": 1200, "Senior": 2000, "Staff": 3200, "Principal": 4500,
                "Manager": 2500, "Senior Manager": 3200, "Director": 5000, "Senior Director": 7000, "VP": 15000,
                "CEO": 120000}
        strike = {2016: 1.20, 2017: 2.50, 2018: 4.50, 2019: 8.00, 2020: 12.00, 2021: 16.00}
        ipo = date(2021, 10, 14)
        sched = {"total_years": 4, "cliff_months": 12, "frequency": "monthly",
                 "description": "4 年归属，1 年 cliff（满 12 个月归属 25%），之后按月等额归属"}
        rows = []

        def vested(shares: int, gd: date) -> int:
            m = months_between(gd, TODAY)
            return 0 if m < 12 else math.floor(shares * min(m, 48) / 48)

        for e in self.emps:
            if rng.random() < 0.06 and e["level"] != "CEO":
                continue
            hire = date.fromisoformat(e["hire_date"])
            shares = int(round(base[e["level"]] * rng.uniform(0.8, 1.2), -1))
            if hire < ipo:
                typ = "ISO" if e["country"] == "United States" else "NSO"
                stk = strike[hire.year]
            else:
                typ, stk = "RSU", 0.0
            gd = hire + timedelta(days=rng.randint(10, 40))
            grants = [(typ, gd, shares, stk)]
            if hire < date(2024, 6, 1) and rng.random() < 0.55:
                rd = date(rng.randint(max(2022, hire.year + 1), 2026), 3, 15)
                if rd > hire + timedelta(days=365) and rd < TODAY:
                    grants.append(("RSU", rd, int(round(shares * rng.uniform(0.3, 0.5), -1)), 0.0))
            for i, (t, d, s, k) in enumerate(grants):
                rows.append({"grant_id": f"EQ-{e['emp_id']}-{i + 1}", "emp_id": e["emp_id"], "type": t,
                             "grant_date": d.isoformat(), "shares": s, "strike_usd": k, "vesting_schedule": sched,
                             "vesting_start": d.isoformat(), "vested_shares": vested(s, d),
                             "vested_as_of": TODAY.isoformat()})
        return rows

    # ================================================================ 供应商
    def build_vendors(self) -> list[dict]:
        out = [{"vendor_id": f"V-{i + 1:03d}", "name": n, "category": c, "status": s, "contract_on_file": k,
                "data_access": a} for i, (n, c, s, k, a) in enumerate(VENDORS)]
        self.vendor_by_name = {v["name"]: v for v in out}
        return out

    # ================================================================ 入职任务
    ONBOARD = [("签署劳动合同与保密协议", "employee", 0), ("完成 Workday 个人资料", "employee", 2),
               ("领取笔记本并完成 Okta / MFA 设置", "it", 1), ("开通 Slack / Google Workspace / GitLab.com", "it", 1),
               ("安排入职伙伴（onboarding buddy）", "manager", 2), ("完成安全意识培训", "employee", 7),
               ("与经理确定 30/60/90 天目标", "manager", 14), ("福利登记与工资账户确认", "people_ops", 10),
               ("完成 Code of Business Conduct 确认", "employee", 14), ("首月 1:1 回顾", "manager", 30)]

    def build_onboarding(self) -> list[dict]:
        rows = []
        cutoff = TODAY - timedelta(days=60)
        for e in self.emps:
            hire = date.fromisoformat(e["hire_date"])
            if not (cutoff <= hire <= TODAY):
                continue
            tasks = self.ONBOARD[:8] if rng.random() < 0.5 else self.ONBOARD[:6] + self.ONBOARD[8:]
            for i, (task, owner, off) in enumerate(tasks):
                due = hire + timedelta(days=off)
                done = due < TODAY - timedelta(days=2) and rng.random() < 0.85
                rows.append({"id": f"ONB-{e['emp_id']}-{i + 1:02d}", "emp_id": e["emp_id"], "task": task,
                             "owner": owner, "due": due.isoformat(), "status": "done" if done else "open"})
        return rows

    # ================================================================ 汇总
    def run(self) -> None:
        vendors = self.build_vendors()
        systems = self.build_systems()
        self.build_grants()
        assets = self.build_assets()
        claims = self.build_expenses()
        self.build_requests(claims, assets)
        self.assign_ids()
        for c in claims:
            req = c.pop("_req", None)
            if req:
                c["request_id"] = req["_id"]
        tickets = self.build_tickets()
        budgets = self.build_budgets()
        equity = self.build_equity()
        onboarding = self.build_onboarding()
        grants = sorted(self.grants.values(), key=lambda g: (g["emp_id"], g["system_id"], g["role"]))

        dump("policy_limits.json", self.limits)
        dump_lines("expense_claims.jsonl", claims)
        dump_lines("requests.jsonl", self.requests)
        dump_lines("assets.jsonl", assets)
        dump("systems.json", systems)
        dump_lines("access_grants.jsonl", grants)
        dump_lines("it_tickets.jsonl", tickets)
        dump("budgets.json", budgets)
        dump_lines("equity_grants.jsonl", equity)
        dump("vendors.json", vendors)
        dump_lines("onboarding_tasks.jsonl", onboarding)
        self.report(claims, assets, systems, grants, tickets, budgets, equity, vendors, onboarding)

    def report(self, claims, assets, systems, grants, tickets, budgets, equity, vendors, onboarding) -> None:
        print(f"expense_claims {len(claims)}  requests {len(self.requests)}  assets {len(assets)}  "
              f"systems {len(systems)}  access_grants {len(grants)}  it_tickets {len(tickets)}  budgets {len(budgets)}  "
              f"equity_grants {len(equity)}  vendors {len(vendors)}  onboarding_tasks {len(onboarding)}")
        print("budget quarters:", self.quarters)
        st = Counter(r["status"] for r in self.requests)
        print("request status:", dict(st))
        print("request types:", dict(Counter(r["type"] for r in self.requests)))
        refresh = sum(1 for a in assets if a["type"] == "laptop" and a["status"] == "in_use"
                      and (TODAY - date.fromisoformat(a["issued"])).days >= 3 * 365)
        print(f"laptops refresh-eligible: {refresh}/{len(self.emps)}")
        cutoff = TODAY - timedelta(days=60)
        print("hired in last 60 days:", sum(1 for e in self.emps if date.fromisoformat(e["hire_date"]) >= cutoff))
        for uid in ("E0023", "E0005", "E0077", "E0081"):
            print(f"  {uid} {self.by_id[uid]['name']}: {self.inbox_summary(uid)}")

    def inbox_summary(self, emp_id: str) -> str:
        e = self.by_id[emp_id]
        direct = queue = 0
        for r in self.requests:
            if r["status"] != "pending":
                continue
            s = r["steps"][r["current_step"]]
            if s["approver_id"] == emp_id:
                direct += 1
            elif s["queue"] and s["queue"] in e["roles"] and r["requester"] != emp_id:
                queue += 1
        mine = Counter(r["status"] for r in self.requests if r["requester"] == emp_id)
        return f"pending as approver={direct}, queue items={queue}, own requests={dict(mine)}"


def dump(name: str, obj) -> None:
    (ORG_DIR / name).write_text(json.dumps(obj, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def dump_lines(name: str, rows: list[dict]) -> None:
    with (ORG_DIR / name).open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", type=int, default=2027)
    args = parser.parse_args()
    Builder(args.seed).run()


if __name__ == "__main__":
    main()
