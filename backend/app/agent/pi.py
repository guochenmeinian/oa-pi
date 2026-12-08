"""pi Agent 运行时客户端。Agent 循环只有这一套。

pi（TypeScript，@earendil-works/pi-agent-core）跑 function-calling 循环：工具 schema 随请求下发，
pi 执行工具时回调 POST /api/v1/internal/tools/{name}（带 run_id），由后端转发到这次运行的 gym MCP 服务。
多轮对话时 pi 不存状态：返回本轮结束时的完整消息（messages），后端存着，下一轮作为 history 传回。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

import httpx

from app.config import Settings
from app.llm import ModelOption
from app.log import get_logger

logger = get_logger(__name__)


@dataclass
class PiResult:
    output: str = ""
    error: str = ""
    usage: list[dict[str, int]] = field(default_factory=list)
    transcript: list[dict[str, Any]] = field(default_factory=list)   # 只含本轮新增的消息
    messages: list[dict[str, Any]] = field(default_factory=list)     # pi 的完整上下文，下一轮原样传回


class PiRuntime:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.base_url = settings.pi_agent_url.rstrip("/")
        self._http: Optional[httpx.AsyncClient] = None

    @property
    def enabled(self) -> bool:
        return self.settings.pi_agent_enabled and bool(self.base_url) and bool(self.settings.internal_api_token)

    async def close(self) -> None:
        if self._http is not None:
            await self._http.aclose()
            self._http = None

    async def run_loop(self, *, run_id: str, system_prompt: str, prompt: str, tools: list[dict[str, Any]],
                       max_steps: int, timeout: float, model: ModelOption,
                       history: Optional[list[dict[str, Any]]] = None) -> PiResult:
        if self._http is None:
            self._http = httpx.AsyncClient()
        payload = {"runId": run_id, "systemPrompt": system_prompt, "prompt": prompt, "tools": tools,
                   "maxSteps": max_steps, "timeoutMs": int(timeout * 1000), "model": model.ref,
                   **({"history": history} if history else {})}
        try:
            resp = await self._http.post(f"{self.base_url}/v1/agent/loop", json=payload, timeout=timeout + 5,
                                         headers={"X-Internal-Token": self.settings.internal_api_token})
            body = resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            logger.warning("pi runtime failed: %s", exc)
            return PiResult(error=f"pi 不可用：{type(exc).__name__}: {exc}"[:500])
        if body.get("code") != 0:
            logger.warning("pi runtime error: %s", body.get("message"))
            return PiResult(error=f"pi 运行出错：{body.get('message')}"[:500])
        data = body.get("data") or {}
        usage = [{"prompt": int(u.get("prompt") or 0), "cache_read": int(u.get("cacheRead") or 0),
                  "output": int(u.get("output") or 0)} for u in data.get("usage") or [] if isinstance(u, dict)]
        output = data.get("output")
        return PiResult(output if isinstance(output, str) else "", "", usage, data.get("transcript") or [],
                        data.get("messages") or [])
