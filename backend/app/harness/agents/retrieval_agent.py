"""Retrieval Agent：执行混合检索（BM25 + 向量 + Rerank），按文档状态和 ACL 过滤后返回 top-k chunks。"""
from __future__ import annotations

from collections import OrderedDict
from typing import Any, Optional

from app.llm.embeddings import EmbeddingClient
from app.retrieval.hybrid import HybridRetriever
from app.utils.logging import get_logger

logger = get_logger(__name__)


class RetrievalAgent:
    def __init__(self, hybrid: HybridRetriever, embeddings: EmbeddingClient, store) -> None:
        self.hybrid = hybrid
        self.embeddings = embeddings
        self.store = store
        # 进程内的查询向量 LRU（不落盘）：模型连续几次 search 常会重复同一条检索词
        self._qvec: OrderedDict[str, list[float]] = OrderedDict()

    async def _query_vectors(self, queries: list[str]) -> dict[str, list[float]]:
        """一次请求批量算出所有查询向量；以前逐条串行调用，每条约 1–2 秒。"""
        missing = [q for q in dict.fromkeys(queries) if q not in self._qvec]
        if missing:
            vecs = await self.embeddings.embed(missing, cache_write=False)
            for q, v in zip(missing, vecs):
                self._qvec[q] = v
        out = {}
        for q in queries:
            self._qvec.move_to_end(q)
            out[q] = self._qvec[q]
        while len(self._qvec) > 512:
            self._qvec.popitem(last=False)
        return out

    async def retrieve(
        self, queries: list[str], dept_ids: Optional[list[str]] = None, top_k: int = 5, user_ctx=None,
    ) -> list[dict[str, Any]]:
        """多 query × 多部门检索，合并去重；传入 user_ctx 时过滤掉用户无权阅读的文档。"""
        if not queries:
            return []
        dept_ids = dept_ids or [None]
        seen: dict[str, dict[str, Any]] = {}

        vectors = await self._query_vectors(queries)
        for query in queries:
            vec = vectors[query]
            for dept_id in dept_ids:
                if dept_id == "dept_all":
                    dept_id = None
                hits = await self.hybrid.retrieve(query, vec, dept_id=dept_id)
                for h in hits:
                    id_ = h.get("id", "")
                    if id_ and id_ not in seen:
                        seen[id_] = h

        # 检索后统一从持久化存储回填完整 chunk，避免向量库只返回 metadata
        # 导致正文、关键词和章节信息缺失；同时在返回前强制校验文档仍为 active。
        chunks: list[dict[str, Any]] = []
        for chunk_id, hit in seen.items():
            stored = await self.store.get("chunks", chunk_id)
            if not stored:
                continue
            doc = await self.store.get_document(stored.get("doc_id", ""))
            if not doc or doc.get("status") != "active":
                continue
            if user_ctx is not None and not user_ctx.can_read_doc(doc.get("acl")):
                continue
            full = dict(hit)
            full.update(stored)
            full["id"] = chunk_id
            full["doc_title"] = doc.get("title", "")
            chunks.append(full)
        chunks.sort(key=lambda x: x.get("rerank_score", x.get("_rrf", x.get("score", 0.0))), reverse=True)
        return chunks[:top_k]
