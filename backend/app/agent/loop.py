"""Agent 一“轮”：用户说一句话，pi 调若干次工具直到给出回答。

Agent 循环只有一套，在 pi-agent（TypeScript）里；后端只管环境：建库、执行工具、判分、存记录。
pi 执行工具时回调后端 /internal/tools/{name}，后端靠 ACTIVE[run_id] 找回这次运行的 Episode。

评测时每道题一轮：system = 题目自带的领域规则，user = 题目指令，工具 = selected_tools 减去 restricted_tools，
最多 agent_max_steps（50）步，最后一步不给工具逼模型收尾——与官方 ReAct 基线一致，分数可以和论文直接比。
对话时一个会话多轮：pi 不存状态，每轮返回完整消息，下一轮作为 history 原样传回。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

from app.agent.episode import ACTIVE, Episode
from app.agent.pi import PiRuntime
from app.config import Settings
from app.llm import ModelOption


@dataclass
class TurnResult:
    answer: str = ""
    error: str = ""
    usage: list[dict[str, int]] = field(default_factory=list)
    transcript: list[dict[str, Any]] = field(default_factory=list)   # 本轮新增：用户这句 + 模型和工具的消息
    messages: list[dict[str, Any]] = field(default_factory=list)     # 本轮结束时 pi 的完整上下文


async def run_turn(ep: Episode, settings: Settings, pi: PiRuntime, model: ModelOption, *, system_prompt: str,
                   prompt: str, history: Optional[list[dict[str, Any]]] = None) -> TurnResult:
    if not pi.enabled:
        return TurnResult(error="pi runtime not configured (PI_AGENT_URL / INTERNAL_API_TOKEN)")
    ACTIVE[ep.run_id] = ep
    try:
        res = await pi.run_loop(run_id=ep.run_id, system_prompt=system_prompt, prompt=prompt,
                                tools=ep.tool_schemas(), max_steps=settings.agent_max_steps,
                                timeout=settings.agent_timeout, model=model, history=history,
                                on_event=_relay(ep))
    finally:
        ACTIVE.pop(ep.run_id, None)
    if res.error:  # 库可能已经被改过，不在同一个库上重跑
        return TurnResult(error=res.error, usage=res.usage, messages=list(history or []))
    return TurnResult(res.output.strip(), "", res.usage, res.transcript, res.messages)


def _relay(ep: Episode):
    """pi 的进度事件转给前端：step_start / text / step_end，usage 换成后端的字段名。"""
    def relay(ev: dict[str, Any]) -> None:
        u = ev.get("usage")
        if isinstance(u, dict):
            ev = {**ev, "usage": {"prompt": u.get("prompt", 0), "cache_read": u.get("cacheRead", 0),
                                  "output": u.get("output", 0)}}
        ep.notify(ev)
    return relay


async def run_agent(ep: Episode, settings: Settings, pi: PiRuntime, model: ModelOption) -> None:
    """评测：一道题一轮，结果记到 Episode 上。"""
    r = await run_turn(ep, settings, pi, model, system_prompt=ep.task.system_prompt, prompt=ep.task.user_prompt)
    ep.answer, ep.usage, ep.transcript = r.answer, r.usage, r.transcript
    ep.error = ep.error or r.error
