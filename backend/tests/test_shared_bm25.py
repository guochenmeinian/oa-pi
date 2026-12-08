from __future__ import annotations

import pytest

from app.retrieval.bm25 import SharedBM25Index
from app.storage.store import MemoryStore


@pytest.mark.asyncio
async def test_shared_bm25_reads_latest_active_chunks():
    store = MemoryStore()
    index = SharedBM25Index(store)
    index.CHECK_SECONDS = 0  # 每次都对指纹；线上 5 秒内的旧结果由 RetrievalAgent 的 active 校验兜底
    await store.insert_document({"_id": "d1", "dept_id": "dept_finance", "status": "active"})
    await store.insert_chunks([{"_id": "c1", "doc_id": "d1", "dept_id": "dept_finance", "content": "Expense reports must be submitted within 90 days of purchase."}])
    assert (await index.search("expense reports deadline", dept_id="dept_finance"))[0]["id"] == "c1"
    await store.update_document("d1", {"status": "archived"})
    assert await index.search("expense reports deadline", dept_id="dept_finance") == []
