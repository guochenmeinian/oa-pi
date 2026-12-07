"""OpenAI 兼容 LLM 客户端基类（httpx 异步实现）。

不依赖 openai SDK，直接打 /chat/completions，便于控制流式输出与成本统计。
"""
from __future__ import annotations

import json
from abc import ABC, abstractmethod
from typing import Any, AsyncIterator, Optional

import httpx

from app.llm import usage

from app.utils.logging import get_logger

logger = get_logger(__name__)



def normalize_usage(raw: Any) -> dict[str, int]:
    """统一各家 usage：prompt = 全部输入 token，cache_read = 命中前缀缓存的部分（DeepSeek: prompt_cache_hit_tokens；
    OpenAI: prompt_tokens_details.cached_tokens），output = 输出 token。"""
    if not isinstance(raw, dict):
        return {"prompt": 0, "cache_read": 0, "output": 0}
    hit = raw.get("prompt_cache_hit_tokens")
    if hit is None:
        hit = (raw.get("prompt_tokens_details") or {}).get("cached_tokens", 0)
    return {"prompt": int(raw.get("prompt_tokens") or 0), "cache_read": int(hit or 0),
            "output": int(raw.get("completion_tokens") or 0)}


class LLMError(Exception):
    """LLM 调用异常。"""


class ChatMessage(dict):
    """便捷构造消息字典。"""

    @classmethod
    def system(cls, content: str) -> "ChatMessage":
        return cls(role="system", content=content)

    @classmethod
    def user(cls, content: str) -> "ChatMessage":
        return cls(role="user", content=content)

    @classmethod
    def assistant(cls, content: str) -> "ChatMessage":
        return cls(role="assistant", content=content)


class LLMClient(ABC):
    """OpenAI 兼容接口的抽象基类。"""

    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        timeout: float = 60.0,
        temperature: float = 0.1,
        max_tokens: int = 2048,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.timeout = timeout
        self.temperature = temperature
        self.max_tokens = max_tokens

    # 对话客户端跟随「本次请求选中的模型」（app.llm.models.CURRENT）；embedding / rerank 用的中转站客户端不跟随
    follows_selection = False
    settings: Any = None

    def _target(self) -> tuple[str, str, str]:
        """(base_url, api_key, model)：有选中模型且本客户端跟随选择时用选中的，否则用自己的配置。"""
        if self.follows_selection and self.settings is not None:
            from app.llm import models  # noqa: PLC0415

            opt = models.CURRENT.get()
            if opt is not None:
                base, key = models.endpoint(self.settings, opt)
                return base.rstrip("/"), key, opt.id
        return self.base_url, self.api_key, self.model

    def _headers(self, api_key: Optional[str] = None) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {api_key if api_key is not None else self.api_key}",
            "Content-Type": "application/json",
        }

    def _chat_url(self, base_url: Optional[str] = None) -> str:
        return f"{base_url or self.base_url}/chat/completions"

    async def complete(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: Optional[float] = None,
        max_tokens: Optional[int] = None,
        response_format: Optional[dict[str, Any]] = None,
    ) -> str:
        """非流式补全，返回文本。"""
        base, key, model = self._target()
        if not key:
            raise LLMError("未配置 API Key，无法调用 LLM")
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": self.temperature if temperature is None else temperature,
            "max_tokens": self.max_tokens if max_tokens is None else max_tokens,
            "stream": False,
        }
        if response_format is not None:
            payload["response_format"] = response_format

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                resp = await client.post(self._chat_url(base), headers=self._headers(key), json=payload)
                resp.raise_for_status()
                data = resp.json()
        except httpx.HTTPStatusError as exc:
            body = exc.response.text[:500]
            logger.error("LLM HTTP %s: %s", exc.response.status_code, body)
            raise LLMError(f"LLM 请求失败 {exc.response.status_code}: {body}") from exc
        except httpx.HTTPError as exc:
            raise LLMError(f"LLM 网络错误: {exc}") from exc

        await usage.record(normalize_usage(data.get("usage")), runtime="python", model=model)
        try:
            return data["choices"][0]["message"]["content"] or ""
        except (KeyError, IndexError, TypeError) as exc:
            raise LLMError(f"LLM 响应格式异常: {data}") from exc

    async def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: Optional[list[dict[str, Any]]] = None,
        temperature: Optional[float] = None,
        max_tokens: Optional[int] = None,
    ) -> dict[str, Any]:
        """一轮对话补全，支持 OpenAI function calling；返回 assistant message（content / tool_calls）。"""
        base, key, model = self._target()
        if not key:
            raise LLMError("未配置 API Key，无法调用 LLM")
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": self.temperature if temperature is None else temperature,
            "max_tokens": self.max_tokens if max_tokens is None else max_tokens,
            "stream": False,
        }
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"
        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                resp = await client.post(self._chat_url(base), headers=self._headers(key), json=payload)
                resp.raise_for_status()
                data = resp.json()
        except httpx.HTTPStatusError as exc:
            body = exc.response.text[:500]
            logger.error("LLM HTTP %s: %s", exc.response.status_code, body)
            raise LLMError(f"LLM 请求失败 {exc.response.status_code}: {body}") from exc
        except httpx.HTTPError as exc:
            raise LLMError(f"LLM 网络错误: {exc}") from exc
        used = normalize_usage(data.get("usage"))
        await usage.record(used, runtime="python", model=model)
        try:
            message = data["choices"][0]["message"]
        except (KeyError, IndexError, TypeError) as exc:
            raise LLMError(f"LLM 响应格式异常: {data}") from exc
        return {"role": "assistant", "content": message.get("content") or "",
                "tool_calls": message.get("tool_calls") or [], "usage": used}

    async def complete_json(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: Optional[float] = None,
        max_tokens: Optional[int] = None,
    ) -> Any:
        """请求 JSON 输出并解析（兼容不支持 response_format 的服务）。"""
        text = await self.complete(messages, temperature=temperature, max_tokens=max_tokens)
        return self._extract_json(text)

    async def stream(self, messages: list[dict[str, str]], **kwargs: Any) -> AsyncIterator[str]:
        """SSE 流式补全，逐段 yield 增量文本。"""
        base, key, model = self._target()
        if not key:
            raise LLMError("未配置 API Key，无法调用 LLM")
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": self.temperature,
            "max_tokens": self.max_tokens,
            "stream": True,
        }
        payload.update(kwargs)
        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                async with client.stream(
                    "POST", self._chat_url(base), headers=self._headers(key), json=payload
                ) as resp:
                    resp.raise_for_status()
                    async for line in resp.aiter_lines():
                        if not line or not line.startswith("data:"):
                            continue
                        data_str = line[len("data:") :].strip()
                        if data_str == "[DONE]":
                            break
                        try:
                            chunk = json.loads(data_str)
                            delta = chunk["choices"][0]["delta"].get("content")
                            if delta:
                                yield delta
                        except (KeyError, IndexError, json.JSONDecodeError):
                            continue
        except httpx.HTTPError as exc:
            raise LLMError(f"LLM 流式请求失败: {exc}") from exc

    @staticmethod
    def _extract_json(text: str) -> Any:
        """从文本中提取 JSON（容忍模型输出多余说明/代码块）。"""
        text = text.strip()
        # 去除 markdown 代码块围栏
        if text.startswith("```"):
            text = text.strip("`")
            if text.startswith("json"):
                text = text[4:]
        start = text.find("{")
        start_arr = text.find("[")
        if start == -1 or (0 <= start_arr < start):
            start = start_arr
        end = text.rfind("}")
        end_arr = text.rfind("]")
        end = max(end, end_arr)
        if start == -1 or end == -1 or end <= start:
            raise LLMError(f"无法从模型输出中解析 JSON: {text[:200]}")
        try:
            return json.loads(text[start : end + 1])
        except json.JSONDecodeError as exc:
            raise LLMError(f"JSON 解析失败: {text[:200]}") from exc

    @abstractmethod
    def name(self) -> str:
        """客户端标识（用于日志与成本归属）。"""
