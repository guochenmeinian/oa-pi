"""向量存储：内存实现（numpy 矩阵，开发零运维）+ Mongo（共享持久化 + 进程内 numpy 缓存）+ Chroma（可选）。

接口统一：add / search / delete_by_doc / count。

检索核心 `_NumpyIndex`：
- 所有向量按行存放在一个 float32 矩阵里，入库时 L2 归一化，查询 = 一次矩阵乘法得到 cosine；
- dept_id 编码成 int32 数组，部门过滤是一次向量化比较（过滤发生在 top-k 截断之前）；
- top-k 用 argpartition（O(n)）再对 k 个候选排序；
- 删除用“末行填洞”保持矩阵紧凑，追加按 1.5 倍摊还扩容。
"""
from __future__ import annotations

import asyncio
import time
from typing import Any, Optional

import numpy as np

from app.utils.logging import get_logger

logger = get_logger(__name__)


class VectorStore:
    """向量存储接口。"""

    async def add(self, id_: str, vector: list[float], metadata: dict[str, Any]) -> None: ...
    async def search(self, vector: list[float], top_k: int = 10, dept_id: Optional[str] = None) -> list[dict[str, Any]]: ...
    async def delete_by_doc(self, doc_id: str) -> None: ...
    async def count(self) -> int: ...


class _NumpyIndex:
    """同步的内存向量索引（非线程安全；在单个 asyncio 事件循环内使用时各方法天然原子）。"""

    _MIN_CAPACITY = 1024

    def __init__(self) -> None:
        self._dim = 0
        self._mat = np.zeros((0, 0), dtype=np.float32)
        self._depts = np.zeros(0, dtype=np.int32)
        self._n = 0
        self._ids: list[str] = []
        self._meta: list[dict[str, Any]] = []
        self._row: dict[str, int] = {}
        self._dept_codes: dict[Optional[str], int] = {}
        self._doc_ids: dict[str, set[str]] = {}
        self._warned_dim = False

    def __len__(self) -> int:
        return self._n

    def _prepare(self, vector: Any) -> np.ndarray:
        v = np.asarray(vector, dtype=np.float32).ravel()
        if self._dim and v.shape[0] != self._dim:
            if not self._warned_dim:
                logger.warning("向量维度 %d 与索引维度 %d 不一致，按截断 / 补零处理", v.shape[0], self._dim)
                self._warned_dim = True
            fixed = np.zeros(self._dim, dtype=np.float32)
            m = min(self._dim, v.shape[0])
            fixed[:m] = v[:m]
            v = fixed
        norm = float(np.linalg.norm(v))
        return v / norm if norm > 0 else v

    def _dept_code(self, dept_id: Optional[str]) -> int:
        code = self._dept_codes.get(dept_id)
        if code is None:
            code = len(self._dept_codes)
            self._dept_codes[dept_id] = code
        return code

    def _reserve(self, rows: int) -> None:
        cap = self._mat.shape[0]
        if rows <= cap:
            return
        new_cap = max(rows, int(cap * 1.5), self._MIN_CAPACITY)
        mat = np.zeros((new_cap, self._dim), dtype=np.float32)
        mat[: self._n] = self._mat[: self._n]
        depts = np.zeros(new_cap, dtype=np.int32)
        depts[: self._n] = self._depts[: self._n]
        self._mat, self._depts = mat, depts

    def _unlink_doc(self, id_: str, meta: dict[str, Any]) -> None:
        doc_id = meta.get("doc_id")
        if doc_id is None:
            return
        ids = self._doc_ids.get(doc_id)
        if ids is not None:
            ids.discard(id_)
            if not ids:
                del self._doc_ids[doc_id]

    def add(self, id_: str, vector: Any, metadata: dict[str, Any]) -> None:
        if self._dim == 0:
            self._dim = int(np.asarray(vector).size)
            self._mat = np.zeros((0, self._dim), dtype=np.float32)
        v = self._prepare(vector)
        meta = dict(metadata)
        row = self._row.get(id_)
        if row is None:
            self._reserve(self._n + 1)
            row = self._n
            self._n += 1
            self._ids.append(id_)
            self._meta.append(meta)
            self._row[id_] = row
        else:
            self._unlink_doc(id_, self._meta[row])
            self._meta[row] = meta
        self._mat[row] = v
        self._depts[row] = self._dept_code(meta.get("dept_id"))
        if meta.get("doc_id") is not None:
            self._doc_ids.setdefault(meta["doc_id"], set()).add(id_)

    def remove(self, id_: str) -> bool:
        row = self._row.pop(id_, None)
        if row is None:
            return False
        self._unlink_doc(id_, self._meta[row])
        last = self._n - 1
        if row != last:  # 末行填洞，矩阵保持紧凑
            self._mat[row] = self._mat[last]
            self._depts[row] = self._depts[last]
            self._ids[row] = self._ids[last]
            self._meta[row] = self._meta[last]
            self._row[self._ids[row]] = row
        self._ids.pop()
        self._meta.pop()
        self._n = last
        return True

    def delete_by_doc(self, doc_id: str) -> int:
        ids = list(self._doc_ids.get(doc_id, ()))
        for id_ in ids:
            self.remove(id_)
        return len(ids)

    def search(self, vector: Any, top_k: int = 10, dept_id: Optional[str] = None) -> list[dict[str, Any]]:
        if self._n == 0 or top_k <= 0:
            return []
        q = self._prepare(vector)
        scores = self._mat[: self._n] @ q
        rows: Optional[np.ndarray] = None
        if dept_id:
            code = self._dept_codes.get(dept_id)
            if code is None:
                return []
            rows = np.flatnonzero(self._depts[: self._n] == code)
            if rows.size == 0:
                return []
            cand = scores[rows]
        else:
            cand = scores
        k = min(top_k, cand.shape[0])
        if k < cand.shape[0]:
            part = np.argpartition(-cand, k - 1)[:k]
        else:
            part = np.arange(cand.shape[0])
        order = part[np.argsort(-cand[part], kind="stable")]
        picked = rows[order] if rows is not None else order
        return [{"id": self._ids[r], "score": float(scores[r]), **self._meta[r]} for r in picked.tolist()]


class MemoryVectorStore(VectorStore):
    """内存向量库：numpy 矩阵 + cosine 相似度（入库时自动归一化）。"""

    def __init__(self) -> None:
        self._index = _NumpyIndex()

    async def add(self, id_: str, vector: list[float], metadata: dict[str, Any]) -> None:
        self._index.add(id_, vector, metadata)

    async def search(self, vector: list[float], top_k: int = 10, dept_id: Optional[str] = None) -> list[dict[str, Any]]:
        return self._index.search(vector, top_k=top_k, dept_id=dept_id)

    async def delete_by_doc(self, doc_id: str) -> None:
        self._index.delete_by_doc(doc_id)

    async def count(self) -> int:
        return len(self._index)


class ChromaVectorStore(VectorStore):
    """Chroma 实现（可选，需 chromadb）。"""

    def __init__(self, collection_name: str = "oa_chunks") -> None:
        import chromadb  # 延迟导入

        self._client = chromadb.PersistentClient(path="./chroma_data")
        self._coll = self._client.get_or_create_collection(name=collection_name, metadata={"hnsw:space": "cosine"})

    async def add(self, id_: str, vector: list[float], metadata: dict[str, Any]) -> None:
        self._coll.upsert(ids=[id_], embeddings=[vector], metadatas=[metadata])

    async def search(self, vector: list[float], top_k: int = 10, dept_id: Optional[str] = None) -> list[dict[str, Any]]:
        where = {"dept_id": dept_id} if dept_id else None
        res = self._coll.query(query_embeddings=[vector], n_results=top_k, where=where)
        out = []
        ids = res.get("ids", [[]])[0]
        dists = res.get("distances", [[]])[0]
        metas = res.get("metadatas", [[]])[0]
        for id_, dist, meta in zip(ids, dists, metas):
            out.append({"id": id_, "score": float(1.0 - dist), **(meta or {})})
        return out

    async def delete_by_doc(self, doc_id: str) -> None:
        self._coll.delete(where={"doc_id": doc_id})

    async def count(self) -> int:
        return self._coll.count()


class MongoVectorStore(VectorStore):
    """MongoDB 共享向量存储 + 进程内 numpy 缓存。

    - 持久化：每个 chunk 向量仍写入 `vector_embeddings`（所有部门 Pod 共享）；
    - 检索：首次查询时把全量向量流式载入进程内 `_NumpyIndex`，之后查询只做一次矩阵乘法；
    - 本进程的 add/delete 同步更新缓存；`vector_meta.revision` 计数器记录全局写入次数，
      发现其它进程写入（revision 跳变）时全量重载，最短间隔 refresh_seconds（期间返回略旧结果）。
    超过百万 chunk 时可替换为 Milvus 实现。
    """

    COLLECTION = "vector_embeddings"
    META_COLLECTION = "vector_meta"
    REVISION_ID = "revision"

    def __init__(self, store, refresh_seconds: float = 5.0) -> None:
        self.store = store
        self.refresh_seconds = refresh_seconds
        self._index: Optional[_NumpyIndex] = None
        self._rev: Optional[int] = None  # 缓存对应的 revision；None 表示已知落后
        self._loaded_at = 0.0
        self._lock = asyncio.Lock()

    async def _remote_rev(self) -> int:
        doc = await self.store.get(self.META_COLLECTION, self.REVISION_ID)
        return int((doc or {}).get("value", 0))

    async def _bump(self) -> None:
        doc = await self.store.increment(self.META_COLLECTION, self.REVISION_ID, "value")
        new = int((doc or {}).get("value", 0))
        # 只有本进程这一次写入时 revision 恰好 +1，缓存仍与远端一致；否则标记落后
        self._rev = new if (self._rev is not None and new == self._rev + 1) else None

    async def _iter_rows(self):
        coll = getattr(self.store, "_coll", None)
        if callable(coll):  # MongoStore：游标分批流式读取，避免一次性把 20k×3072 的 list 全部物化
            async for row in coll(self.COLLECTION).find({}, batch_size=500):
                yield row
        else:
            for row in await self.store.find(self.COLLECTION):
                yield row

    async def _ensure_loaded(self) -> _NumpyIndex:
        rev = await self._remote_rev()
        if self._index is not None and (rev == self._rev or time.monotonic() - self._loaded_at < self.refresh_seconds):
            return self._index
        async with self._lock:
            if self._index is not None and rev == self._rev:
                return self._index
            started = time.perf_counter()
            index = _NumpyIndex()
            async for row in self._iter_rows():
                index.add(row["_id"], row.get("vector") or [], {k: v for k, v in row.items() if k not in {"_id", "vector"}})
            self._index, self._rev, self._loaded_at = index, rev, time.monotonic()
            logger.info("Mongo 向量缓存载入 %d 条，用时 %.2fs", len(index), time.perf_counter() - started)
            return index

    async def add(self, id_: str, vector: list[float], metadata: dict[str, Any]) -> None:
        normalized = _NumpyIndex()._prepare(vector) if self._index is None else self._index._prepare(vector)
        await self.store.upsert(self.COLLECTION, {"_id": id_, "vector": normalized.tolist(), **metadata})
        if self._index is not None:
            self._index.add(id_, normalized, metadata)
        await self._bump()

    async def search(self, vector: list[float], top_k: int = 10, dept_id: Optional[str] = None) -> list[dict[str, Any]]:
        index = await self._ensure_loaded()
        return index.search(vector, top_k=top_k, dept_id=dept_id)

    async def delete_by_doc(self, doc_id: str) -> None:
        rows = await self.store.find(self.COLLECTION, {"doc_id": doc_id})
        for row in rows:
            await self.store.delete(self.COLLECTION, row["_id"])
        if self._index is not None:
            self._index.delete_by_doc(doc_id)
        if rows:
            await self._bump()

    async def count(self) -> int:
        return await self.store.count(self.COLLECTION)


def build_vector_store(backend: str, store=None, refresh_seconds: float = 5.0) -> VectorStore:
    if backend == "mongo" and store is not None:
        return MongoVectorStore(store, refresh_seconds=refresh_seconds)
    if backend == "chroma":
        try:
            return ChromaVectorStore()
        except Exception as exc:  # noqa: BLE001
            logger.warning("Chroma 初始化失败(%s)，回退内存向量库", exc)
    return MemoryVectorStore()
