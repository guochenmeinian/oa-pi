"""对话接口：非流式 + SSE 流式 + 会话历史。"""
from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from app.harness import toolkit
from app.llm import models
from app.api.schemas import ApiResponse, ChatRequest
from app.api.deps import require_user, require_user_context
from app.oa.context import UserContext
from app.utils.logging import get_logger

logger = get_logger(__name__)
router = APIRouter(prefix="/chat", tags=["chat"])
EVAL_SESSION_PREFIX = "eval-"


async def _assert_session_owner(container, session_id: str, user_id: str, *, require_exists: bool = False) -> None:
    if not session_id:
        return
    traces = await container.store.find("traces", {"session_id": session_id}, limit=1)
    events = await container.store.find("conversation_events", {"session_id": session_id}, limit=1)
    owner = (events[0].get("user_id") if events else None) or (traces[0].get("user_id") if traces else None)
    if require_exists and not owner:
        raise HTTPException(status_code=404, detail="会话不存在")
    if owner and owner != user_id:
        raise HTTPException(status_code=404, detail="会话不存在")


VARIANT_KEYS = {"tool_mode": {"progressive", "fixed"}, "prompt_layout": {"default", "cache"}}


def _apply_options(req: ChatRequest, settings) -> None:
    """本次请求的模型（输入框右下角选的；未知或没配置的模型回到默认）和实验变体（只对评测会话生效）。"""
    models.CURRENT.set(models.find(settings, req.model) or models.default_model(settings))
    if not req.variant or not (req.session_id or "").startswith(EVAL_SESSION_PREFIX):
        return
    toolkit.AGENT_VARIANT.set({k: v for k, v in req.variant.items() if v in VARIANT_KEYS.get(k, set())})


@router.post("", response_model=ApiResponse)
async def chat(req: ChatRequest, request: Request, ctx: UserContext = Depends(require_user_context)):
    container = request.app.state.container
    await _assert_session_owner(container, req.session_id or "", ctx.user_id)
    _apply_options(req, container.settings)
    result = await container.orchestrator.answer(
        query=req.query,
        session_id=req.session_id or "",
        user_id=ctx.user_id,
        dept_ids=req.dept_ids,
        user_ctx=ctx,
    )
    return ApiResponse(data=result)


HEARTBEAT_SECONDS = 15


@router.post("/stream")
async def chat_stream(req: ChatRequest, request: Request, ctx: UserContext = Depends(require_user_context)):
    container = request.app.state.container
    await _assert_session_owner(container, req.session_id or "", ctx.user_id)
    _apply_options(req, container.settings)

    async def event_stream():
        # 生产者把事件放进队列；队列 15 秒没动静就发一行 SSE 注释当心跳，
        # 前端据此区分"还在跑"和"连接已断"（后端重启时代理可能不关浏览器那头的连接）。
        queue: asyncio.Queue = asyncio.Queue()
        end = object()

        async def produce() -> None:
            _apply_options(req, container.settings)  # 流式响应在另一个上下文里迭代，这里再设一次
            try:
                async for event in container.orchestrator.answer_events(
                    req.query, session_id=req.session_id or "", user_id=ctx.user_id, dept_ids=req.dept_ids, user_ctx=ctx,
                ):
                    await queue.put(f"data: {json.dumps(event, ensure_ascii=False, default=str)}\n\n")
            except Exception as exc:  # noqa: BLE001
                logger.exception("chat stream failed")
                await queue.put(f"data: {json.dumps({'type': 'error', 'message': str(exc)}, ensure_ascii=False)}\n\n")
            await queue.put(end)

        task = asyncio.create_task(produce())
        try:
            while True:
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=HEARTBEAT_SECONDS)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                if item is end:
                    break
                yield item
            yield "data: [DONE]\n\n"
        finally:
            if not task.done():
                task.cancel()

    return StreamingResponse(event_stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


async def _history_from_traces(container, session_id: str) -> list[dict]:
    """从持久化 trace 重建会话历史（Redis 工作记忆过期后仍可恢复）。"""
    traces = await container.store.find("traces", {"session_id": session_id})
    traces.sort(key=lambda t: t.get("created_at", ""))
    messages: list[dict] = []
    for t in traces:
        messages.append({"role": "user", "content": t.get("query", "")})
        messages.append(
            {
                "role": "assistant",
                "content": t.get("answer", ""),
                "citations": t.get("citations") or [],
                "query": t.get("query", ""),
            }
        )
    return messages


async def _history_from_events(container, session_id: str, user_id: str) -> list[dict]:
    events = await container.episodic_memory.session_events(session_id, user_id)
    messages: list[dict] = []
    for event in events:
        if event.get("type") not in {"user_message", "assistant_message"}:
            continue
        row = {"role": "user" if event["type"] == "user_message" else "assistant", "content": event.get("content", "")}
        if event["type"] == "assistant_message":
            row["citations"] = (event.get("metadata") or {}).get("citations", [])
        messages.append(row)
    return messages


@router.get("/sessions", response_model=ApiResponse)
async def list_sessions(request: Request, user: dict = Depends(require_user)):
    """列出某用户的历史会话（按最近活跃时间倒序），供前端“最近”边栏使用。"""
    container = request.app.state.container
    # 评测脚本（scripts/evaluate_agent.py）以员工身份提问，会话 id 以 eval- 开头，不出现在员工的历史里
    summaries = [s for s in await container.store.find("conversation_summaries", {"user_id": user["id"]})
                 if not str(s.get("session_id", "")).startswith(EVAL_SESSION_PREFIX)]
    if summaries:
        def _session_title(summary: dict) -> str:
            raw = (summary.get("summary") or "新对话").split(" | ", 1)[0].strip()
            return (raw[5:] if raw.startswith("user:") else raw)[:50] or "新对话"

        sessions = [
            {
                "session_id": s["session_id"], "title": _session_title(s),
                "message_count": await container.store.count("conversation_events", {"session_id": s["session_id"]}),
                "updated_at": str(s.get("updated_at", "")),
            } for s in summaries
        ]
        return ApiResponse(data=sorted(sessions, key=lambda s: s["updated_at"], reverse=True))
    traces = await container.store.find("traces", {"user_id": user["id"]})
    # 按时间升序，保证 title 取会话首条提问
    traces.sort(key=lambda t: t.get("created_at", ""))
    groups: dict[str, dict] = {}
    for t in traces:
        sid = t.get("session_id") or ""
        if not sid or sid.startswith(EVAL_SESSION_PREFIX):
            continue
        g = groups.setdefault(
            sid,
            {"session_id": sid, "title": "", "message_count": 0, "updated_at": ""},
        )
        if not g["title"]:
            g["title"] = (t.get("query") or "")[:50]
        g["message_count"] += 2  # 一问一答
        ts = t.get("created_at", "") or ""
        if ts > g["updated_at"]:
            g["updated_at"] = ts
    sessions = sorted(groups.values(), key=lambda s: s["updated_at"], reverse=True)
    return ApiResponse(data=sessions)


@router.get("/{session_id}/history", response_model=ApiResponse)
async def history(session_id: str, request: Request, user: dict = Depends(require_user)):
    container = request.app.state.container
    await _assert_session_owner(container, session_id, user["id"], require_exists=True)
    # 优先用持久化 trace 重建完整历史；空会话回退工作记忆
    messages = await _history_from_events(container, session_id, user["id"])
    if not messages:
        messages = await _history_from_traces(container, session_id)
    if not messages:
        messages = await container.working_memory.history(session_id)
    return ApiResponse(data=messages)


@router.get("/{session_id}/transcript", response_model=ApiResponse)
async def transcript(session_id: str, request: Request, user: dict = Depends(require_user)):
    """会话完整记录：每一问的系统提示、输入消息、模型逐轮看到的消息（工具调用与返回）和 token 用量。"""
    container = request.app.state.container
    await _assert_session_owner(container, session_id, user["id"], require_exists=True)
    rows = await container.store.find("run_logs", {"session_id": session_id, "user_id": user["id"]})
    rows.sort(key=lambda r: str(r.get("created_at", "")))
    total = {"prompt": 0, "cache_read": 0, "output": 0, "calls": 0}
    for r in rows:
        for k in total:
            total[k] += int((r.get("usage_summary") or {}).get(k) or 0)
    total["hit_rate"] = round(total["cache_read"] / total["prompt"], 3) if total["prompt"] else None
    return ApiResponse(data={"session_id": session_id, "turns": rows, "usage": total})


@router.delete("/{session_id}", response_model=ApiResponse)
async def clear_session(session_id: str, request: Request, user: dict = Depends(require_user)):
    container = request.app.state.container
    await _assert_session_owner(container, session_id, user["id"], require_exists=True)
    await container.working_memory.clear(session_id)
    await container.episodic_memory.delete_session(session_id, user["id"])
    # 同步删除该会话的持久 trace，使其从“最近”历史列表中移除
    for t in await container.store.find("traces", {"session_id": session_id}):
        await container.store.delete("traces", t["_id"])
    for t in await container.store.find("run_logs", {"session_id": session_id}):
        await container.store.delete("run_logs", t["_id"])
    return ApiResponse(data={"cleared": session_id})
