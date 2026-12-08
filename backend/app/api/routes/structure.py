"""Read-only catalog of the assistant's skills and the application's stored document shapes."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Request

from app.api.deps import require_admin, scope_dept
from app.api.schemas import ApiResponse
from app.harness.toolkit import TOOLS
from app.oa.workflow import TYPE_LABELS
from app.skills.registry import DOMAIN_LABELS, DOMAIN_ORDER, load_library
from app.storage.store import COLLECTIONS, MongoStore

router = APIRouter(prefix="/structure")
SAMPLE_LIMIT = 12
GROUPS = {
    "组织与员工": "departments users employees compensation payslips time_off equity_grants onboarding_tasks",
    "申请与业务": "pending_actions requests expense_claims policy_limits budgets vendors assets systems access_grants it_tickets",
    "制度与检索": "documents chunks doc_relations vector_embeddings glossary faq_cache",
    "对话与记忆": "conversation_events conversation_summaries dept_memory global_memory user_instructions user_memory_items memory_extraction_state org_memory_items memory_usage memory_audit memory_topics memory_sequences",
    "审核与改进": "review_orders test_questions traces feedback skills hooks rules strategy_versions strategy_executions strategy_proposals experiments",
    "后台任务": "async_jobs",
}
COLLECTION_GROUP = {name: group for group, names in GROUPS.items() for name in names.split()}


@router.get("", response_model=ApiResponse)
async def structure(user: dict = Depends(require_admin)):
    tools = {t.name: t for t in TOOLS if t.scope == "assistant"}
    domains = defaultdict(list)
    for skill in load_library().values():
        domains[skill.domain].append({
            "name": skill.name, "title": skill.title, "description": skill.description,
            "tools": list(skill.tools), "requests": [TYPE_LABELS.get(r, r) for r in skill.request_types],
        })
    order = [*DOMAIN_ORDER, *sorted(set(domains) - set(DOMAIN_ORDER))]
    return ApiResponse(data={
        "domains": [{"name": DOMAIN_LABELS.get(d, d), "skills": domains[d]} for d in order if d in domains],
        "base_tools": [name for name, tool in tools.items() if not tool.gated],
        "tool_count": len(tools),
    })


def memory_type(value):
    names = {str: "string", bool: "bool", int: "int", float: "double", list: "array",
             dict: "object", datetime: "date", type(None): "null"}
    return names.get(type(value), type(value).__name__)


async def sampled_fields(store, name):
    fields = defaultdict(set)
    if isinstance(store, MongoStore):
        # Project names and BSON types inside Mongo so document values never leave the database.
        cursor = store.mongo.collection(name).aggregate([
            {"$limit": SAMPLE_LIMIT},
            {"$project": {"_id": 0, "fields": {"$map": {"input": {"$objectToArray": "$$ROOT"},
                "as": "field", "in": {"name": "$$field.k", "type": {"$type": "$$field.v"}}}}}},
        ])
        async for row in cursor:
            for field in row["fields"]:
                fields[field["name"]].add(field["type"])
    else:
        for row in await store.find(name, limit=SAMPLE_LIMIT):
            for key, value in row.items():
                fields[key].add(memory_type(value))
    return {key: sorted(types) for key, types in sorted(fields.items())}


@router.get("/database", response_model=ApiResponse)
async def database(request: Request, user: dict = Depends(require_admin)):
    if scope_dept(user):
        raise HTTPException(status_code=403, detail="数据库结构仅对系统管理员开放")
    store = request.app.state.container.store
    groups = {group: [] for group in GROUPS}
    names = list(COLLECTIONS)
    if isinstance(store, MongoStore):
        present = set(await store.mongo.db.list_collection_names())
        names.extend(sorted(n for n in present - set(names) if not n.startswith("system.")))
    for name in names:
        group = COLLECTION_GROUP.get(name, "其他集合")
        groups.setdefault(group, []).append({"name": name, "fields": await sampled_fields(store, name)})
    return ApiResponse(data={
        "storage": "MongoDB" if isinstance(store, MongoStore) else "内存",
        "sample_limit": SAMPLE_LIMIT,
        "groups": [{"name": k, "collections": v} for k, v in groups.items() if v],
    })
