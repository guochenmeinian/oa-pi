"""Verifier Agent：答案校验（引用支撑 / 与原文矛盾 / 遗漏 / 格式），不通过打回重写。"""
from __future__ import annotations

from typing import Any

from app.harness.base import Answer, VerificationResult
from app.llm.client import ChatMessage, LLMClient
from app.utils.logging import get_logger
from app.integrations.pi_runtime import PiAgentRuntimeClient

logger = get_logger(__name__)

VERIFY_PROMPT = """Check an assistant's answer against the evidence it was given. Return JSON only:
{{"passed": true, "score": 0.0, "issues": ["issue 1"]}}

Fail the answer (passed=false) if any of these hold:
1. A key statement is not supported by the evidence, or the evidence is unrelated to the question yet the answer
   gives a specific rule.
2. A number (amount, days, percentage, date, currency) differs from the evidence or contradicts it.
3. It omits information from the evidence that is essential to answer the question.
4. A citation points at evidence that does not say what the answer claims.
Pass it if it clearly states the handbook does not cover the question and cites nothing.
Evidence labels ([S1], [Source 1], [T1]) are only identifiers; do not fail an answer for citation formatting.
Write issues in English, one short sentence each; empty list if none.

Evidence:
{chunks}

Answer:
{answer}

Question: {query}
"""

VERIFY_SYSTEM = "You are a strict fact checker for answers grounded in company policy and HR records."


class VerifierAgent:
    def __init__(
        self, llm: LLMClient, pi_runtime: PiAgentRuntimeClient | None = None, timeout: float = 3.0,
    ) -> None:
        self.llm = llm
        self.pi_runtime = pi_runtime
        self.timeout = timeout

    async def verify(self, query: str, answer: Answer, chunks: list[dict[str, Any]]) -> VerificationResult:
        if not chunks:
            return VerificationResult(passed=True, score=0.9, issues=[])
        if (answer.verification or {}).get("mode") == "extractive":
            # 原文摘录没有可校验的推理；放行但不给分，前端显示"未校验"
            return VerificationResult(passed=True, score=0.0, issues=["未配置对话模型：原文摘录，未经校验"])
        chunks_text = "\n\n".join(f"[{c.get('label') or i + 1}] {c.get('content', '')[:700]}"
                                  for i, c in enumerate(chunks[:10]))
        try:
            prompt = VERIFY_PROMPT.format(chunks=chunks_text, answer=answer.content, query=query)
            data = None
            if self.pi_runtime is not None:
                data = await self.pi_runtime.run_json(
                    "verify", VERIFY_SYSTEM, prompt,
                    timeout_seconds=self.timeout,
                )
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
