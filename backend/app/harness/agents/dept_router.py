"""Dept Router（自动部门路由 Agent）：把员工问题匹配到最符合的部门。

策略：关键词精确匹配（快速、可解释）→ LLM 语义路由（兜底）→ 全部部门。
返回路由结果（dept_ids / matched_by / confidence / reasons / dept_names），
供前端展示"已自动路由到 XX 部门"。
"""
from __future__ import annotations

from typing import Any

from app.llm.client import ChatMessage, LLMClient
from app.oa.departments import match_departments
from app.storage.store import DataStore
from app.utils.logging import get_logger

logger = get_logger(__name__)

ROUTE_PROMPT = """Pick the handbook department(s) whose policies best answer this employee question.
Return JSON only: {{"depts": ["dept_id"], "confidence": 0.0, "reason": "short reason"}}

Departments: {departments}
Question: {query}
"""


class DeptRouter:
    """自动部门路由：员工问题 → 最匹配的部门。"""

    def __init__(self, llm: LLMClient, store: DataStore) -> None:
        self.llm = llm
        self.store = store

    async def route(self, query: str, use_llm: bool = True) -> dict[str, Any]:
        departments = await self.store.list_departments()
        dept_names = {d["_id"]: d.get("name", d["_id"]) for d in departments}
        valid = set(dept_names)

        # 1) 关键词精确匹配（快速、可解释）
        matched, reasons = self._keyword_match(query, valid)
        if matched:
            return self._result(matched, "keyword", min(0.95, 0.6 + 0.1 * len(matched)), reasons, dept_names)

        # 2) LLM 语义路由（关键词未命中时；Agent 路径只要关键词提示，不额外调模型）
        if not use_llm:
            return self._result([], "none", 0.0, [], dept_names)
        try:
            dept_desc = ", ".join(f"{d['_id']}({d.get('name', '')})" for d in departments) or "dept_all(general)"
            data = await self.llm.complete_json(
                [ChatMessage.system("You route employee questions to handbook departments and return strict JSON."), ChatMessage.user(ROUTE_PROMPT.format(departments=dept_desc, query=query))],
                temperature=0.0,
            )
            depts = [d for d in (data.get("depts") or []) if d in valid]
            if depts:
                return self._result(depts, "llm", float(data.get("confidence", 0.7)), [data.get("reason", "")], dept_names)
        except Exception as exc:  # noqa: BLE001
            logger.warning("部门路由 LLM 失败(%s)，回退全部部门", exc)

        # 3) 全部部门（未命中）
        return self._result([], "all", 0.3, ["未匹配到特定部门，检索全部部门"], dept_names)

    @staticmethod
    def _keyword_match(query: str, valid: set[str]) -> tuple[list[str], list[str]]:
        matched, hits = match_departments(query, valid)
        return matched, [f"命中关键词「{hits[d][0]}」" for d in matched]

    @staticmethod
    def _result(dept_ids: list[str], matched_by: str, confidence: float, reasons: list[str], dept_names: dict[str, str]) -> dict[str, Any]:
        return {
            "dept_ids": dept_ids,
            "dept_names": [dept_names.get(d, d) for d in dept_ids],
            "matched_by": matched_by,
            "confidence": round(float(confidence), 2),
            "reasons": reasons,
        }
