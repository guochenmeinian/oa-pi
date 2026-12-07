"""业务数据只读服务：假期汇总、团队概况、报销记录、预算、供应商、设备、系统权限、工单、股权、入职任务、额度表。

所有权限在这里检查（工具层只负责参数和日志）：
- 本人数据：只看自己的；
- 团队数据：直属经理看直属下属（org:reports）；People Ops（payslip:any）可代查；
- 预算：budget:read，经理只看本部门，财务看全部。
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Callable, Optional

from app.oa.context import UserContext
from app.oa.hr_service import NotFound, PermissionDenied
from app.storage.store import DataStore


def _strip(row: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in row.items() if k != "_id"}


class BusinessService:
    def __init__(self, store: DataStore, today: Optional[Callable[[], date]] = None) -> None:
        self.store = store
        self.today = today or date.today

    # ------------------------------------------------------------------ helpers
    async def _employee(self, emp_id: str) -> dict[str, Any]:
        emp = await self.store.get("employees", emp_id) if emp_id else None
        if emp is None:
            raise NotFound(f"员工不存在: {emp_id}")
        return emp

    def _require_self(self, ctx: UserContext) -> str:
        if not ctx.emp_id:
            raise PermissionDenied("当前账号没有员工记录")
        return ctx.emp_id

    async def _target(self, ctx: UserContext, emp_id: Optional[str]) -> dict[str, Any]:
        """本人、直属经理或 People Ops 可以看某人的数据。"""
        target = emp_id or self._require_self(ctx)
        emp = await self._employee(target)
        if target == ctx.emp_id or ctx.can("payslip:any"):
            return emp
        if emp.get("manager_id") == ctx.emp_id and ctx.can("org:reports"):
            return emp
        raise PermissionDenied("只能查看自己或直属下属的数据")

    async def fiscal_quarter(self, on: Optional[date] = None) -> str:
        on = on or self.today()
        cal = (await self.store.get("global_memory", "global") or {}).get("calendar") or {}
        start = cal.get("fiscal_year_start") or cal.get("start")
        fy = cal.get("fiscal_year") or ""
        try:
            fy_start = date.fromisoformat(str(start)[:10])
        except (TypeError, ValueError):
            fy_start = date(on.year if on.month >= 2 else on.year - 1, 2, 1)
            fy = f"FY{fy_start.year + 1}"
        months = (on.year - fy_start.year) * 12 + on.month - fy_start.month
        if not fy:
            fy = f"FY{fy_start.year + 1}"
        return f"{fy}-Q{min(max(months // 3 + 1, 1), 4)}"

    # ------------------------------------------------------------------ 额度
    async def get_policy_limits(self, category: Optional[str] = None) -> dict[str, Any]:
        limits = await self.store.get("policy_limits", "default") or {}
        cats = limits.get("categories") or {}
        if category:
            if category not in cats:
                raise NotFound(f"没有这个额度类目: {category}，可选 {', '.join(cats)}")
            return {"category": category, **cats[category]}
        return {"categories": {k: {"limit_usd": v.get("limit_usd"), "unit": v.get("unit"), "text": v.get("text")}
                               for k, v in cats.items()},
                "currencies": sorted((limits.get("fx_per_usd") or {}).keys())}

    # ------------------------------------------------------------------ 假期
    async def get_leave_summary(self, ctx: UserContext, emp_id: Optional[str] = None,
                                year: Optional[int] = None) -> dict[str, Any]:
        emp = await self._target(ctx, emp_id)
        year = year or self.today().year
        rows = [r for r in await self.store.find("time_off", {"emp_id": emp["emp_id"]})
                if str(r.get("start", ""))[:4] == str(year) and r.get("status") != "cancelled"]
        by_type: dict[str, float] = {}
        for r in rows:
            by_type[r.get("type", "other")] = by_type.get(r.get("type", "other"), 0) + float(r.get("days") or 0)
        today = self.today().isoformat()
        upcoming = sorted((_strip(r) for r in rows if r.get("start", "") > today), key=lambda r: r["start"])
        cutoff = (self.today() - timedelta(days=365)).isoformat()
        sick_12m = sum(float(r.get("days") or 0) for r in await self.store.find("time_off", {"emp_id": emp["emp_id"]})
                       if r.get("type") == "sick" and r.get("start", "") >= cutoff and r.get("status") != "cancelled")
        pending = [{"id": r["_id"], "title": r.get("title"), "days": (r.get("payload") or {}).get("days")}
                   for r in await self.store.find("requests", {"requester": emp["emp_id"], "type": "leave",
                                                               "status": "pending"})]
        limits = await self.store.get("policy_limits", "default") or {}
        statutory = (limits.get("statutory_min_leave_days") or {}).get(emp.get("country"))
        return {"emp_id": emp["emp_id"], "name": emp.get("name"), "country": emp.get("country"), "year": year,
                "days_taken_by_type": by_type, "total_days": sum(by_type.values()),
                "vacation_days": by_type.get("vacation", 0), "sick_days_rolling_12m": sick_12m,
                "statutory_min_leave_days": statutory, "upcoming": upcoming[:10], "pending_requests": pending,
                "note": "公司实行 Flexible PTO，没有固定余额；法定最低年假按所在国家折算为工作日（合成数据）。"}

    # ------------------------------------------------------------------ 团队
    async def _reports(self, ctx: UserContext) -> list[dict[str, Any]]:
        if not ctx.can("org:reports"):
            raise PermissionDenied("只有经理能查看团队数据")
        return [e for e in await self.store.find("employees", {"manager_id": ctx.emp_id})]

    async def get_team_overview(self, ctx: UserContext, days_ahead: int = 14) -> dict[str, Any]:
        reports = await self._reports(ctx)
        today = self.today()
        until = (today + timedelta(days=max(1, min(days_ahead, 90)))).isoformat()
        members = []
        away = []
        for e in reports:
            offs = [r for r in await self.store.find("time_off", {"emp_id": e["emp_id"]})
                    if r.get("status") != "cancelled" and r.get("start", "") <= until
                    and (r.get("end") or r.get("start", "")) >= today.isoformat()]
            for r in offs:
                away.append({"emp_id": e["emp_id"], "name": e.get("name"), "type": r.get("type"),
                             "start": r.get("start"), "end": r.get("end"), "days": r.get("days")})
            pending = await self.store.find("requests", {"requester": e["emp_id"], "status": "pending"})
            members.append({"emp_id": e["emp_id"], "name": e.get("name"), "title": e.get("title"),
                            "level": e.get("level"), "country": e.get("country"), "hire_date": e.get("hire_date"),
                            "pending_requests": len(pending)})
        inbox = [r for r in await self.store.find("requests", {"status": "pending"})
                 if (r.get("steps") or []) and isinstance(r.get("current_step"), int)
                 and r["steps"][r["current_step"]].get("approver_id") == ctx.emp_id]
        return {"manager": ctx.name, "headcount": len(members), "members": members,
                "away_next_days": sorted(away, key=lambda x: x["start"]), "window_days": days_ahead,
                "pending_my_approval": len(inbox)}

    async def list_onboarding_tasks(self, ctx: UserContext, emp_id: Optional[str] = None,
                                    status: Optional[str] = None) -> list[dict[str, Any]]:
        if emp_id:
            await self._target(ctx, emp_id)
            ids = {emp_id}
        else:
            ids = {e["emp_id"] for e in await self._reports(ctx)} | {ctx.emp_id}
        rows = [r for r in await self.store.find("onboarding_tasks") if r.get("emp_id") in ids
                and (not status or r.get("status") == status)]
        today = self.today().isoformat()
        out = []
        names: dict[str, str] = {}
        for r in sorted(rows, key=lambda r: (r.get("emp_id", ""), r.get("due", ""))):
            row = _strip(r)
            if row["emp_id"] not in names:
                names[row["emp_id"]] = (await self.store.get("employees", row["emp_id"]) or {}).get("name", "")
            row["employee_name"] = names[row["emp_id"]]
            row["overdue"] = row.get("status") != "done" and row.get("due", "") < today
            out.append(row)
        return out

    # ------------------------------------------------------------------ 薪酬福利
    async def get_equity_grant(self, ctx: UserContext, emp_id: Optional[str] = None) -> dict[str, Any]:
        emp = await self._target(ctx, emp_id)
        if emp["emp_id"] != ctx.emp_id and not ctx.can("payslip:any"):
            raise PermissionDenied("股权数据只有本人和 People Ops 能查看")
        grants = [_strip(g) for g in await self.store.find("equity_grants", {"emp_id": emp["emp_id"]})]
        grants.sort(key=lambda g: g.get("grant_date", ""))
        return {"emp_id": emp["emp_id"], "name": emp.get("name"), "grants": grants,
                "total_shares": sum(int(g.get("shares") or 0) for g in grants),
                "total_vested": sum(int(g.get("vested_shares") or 0) for g in grants)}

    # ------------------------------------------------------------------ 财务
    async def list_my_expenses(self, ctx: UserContext, status: Optional[str] = None,
                               category: Optional[str] = None, since: Optional[str] = None,
                               limit: int = 30) -> dict[str, Any]:
        me = self._require_self(ctx)
        rows = [r for r in await self.store.find("expense_claims", {"emp_id": me})
                if (not status or r.get("status") == status) and (not category or r.get("category") == category)
                and (not since or r.get("expense_date", "") >= since)]
        rows.sort(key=lambda r: r.get("expense_date", ""), reverse=True)
        year = str(self.today().year)
        month = self.today().strftime("%Y-%m")
        ok = [r for r in await self.store.find("expense_claims", {"emp_id": me}) if r.get("status") != "rejected"]
        by_cat: dict[str, float] = {}
        for r in ok:
            if r.get("expense_date", "").startswith(year):
                by_cat[r.get("category", "other")] = round(by_cat.get(r.get("category", "other"), 0)
                                                           + float(r.get("amount_usd") or 0), 2)
        return {"claims": [_strip(r) for r in rows[:limit]], "total": len(rows),
                "this_month_usd": round(sum(float(r.get("amount_usd") or 0) for r in ok
                                            if r.get("expense_date", "").startswith(month)), 2),
                "this_year_by_category_usd": by_cat}

    async def get_budget(self, ctx: UserContext, dept_id: Optional[str] = None,
                         quarter: Optional[str] = None) -> dict[str, Any]:
        if not ctx.can("budget:read"):
            raise PermissionDenied("只有经理、部门负责人和财务能查看预算")
        dept = dept_id or ctx.dept_id
        if dept != ctx.dept_id and "finance_ops" not in ctx.roles and not ctx.is_admin:
            raise PermissionDenied("只能查看本部门预算")
        quarter = quarter or await self.fiscal_quarter()
        rows = [_strip(b) for b in await self.store.find("budgets", {"dept_id": dept})
                if b.get("fiscal_quarter") == quarter]
        if not rows:
            available = sorted({b.get("fiscal_quarter") for b in await self.store.find("budgets", {"dept_id": dept})})
            raise NotFound(f"{dept} 没有 {quarter} 的预算，可选：{', '.join(map(str, available))}")
        for b in rows:
            b["remaining_usd"] = round(float(b.get("allocated_usd", 0)) - float(b.get("spent_usd", 0))
                                       - float(b.get("committed_usd", 0)), 2)
            b["used_pct"] = round(100 * (float(b.get("spent_usd", 0)) + float(b.get("committed_usd", 0)))
                                  / max(float(b.get("allocated_usd", 0)), 1), 1)
        return {"dept_id": dept, "fiscal_quarter": quarter, "lines": rows}

    async def search_vendors(self, query: str = "", category: Optional[str] = None) -> list[dict[str, Any]]:
        q = (query or "").strip().lower()
        rows = [_strip(v) for v in await self.store.find("vendors")
                if (not q or q in v.get("name", "").lower()) and (not category or v.get("category") == category)]
        return sorted(rows, key=lambda v: v.get("name", ""))[:20]

    # ------------------------------------------------------------------ IT
    async def list_my_assets(self, ctx: UserContext, include_returned: bool = False) -> list[dict[str, Any]]:
        me = self._require_self(ctx)
        rows = [_strip(a) for a in await self.store.find("assets", {"emp_id": me})
                if include_returned or a.get("status") != "returned"]
        today = self.today()
        for a in rows:
            try:
                a["age_years"] = round((today - date.fromisoformat(a.get("issued", "")[:10])).days / 365.25, 1)
            except ValueError:
                pass
        return sorted(rows, key=lambda a: a.get("issued", ""), reverse=True)

    async def list_systems(self, query: str = "") -> list[dict[str, Any]]:
        q = (query or "").strip().lower()
        rows = [_strip(s) for s in await self.store.find("systems")
                if not q or q in s.get("name", "").lower() or q in s.get("system_id", "")
                or q in s.get("description", "").lower() or q in s.get("category", "")]
        return sorted(rows, key=lambda s: s.get("name", ""))

    async def get_my_access(self, ctx: UserContext, emp_id: Optional[str] = None) -> dict[str, Any]:
        target = emp_id or self._require_self(ctx)
        if target != ctx.emp_id:
            emp = await self._employee(target)
            if not (emp.get("manager_id") == ctx.emp_id or "security" in ctx.roles or ctx.is_admin):
                raise PermissionDenied("只能查看自己或直属下属的系统权限")
        emp = await self._employee(target)
        systems = {s["system_id"]: s for s in await self.store.find("systems")}
        today = self.today().isoformat()
        grants = []
        for g in await self.store.find("access_grants", {"emp_id": target}):
            s = systems.get(g.get("system_id"), {})
            grants.append({"system_id": g.get("system_id"), "system_name": s.get("name", g.get("system_id")),
                           "role": g.get("role"), "sensitivity": s.get("sensitivity"),
                           "granted_at": g.get("granted_at"), "expires_at": g.get("expires_at"),
                           "expired": bool(g.get("expires_at") and g["expires_at"] < today)})
        grants.sort(key=lambda g: (g["system_name"], g["role"] or ""))
        return {"emp_id": target, "name": emp.get("name"), "grants": grants}

    async def list_my_tickets(self, ctx: UserContext, status: Optional[str] = None) -> list[dict[str, Any]]:
        me = self._require_self(ctx)
        rows = [_strip(t) for t in await self.store.find("it_tickets", {"emp_id": me})]
        # A confirmed IT request lives in requests until the helpdesk has its own record.
        linked = {t.get("request_id") for t in rows}
        for req in await self.store.find("requests", {"requester": me, "type": "it_ticket"}):
            if req["_id"] in linked:
                continue
            payload = req.get("payload") or {}
            rows.append({"id": req["_id"], "request_id": req["_id"], "emp_id": me,
                         "category": payload.get("category"), "title": payload.get("title") or req["title"],
                         "urgency": payload.get("urgency"), "status": req["status"],
                         "created_at": req["created_at"], "resolved_at": req.get("resolved_at")})
        rows = [t for t in rows if not status or t.get("status") == status]
        return sorted(rows, key=lambda t: t.get("created_at", ""), reverse=True)[:30]
