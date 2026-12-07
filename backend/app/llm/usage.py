"""每次模型调用的 token 记账（llm_calls 集合）。

在传输层记录：Python 的 LLMClient 和 pi_runtime 两条通道各记一次，所以无论是 agent、核对、记忆抽取还是入库，
所有调用都会进来。归属信息（会话、用户、环节、实验变体）通过 ContextVar 传递，调用方不用改签名：

    with usage.scope(source="verify"):
        await llm.complete_json(...)

没有显式 source 时，按调用栈里第一个 app.* 业务模块推断（例如 app.memory.user_semantic → memory）。
"""
from __future__ import annotations

import sys
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from typing import Any, Iterator, Optional

from app.utils.logging import get_logger

logger = get_logger(__name__)

SCOPE: ContextVar[dict[str, Any]] = ContextVar("llm_usage_scope", default={})
_store: Any = None

# 调用栈模块 → 来源（没有显式 scope 时用）
MODULE_SOURCES = (
    ("app.harness.agents.verifier", "verify"), ("app.harness.agents.query_rewriter", "query_rewrite"),
    ("app.harness.agents.intent", "intent"), ("app.harness.agents.answer", "answer_legacy"),
    ("app.harness.agents.dept_router", "route"), ("app.harness", "agent"),
    ("app.memory", "memory"), ("app.loop", "loop"), ("app.review", "review"),
    ("app.pipeline", "ingest"), ("scripts", "script"),
)


def configure(store: Any) -> None:
    global _store
    _store = store


@contextmanager
def scope(**fields: Any) -> Iterator[None]:
    token = SCOPE.set({**SCOPE.get(), **{k: v for k, v in fields.items() if v is not None}})
    try:
        yield
    finally:
        SCOPE.reset(token)


def _infer_source() -> str:
    f = sys._getframe(2)
    while f is not None:
        mod = f.f_globals.get("__name__", "")
        if not mod.startswith(("app.llm", "app.integrations", "app.utils")) and mod.startswith(("app.", "scripts")):
            return next((src for prefix, src in MODULE_SOURCES if mod.startswith(prefix)), mod.split(".")[1])
        f = f.f_back
    return "other"


async def record(usage: Optional[dict[str, Any]], *, runtime: str, model: str = "", source: str = "") -> None:
    """usage: {"prompt", "cache_read", "output"}。记账失败只打日志，不影响业务。"""
    if _store is None or not usage or not (usage.get("prompt") or usage.get("output")):
        return
    sc = SCOPE.get()
    doc = {
        "_id": "llm_" + uuid.uuid4().hex, "created_at": datetime.now(timezone.utc).isoformat(),
        "source": sc.get("source") or source or _infer_source(), "runtime": runtime, "model": model,
        "prompt": int(usage.get("prompt") or 0), "cache_read": int(usage.get("cache_read") or 0),
        "output": int(usage.get("output") or 0),
        "session_id": sc.get("session_id", ""), "user_id": sc.get("user_id", ""), "variant": sc.get("variant"),
    }
    try:
        await _store.upsert("llm_calls", doc)
    except Exception as exc:  # noqa: BLE001
        logger.debug("记录 token 用量失败: %s", exc)
