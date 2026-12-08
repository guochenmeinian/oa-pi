"""跑一道题并保存记录（API 的单题运行和评测脚本都经这里）。"""
from __future__ import annotations

import time
from typing import Any, Optional

import httpx

from app.agent.episode import Emit, Episode
from app.agent.loop import run_agent
from app.agent.pi import PiRuntime
from app.config import Settings
from app.gym.tasks import Task
from app.llm import ModelOption
from app.log import get_logger
from app.runs import RunStore

logger = get_logger(__name__)


async def run_task(task: Task, settings: Settings, option: ModelOption, pi: PiRuntime, *,
                   emit: Optional[Emit] = None, tag: str = "", store: Optional[RunStore] = None,
                   http: Optional[httpx.AsyncClient] = None) -> dict[str, Any]:
    """完整跑一道题，返回运行记录（给了 store 就同时保存）。异常不外抛，记在 record["error"]。"""
    ep = Episode(task=task, emit=emit, http=http)
    try:
        await ep.setup()
        await run_agent(ep, settings, pi, option)
        await ep.verify()
    except Exception as exc:  # noqa: BLE001
        logger.exception("run %s failed", ep.run_id)
        ep.error = ep.error or f"{type(exc).__name__}: {exc}"[:500]
    finally:
        await ep.teardown()
    if ep.error:
        ep.notify({"type": "error", "message": ep.error})
    rec = {**ep.record(), "model": option.id, "cost": option.cost(ep.usage), "tag": tag,
           "created_at": time.strftime("%Y-%m-%dT%H:%M:%S")}
    if store is not None:
        store.save(rec)
    ep.notify({"type": "result", "record": {k: v for k, v in rec.items() if k not in {"transcript", "calls", "usage"}}})
    return rec
