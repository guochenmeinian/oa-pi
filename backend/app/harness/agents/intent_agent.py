"""Intent Agent：意图识别 / 部门路由 / 用户身份 / 是否需要跨部门。"""
from __future__ import annotations

from typing import Any

from app.harness.base import Intent
from app.llm.client import ChatMessage, LLMClient
from app.storage.store import DataStore
from app.utils.logging import get_logger
from app.integrations.pi_runtime import PiAgentRuntimeClient
from app.oa.departments import match_departments

logger = get_logger(__name__)

INTENT_PROMPT = """Classify an employee's question for the company's internal assistant.

Return JSON only:
{{
  "type": "regulation_consult|process_guide|deadline_query|complaint|chitchat|other",
  "depts": ["dept_id"],
  "user_role": "employee|manager|admin",
  "entities": {{}},
  "needs_cross_dept": false,
  "confidence": 0.0
}}
- depts: handbook department ids from the list below; ["dept_all"] if unsure.
- entities: key entities, e.g. {{"matter": "parental leave", "country": "Brazil"}}.
- needs_cross_dept: true when the answer needs policies from more than one department.

Departments: {departments}
Employee profile: {profile}
Question: {query}
"""

INTENT_SYSTEM = "You classify employee questions precisely and return strict JSON."


class IntentAgent:
    def __init__(
        self, llm: LLMClient, store: DataStore, pi_runtime: PiAgentRuntimeClient | None = None,
        timeout: float = 1.0,
    ) -> None:
        self.llm = llm
        self.store = store
        self.pi_runtime = pi_runtime
        self.timeout = timeout

    async def infer(self, query: str, user_id: str = "", memory_context: str = "") -> Intent:
        departments = await self.store.list_departments()
        dept_desc = ", ".join(f"{d['_id']}({d.get('name', '')})" for d in departments) or "dept_all(general)"
        profile = await self.store.get_user_profile(user_id) or {}
        profile_text = memory_context or str(profile)[:500]

        try:
            prompt = INTENT_PROMPT.format(departments=dept_desc, profile=profile_text[:2000], query=query)
            data = None
            if self.pi_runtime is not None:
                data = await self.pi_runtime.run_json(
                    "intent", INTENT_SYSTEM, prompt,
                    timeout_seconds=self.timeout,
                )
            if not isinstance(data, dict):
                messages = [
                    ChatMessage.system(INTENT_SYSTEM),
                    ChatMessage.user(prompt),
                ]
                data = await self.llm.complete_json(messages, temperature=0.0)
            intent = Intent.from_dict(data)
        except Exception as exc:  # noqa: BLE001
            logger.warning("意图识别 LLM 失败(%s)，使用关键词回退", exc)
            intent = self._keyword_fallback(query)

        # 规范化：确保 dept 有效
        valid_depts = {d["_id"] for d in departments}
        if not intent.depts or (len(intent.depts) == 1 and intent.depts[0] == "dept_all"):
            intent.depts = sorted(valid_depts) if valid_depts else ["dept_all"]
        intent.depts = [d for d in intent.depts if d in valid_depts or d == "dept_all"] or ["dept_all"]
        return intent

    @staticmethod
    def _keyword_fallback(query: str) -> Intent:
        """无 LLM 时的关键词规则回退。"""
        depts, _ = match_departments(query)
        intent_type = "other"
        q = query.lower()
        if any(k in q for k in ["截止", "什么时候", "最晚", "deadline", "when", "by when", "due"]):
            intent_type = "deadline_query"
        elif any(k in q for k in ["怎么办", "如何", "流程", "怎么办理", "步骤", "how do i", "how to", "process", "steps"]):
            intent_type = "process_guide"
        elif any(k in q for k in ["投诉", "举报", "complaint", "report a"]):
            intent_type = "complaint"
        elif any(k in q for k in ["你好", "谢谢", "在吗", "hello", "thanks"]):
            intent_type = "chitchat"
        elif depts:
            intent_type = "regulation_consult"
        return Intent(
            type=intent_type,
            depts=depts or ["dept_all"],
            needs_cross_dept=len(depts) > 1,
            confidence=0.6,
            raw={"fallback": True},
        )
