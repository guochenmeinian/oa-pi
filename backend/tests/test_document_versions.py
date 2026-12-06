"""重复文件与同名替换测试：同部门同标题的新文件替换旧文件，不保留历史版本。"""
from __future__ import annotations

import pytest

from app.pipeline.indexer import DuplicateDocumentError


@pytest.mark.asyncio
async def test_duplicate_and_replace(fresh_container, tmp_path):
    c = fresh_container
    first = tmp_path / "policy.txt"
    first.write_text("Section 1\nThe hotel limit is $250 per night.", encoding="utf-8")
    d1 = await c.indexer.ingest(first, "dept_test")
    with pytest.raises(DuplicateDocumentError):
        await c.indexer.ingest(first, "dept_test")

    first.write_text("Section 1\nThe hotel limit is $300 per night.", encoding="utf-8")
    d2 = await c.indexer.ingest(first, "dept_test")
    assert await c.store.get_document(d1["_id"]) is None
    assert await c.store.list_chunks_by_doc(d1["_id"]) == []
    assert (await c.store.get_document(d2["_id"]))["status"] == "active"
    assert [d["_id"] for d in await c.store.list_documents(dept_id="dept_test")] == [d2["_id"]]
