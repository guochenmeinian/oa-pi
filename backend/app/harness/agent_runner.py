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
from app.llm import usage
from app.harness.toolkit import ToolRun
from app.llm.client import LLMClient
from app.utils.logging import get_logger

logger = get_logger(__name__)

MAX_STEPS = 10  # load_skill + 查询 + prepare_* + 作答
TOOL_EVIDENCE_CHARS = 6000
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
    run.turn_offset = run.turn  # 重写时轮次接着数
    phase = "rewrite" if run.transcript else "agent"
    with usage.scope(source=phase):
        return await _run_agent(llm, run, system_prompt, messages, pi_runtime, max_steps, timeout_seconds, phase, specs)


async def _run_agent(llm: LLMClient, run: ToolRun, system_prompt: str, messages: list[dict[str, Any]], pi_runtime: Any,
                     max_steps: int, timeout_seconds: float, phase: str, specs: list[toolkit.ToolSpec]) -> AgentResult:
    try:
        if pi_runtime is not None and getattr(pi_runtime, "enabled", False):
            meta: dict[str, Any] = {}
            content = await pi_runtime.run_agent(
                run_id=run.run_id, system_prompt=system_prompt, messages=messages,
                tools=toolkit.agent_tool_schemas(run), max_steps=max_steps,
                timeout_seconds=timeout_seconds, meta=meta,
            )
            if content is not None:
                run.usage += [{"phase": phase, **u} for u in meta.get("usage") or []]
                run.transcript.append({"phase": phase, "runtime": "pi", "messages": meta.get("transcript") or []})
                return AgentResult(content=content, runtime="pi", steps=len(run.calls))
            logger.info("pi runtime unavailable, running the agent loop natively")
        result = await _python_loop(llm, run, system_prompt, messages, specs, max_steps, phase)
        run.transcript.append({"phase": phase, "runtime": "python",
                               "messages": [_item(m) for m in result.messages if m.get("role") != "system"]})
        return result
    finally:
        ACTIVE_RUNS.pop(run.run_id, None)


async def _python_loop(
    llm: LLMClient, run: ToolRun, system_prompt: str, messages: list[dict[str, Any]],
    specs: list[toolkit.ToolSpec], max_steps: int, phase: str = "agent",
) -> AgentResult:
    convo: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}, *messages]
    for step in range(1, max_steps + 1):
        # 每一步重新计算可见工具：load_skill 之后解锁的业务工具从下一步开始出现
        schemas = [{"type": "function", "function": f} for f in toolkit.agent_tool_schemas(run)]
        run.begin_turn(run.turn_offset + step, tools=[f["function"]["name"] for f in schemas] if step < max_steps else [])
        # 最后一步不再给工具，迫使模型基于已有结果作答
        reply = await llm.chat(convo, tools=schemas if step < max_steps else None, temperature=0.1)
        if reply.get("usage"):
            run.usage.append({"phase": phase, **reply["usage"]})
        calls = reply.get("tool_calls") or []
        if not calls:
            convo.append({"role": "assistant", "content": reply.get("content") or ""})
            return AgentResult(content=reply.get("content", "").strip(), runtime="python", steps=step, messages=convo)
        convo.append({"role": "assistant", "content": reply.get("content") or None, "tool_calls": calls})
        for call in calls:
            fn = call.get("function") or {}
            name = fn.get("name", "")
            result = await toolkit.execute(run, name, fn.get("arguments") or "{}")
            limit = toolkit.SKILL_RESULT_CHARS if name == "load_skill" else toolkit.MAX_RESULT_CHARS
            convo.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": toolkit.dump(result, limit)})
    return AgentResult(content="", runtime="python", steps=max_steps, error="step budget exhausted", messages=convo)


def _item(m: dict[str, Any]) -> dict[str, Any]:
    """OpenAI 格式消息 → 与 pi transcript 相同的结构。"""
    if m.get("role") == "assistant":
        calls = [{"name": (c.get("function") or {}).get("name", ""),
                  "args": _loads((c.get("function") or {}).get("arguments"))} for c in m.get("tool_calls") or []]
        return {"role": "assistant", "text": m.get("content") or "", **({"toolCalls": calls} if calls else {})}
    if m.get("role") == "tool":
        return {"role": "tool", "text": m.get("content") or ""}
    return {"role": m.get("role", ""), "text": m.get("content") or ""}


def _loads(v: Any) -> Any:
    try:
        return json.loads(v) if isinstance(v, str) else (v or {})
    except json.JSONDecodeError:
        return v


def usage_summary(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """一次回答的 token 汇总：调用次数、输入 / 命中缓存 / 输出 token、命中率。"""
    prompt = sum(int(r.get("prompt") or 0) for r in rows)
    hit = sum(int(r.get("cache_read") or 0) for r in rows)
    return {"calls": len(rows), "prompt": prompt, "cache_read": hit, "output": sum(int(r.get("output") or 0) for r in rows),
            "hit_rate": round(hit / prompt, 3) if prompt else None}


def history_messages(history: list[dict[str, Any]], limit: int = 6, max_older: int = 16) -> list[dict[str, Any]]:
    """会话历史转成对话消息（本轮问题由调用方追加）。
    最近 limit 条保留原文；更早的也留在对话里（用户原话完整、回答截到 160 字），
    这样聊长了模型仍知道会话最初在问什么，而 token 只多一点。"""
    msgs = [m for m in history if m.get("role") in {"user", "assistant"} and m.get("content")]
    recent, older = msgs[-limit:], msgs[:-limit][-max_older:]
    out = []
    for m in older:
        text = " ".join(str(m["content"]).split())
        if m["role"] == "assistant" and len(text) > 160:
            text = text[:160] + "…（已截断）"
        out.append({"role": m["role"], "content": text[:600]})
    out += [{"role": m["role"], "content": str(m["content"])[:1500]} for m in recent]
    return out


def describe_calls(run: ToolRun) -> list[dict[str, Any]]:
    """Tool call log for the API response / trace (arguments are kept, results are not)."""
    return [{"tool": c["tool"], "args": c["args"], "status": c["status"], "ms": c["ms"], "turn": c.get("turn", 0)}
            for c in run.calls]


def tool_evidence(run: ToolRun) -> list[dict[str, Any]]:
    """Personal-data tool results rendered as pseudo-chunks so the verifier can check numbers against them."""
    # 证据要和模型看到的一样完整：截短后校验器会把截掉部分里的数字判成"编造"（例如预算的后几类、团队成员）
    return [{"label": f"T{i}", "content": f"Result of {r['tool']}({json.dumps(r['args'], ensure_ascii=False)}): "
                        f"{toolkit.dump(r['result'], TOOL_EVIDENCE_CHARS)}"} for i, r in enumerate(run.tool_results, start=1)]
