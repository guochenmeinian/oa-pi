"""对话：用一道 EnterpriseOps-Gym 题目的原样配置和 Agent 多轮对话。

一个会话 = 一道题（task_id + mode）+ 一个专属的库。开会话时按题目的 gym_servers_config 建库，
工具 = 这个 mode 下的 selected_tools − restricted_tools，system prompt 用题目自带的；输入框预填 user_prompt。
之后每说一句话就是一轮：pi 带着之前的完整上下文（history）调工具、回答。随时可以跑题目的 verifiers。

会话存成 data/chats/<id>.json。库只在后端进程里活着：后端重启后旧会话只能看，要继续得先“重置环境”。
"""
from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import httpx

from app.agent.episode import Emit, Episode
from app.agent.loop import run_turn
from app.agent.pi import PiRuntime
from app.config import Settings
from app.gym.tasks import MODES, Task, get_task, seed_name, task_user, user_of
from app.llm import ModelOption
from app.log import get_logger

logger = get_logger(__name__)


def _now() -> str:
    """带时区的时间，浏览器按本地时区显示。"""
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


CHAT_ID = re.compile(r"^[0-9a-f]{32}$")


class ChatError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


@dataclass
class Chat:
    id: str
    domain: str
    source: dict[str, str]              # {"task_id": ..., "mode": ...}
    title: str
    model: str
    system_prompt: str
    servers: list[dict[str, Any]]       # 每个服务的名字和种子库
    tools: list[str] = field(default_factory=list)
    draft: str = ""                     # 预填的 user_prompt
    messages: list[dict[str, Any]] = field(default_factory=list)   # 界面显示的对话
    history: list[dict[str, Any]] = field(default_factory=list)    # pi 的完整上下文
    checks: Optional[dict[str, Any]] = None                        # 最近一次检查
    user: Optional[dict[str, str]] = None                          # 题目里的用户身份（user_info / context）
    created_at: str = field(default_factory=_now)
    updated_at: str = ""

    def summary(self, live: bool) -> dict[str, Any]:
        return {"id": self.id, "title": self.title, "domain": self.domain, "source": self.source, "model": self.model, "user": self.user,
                "turns": sum(m["role"] == "user" for m in self.messages), "live": live,
                "created_at": self.created_at, "updated_at": self.updated_at or self.created_at}

    def public(self, live: bool) -> dict[str, Any]:
        d = {k: v for k, v in asdict(self).items() if k != "history"}
        return {**d, "live": live}


def _load(p: Path) -> Chat:
    d = json.loads(p.read_text(encoding="utf-8"))
    d.pop("env_id", None)                      # 旧版会话的字段
    if not d.get("user") and (t := get_task((d.get("source") or {}).get("task_id", ""))):
        d["user"] = task_user(t)               # 早于 user 字段的会话：从题目补上
    return Chat(**d)


class ChatManager:
    def __init__(self, root: Path, settings: Settings, pi: PiRuntime, http: Optional[httpx.AsyncClient] = None) -> None:
        self.root, self.settings, self.pi = root, settings, pi
        self.http = http                            # 测试注入；默认每个环境自己建 httpx 客户端
        self.live: dict[str, Episode] = {}          # 会话 id → 活着的环境
        self.locks: dict[str, asyncio.Lock] = {}

    # ------------------------------------------------------------------ 存取
    def _path(self, chat_id: str) -> Path:
        if not CHAT_ID.match(chat_id):
            raise ChatError(404, "chat not found")
        return self.root / f"{chat_id}.json"

    def get(self, chat_id: str) -> Chat:
        p = self._path(chat_id)
        if not p.exists():
            raise ChatError(404, "chat not found")
        return _load(p)

    def save(self, chat: Chat) -> None:
        chat.updated_at = _now()
        self.root.mkdir(parents=True, exist_ok=True)
        self._path(chat.id).write_text(json.dumps(asdict(chat), ensure_ascii=False, indent=1, default=str),
                                       encoding="utf-8")

    def list(self) -> list[dict[str, Any]]:
        out = []
        for p in self.root.glob("*.json") if self.root.exists() else []:
            try:
                c = _load(p)
            except (ValueError, TypeError):
                continue
            out.append(c.summary(c.id in self.live))
        return sorted(out, key=lambda c: c["updated_at"], reverse=True)

    def public(self, chat: Chat) -> dict[str, Any]:
        return chat.public(chat.id in self.live)

    # ------------------------------------------------------------------ 环境
    def _task_for(self, source: dict[str, str]) -> Task:
        t = get_task(source.get("task_id", ""), source.get("mode") or self.settings.gym_mode)
        if t is None:
            raise ChatError(404, "task not found")
        return t

    async def _start_env(self, chat_id: str, task: Task, emit: Optional[Emit] = None) -> Episode:
        ep = Episode(task=task, run_id=chat_id, emit=emit, http=self.http)
        try:
            await ep.setup()
        except Exception:
            await ep.teardown()
            raise
        ep.emit = None
        self.live[chat_id] = ep
        return ep

    async def _stop_env(self, chat_id: str) -> None:
        ep = self.live.pop(chat_id, None)
        if ep is not None:
            try:
                await ep.teardown()
            except Exception as exc:  # noqa: BLE001 —— 删库失败不影响会话本身
                logger.warning("teardown %s failed: %s", chat_id, exc)

    async def create(self, source: dict[str, str], model: ModelOption) -> Chat:
        source = {"task_id": source.get("task_id", ""), "mode": source.get("mode") or self.settings.gym_mode}
        if source["mode"] not in MODES:
            raise ChatError(400, f"unknown mode {source['mode']}")
        task = self._task_for(source)
        chat_id = uuid.uuid4().hex
        try:
            ep = await self._start_env(chat_id, task)
        except Exception as exc:  # noqa: BLE001
            raise ChatError(502, f"建库失败：{type(exc).__name__}: {exc}"[:400]) from exc
        chat = Chat(id=chat_id, domain=task.domain, source=source, model=model.id, title=task.user_prompt[:40],
                    system_prompt=task.system_prompt,
                    servers=[{"server": c["mcp_server_name"], "seed": seed_name(c), "user": user_of(c)}
                             for c in task.servers], user=task_user(task),
                    tools=sorted(ep.tools), draft=task.user_prompt)
        self.save(chat)
        return chat

    async def reset(self, chat_id: str) -> Chat:
        chat = self.get(chat_id)
        async with self._lock(chat_id):
            await self._stop_env(chat_id)
            try:
                ep = await self._start_env(chat_id, self._task_for(chat.source))
            except Exception as exc:  # noqa: BLE001
                raise ChatError(502, f"建库失败：{type(exc).__name__}: {exc}"[:400]) from exc
            chat.tools, chat.history, chat.checks = sorted(ep.tools), [], None
            chat.messages.append({"role": "event", "text": "已重置：重新建库，清空上下文",
                                  "at": _now()})
            self.save(chat)
        return chat

    async def delete(self, chat_id: str) -> None:
        p = self._path(chat_id)
        async with self._lock(chat_id):
            await self._stop_env(chat_id)
            p.unlink(missing_ok=True)
        self.locks.pop(chat_id, None)

    async def close_all(self) -> None:
        for chat_id in list(self.live):
            await self._stop_env(chat_id)

    def _lock(self, chat_id: str) -> asyncio.Lock:
        return self.locks.setdefault(chat_id, asyncio.Lock())

    # ------------------------------------------------------------------ 对话
    async def send(self, chat_id: str, text: str, model: ModelOption, emit: Emit) -> dict[str, Any]:
        """一轮：pi 带上下文跑完，把用户这句和回答写进会话。emit 收到 tool_start / tool_end / turn 事件。"""
        chat = self.get(chat_id)
        ep = self.live.get(chat_id)
        if ep is None:
            raise ChatError(409, "环境已失效（后端重启过），先重置环境")
        lock = self._lock(chat_id)
        if lock.locked():
            raise ChatError(409, "上一句还在运行")
        async with lock:
            now = _now()
            chat.messages.append({"role": "user", "text": text, "at": now})
            chat.draft = ""
            self.save(chat)
            ep.emit, ep.started, calls_before = emit, time.perf_counter(), len(ep.calls)
            try:
                r = await run_turn(ep, self.settings, self.pi, model, system_prompt=chat.system_prompt, prompt=text,
                                   history=chat.history or None)
            finally:
                ep.emit = None
            tokens = {k: sum(u.get(k, 0) for u in r.usage) for k in ("prompt", "cache_read", "output")}
            # transcript / usage / context 给"完整记录"用：模型这一轮实际看到和说的全部内容
            msg = {"role": "assistant", "text": r.answer, "error": r.error, "model": model.id,
                   "calls": ep.calls[calls_before:], "tokens": tokens, "cost": model.cost(r.usage),
                   "usage": r.usage, "transcript": r.transcript, "context": len(chat.history),
                   "ms": ep.elapsed_ms, "at": _now()}
            chat.messages.append(msg)
            chat.history, chat.model = r.messages, model.id
            self.save(chat)
            return msg

    async def check(self, chat_id: str) -> dict[str, Any]:
        """在当前库上跑这道题的 verifiers。"""
        chat = self.get(chat_id)
        ep = self.live.get(chat_id)
        if ep is None:
            raise ChatError(409, "环境已失效（后端重启过），先重置环境")
        async with self._lock(chat_id):
            checks = await ep.verify()
            chat.checks = {"passed": ep.passed, "checks": [c.to_dict() for c in checks],
                           "at": _now()}
            self.save(chat)
        return chat.checks
