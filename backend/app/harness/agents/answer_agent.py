"""Answer Agent：基于检索 chunks 生成带引用的答案，遵守 Rules 硬约束。"""
from __future__ import annotations

import re
from typing import Any, Optional

from app.harness.base import Answer, Citation, Intent
from app.llm.client import ChatMessage, LLMClient
from app.utils.logging import get_logger
from app.integrations.pi_runtime import PiAgentRuntimeClient

logger = get_logger(__name__)

CITE_MARK = re.compile(r"\[(?:来源|Source\s*)(\d+)\]", re.I)
REFUSAL = re.compile(r"未找到明确规定|未找到可靠依据|no (?:clear|explicit) (?:rule|policy|provision)|"
                     r"(?:could|did) not find (?:it|this|anything) in the handbook|"
                     r"(?:手册|制度)[^。\n]{0,12}(?:没有|没|未)(?:找到|查到|覆盖)", re.I)

ANSWER_PROMPT = """You are the company's internal OA assistant. Answer the employee's question \
using only the handbook passages below.

## Mandatory rules
{rules}

## Answer rules
- Use only the passages. If they do not answer the question, reply exactly "根据现有制度文件未找到明确规定" \
(or "No explicit policy found in the handbook" for English questions) and cite nothing.
- When rules differ by country or legal entity, answer for the employee's country/entity from the profile; \
if the passages do not cover it, say so.
- Amounts, days and percentages must match the passages exactly.
- After each key statement, cite the passage number like [Source 1].
- Reply in the language of the question, concise, with a short list when helpful.

## Passages
{chunks}

Question: {query}
"""

ANSWER_SYSTEM = "You answer employee policy questions strictly from the cited handbook passages."


class AnswerAgent:
    def __init__(
        self, llm: LLMClient, store, pi_runtime: PiAgentRuntimeClient | None = None,
        timeout: float = 5.0,
    ) -> None:
        self.llm = llm
        self.store = store
        self.pi_runtime = pi_runtime
        self.timeout = timeout

    async def generate(
        self,
        query: str,
        chunks: list[dict[str, Any]],
        rules: list[dict[str, Any]] | None = None,
        intent: Optional[Intent] = None,
        user_prefs: Optional[dict[str, Any]] = None,
        extra_instructions: str = "",
        memory_context: str = "",
    ) -> Answer:
        rules = rules or []
        rules_text = "\n".join(f"- {r.get('content', '')}" for r in rules) or "- Always cite the source passage."
        if extra_instructions:
            rules_text += "\n" + extra_instructions
        if memory_context:
            rules_text += ("\nBackground memory (context and style only — never a policy fact or a source):\n"
                           + memory_context[:2400])
        if not chunks:
            return Answer(content="根据现有制度文件未找到明确规定，建议咨询相关部门。", citations=[], dept_ids=[])

        chunks_text, citations = self._format_chunks(chunks)
        try:
            prompt = ANSWER_PROMPT.format(rules=rules_text, chunks=chunks_text, query=query)
            content = None
            if self.pi_runtime is not None:
                content = await self.pi_runtime.run_text(
                    "answer", ANSWER_SYSTEM, prompt,
                    timeout_seconds=self.timeout,
                )
            if not content:
                messages = [
                    ChatMessage.system(ANSWER_SYSTEM),
                    ChatMessage.user(prompt),
                ]
                content = await self.llm.complete(messages, temperature=0.2)
        except Exception as exc:  # noqa: BLE001
            logger.warning("答案生成 LLM 失败(%s)，回退为原文摘录", exc)
            content = self._fallback_answer(query, chunks)
            citations = self._cited(content, citations)
            dept_ids = sorted({c.dept_id for c in citations if c.dept_id})
            # 摘录不是生成的答案：标记 extractive，校验与前端都不会把它当作"已验证回答"
            return Answer(content=content, citations=citations, dept_ids=dept_ids, confidence=0.3,
                          verification={"mode": "extractive"})

        citations = self._cited(content, citations)
        dept_ids = sorted({c.dept_id for c in citations if c.dept_id})
        return Answer(content=content, citations=citations, dept_ids=dept_ids, confidence=0.7)

    @staticmethod
    def _cited(content: str, citations: list[Citation]) -> list[Citation]:
        """只保留答案里实际标注的来源；声明未找到规定的答案不带引用。"""
        if REFUSAL.search(content) and not CITE_MARK.search(content):
            return []
        used = {int(n) for n in CITE_MARK.findall(content)}
        if not used:
            return citations
        return [c for i, c in enumerate(citations, start=1) if i in used]

    def _format_chunks(self, chunks: list[dict[str, Any]]) -> tuple[str, list[Citation]]:
        lines: list[str] = []
        citations: list[Citation] = []
        for i, c in enumerate(chunks, start=1):
            lines.append(f"[Source {i}] {c.get('content', '')}")
            citations.append(
                Citation(
                    doc_id=c.get("doc_id", ""),
                    doc_title=c.get("doc_title", c.get("section_title", "")),
                    dept_id=c.get("dept_id", ""),
                    chunk_index=c.get("chunk_index", 0),
                    section_path=c.get("section_path", []),
                    snippet=c.get("content", "")[:200],
                )
            )
        return "\n\n".join(lines), citations

    @staticmethod
    def _fallback_answer(query: str, chunks: list[dict[str, Any]]) -> str:
        """无 LLM 时的原文摘录：从每条证据里挑与问题实词重叠最多的句子，按重叠度排序，最多 3 条。"""
        from app.retrieval.relevance import terms  # noqa: PLC0415

        q_terms = terms(query)
        picks: list[tuple[int, int, str]] = []
        for i, c in enumerate(chunks, start=1):
            sentences = re.split(r"(?<=[.!?。！？])\s+|\n+", c.get("content", ""))
            scored = [(len(q_terms & terms(x)), x.strip()) for x in sentences if len(x.strip()) > 20]
            if scored:
                hit, sent = max(scored, key=lambda t: t[0])
                if hit:
                    picks.append((hit, i, sent.replace("**", "")[:300]))
        picks.sort(key=lambda t: (-t[0], t[1]))
        if not picks:
            return "根据现有制度文件未找到明确规定，建议咨询相关部门。"
        lines = ["（未配置对话模型，以下为制度原文摘录，未经生成与校验）"]
        lines += [f"[来源{i}] {sent}" for _, i, sent in picks[:3]]
        return "\n".join(lines)
