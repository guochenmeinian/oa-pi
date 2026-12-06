"""Built-in baseline Skills used by the real runtime and the admin demo.

These are idempotent, executable workflow policies rather than display-only rows.
They provide a safe baseline before enough production traces exist for Skill Miner.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.storage.store import DataStore


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


DEFAULT_SKILLS: list[dict[str, Any]] = [
    {
        "_id": "skill_total_rewards_location_benefits_seed",
        "name": "按地区回答福利与假期",
        "description": "福利、产假、病假等因国家 / 法律实体而不同：扩大召回对应实体的福利页面，并按员工所在地组织答案。",
        "dept_id": "dept_total_rewards", "scope": "department",
        "trigger": {
            "intent_patterns": ["benefit", "parental leave", "maternity", "paternity", "sick leave", "pension",
                                "福利", "产假", "陪产假", "病假", "养老金"],
            "entities_required": ["matter"], "confidence_threshold": 0.75,
        },
        "action": {
            "type": "workflow",
            "steps": [
                {"step": 1, "action": "extract_entity", "params": {"entity": "matter"}},
                {"step": 2, "action": "retrieve", "params": {"query": "{matter} entity benefits country eligibility", "top_k": 8}},
                {"step": 3, "action": "generate", "params": {"template": "applicable entity - rule - how to apply"}},
            ],
        },
        "unique_rules": ["Answer for the country / legal entity in the employee profile; if the handbook does not cover it, say so and do not apply another country's rule."],
        "rubric_rules": ["Name the legal entity the answer applies to and cite every number of days, percentage and amount."],
    },
    {
        "_id": "skill_finance_expense_limits_seed",
        "name": "报销限额与审批核验",
        "description": "差旅、酒店、设备等报销问题：同时召回限额条款和审批阈值，回答上限、所需单据和超限处理。",
        "dept_id": "dept_finance", "scope": "department",
        "trigger": {
            "intent_patterns": ["expense", "reimburse", "hotel", "travel", "per diem", "receipt",
                                "报销", "差旅", "出差", "酒店", "发票"],
            "entities_required": ["matter"], "confidence_threshold": 0.72,
        },
        "action": {
            "type": "workflow",
            "steps": [
                {"step": 1, "action": "extract_entity", "params": {"entity": "matter"}},
                {"step": 2, "action": "retrieve", "params": {"query": "{matter} limit approval receipt reimbursable", "top_k": 7}},
                {"step": 3, "action": "generate", "params": {"template": "limit - required receipts - what happens above the limit"}},
            ],
        },
        "unique_rules": ["Copy limits, currencies and approval thresholds exactly from the source; never convert currencies or fill in numbers the source does not give."],
        "rubric_rules": ["Distinguish per-item limits, monthly limits and amounts that require the procurement process."],
    },
    {
        "_id": "skill_fiscal_deadline_seed",
        "name": "截止日期与财年节点核验",
        "description": "提交期限、财季结束日等时间类问题：同时召回时间证据并结合财年日历，区分财年与自然年。",
        "dept_id": "", "scope": "global",
        "trigger": {
            "intent_patterns": ["deadline", "by when", "due date", "fiscal", "quarter end", "截止", "什么时候", "最晚", "财年"],
            "entities_required": ["matter"], "confidence_threshold": 0.78,
        },
        "action": {
            "type": "workflow",
            "steps": [
                {"step": 1, "action": "retrieve", "params": {"query": "{matter} deadline due date fiscal quarter", "top_k": 8}},
                {"step": 2, "action": "call_tool", "params": {"tool": "calendar_lookup"}},
                {"step": 3, "action": "generate", "params": {"template": "date - what is due - source"}},
            ],
        },
        "unique_rules": ["The fiscal year differs from the calendar year: give the concrete date for any quarter or year-end deadline."],
        "rubric_rules": ["If a handbook date conflicts with the fiscal calendar, follow the handbook and suggest confirming with the owning team."],
    },
]


async def seed_default_skills(store: DataStore) -> int:
    created = 0
    for template in DEFAULT_SKILLS:
        if await store.get_skill(template["_id"]) is not None:
            continue
        skill = {
            **template, "metrics": {
                "trigger_count": 0, "success_count": 0, "success_rate": 0.0,
                "avg_latency_ms": 0, "last_triggered": "",
            },
            "version": 1, "status": "active", "auto_generated": False,
            "confidence": 1.0, "gray_percent": 1.0, "created_by": "system_seed",
            "origin": "builtin_baseline", "created_at": _now(),
        }
        await store.upsert_skill(skill)
        await store.upsert("strategy_versions", {
            "_id": f"strategy_version_{skill['_id']}_v1_seed",
            "artifact_id": skill["_id"], "artifact_type": "skill", "version": 1,
            "reason": "builtin_baseline_seeded", "snapshot": skill, "created_at": _now(),
        })
        created += 1
    return created
