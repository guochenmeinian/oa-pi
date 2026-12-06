"""pi Agent Runtime 客户端。

Python 是控制面（权限、记忆、事实、工具实现）；pi（TypeScript, @earendil-works/pi-agent-core）是 Agent 执行面：
- run()        单轮结构化 Agent（intent / rewrite / verify / answer），只负责一次模型调用与 JSON 解析
- run_agent()  Function-calling Agent 循环：本次运行可用的工具 schema 随请求下发，pi 执行工具时回调
               POST /api/v1/internal/tools/{name}（带 run_id），权限仍由 Python 侧 toolkit 判定
失败返回 None，由调用方回退到 Python 原生实现。
"""
from __future__ import annotations

from typing import Any, Literal, Optional

import httpx

from app.config import Settings
from app.utils.logging import get_logger
from app.utils import metrics

logger = get_logger(__name__)

AgentType = Literal["intent", "rewrite", "answer", "verify"]
OutputMode = Literal["text", "json"]


class PiAgentRuntimeClient:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.base_url = settings.pi_agent_url.rstrip("/")
        self._client: Optional[httpx.AsyncClient] = None

    @property
    def enabled(self) -> bool:
        return self.settings.pi_agent_enabled and bool(self.base_url) and bool(self.settings.internal_api_token)

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=self.settings.pi_agent_timeout)
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def _post(self, path: str, payload: dict[str, Any], label: str, timeout_seconds: float) -> Any | None:
        if not self.enabled:
            metrics.PI_AGENT_EXECUTION.labels(agent=label, status="disabled").inc()
            return None
        try:
            response = await self._http().post(
                f"{self.base_url}{path}", json=payload, timeout=timeout_seconds + 2.0,
                headers={"X-Internal-Token": self.settings.internal_api_token},
            )
            response.raise_for_status()
            body = response.json()
            if body.get("code") != 0:
                metrics.PI_AGENT_EXECUTION.labels(agent=label, status="error").inc()
                logger.warning("pi runtime %s returned an error: %s", label, body.get("message"))
                return None
            metrics.PI_AGENT_EXECUTION.labels(agent=label, status="success").inc()
            return body.get("data") or {}
        except (httpx.HTTPError, ValueError, TypeError) as exc:
            metrics.PI_AGENT_EXECUTION.labels(agent=label, status="fallback").inc()
            logger.warning("pi runtime %s failed, falling back to Python: %s", label, exc)
            return None

    @staticmethod
    def _timeout_ms(seconds: float) -> int:
        return max(250, min(int(seconds * 1000), 180_000))

    async def run(
        self, agent_type: AgentType, system_prompt: str, prompt: str,
        output_mode: OutputMode = "json", timeout_seconds: float = 30.0, trace_id: str = "",
    ) -> Any | None:
        data = await self._post("/v1/agent/run", {
            "agentType": agent_type, "systemPrompt": system_prompt, "prompt": prompt,
            "outputMode": output_mode, "timeoutMs": self._timeout_ms(timeout_seconds), "traceId": trace_id,
        }, agent_type, timeout_seconds)
        return None if data is None else data.get("output")

    async def run_json(self, agent_type: AgentType, system_prompt: str, prompt: str, **kwargs: Any) -> Any | None:
        return await self.run(agent_type, system_prompt, prompt, output_mode="json", **kwargs)

    async def run_text(self, agent_type: AgentType, system_prompt: str, prompt: str, **kwargs: Any) -> str | None:
        result = await self.run(agent_type, system_prompt, prompt, output_mode="text", **kwargs)
        return result if isinstance(result, str) else None

    async def run_agent(
        self, *, run_id: str, system_prompt: str, messages: list[dict[str, Any]], tools: list[dict[str, Any]],
        max_steps: int = 6, timeout_seconds: float = 60.0,
    ) -> str | None:
        data = await self._post("/v1/agent/loop", {
            "runId": run_id, "systemPrompt": system_prompt, "messages": messages, "tools": tools,
            "maxSteps": max_steps, "timeoutMs": self._timeout_ms(timeout_seconds),
        }, "loop", timeout_seconds)
        if data is None:
            return None
        output = data.get("output")
        return output if isinstance(output, str) else None
