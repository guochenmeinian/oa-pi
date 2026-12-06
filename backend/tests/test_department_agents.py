"""部门 Agent 隔离、并行部分成功和共享向量测试。"""
from __future__ import annotations

import asyncio

import pytest

from app.config import Settings
from app.integrations.dept_agent_client import DepartmentAgentClient
from app.retrieval.vector_store import MongoVectorStore
from app.storage.store import MemoryStore


@pytest.mark.asyncio
async def test_department_client_parallel_partial_success(monkeypatch):
    client = DepartmentAgentClient(Settings(dept_agents_enabled=True, dept_id=""))
    active = 0
    peak = 0

    async def fake(query, dept_id, session_id, user_id, memory_context=""):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.01)
        active -= 1
        if dept_id == "dept_it":
            raise TimeoutError("timeout")
        return {"answer": dept_id, "dept_ids": [dept_id]}

    monkeypatch.setattr(client, "_answer_one", fake)
    results, failed = await client.answer_many(
        "Can I expense a new laptop?", ["dept_finance", "dept_it"], "s1", "u1", "上一轮事项：设备采购"
    )
    assert peak == 2
    assert results[0]["dept_ids"] == ["dept_finance"]
    assert failed == ["dept_it"]


@pytest.mark.asyncio
async def test_orchestrator_enforces_dept_id(fresh_container, monkeypatch):
    c = fresh_container
    monkeypatch.setattr(c.settings, "dept_id", "dept_finance")  # settings 是进程级单例，用完还原
    with pytest.raises(PermissionError):
        await c.orchestrator.answer("hotel limit", dept_ids=["dept_legal"])


@pytest.mark.asyncio
async def test_mongo_vector_store_is_shared():
    store = MemoryStore()
    writer = MongoVectorStore(store)
    reader = MongoVectorStore(store)
    await writer.add("c1", [1.0, 0.0], {"doc_id": "d1", "dept_id": "dept_finance"})
    hits = await reader.search([1.0, 0.0], dept_id="dept_finance")
    assert hits and hits[0]["id"] == "c1"
    await reader.delete_by_doc("d1")
    assert await writer.count() == 0
