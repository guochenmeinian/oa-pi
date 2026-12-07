"""内部接口：供 pi-agent 运行时与部门 Agent 实例调用，不对外暴露。

全部端点要求请求头 `X-Internal-Token: <INTERNAL_API_TOKEN>`（见 app/api/deps.require_internal）。

- POST /internal/tools/{name}   pi 执行工具调用：按 run_id 找回本次运行的用户上下文与证据库，
                                 由 toolkit 统一做白名单 + 数据级权限校验后执行
- GET  /internal/tools          工具 JSON Schema（调试 / pi doctor 用；运行时 schema 随 /v1/agent/run 下发）
- POST /internal/dept/answer    部门 Agent 实例（DEPT_ID 部署）回答本部门问题
"""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.api.deps import require_internal
from app.harness import agent_runner, toolkit
from app.utils import metrics

router = APIRouter(prefix="/internal", tags=["internal"], dependencies=[Depends(require_internal)])


class ToolCallRequest(BaseModel):
    run_id: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    turn: int = 0  # pi 的第几轮模型决策（从 1 数起），用于执行过程按轮分组


class DepartmentAnswerRequest(BaseModel):
    query: str
    dept_id: str
    session_id: str = ""
    user_id: str = "internal"
    memory_context: str = ""


@router.get("/tools")
async def list_tools(scope: Literal["assistant", "reflect"] = "assistant"):
    return {"code": 0, "message": "ok",
            "data": [t.openai_schema()["function"] | {"capability": t.capability}
                     for t in toolkit.TOOLS if t.scope == scope]}


@router.post("/tools/{name}")
async def call_tool(name: str, req: ToolCallRequest):
    run = agent_runner.ACTIVE_RUNS.get(req.run_id)
    if run is None:  # 运行已结束或伪造的 run_id：没有用户上下文就不执行任何工具
        raise HTTPException(status_code=404, detail="unknown or finished run_id")
    if req.turn:
        run.begin_turn(run.turn_offset + req.turn)
    result = await toolkit.execute(run, name, req.arguments)
    return {"code": 0, "message": "ok", "data": result}


@router.post("/dept/answer")
async def department_answer(req: DepartmentAnswerRequest, request: Request):
    container = request.app.state.container
    configured = container.settings.dept_id
    if not configured:
        raise HTTPException(status_code=503, detail="this instance is not a department agent")
    if req.dept_id != configured:
        raise HTTPException(status_code=403, detail="dept_id does not match DEPT_ID")
    metrics.DEPT_AGENT_INFLIGHT.labels(dept=configured).inc()
    try:
        from app.oa.context import build_user_context  # noqa: PLC0415

        user = await container.auth.get_user(req.user_id) if req.user_id else None
        user_ctx = await build_user_context(container.store, user) if user else None
        result = await container.orchestrator.answer(
            req.query, session_id=req.session_id, user_id=req.user_id, dept_ids=[configured],
            external_memory_context=req.memory_context, user_ctx=user_ctx,
        )
        metrics.DEPT_AGENT_REQUEST.labels(dept=configured, status="success").inc()
        return {"code": 0, "message": "ok", "data": result}
    except Exception:
        metrics.DEPT_AGENT_REQUEST.labels(dept=configured, status="error").inc()
        raise
    finally:
        metrics.DEPT_AGENT_INFLIGHT.labels(dept=configured).dec()
