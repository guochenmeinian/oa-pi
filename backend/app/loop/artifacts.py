"""Loop artifacts (Skill / Hook / Rule) creation, shared by the reflect agent tools and the admin API.

Status policy: reflect-agent proposals are always `pending` (human review + A/B before going live);
other callers become `active` only in human_out_of_loop phase or above the high-confidence threshold.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _list(value: Any) -> list[str]:
    if isinstance(value, str):
        return [v.strip() for v in value.split(",") if v.strip()]
    return [str(v).strip() for v in (value or []) if str(v).strip()]


async def create_artifact(container: Any, kind: str, args: dict[str, Any], *, created_by: str,
                          force_pending: bool = False) -> dict[str, Any]:
    settings = container.settings
    conf = float(args.get("confidence") if args.get("confidence") is not None else 0.6)
    auto = settings.loop_phase == "human_out_of_loop" or conf >= settings.hook_high_confidence
    status = "pending" if force_pending or not auto else "active"
    base = {"name": args.get("name") or f"auto_{kind}", "scope": "global", "confidence": conf, "status": status,
            "auto_generated": True, "created_by": created_by, "created_at": _now(),
            "rationale": args.get("rationale", "")}

    if kind == "skill":
        keywords = _list(args.get("trigger_keywords"))
        steps = []
        if args.get("search_query"):
            steps.append({"step": 1, "action": "retrieve", "params": {"query": args["search_query"]}})
        artifact = {**base, "_id": "skill_" + uuid.uuid4().hex, "dept_id": "", "version": 1,
                    "trigger": {"intent_patterns": keywords, "confidence_threshold": 0.75},
                    "action": {"type": "workflow", "steps": steps},
                    "unique_rules": [args["instructions"]] if args.get("instructions") else [],
                    "metrics": {"trigger_count": 0, "success_rate": 0.0}}
        await container.store.upsert_skill(artifact)
    elif kind == "hook":
        keywords = _list(args.get("keywords"))
        depts = _list(args.get("departments"))
        artifact = {**base, "_id": "hook_" + uuid.uuid4().hex, "dept_id": "",
                    "trigger": {"keyword_any": keywords},
                    "action": {"type": "cross_dept_retrieval", "dept_map": {k: depts for k in keywords}}}
        await container.store.upsert_hook(artifact)
    elif kind == "rule":
        if not (args.get("content") or "").strip():
            raise ValueError("rule content is required")
        artifact = {**base, "_id": "rule_" + uuid.uuid4().hex, "content": args["content"].strip(), "priority": 50}
        await container.store.upsert_rule(artifact)
    else:
        raise ValueError(f"unknown artifact type: {kind}")
    return artifact
