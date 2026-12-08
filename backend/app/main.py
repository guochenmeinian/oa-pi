"""oa-gym 后端：在 EnterpriseOps-Gym 企业环境里和 Agent 对话、跑题判分、回放。

  GET  /health
  GET  /api/v1/models                     可选模型
  GET  /api/v1/gym/status                 各 gym 服务是否在线
  GET  /api/v1/envs?domain=               对话可选的环境（种子库 + 用户身份）
  GET  /api/v1/chats                      会话列表
  POST /api/v1/chats                      {env_id | task_id, model?} → 建库、发现工具，返回会话
  GET  /api/v1/chats/{id}                 会话详情（消息、每轮的工具调用）
  POST /api/v1/chats/{id}/messages        {content, model?} → SSE：turn / tool_start / tool_end / message
  POST /api/v1/chats/{id}/reset           删库重建，清空 Agent 上下文
  POST /api/v1/chats/{id}/check           从题目开的会话：在当前库上跑这道题的检查
  DELETE /api/v1/chats/{id}               删库、删会话
  GET  /api/v1/tasks?domain=&clean=1&q=   题目列表（带最近一次运行结果）
  GET  /api/v1/tasks/{task_id}            题目详情（领域规则、指令、工具、检查）
  POST /api/v1/runs/stream                {task_id, model?, tag?} → SSE：status / turn / tool_start / tool_end / verify / result
  GET  /api/v1/runs?task_id=&tag=         运行记录摘要
  GET  /api/v1/runs/{run_id}              一次运行的完整轨迹
  POST /api/v1/internal/tools/{name}      pi-agent 回调（X-Internal-Token），转发到本题的 MCP 服务
"""
from __future__ import annotations

import asyncio
import hmac
import json
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Optional

import httpx
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.responses import StreamingResponse

from app import llm
from app.agent.episode import ACTIVE
from app.agent.pi import PiRuntime
from app.agent.runner import run_task
from app.chat import ChatError, ChatManager
from app.config import get_settings
from app.gym.tasks import DOMAINS, environments, get_task, known_servers, load_tasks
from app.log import get_logger, setup_logging
from app.runs import RunStore

settings = get_settings()
setup_logging(settings.log_level)
logger = get_logger(__name__)
store = RunStore(settings.runs_path)
pi = PiRuntime(settings)
chats = ChatManager(settings.chats_path, settings, pi)
_background: set[asyncio.Task] = set()   # 客户端断开后仍在跑的题，持有引用防止被回收


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    yield
    await chats.close_all()   # 删掉还活着的会话的库
    await pi.close()


app = FastAPI(title="oa-gym", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
                   allow_methods=["*"], allow_headers=["*"])
API = settings.api_prefix


@app.exception_handler(ChatError)
async def chat_error(_: Request, exc: ChatError) -> JSONResponse:
    return JSONResponse({"detail": str(exc)}, status_code=exc.status)


def ok(data: Any) -> dict[str, Any]:
    return {"code": 0, "message": "ok", "data": data}


def _task_or_404(task_id: str):
    t = get_task(task_id, settings.gym_mode)
    if t is None:
        raise HTTPException(404, "task not found")
    return t


@app.get("/health")
async def health() -> dict[str, Any]:
    return {"status": "ok", "llm": bool(llm.catalog(settings)), "pi": pi.enabled,
            "tasks": len(load_tasks(settings.gym_mode))}


@app.get(f"{API}/models")
async def models() -> dict[str, Any]:
    default = llm.default_model(settings)
    return ok([m.public(default=m == default) for m in llm.catalog(settings)])


@app.get(f"{API}/gym/status")
async def gym_status() -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=3) as http:
        async def probe(name: str, url: str) -> dict[str, Any]:
            try:
                up = (await http.get(url + "/")).status_code < 500
            except httpx.HTTPError:
                up = False
            return {"server": name, "url": url, "up": up}
        return ok(await asyncio.gather(*(probe(n, u) for n, u in known_servers(settings.gym_mode).items())))


@app.get(f"{API}/tasks")
async def tasks(domain: str = "", clean: bool = False, q: str = "") -> dict[str, Any]:
    last = store.latest_by_task()
    rows = []
    for t in load_tasks(settings.gym_mode).values():
        if (domain and t.domain != domain) or (clean and t.flags) or (q and q.lower() not in t.user_prompt.lower()):
            continue
        lr = last.get(t.task_id)
        rows.append({"task_id": t.task_id, "domain": t.domain, "prompt": t.user_prompt[:240],
                     "tools": len(t.selected_tools), "checks": len(t.verifiers), "flags": t.flags,
                     "last_run": {k: lr[k] for k in ("run_id", "passed", "checks_passed", "checks_total", "model")}
                     if lr else None})
    return ok({"domains": DOMAINS, "mode": settings.gym_mode, "tasks": rows})


@app.get(f"{API}/tasks/{{task_id}}")
async def task_detail(task_id: str) -> dict[str, Any]:
    t = _task_or_404(task_id)
    verifiers = []
    for v in t.verifiers:
        cfg = v.get("validation_config") or {}
        verifiers.append({"name": v.get("name"), "query": cfg.get("query"), "expected": cfg.get("expected_value"),
                          "how": cfg.get("comparison_type")})
    return ok({"task_id": t.task_id, "domain": t.domain, "system_prompt": t.system_prompt, "user_prompt": t.user_prompt,
               "selected_tools": t.selected_tools, "restricted_tools": t.restricted_tools, "flags": t.flags,
               "verifiers": verifiers})


class RunRequest(BaseModel):
    task_id: str
    model: Optional[str] = None
    tag: str = "ui"          # 评测脚本用它区分一组运行


@app.post(f"{API}/runs/stream")
async def run_stream(req: RunRequest) -> StreamingResponse:
    t = _task_or_404(req.task_id)
    option = _model(req.model)
    queue: asyncio.Queue = asyncio.Queue()

    async def work() -> None:
        try:
            await run_task(t, settings, option, pi, emit=queue.put_nowait, tag=req.tag, store=store)
        finally:
            queue.put_nowait(None)

    _background_job(work())
    return _sse(queue)


def _model(model_id: Optional[str]) -> llm.ModelOption:
    option = llm.resolve(settings, model_id or "")
    if option is None:
        raise HTTPException(400 if model_id else 503, f"未知模型 {model_id}" if model_id else "未配置对话模型")
    return option


def _sse(queue: asyncio.Queue) -> StreamingResponse:
    async def events() -> AsyncIterator[str]:
        # 客户端断开只结束这个生成器；后台任务照样跑完并保存
        while (ev := await queue.get()) is not None:
            yield f"data: {json.dumps(ev, ensure_ascii=False, default=str)}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def _background_job(coro) -> None:
    job = asyncio.create_task(coro)
    _background.add(job)
    job.add_done_callback(_background.discard)


# ---------------------------------------------------------------------- 对话
@app.get(f"{API}/envs")
async def envs(domain: str = "") -> dict[str, Any]:
    return ok([e.public() for e in environments(settings.gym_mode).values() if not domain or e.domain == domain])


@app.get(f"{API}/chats")
async def chat_list() -> dict[str, Any]:
    return ok(chats.list())


class NewChat(BaseModel):
    env_id: str = ""
    task_id: str = ""
    model: Optional[str] = None


@app.post(f"{API}/chats")
async def chat_create(req: NewChat) -> dict[str, Any]:
    if bool(req.env_id) == bool(req.task_id):
        raise HTTPException(400, "env_id 和 task_id 给一个")
    source = {"task_id": req.task_id} if req.task_id else {"env_id": req.env_id}
    return ok(chats.public(await chats.create(source, _model(req.model))))


@app.get(f"{API}/chats/{{chat_id}}")
async def chat_detail(chat_id: str) -> dict[str, Any]:
    return ok(chats.public(chats.get(chat_id)))


class Say(BaseModel):
    content: str
    model: Optional[str] = None


@app.post(f"{API}/chats/{{chat_id}}/messages")
async def chat_send(chat_id: str, req: Say) -> StreamingResponse:
    text = req.content.strip()
    if not text:
        raise HTTPException(400, "content is empty")
    option = _model(req.model)
    chat = chats.get(chat_id)
    if chat_id not in chats.live:
        raise ChatError(409, "环境已失效（后端重启过），先重置环境")
    if chats.locks.get(chat_id) and chats.locks[chat_id].locked():
        raise ChatError(409, "上一句还在运行")
    queue: asyncio.Queue = asyncio.Queue()

    async def work() -> None:
        try:
            msg = await chats.send(chat.id, text, option, queue.put_nowait)
            queue.put_nowait({"type": "message", "message": msg})
        except ChatError as exc:
            queue.put_nowait({"type": "error", "message": str(exc)})
        except Exception as exc:  # noqa: BLE001
            logger.exception("chat %s turn failed", chat_id)
            queue.put_nowait({"type": "error", "message": f"{type(exc).__name__}: {exc}"[:400]})
        finally:
            queue.put_nowait(None)

    _background_job(work())
    return _sse(queue)


@app.post(f"{API}/chats/{{chat_id}}/reset")
async def chat_reset(chat_id: str) -> dict[str, Any]:
    return ok(chats.public(await chats.reset(chat_id)))


@app.post(f"{API}/chats/{{chat_id}}/check")
async def chat_check(chat_id: str) -> dict[str, Any]:
    return ok(await chats.check(chat_id))


@app.delete(f"{API}/chats/{{chat_id}}")
async def chat_delete(chat_id: str) -> dict[str, Any]:
    await chats.delete(chat_id)
    return ok(None)


@app.get(f"{API}/runs")
async def runs(task_id: str = "", tag: str = "", limit: int = 50) -> dict[str, Any]:
    return ok(store.list(task_id, tag, min(max(limit, 1), 500)))


@app.get(f"{API}/runs/{{run_id}}")
async def run_detail(run_id: str) -> dict[str, Any]:
    r = store.get(run_id)
    if r is None:
        raise HTTPException(404, "run not found")
    return ok(r)


class ToolCall(BaseModel):
    run_id: str
    arguments: dict[str, Any] = {}
    turn: int = 0


@app.post(f"{API}/internal/tools/{{name}}")
async def internal_tool(name: str, body: ToolCall, x_internal_token: str = Header(default="")) -> dict[str, Any]:
    if not settings.internal_api_token or not hmac.compare_digest(x_internal_token, settings.internal_api_token):
        raise HTTPException(401, "invalid internal token")
    ep = ACTIVE.get(body.run_id)
    if ep is None:
        raise HTTPException(404, "run not active")
    res = await ep.call_tool(name, body.arguments, turn=body.turn)
    # 业务错误也按成功返回，模型在结果里看到 ERROR 自行处理（与 Python 循环一致）
    return ok({"result": res["text"] if res["ok"] else f"ERROR: {res['text']}"})
