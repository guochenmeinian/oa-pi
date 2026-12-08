"""Tool Agent：处理"查个人/组织数据"类问题（工资条、休假、下属、同事信息）。

流程：plan（选工具 + 抽参数）→ 白名单校验（按用户能力）→ 调用 HRService（权限二次校验）→ 模板化回答。
规划用确定性规则：数字类回答必须与数据源逐字一致，规则可解释、可测试；无法识别时返回 None，交给 RAG。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Awaitable, Callable, Optional

from app.harness.base import Answer
from app.oa.context import UserContext
from app.oa.hr_service import HRService, NotFound, PermissionDenied
from app.storage.store import DataStore


@dataclass
class Tool:
    name: str
    description: str
    capability: str  # 用户须具备的能力才会出现在白名单里
    params: dict[str, str]
    handler: Callable[..., Awaitable[Any]]


@dataclass
class ToolPlan:
    tool: str
    args: dict[str, Any] = field(default_factory=dict)
    target_name: str = ""


PAY_RE = re.compile(r"payslip|pay slip|pay stub|paycheck|net pay|gross pay|salary|earn|take[- ]home|工资|薪资|薪水|到手", re.I)
TIMEOFF_RE = re.compile(r"vacation|time off|\bpto\b|leave|days off|sick|休假|年假|病假|请假", re.I)
USED_RE = re.compile(r"taken|used|took|booked|have i|has .* taken|records?|history|休了|请了|用了|记录", re.I)
REPORTS_RE = re.compile(r"my (?:team|direct reports|reports)|who reports to me|我的下属|我的团队|团队成员", re.I)
LOOKUP_RE = re.compile(r"who is|which (?:team|department)|manager of|where does .* work|是谁|哪个部门|的经理", re.I)
SELF_RE = re.compile(r"\b(?:my|me|i)\b|我", re.I)
MONTHS = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july",
                                      "august", "september", "october", "november", "december"], 1)}


class ToolAgent:
    def __init__(self, store: DataStore, hr: HRService, today: Optional[date] = None) -> None:
        self.store = store
        self.hr = hr
        self.today = today or date.today()
        self.tools: dict[str, Tool] = {t.name: t for t in [
            Tool("get_payslip", "查询工资条（默认本人、最近一期）", "payslip:self",
                 {"emp_id": "员工 id，缺省为本人", "period": "YYYY-MM"}, self._get_payslip),
            Tool("list_time_off", "查询休假记录与天数", "time_off:self",
                 {"emp_id": "员工 id，缺省为本人", "year": "年份", "type": "vacation|sick|family"}, self._list_time_off),
            Tool("list_direct_reports", "列出直属下属", "org:reports", {}, self._list_reports),
            Tool("find_employee", "查询同事的公开信息（部门、职位、经理、所在国家）", "docs:public",
                 {"emp_id": "员工 id"}, self._get_employee),
        ]}

    def allowed_tools(self, ctx: UserContext) -> list[str]:
        """工具白名单：只暴露用户能力范围内的工具；数据级权限由 HRService 再校验一次。"""
        return [t.name for t in self.tools.values() if ctx.can(t.capability)]

    # ---------- 规划 ----------
    async def plan(self, query: str, ctx: UserContext) -> Optional[ToolPlan]:
        target = await self._find_employee_in(query, ctx)
        named_self = target is not None and target["emp_id"] == ctx.emp_id
        if named_self:  # 用自己的名字提问，等同于问"我的"
            target = None
        is_self = (bool(SELF_RE.search(query)) or named_self) and target is None
        if REPORTS_RE.search(query):
            return ToolPlan("list_direct_reports")
        if PAY_RE.search(query) and (is_self or target is not None or "payslip" in query.lower()):
            args = {"emp_id": target["emp_id"] if target else ctx.emp_id}
            period = self._period(query)
            if period:
                args["period"] = period
            return ToolPlan("get_payslip", args, target["name"] if target else "")
        if TIMEOFF_RE.search(query) and USED_RE.search(query) and (is_self or target is not None):
            args: dict[str, Any] = {"emp_id": target["emp_id"] if target else ctx.emp_id}
            year = re.search(r"\b(20\d{2})\b", query)
            if year:
                args["year"] = int(year.group(1))
            for t in ("vacation", "sick", "family"):
                if t in query.lower():
                    args["type"] = t
            return ToolPlan("list_time_off", args, target["name"] if target else "")
        if target is not None and LOOKUP_RE.search(query):
            return ToolPlan("find_employee", {"emp_id": target["emp_id"]}, target["name"])
        return None

    async def _find_employee_in(self, query: str, ctx: UserContext) -> Optional[dict[str, Any]]:
        text = query.lower()
        best = None
        for emp in await self.store.find("employees"):
            name = emp.get("name", "")
            if name and name.lower() in text:
                if best is None or len(name) > len(best["name"]):
                    best = emp
        return best

    def _period(self, query: str) -> Optional[str]:
        q = query.lower()
        m = re.search(r"(20\d{2})-(\d{2})", q)
        if m:
            return f"{m.group(1)}-{m.group(2)}"
        for name, num in MONTHS.items():
            if name in q:
                year = re.search(r"\b(20\d{2})\b", q)
                y = int(year.group(1)) if year else (self.today.year if num < self.today.month else self.today.year - 1)
                return f"{y}-{num:02d}"
        if "last month" in q or "上个月" in q:
            y, mth = (self.today.year, self.today.month - 1) if self.today.month > 1 else (self.today.year - 1, 12)
            return f"{y}-{mth:02d}"
        m = re.search(r"(\d{1,2})\s*月", q)
        if m:
            num = int(m.group(1))
            y = self.today.year if num < self.today.month else self.today.year - 1
            return f"{y}-{num:02d}"
        return None

    # ---------- 执行 ----------
    async def run(self, plan: ToolPlan, ctx: UserContext) -> Answer:
        tool = self.tools[plan.tool]
        meta = {"route": "tool", "tool": plan.tool, "args": plan.args}
        if tool.name not in self.allowed_tools(ctx):
            return self._refuse(f"当前账号没有使用 {tool.name} 的权限。", meta, "not_in_whitelist")
        try:
            content = await tool.handler(ctx, **plan.args)
        except PermissionDenied as exc:
            who = plan.target_name or "该员工"
            return self._refuse(f"无权查看 {who} 的这项信息：{exc}。", meta, "permission_denied")
        except NotFound as exc:
            return Answer(content=f"未找到相关记录：{exc}。", verification={"passed": True, **meta, "result": "not_found"})
        return Answer(content=content, confidence=1.0, verification={"passed": True, **meta, "result": "ok"})

    @staticmethod
    def _refuse(content: str, meta: dict[str, Any], reason: str) -> Answer:
        return Answer(content=content, confidence=1.0,
                      verification={"passed": True, "refused": True, "reason": reason, **meta})

    async def _get_payslip(self, ctx: UserContext, emp_id: Optional[str] = None, period: Optional[str] = None) -> str:
        slip = await self.hr.get_payslip(ctx, emp_id, period)
        emp = await self.store.get("employees", slip["emp_id"]) or {}
        cur = slip["currency"]
        deductions = ", ".join(f"{k.replace('_', ' ')} {cur} {v:,.2f}" for k, v in slip["deductions"].items())
        unpaid = f" Includes {slip['unpaid_leave_days']} day(s) of unpaid leave." if slip["unpaid_leave_days"] else ""
        extra = {k: v for k, v in (slip.get("earnings") or {}).items() if k != "base"}
        earned = (" (" + ", ".join(f"{k.replace('_', ' ')} {cur} {v:,.2f}" for k, v in extra.items()) + ")") if extra else ""
        return (f"{emp.get('name', slip['emp_id'])} — payslip {slip['period']}: gross {cur} {slip['gross']:,.2f}{earned}; "
                f"deductions: {deductions}; net pay {cur} {slip['net']:,.2f}.{unpaid}")

    async def _list_time_off(self, ctx: UserContext, emp_id: Optional[str] = None, year: Optional[int] = None,
                             type: Optional[str] = None) -> str:  # noqa: A002
        data = await self.hr.list_time_off(ctx, emp_id, year, type)
        kind = f"{type} " if type else ""
        span = f" in {year}" if year else ""
        lines = [f"{data['name']} has taken {data['total_days']} {kind}day(s) of time off{span}."]
        lines += [f"- {r['start']} to {r['end']}: {r['type']}, {r['days']} day(s), {r['status']}" for r in data["records"]]
        return "\n".join(lines)

    async def _list_reports(self, ctx: UserContext) -> str:
        reports = await self.hr.list_reports(ctx)
        if not reports:
            return "You have no direct reports."
        return f"You have {len(reports)} direct report(s):\n" + "\n".join(
            f"- {r['name']} ({r['emp_id']}), {r['title']}, {r['country']}" for r in reports)

    async def _get_employee(self, ctx: UserContext, emp_id: str) -> str:
        e = await self.hr.get_employee(ctx, emp_id)
        manager = await self.store.get("employees", e["manager_id"]) if e.get("manager_id") else None
        mgr = f", reports to {manager['name']}" if manager else ""
        return f"{e['name']} is {e['title']} in {e['dept_id']}, based in {e['country']}{mgr}."
