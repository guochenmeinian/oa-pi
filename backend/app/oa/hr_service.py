"""HR / 组织服务：工资条、休假、员工信息。所有权限规则集中在这里。

规则（与 data/org 的角色能力一致）：
  工资条   本人可看；people_ops（payslip:any）可看任何人；经理不能看下属工资
  休假     本人、直属经理、people_ops 可看
  员工信息 全员可看公开字段（姓名、部门、职位、所在国家、经理）；薪酬只有 people_ops 可看
"""
from __future__ import annotations

from typing import Any, Optional

from app.oa.context import UserContext
from app.storage.store import DataStore

PUBLIC_FIELDS = ("emp_id", "name", "email", "dept_id", "title", "level", "country", "manager_id")


class PermissionDenied(Exception):
    """当前用户无权访问目标数据。"""


class NotFound(Exception):
    """目标员工或记录不存在。"""


class HRService:
    def __init__(self, store: DataStore) -> None:
        self.store = store

    # ---------- 权限 ----------
    @staticmethod
    def _require(ok: bool, message: str) -> None:
        if not ok:
            raise PermissionDenied(message)

    async def _employee(self, emp_id: str) -> dict[str, Any]:
        emp = await self.store.get("employees", emp_id)
        if emp is None:
            raise NotFound(f"员工不存在: {emp_id}")
        return emp

    def can_view_payslip(self, ctx: UserContext, emp_id: str) -> bool:
        return emp_id == ctx.emp_id or ctx.can("payslip:any")

    def can_view_time_off(self, ctx: UserContext, emp: dict[str, Any]) -> bool:
        return emp["emp_id"] == ctx.emp_id or emp.get("manager_id") == ctx.emp_id or ctx.can("time_off:any")

    # ---------- 工资条 ----------
    async def get_payslip(self, ctx: UserContext, emp_id: Optional[str] = None, period: Optional[str] = None) -> dict[str, Any]:
        emp_id = emp_id or ctx.emp_id
        await self._employee(emp_id)
        self._require(self.can_view_payslip(ctx, emp_id), "只能查看本人工资条（HR 除外）")
        slips = await self.list_payslips(ctx, emp_id)
        if not slips:
            raise NotFound("没有工资条记录")
        if period:
            match = [s for s in slips if s["period"] == period]
            if not match:
                raise NotFound(f"{period} 没有工资条")
            return match[0]
        return slips[-1]

    async def list_payslips(self, ctx: UserContext, emp_id: Optional[str] = None) -> list[dict[str, Any]]:
        emp_id = emp_id or ctx.emp_id
        self._require(self.can_view_payslip(ctx, emp_id), "只能查看本人工资条（HR 除外）")
        slips = await self.store.find("payslips", {"emp_id": emp_id})
        return sorted((self._strip(s) for s in slips), key=lambda s: s["period"])

    # ---------- 休假 ----------
    async def list_time_off(self, ctx: UserContext, emp_id: Optional[str] = None, year: Optional[int] = None,
                            type_: Optional[str] = None) -> dict[str, Any]:
        emp = await self._employee(emp_id or ctx.emp_id)
        self._require(self.can_view_time_off(ctx, emp), "只能查看本人或直属下属的休假记录")
        rows = [self._strip(r) for r in await self.store.find("time_off", {"emp_id": emp["emp_id"]})]
        if year:
            rows = [r for r in rows if r["start"].startswith(str(year))]
        if type_:
            rows = [r for r in rows if r["type"] == type_]
        rows.sort(key=lambda r: r["start"])
        return {"emp_id": emp["emp_id"], "name": emp["name"], "records": rows,
                "total_days": sum(r["days"] for r in rows)}

    # ---------- 组织 ----------
    async def get_employee(self, ctx: UserContext, emp_id: str) -> dict[str, Any]:
        emp = await self._employee(emp_id)
        data = {k: emp.get(k) for k in PUBLIC_FIELDS}
        if ctx.can("comp:any"):
            comp = await self.store.get("compensation", emp_id)
            if comp:
                data["compensation"] = self._strip(comp)
        return data

    async def search_employees(self, ctx: UserContext, name: str, limit: int = 10) -> list[dict[str, Any]]:
        name = name.strip().lower()
        if not name:
            return []
        rows = await self.store.find("employees")
        hits = [e for e in rows if name in e.get("name", "").lower() or name == e.get("emp_id", "").lower()]
        return [{k: e.get(k) for k in PUBLIC_FIELDS} for e in hits[:limit]]

    async def directory(self, ctx: UserContext, *, name: str = "", dept_id: str = "", manager_id: str = "",
                        limit: int = 30) -> dict[str, Any]:
        """公司通讯录：按姓名 / 部门 / 汇报对象筛选，所有员工可查，只返回公开字段（不含薪酬、假期等）。

        条件之间取交集；返回 total（总人数）和前 limit 人，附 manager_name 与部门名。"""
        rows = await self.store.find("employees")
        by_id = {e["emp_id"]: e for e in rows}
        name = name.strip().lower()
        hits = [e for e in rows
                if (not name or name in e.get("name", "").lower() or name == e.get("emp_id", "").lower())
                and (not dept_id or e.get("dept_id") == dept_id)
                and (not manager_id or e.get("manager_id") == manager_id)]
        hits.sort(key=lambda e: (e.get("manager_id") is not None, e.get("name", "")))
        depts = {d["_id"]: d.get("name", d["_id"]) for d in await self.store.list_departments()}
        out = []
        for e in hits[:limit]:
            row = {k: e.get(k) for k in PUBLIC_FIELDS}
            mgr = by_id.get(e.get("manager_id") or "")
            row["manager_name"] = mgr["name"] if mgr else None
            row["dept_name"] = depts.get(e.get("dept_id"), e.get("dept_id"))
            row["direct_reports"] = len(e.get("direct_reports") or [])
            if e.get("emp_id") == ctx.emp_id:
                row["is_you"] = True
            out.append(row)
        return {"total": len(hits), "employees": out}

    async def list_reports(self, ctx: UserContext) -> list[dict[str, Any]]:
        reports = []
        for emp_id in ctx.direct_reports:
            emp = await self.store.get("employees", emp_id)
            if emp:
                reports.append({k: emp.get(k) for k in PUBLIC_FIELDS})
        return reports

    @staticmethod
    def _strip(row: dict[str, Any]) -> dict[str, Any]:
        return {k: v for k, v in row.items() if k != "_id"}
