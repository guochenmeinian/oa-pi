"""Function-calling agent loop.

The model decides which tools to call (toolkit.TOOLS filtered by the user's permissions), the loop executes them
and feeds results back until the model answers or the step budget runs out.

Two runtimes share the same tools and the same ToolRun (evidence bank + call log):
  - pi      : the TypeScript pi-agent service runs the loop; its tools call back POST /internal/tools/{name}
              with run_id, which resolves to the ToolRun registered here.
  - python  : the same loop implemented natively over LLMClient.chat (used when pi is disabled or fails).
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

from app.harness import toolkit
from app.harness.toolkit import ToolRun
from app.llm.client import LLMClient
from app.utils.logging import get_logger

logger = get_logger(__name__)

MAX_STEPS = 6
ACTIVE_RUNS: dict[str, ToolRun] = {}   # run_id -> ToolRun，供 pi 回调时找回权限上下文与证据库


@dataclass
class AgentResult:
    content: str
    runtime: str                      # pi | python
    steps: int = 0
    error: str = ""
    messages: list[dict[str, Any]] = field(default_factory=list)


async def run_agent(
    llm: LLMClient, run: ToolRun, system_prompt: str, messages: list[dict[str, Any]],
    *, pi_runtime: Any = None, max_steps: int = MAX_STEPS, timeout_seconds: float = 60.0,
) -> AgentResult:
    specs = toolkit.tools_for(run.scope, run.ctx)
    ACTIVE_RUNS[run.run_id] = run
    try:
        if pi_runtime is not None and getattr(pi_runtime, "enabled", False):
            content = await pi_runtime.run_agent(
                run_id=run.run_id, system_prompt=system_prompt, messages=messages,
                tools=[t.openai_schema()["function"] for t in specs], max_steps=max_steps,
                timeout_seconds=timeout_seconds,
            )
            if content is not None:
                return AgentResult(content=content, runtime="pi", steps=len(run.calls))
            logger.info("pi runtime unavailable, running the agent loop natively")
        return await _python_loop(llm, run, system_prompt, messages, specs, max_steps)
    finally:
        ACTIVE_RUNS.pop(run.run_id, None)


async def _python_loop(
    llm: LLMClient, run: ToolRun, system_prompt: str, messages: list[dict[str, Any]],
    specs: list[toolkit.ToolSpec], max_steps: int,
) -> AgentResult:
    convo: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}, *messages]
    schemas = [t.openai_schema() for t in specs]
    for step in range(1, max_steps + 1):
        # 最后一步不再给工具，迫使模型基于已有结果作答
        reply = await llm.chat(convo, tools=schemas if step < max_steps else None, temperature=0.1)
        calls = reply.get("tool_calls") or []
        if not calls:
            return AgentResult(content=reply.get("content", "").strip(), runtime="python", steps=step, messages=convo)
        convo.append({"role": "assistant", "content": reply.get("content") or None, "tool_calls": calls})
        for call in calls:
            fn = call.get("function") or {}
            result = await toolkit.execute(run, fn.get("name", ""), fn.get("arguments") or "{}")
            convo.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": toolkit.dump(result)})
    return AgentResult(content="", runtime="python", steps=max_steps, error="step budget exhausted", messages=convo)


def history_messages(history: list[dict[str, Any]], limit: int = 6) -> list[dict[str, Any]]:
    """Recent conversation turns as chat messages (the current user message is appended by the caller)."""
    out = []
    for m in history[-limit:]:
        if m.get("role") in {"user", "assistant"} and m.get("content"):
            out.append({"role": m["role"], "content": str(m["content"])[:1500]})
    return out


def describe_calls(run: ToolRun) -> list[dict[str, Any]]:
    """Tool call log for the API response / trace (arguments are kept, results are not)."""
    return [{"tool": c["tool"], "args": c["args"], "status": c["status"], "ms": c["ms"]} for c in run.calls]


def tool_evidence(run: ToolRun) -> list[dict[str, Any]]:
    """Personal-data tool results rendered as pseudo-chunks so the verifier can check numbers against them."""
    return [{"label": f"T{i}", "content": f"Result of {r['tool']}({json.dumps(r['args'], ensure_ascii=False)}): "
                        f"{toolkit.dump(r['result'])[:1500]}"} for i, r in enumerate(run.tool_results, start=1)]
