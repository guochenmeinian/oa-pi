"""Verifier Agent：答案校验（引用支撑 / 与原文矛盾 / 遗漏 / 格式），不通过打回重写。"""
from __future__ import annotations

from typing import Any, Optional

from app.prompts import load_prompt
from app.llm import usage
from app.harness.base import Answer, VerificationResult
from app.llm.client import ChatMessage, LLMClient
from app.utils.logging import get_logger
from app.integrations.pi_runtime import PiAgentRuntimeClient

logger = get_logger(__name__)

VERIFY_PROMPT = load_prompt("verifier/prompt")

VERIFY_SYSTEM = load_prompt("verifier/system")


class VerifierAgent:
    def __init__(
        self, llm: LLMClient, pi_runtime: PiAgentRuntimeClient | None = None, timeout: float = 3.0,
    ) -> None:
        self.llm = llm
        self.pi_runtime = pi_runtime
        self.timeout = timeout

    async def verify(self, query: str, answer: Answer, chunks: list[dict[str, Any]],
                     usage_sink: Optional[list[dict[str, Any]]] = None) -> VerificationResult:
        if not chunks:
            return VerificationResult(passed=True, score=0.9, issues=[])
        if (answer.verification or {}).get("mode") == "extractive":
            # 原文摘录没有可校验的推理；放行但不给分，前端显示"未校验"
            return VerificationResult(passed=True, score=0.0, issues=["未配置对话模型：原文摘录，未经校验"])
        # 手册片段截到 700 字；工具结果（T#）要完整，否则截掉部分里的数字会被判成"编造"
        chunks_text = "\n\n".join(
            f"[{c.get('label') or i + 1}] "
            f"{c.get('content', '')[:6000 if str(c.get('label', '')).startswith('T') else 700]}"
            for i, c in enumerate(chunks[:10]))
        with usage.scope(source="verify"):
            return await self._verify(query, answer, chunks, chunks_text, usage_sink)

    async def _verify(self, query: str, answer: Answer, chunks: list[dict[str, Any]], chunks_text: str,
                      usage_sink: Optional[list[dict[str, Any]]]) -> VerificationResult:
        try:
            prompt = VERIFY_PROMPT.format(chunks=chunks_text, answer=answer.content, query=query)
            data = None
            if self.pi_runtime is not None:
                meta: dict[str, Any] = {}
                data = await self.pi_runtime.run_json(
                    "verify", VERIFY_SYSTEM, prompt,
                    timeout_seconds=self.timeout, meta=meta,
                )
                if usage_sink is not None:
                    usage_sink += [{"phase": "verify", **u} for u in meta.get("usage") or []]
            if not isinstance(data, dict):
                messages = [ChatMessage.system(VERIFY_SYSTEM), ChatMessage.user(prompt)]
                data = await self.llm.complete_json(messages, temperature=0.0)
            return VerificationResult.from_dict(data)
        except Exception as exc:  # noqa: BLE001
            logger.warning("答案校验 LLM 失败(%s)，使用启发式校验", exc)
            return self._heuristic(answer, chunks)

    @staticmethod
    def _heuristic(answer: Answer, chunks: list[dict[str, Any]]) -> VerificationResult:
        issues: list[str] = []
        if "未找到明确规定" in answer.content and not answer.citations:
            return VerificationResult(passed=True, score=0.8, issues=[])
        if not answer.citations:
            issues.append("答案缺少引用来源")
        if not answer.content.strip():
            issues.append("答案为空")
        score = 1.0 - 0.3 * len(issues)
        return VerificationResult(passed=len(issues) == 0, score=max(score, 0.0), issues=issues)
