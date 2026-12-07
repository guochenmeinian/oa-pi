"""HR 与组织接口：工资条、休假、员工信息、下属列表。

权限由 HRService 统一判断（与 Agent 工具调用同一套规则），无权限返回 403。
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request

from app.api.deps import require_user_context
from app.api.schemas import ApiResponse
from app.harness.toolkit import tools_for
from app.oa.context import UserContext
from app.oa.hr_service import NotFound, PermissionDenied

hr_router = APIRouter(prefix="/hr", tags=["hr"])
org_router = APIRouter(prefix="/org", tags=["org"])


async def _call(coro):
    try:
        return ApiResponse(data=await coro)
    except PermissionDenied as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except NotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@hr_router.get("/me", response_model=ApiResponse)
async def me(request: Request, ctx: UserContext = Depends(require_user_context)):
    """当前员工画像：部门、职级、国家 / 法律实体、角色与能力、可用工具。"""
    return ApiResponse(data={**ctx.to_dict(), "tools": [t.name for t in tools_for("assistant", ctx, include_gated=True)]})


@hr_router.get("/payslips", response_model=ApiResponse)
async def payslips(request: Request, emp_id: Optional[str] = None, ctx: UserContext = Depends(require_user_context)):
    return await _call(request.app.state.container.hr.list_payslips(ctx, emp_id))


@hr_router.get("/payslips/{period}", response_model=ApiResponse)
async def payslip(period: str, request: Request, emp_id: Optional[str] = None,
                  ctx: UserContext = Depends(require_user_context)):
    return await _call(request.app.state.container.hr.get_payslip(ctx, emp_id, period))


@hr_router.get("/time-off", response_model=ApiResponse)
async def time_off(request: Request, emp_id: Optional[str] = None, year: Optional[int] = None,
                   type: Optional[str] = None, ctx: UserContext = Depends(require_user_context)):  # noqa: A002
    return await _call(request.app.state.container.hr.list_time_off(ctx, emp_id, year, type))


@org_router.get("/employees", response_model=ApiResponse)
async def search_employees(q: str, request: Request, ctx: UserContext = Depends(require_user_context)):
    return await _call(request.app.state.container.hr.search_employees(ctx, q))


@org_router.get("/employees/{emp_id}", response_model=ApiResponse)
async def employee(emp_id: str, request: Request, ctx: UserContext = Depends(require_user_context)):
    return await _call(request.app.state.container.hr.get_employee(ctx, emp_id))


@org_router.get("/reports", response_model=ApiResponse)
async def reports(request: Request, ctx: UserContext = Depends(require_user_context)):
    return await _call(request.app.state.container.hr.list_reports(ctx))
