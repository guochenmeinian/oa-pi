"""一道 gym 题的一次运行（episode）：建库 → 发现工具 → 执行工具调用 → 判分 → 删库，并记下全部轨迹。

Agent 循环在 pi 里（app.agent.loop 发起）；这里只管环境和记录。评测和对话共用。
"""
from __future__ import annotations

import json
import re
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

import httpx

from app.gym.client import GymServer
from app.gym.tasks import Check, Task, build_servers, run_verifiers
from app.log import get_logger

logger = get_logger(__name__)

MAX_RESULT_CHARS = 12000          # 单次工具结果回给模型的上限（gym 的查询结果可能很长）
ACTIVE: dict[str, "Episode"] = {}  # run_id → 运行中的 Episode，供 pi 回调找回
_UNSAFE = re.compile(r"[^a-z0-9_]")

Emit = Callable[[dict[str, Any]], None]


def safe_tool_name(name: str) -> str:
    """pi 只接受 ^[a-z][a-z0-9_]{1,63}$；MCP 工具名可能有大写或连字符。"""
    s = _UNSAFE.sub("_", name.lower())
    if not s or not s[0].isalpha():
        s = "t_" + s
    return s[:64]


@dataclass
class ToolBinding:
    name: str          # 给模型看的名字（safe）
    mcp_name: str      # 服务端真实名字
    server: GymServer
    schema: dict[str, Any]


@dataclass
class Episode:
    task: Task
    run_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    emit: Optional[Emit] = field(default=None, repr=False)
    http: Optional[httpx.AsyncClient] = field(default=None, repr=False)   # 测试可注入
    servers: list[GymServer] = field(default_factory=list)
    tools: dict[str, ToolBinding] = field(default_factory=dict)
    calls: list[dict[str, Any]] = field(default_factory=list)
    transcript: list[dict[str, Any]] = field(default_factory=list)
    usage: list[dict[str, int]] = field(default_factory=list)
    checks: list[Check] = field(default_factory=list)
    answer: str = ""
    error: str = ""
    started: float = field(default_factory=time.perf_counter, repr=False)
    _own_http: bool = field(default=False, repr=False)

    def __post_init__(self) -> None:
        if self.http is None:
            self.http, self._own_http = httpx.AsyncClient(timeout=120), True

    # ------------------------------------------------------------------ 事件
    @property
    def elapsed_ms(self) -> int:
        return int((time.perf_counter() - self.started) * 1000)

    def notify(self, event: dict[str, Any]) -> None:
        if self.emit:
            try:
                self.emit({"run_id": self.run_id, "ms": self.elapsed_ms, **event})
            except Exception:  # noqa: BLE001 —— 前端断开不影响运行
                pass

    # ------------------------------------------------------------------ 环境
    async def setup(self) -> None:
        self.servers = build_servers(self.task)
        for s in self.servers:
            self.notify({"type": "status", "stage": "seed", "server": s.name})
            await s.seed(self.http)
            await s.initialize(self.http)
        wanted, blocked = set(self.task.selected_tools), set(self.task.restricted_tools)
        for s in self.servers:
            for t in await s.list_tools(self.http):
                if (wanted and t["name"] not in wanted) or t["name"] in blocked:
                    continue
                name = safe_tool_name(t["name"])
                if name in self.tools:  # 混合领域里重名时保留第一个
                    logger.warning("duplicate tool %s across servers, keeping %s", t["name"], self.tools[name].server.name)
                    continue
                self.tools[name] = ToolBinding(name, t["name"], s, {
                    "name": name, "description": (t.get("description") or "")[:4000],
                    "parameters": t.get("inputSchema") or {"type": "object", "properties": {}}})
        missing = wanted - {b.mcp_name for b in self.tools.values()}
        if missing:
            logger.warning("task %s: tools not offered by server: %s", self.task.task_id, sorted(missing))
        self.notify({"type": "status", "stage": "ready", "tools": sorted(self.tools)})

    async def teardown(self) -> None:
        for s in self.servers:
            await s.drop(self.http)
        if self._own_http:
            await self.http.aclose()

    def tool_schemas(self) -> list[dict[str, Any]]:
        return [b.schema for b in self.tools.values()]

    # ------------------------------------------------------------------ 工具
    async def call_tool(self, name: str, args: dict[str, Any] | str, turn: int = 0) -> dict[str, Any]:
        """返回 {"ok", "text"}；业务错误和传输错误都不抛，交给模型看到。"""
        if isinstance(args, str):
            try:
                args = json.loads(args or "{}")
            except json.JSONDecodeError:
                args = {}
        seq = len(self.calls) + 1
        binding = self.tools.get(name)
        self.notify({"type": "tool_start", "seq": seq, "tool": name, "args": args, "turn": turn})
        t0 = time.perf_counter()
        if binding is None:
            result = {"ok": False, "text": f"unknown tool: {name}"}
        else:
            try:
                result = await binding.server.call_tool(self.http, binding.mcp_name, args)
            except Exception as exc:  # noqa: BLE001
                result = {"ok": False, "text": f"{type(exc).__name__}: {exc}"}
        ms = int((time.perf_counter() - t0) * 1000)
        self.calls.append({"seq": seq, "turn": turn, "tool": name, "args": args, "ok": result["ok"], "ms": ms,
                           "result": result["text"][:MAX_RESULT_CHARS]})
        self.notify({"type": "tool_end", "seq": seq, "tool": name, "ok": result["ok"], "ms": ms, "turn": turn,
                     "preview": result["text"][:300]})
        return result

    # ------------------------------------------------------------------ 判分
    async def verify(self) -> list[Check]:
        self.notify({"type": "status", "stage": "verify"})
        self.checks = await run_verifiers(self.http, self.task, self.servers)
        self.notify({"type": "verify", "checks": [c.to_dict() for c in self.checks], "passed": self.passed})
        return self.checks

    @property
    def passed(self) -> bool:
        return bool(self.checks) and all(c.passed for c in self.checks)

    def record(self) -> dict[str, Any]:
        tokens = {k: sum(u.get(k, 0) for u in self.usage) for k in ("prompt", "cache_read", "output")}
        return {
            "run_id": self.run_id, "task_id": self.task.task_id, "domain": self.task.domain,
            "task_flags": self.task.flags, "user_prompt": self.task.user_prompt,
            "passed": self.passed, "checks_passed": sum(c.passed for c in self.checks), "checks_total": len(self.checks),
            "checks": [c.to_dict() for c in self.checks], "answer": self.answer, "error": self.error,
            "steps": max([c["turn"] for c in self.calls] or [0]), "tool_calls": len(self.calls),
            "tool_errors": sum(not c["ok"] for c in self.calls), "calls": self.calls,
            "tokens": tokens, "usage": self.usage, "transcript": self.transcript, "ms": self.elapsed_ms,
        }
