"""种子数据（企业版）：部门、同义词表、财年日历、员工账号与人事数据、默认 Rules/Hooks/Skills。

数据来自 data/org/（由 scripts.data.build_org 生成）。员工账号口令统一为 DEMO_PASSWORD，仅限本地演示。
用法（在 backend/ 下）：python -m scripts.seed_company
"""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone

from app.auth import AuthService
from app.config import get_settings
from app.deps import build_container
from app.loop.default_skills import seed_default_skills
from scripts.data.config import ORG_DIR

DEMO_PASSWORD = "oa-demo-2026"


def _load(name: str):
    path = ORG_DIR / name
    if name.endswith(".jsonl"):
        return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]
    return json.loads(path.read_text(encoding="utf-8"))


async def seed_org(container) -> int:
    """写入部门、同义词、财年日历、员工账号与人事数据、默认 Rules/Hooks/Skills；返回员工数。"""
    store = container.store
    now = datetime.now(timezone.utc).isoformat()

    for d in _load("departments.json"):
        await store.upsert_department({
            **d, "name_en": d["name"], "admin_users": [], "loop_phase": "human_in_loop",
            "agent_config": {"model": "deepseek-v4-flash", "temperature": 0.1, "max_tokens": 2048},
            "review_stats": {"total": 0, "correct": 0, "accuracy": 0.0}, "created_at": now, "updated_at": now,
        })
    for i, g in enumerate(_load("glossary.json")):
        await store.upsert_glossary({"_id": f"glossary_hb_{i}", **g, "dept_id": "", "created_by": "seed", "created_at": now})
    await container.global_memory.set_calendar(_load("calendar.json"))

    employees = _load("employees.json")
    password_hash = AuthService.hash_password(DEMO_PASSWORD)
    for e in employees:
        await store.upsert("employees", {"_id": e["emp_id"], **e})
        await store.upsert_user({
            "_id": e["username"], "username": e["username"], "name": e["name"],
            "role": "employee", "dept_id": e["dept_id"], "emp_id": e["emp_id"],
            "roles": e["roles"], "capabilities": e["capabilities"],
            "password_hash": password_hash, "created_at": now,
        })
    for c in _load("compensation.json"):
        await store.upsert("compensation", {"_id": c["emp_id"], **c})
    for p in _load("payslips.jsonl"):
        await store.upsert("payslips", {"_id": f"{p['emp_id']}:{p['period']}", **p})
    for t in _load("time_off.jsonl"):
        await store.upsert("time_off", {"_id": t["id"], **t})

    await container.rule_engine.seed_defaults()
    await container.hook_engine.seed_defaults()
    await seed_default_skills(store)
    return len(employees)


async def main() -> None:
    container = build_container(get_settings())
    if container.mongo is not None:
        await container.mongo.connect()
    n = await seed_org(container)
    print(f"departments/glossary/calendar 已写入；员工账号 {n} 个（口令见 DEMO_PASSWORD）")
    if container.mongo is not None:
        await container.mongo.close()


if __name__ == "__main__":
    asyncio.run(main())
