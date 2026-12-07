"""申请 / 审批接口：确认或取消待确认单、我的申请、待我审批、skill 目录。规格见 docs/business-spec.md §8。

待确认单由 Agent 的 prepare_* 工具生成，只有用户本人在这里确认后才会变成申请单。
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from app.api.deps import require_user_context
from app.api.schemas import ApiResponse
from app.oa.context import UserContext
from app.oa.hr_service import NotFound, PermissionDenied
from app.oa.workflow import WorkflowError
from app.skills.registry import visible_skills

router = APIRouter(tags=["workflow"])


class DecisionRequest(BaseModel):
    decision: str
    comment: str = ""


async def _call(coro):
    try:
        return ApiResponse(data=await coro)
    except PermissionDenied as exc:
        raise HTTPException(status_code=403, detail={"code": "permission_denied", "message": str(exc)}) from exc
    except NotFound as exc:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": str(exc)}) from exc
    except WorkflowError as exc:
        status = 409 if exc.code in {"conflict", "expired", "blocked"} else 400
        raise HTTPException(status_code=status, detail={"code": exc.code, "message": str(exc)}) from exc


def _wf(request: Request):
    return request.app.state.container.workflow


@router.post("/actions/{action_id}/confirm", response_model=ApiResponse)
async def confirm_action(action_id: str, request: Request, ctx: UserContext = Depends(require_user_context)):
    return await _call(_wf(request).confirm(ctx, action_id))


@router.post("/actions/{action_id}/cancel", response_model=ApiResponse)
async def cancel_action(action_id: str, request: Request, ctx: UserContext = Depends(require_user_context)):
    return await _call(_wf(request).cancel_action(ctx, action_id))


@router.get("/requests", response_model=ApiResponse)
async def list_requests(request: Request, type: Optional[str] = None, status: Optional[str] = None,
                        ctx: UserContext = Depends(require_user_context)):
    async def run():
        return {"items": await _wf(request).list_mine(ctx, type, status, limit=200)}
    return await _call(run())


@router.get("/requests/{request_id}", response_model=ApiResponse)
async def get_request(request_id: str, request: Request, ctx: UserContext = Depends(require_user_context)):
    async def run():
        return {"request": await _wf(request).get(ctx, request_id)}
    return await _call(run())


@router.get("/approvals", response_model=ApiResponse)
async def list_approvals(request: Request, type: Optional[str] = None,
                         ctx: UserContext = Depends(require_user_context)):
    async def run():
        return {"items": await _wf(request).pending_for(ctx, type)}
    return await _call(run())


@router.post("/approvals/{request_id}", response_model=ApiResponse)
async def decide(request_id: str, body: DecisionRequest, request: Request,
                 ctx: UserContext = Depends(require_user_context)):
    async def run():
        return {"request": await _wf(request).decide(ctx, request_id, body.decision, body.comment)}
    return await _call(run())


@router.get("/skills", response_model=ApiResponse)
async def list_skills(ctx: UserContext = Depends(require_user_context)):
    return ApiResponse(data={"items": [s.summary() for s in visible_skills(ctx)]})
