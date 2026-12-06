"""Hook Engine：事件响应（何时触发什么），运行时评估 + 进化更新。"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from app.harness.base import Intent
from app.storage.store import DataStore
from app.utils.logging import get_logger

logger = get_logger(__name__)

# 内置跨部门 Hook：一个问题常跨多个部门的制度，如搬迁涉及 People（流程）+ Total Rewards（薪酬地区系数），
# 报销电脑涉及 Finance（报销）+ IT（设备标准）。命中关键词就把对应部门加入检索范围。
CROSS_DEPT_MAP: dict[str, list[str]] = {
    "relocat": ["dept_people", "dept_total_rewards"],
    "parental leave": ["dept_people", "dept_total_rewards"],
    "offboarding": ["dept_people", "dept_it", "dept_security"],
    "laptop": ["dept_it", "dept_finance"],
    "equipment": ["dept_it", "dept_finance"],
    "travel": ["dept_finance", "dept_people"],
    "contract": ["dept_legal", "dept_finance"],
    "vendor": ["dept_finance", "dept_legal", "dept_security"],
    "搬迁": ["dept_people", "dept_total_rewards"],
    "育儿假": ["dept_people", "dept_total_rewards"],
    "离职": ["dept_people", "dept_it", "dept_security"],
    "电脑": ["dept_it", "dept_finance"],
    "出差": ["dept_finance", "dept_people"],
    "供应商": ["dept_finance", "dept_legal", "dept_security"],
}
DEFAULT_HOOKS = [
    {
        "_id": "hook_cross_dept",
        "name": "cross_dept_hook",
        "dept_id": "",
        "scope": "global",
        "trigger": {"keyword_any": list(CROSS_DEPT_MAP), "min_depts": 1},
        "action": {"type": "cross_dept_retrieval", "expand_depts": True, "dept_map": CROSS_DEPT_MAP},
        "confidence": 1.0,
        "status": "active",
        "auto_generated": False,
        "created_by": "system",
        "created_at": "",
    }
]


class HookEngine:
    def __init__(self, store: DataStore) -> None:
        self.store = store

    async def seed_defaults(self) -> None:
        now = datetime.now(timezone.utc).isoformat()
        for hook in DEFAULT_HOOKS:
            h = dict(hook)
            h["created_at"] = h["created_at"] or now
            existing = await self.store.get("hooks", h["_id"])
            if existing is None or existing.get("created_by") == "system":  # 内置 Hook 随代码更新，保留状态
                if existing:
                    h["status"], h["created_at"] = existing.get("status", h["status"]), existing.get("created_at", now)
                await self.store.upsert_hook(h)

    async def active_hooks(self, dept_id: Optional[str] = None) -> list[dict[str, Any]]:
        return await self.store.list_hooks(dept_id=dept_id, status="active")

    def evaluate(self, hooks: list[dict[str, Any]], query: str, intent: Intent) -> list[dict[str, Any]]:
        """返回命中的 hooks（触发条件满足）。"""
        matched: list[dict[str, Any]] = []
        for hook in hooks:
            trigger = hook.get("trigger", {})
            patterns = trigger.get("intent_patterns", []) + trigger.get("keyword_any", [])
            text = query.lower()
            if patterns and any(p.lower() in text for p in patterns):
                matched.append(hook)
        return matched

    async def apply(self, hooks: list[dict[str, Any]], intent: Intent, dept_ids: list[str]) -> list[str]:
        """应用 hook 动作（如扩展跨部门检索范围）。"""
        result = list(dept_ids)
        query = intent.raw.get("query", "").lower()
        for hook in hooks:
            action = hook.get("action", {})
            if action.get("type") == "cross_dept_retrieval" or action.get("expand_depts"):
                for kw, depts in (action.get("dept_map") or CROSS_DEPT_MAP).items():
                    if kw.lower() in query:
                        result += [d for d in depts if d not in result]
        return result

    async def register(self, hook: dict[str, Any], auto_activate: bool = False) -> None:
        hook["status"] = "active" if auto_activate else hook.get("status", "pending")
        hook.setdefault("auto_generated", True)
        hook.setdefault("created_at", datetime.now(timezone.utc).isoformat())
        await self.store.upsert_hook(hook)

    async def approve(self, hook_id: str) -> None:
        hook = await self.store.get("hooks", hook_id)
        if hook:
            hook["status"] = "active"
            await self.store.upsert_hook(hook)
