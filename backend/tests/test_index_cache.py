"""numpy 向量库 + 入库持久化缓存测试。"""
from __future__ import annotations

import numpy as np
import pytest

from app.config import Settings
from app.llm.embeddings import EmbeddingClient
from app.pipeline.metadata_extractor import MetadataExtractor
from app.retrieval.bm25 import BM25Index
from app.retrieval.vector_store import MemoryVectorStore, MongoVectorStore
from app.storage.index_cache import IndexCache
from app.storage.store import MemoryStore


def _unit(i: int, dim: int = 8) -> list[float]:
    v = [0.0] * dim
    v[i] = 1.0
    return v


# ---------------- numpy 向量库 ----------------

@pytest.mark.asyncio
async def test_numpy_store_topk_ordering_and_scores():
    vs = MemoryVectorStore()
    q = np.array([1.0, 0.5, 0.0, 0.0])
    # 与 q 的 cosine 依次递减：a > b > c > d
    vectors = {"a": [1.0, 0.5, 0.0, 0.0], "b": [1.0, 0.0, 0.0, 0.0], "c": [0.0, 1.0, 0.0, 0.0], "d": [0.0, 0.0, 1.0, 0.0]}
    for id_, v in vectors.items():
        await vs.add(id_, [x * 3 for x in v], {"doc_id": f"doc-{id_}", "dept_id": "dept_x"})  # 未归一化也应自动归一
    hits = await vs.search(q.tolist(), top_k=3)
    assert [h["id"] for h in hits] == ["a", "b", "c"]
    assert hits[0]["score"] == pytest.approx(1.0, abs=1e-6)
    assert hits[1]["score"] == pytest.approx(1 / np.sqrt(1.25), abs=1e-6)
    assert hits[0]["doc_id"] == "doc-a" and hits[0]["dept_id"] == "dept_x"
    assert len(await vs.search(q.tolist(), top_k=100)) == 4


@pytest.mark.asyncio
async def test_numpy_store_dept_filter_before_topk():
    vs = MemoryVectorStore()
    # 财务 50 条都与 query 高度相似；HR 只有 1 条且相似度低——过滤必须发生在 top-k 截断之前
    for i in range(50):
        await vs.add(f"fin{i}", [1.0, 0.01 * i, 0.0], {"doc_id": f"f{i}", "dept_id": "dept_finance"})
    await vs.add("hr0", [0.1, 1.0, 0.0], {"doc_id": "h0", "dept_id": "dept_people"})
    hits = await vs.search([1.0, 0.0, 0.0], top_k=5, dept_id="dept_people")
    assert [h["id"] for h in hits] == ["hr0"]
    assert await vs.search([1.0, 0.0, 0.0], top_k=5, dept_id="dept_unknown") == []
    fin = await vs.search([1.0, 0.0, 0.0], top_k=5, dept_id="dept_finance")
    assert [h["id"] for h in fin] == ["fin0", "fin1", "fin2", "fin3", "fin4"]


@pytest.mark.asyncio
async def test_numpy_store_delete_and_upsert_keep_consistent():
    vs = MemoryVectorStore()
    for i in range(6):
        await vs.add(f"c{i}", _unit(i), {"doc_id": "d1" if i < 3 else "d2", "dept_id": "dept_it", "chunk_index": i})
    await vs.delete_by_doc("d1")  # 删除前 3 行：触发“末行填洞”
    assert await vs.count() == 3
    for i in range(3, 6):
        hits = await vs.search(_unit(i), top_k=1)
        assert hits[0]["id"] == f"c{i}" and hits[0]["chunk_index"] == i and hits[0]["score"] == pytest.approx(1.0)
    assert all(h["doc_id"] == "d2" for h in await vs.search(_unit(0), top_k=10))
    # 同 id 再次 add 视为覆盖（向量与元数据都更新），不产生重复行
    await vs.add("c3", _unit(7), {"doc_id": "d3", "dept_id": "dept_legal"})
    assert await vs.count() == 3
    assert (await vs.search(_unit(7), top_k=1))[0]["id"] == "c3"
    assert await vs.search(_unit(7), top_k=5, dept_id="dept_it") and all(
        h["id"] != "c3" for h in await vs.search(_unit(7), top_k=5, dept_id="dept_it"))
    await vs.delete_by_doc("d2")  # c3 已换到 d3，不应被删
    assert await vs.count() == 1
    await vs.delete_by_doc("missing")
    # 扩容路径：超过初始容量后仍正确
    for i in range(3000):
        await vs.add(f"x{i}", [1.0, i / 3000.0] + [0.0] * 6, {"doc_id": f"x{i % 7}", "dept_id": "dept_x"})
    assert await vs.count() == 3001
    await vs.delete_by_doc("x0")
    assert await vs.count() == 3001 - len(range(0, 3000, 7))


@pytest.mark.asyncio
async def test_mongo_vector_store_cache_tracks_other_writers():
    store = MemoryStore()
    writer = MongoVectorStore(store, refresh_seconds=0.0)
    reader = MongoVectorStore(store, refresh_seconds=0.0)
    await writer.add("c1", _unit(0), {"doc_id": "d1", "dept_id": "dept_finance"})
    assert (await reader.search(_unit(0)))[0]["id"] == "c1"  # 懒加载
    await writer.add("c2", _unit(1), {"doc_id": "d2", "dept_id": "dept_finance"})
    assert (await reader.search(_unit(1), top_k=1))[0]["id"] == "c2"  # revision 变化 → 重载
    await reader.delete_by_doc("d1")
    assert [h["id"] for h in await writer.search(_unit(0), top_k=5)] == ["c2"]
    assert await writer.count() == 1


# ---------------- 入库缓存 ----------------

class _FakeRelay:
    def __init__(self, fail: bool = False) -> None:
        self.calls: list[list[str]] = []
        self.fail = fail

    async def embed(self, texts, model=None):
        self.calls.append(list(texts))
        if self.fail:
            raise RuntimeError("gateway down")
        return [[float(len(t)), 1.0, 0.5] for t in texts]


def _relay_settings() -> Settings:
    return Settings(embedding_provider="relay", relay_api_key="test-key", embedding_dim=3, embedding_model="m")


@pytest.mark.asyncio
async def test_embedding_cache_hits_skip_gateway(monkeypatch):
    cache = IndexCache(":memory:")
    relay = _FakeRelay()
    client = EmbeddingClient(_relay_settings(), relay=relay, cache=cache)
    first = await client.embed(["alpha", "beta", "alpha"])
    assert relay.calls == [["alpha", "beta"]]  # 重复文本去重
    assert first[0] == first[2]
    again = await client.embed(["beta", "alpha", "gamma"])
    assert relay.calls[-1] == ["gamma"]  # 只请求未命中的
    assert again[0] == pytest.approx(first[1], rel=1e-3)  # float16 存储
    assert client.stats["cache_hit"] == 2 and client.stats["remote"] == 3
    # 不同模型 / 维度不共享缓存
    other = EmbeddingClient(Settings(embedding_provider="relay", relay_api_key="k", embedding_dim=3, embedding_model="m2"),
                            relay=relay, cache=cache)
    await other.embed(["alpha"])
    assert relay.calls[-1] == ["alpha"]
    # 查询向量只读不写
    await client.embed_query("a user question")
    assert cache.counts()["embeddings"] == 4


@pytest.mark.asyncio
async def test_hash_fallback_vectors_are_not_cached(monkeypatch):
    import app.llm.embeddings as emb_mod

    async def no_sleep(_):
        return None

    monkeypatch.setattr(emb_mod.asyncio, "sleep", no_sleep)
    cache = IndexCache(":memory:")
    client = EmbeddingClient(_relay_settings(), relay=_FakeRelay(fail=True), cache=cache)
    vecs = await client.embed(["alpha"])
    assert len(vecs[0]) >= 3 and client.stats["fallback"] == 1
    assert cache.counts()["embeddings"] == 0
    healthy = _FakeRelay()
    client.relay = healthy
    await client.embed(["alpha"])
    assert healthy.calls == [["alpha"]] and cache.counts()["embeddings"] == 1


class _FakeLLM:
    api_key = ""

    def __init__(self, fail: bool = False) -> None:
        self.calls = 0
        self.fail = fail

    async def complete_json(self, messages, temperature=None):
        self.calls += 1
        if self.fail:
            raise RuntimeError("llm down")
        return {"effective_date": "2026-01-01", "doc_type": "policy", "keywords": ["expense"],
                "applicable_scope": ["all"], "cross_refs": []}


@pytest.mark.asyncio
async def test_metadata_cache_hit_and_failure_not_cached():
    cache = IndexCache(":memory:")
    llm = _FakeLLM()
    extractor = MetadataExtractor(llm, cache=cache)
    a = await extractor.extract("Expenses", "Submit within 90 days.")
    b = await extractor.extract("Expenses", "Submit within 90 days.")
    assert a == b and a["doc_type"] == "policy" and llm.calls == 1 and extractor.stats["cache_hit"] == 1
    await extractor.extract("Expenses", "Different text.")
    assert llm.calls == 2

    failing = MetadataExtractor(_FakeLLM(fail=True), cache=cache)
    d = await failing.extract("Travel", "Book via Navan.")
    assert d["doc_type"] == "other"
    assert cache.counts()["llm_json:metadata"] == 2  # 失败默认值未写入


def test_index_cache_persists_across_connections(tmp_path):
    path = tmp_path / "index" / "cache.sqlite3"
    c1 = IndexCache(path)
    c1.put_embeddings([("k", [0.25, -0.5, 1.0])])
    c1.put_json("metadata", "doc", {"doc_type": "policy"})
    c1.close()
    c2 = IndexCache(path)
    assert c2.get_embeddings(["k", "missing"]) == {"k": [0.25, -0.5, 1.0]}
    assert c2.get_json("metadata", "doc") == {"doc_type": "policy"}
    assert c2.disk_bytes() > 0
    c2.close()


def test_bm25_inverted_index_add_remove_and_dept_filter():
    bm25 = BM25Index()
    bm25.index([
        {"_id": "a", "dept_id": "dept_finance", "content": "expense report deadline is 90 days"},
        {"_id": "b", "dept_id": "dept_finance", "content": "corporate card statements"},
        {"_id": "c", "dept_id": "dept_people", "content": "expense of parental leave"},
    ])
    assert bm25.search("expense deadline", top_k=1)[0]["id"] == "a"
    assert [h["id"] for h in bm25.search("expense", top_k=5, dept_id="dept_people")] == ["c"]
    bm25.remove("a")
    assert [h["id"] for h in bm25.search("expense deadline", top_k=5)] == ["c"]
    bm25.add({"_id": "c", "dept_id": "dept_people", "content": "parental leave toolkit"})  # 替换
    assert bm25.search("expense", top_k=5) == []
    assert bm25._n == 2 and bm25._avg_len > 0
