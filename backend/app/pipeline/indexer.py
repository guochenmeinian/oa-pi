"""入库编排：解析 → 清洗 → 语义切片 → 元数据提取 → 向量化 → 索引构建。"""
from __future__ import annotations

import asyncio
import hashlib
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union

from app.llm.embeddings import EmbeddingClient
from app.pipeline.chunker import Chunker
from app.pipeline.cleaner import TextCleaner
from app.pipeline.metadata_extractor import MetadataExtractor, extract_keywords
from app.pipeline.parser import DocumentParser
from app.retrieval.bm25 import BM25Index
from app.retrieval.vector_store import VectorStore
from app.storage.store import DataStore
from app.utils.logging import get_logger

logger = get_logger(__name__)


class DuplicateDocumentError(ValueError):
    """同一部门已存在内容完全相同的文档。"""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def file_hash(path: Union[str, Path]) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return "sha256:" + h.hexdigest()


class Indexer:
    def __init__(
        self,
        store: DataStore,
        vector_store: VectorStore,
        embeddings: EmbeddingClient,
        bm25: BM25Index,
        llm=None,
        cache=None,
    ) -> None:
        self.store = store
        self.vector_store = vector_store
        self.embeddings = embeddings
        self.bm25 = bm25
        self.parser = DocumentParser()
        self.cleaner = TextCleaner()
        self.chunker = Chunker()
        self.metadata_extractor = MetadataExtractor(llm, cache=cache) if llm is not None else None
        self.organization_memory = None

    async def ingest(
        self,
        file_path: Union[str, Path],
        dept_id: str,
        uploaded_by: str = "system",
        metadata: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        """入库一个文件。metadata 可覆盖 title/effective_date/doc_type/acl，并附加 source_id/source_url 等来源字段。"""
        file_path = Path(file_path)
        if not file_path.exists():
            raise FileNotFoundError(f"文件不存在: {file_path}")

        incoming_hash = file_hash(file_path)
        dept_docs = await self.store.list_documents(dept_id=dept_id)
        duplicate = next(
            (d for d in dept_docs if (d.get("source") or {}).get("file_hash") == incoming_hash and d.get("status") != "deleted"),
            None,
        )
        if duplicate:
            raise DuplicateDocumentError(f"相同文件已入库：{duplicate.get('title', duplicate['_id'])}")

        # 1. 解析
        parsed = self.parser.parse(file_path)
        # 2. 清洗
        cleaned = self.cleaner.clean(parsed)
        # 3. 语义切片
        chunks = self.chunker.chunk(cleaned)
        if not chunks:
            raise ValueError(f"文档未解析出有效内容: {file_path}")
        # 4. 元数据提取（LLM，可选）
        meta: dict[str, Any] = {"effective_date": None, "doc_type": "other", "keywords": [], "applicable_scope": ["all"], "cross_refs": []}
        if self.metadata_extractor is not None:
            meta = await self.metadata_extractor.extract(cleaned.title, cleaned.text)
        override = metadata or {}
        if override.get("title"):
            cleaned.title = override["title"]
        for key in ("effective_date", "doc_type", "applicable_scope"):
            if override.get(key):
                meta[key] = override[key]

        # 同部门同标题视为同一份制度：新文件就绪后直接替换旧文件，不保留历史版本。
        same_title = [d for d in dept_docs if d.get("title") == cleaned.title and d.get("status") != "deleted"]
        doc_id = uuid.uuid4().hex
        doc: dict[str, Any] = {
            "_id": doc_id,
            "dept_id": dept_id,
            "title": cleaned.title,
            "doc_type": meta.get("doc_type", "other"),
            "version": "1.0",
            "status": "indexing",
            "effective_date": meta.get("effective_date"),
            "expiry_date": None,
            "source": {
                "file_name": file_path.name,
                "file_hash": incoming_hash,
                "uploaded_by": uploaded_by,
                "uploaded_at": now_iso(),
                **{k: override[k] for k in ("source_id", "source_url", "commit") if override.get(k)},
            },
            "acl": override.get("acl") or ["all"],
            "tags": meta.get("keywords", []),
            "chunk_count": len(chunks),
            "vector_status": "pending",
            "applicable_scope": meta.get("applicable_scope", ["all"]),
            "cross_refs": meta.get("cross_refs", []),
            "created_at": now_iso(),
            "updated_at": now_iso(),
        }
        await self.store.insert_document(doc)

        stored_chunks: list[dict[str, Any]] = []
        try:
            # 5. 向量化
            texts = [c["content"] for c in chunks]
            vectors = await self.embeddings.embed(texts)

            # 6. 索引构建（向量 + BM25 + MongoDB chunks）
            for i, chunk in enumerate(chunks):
                if i and i % 8 == 0:
                    # jieba 关键词 / BM25 分词是纯 CPU；缓存命中时整篇没有真正挂起的 await，定期让出事件循环，
                    # 避免后台批量入库期间 HTTP 请求被卡住
                    await asyncio.sleep(0)
                chunk_id = f"{doc_id}:{i}"
                content = chunk["content"]
                chunk_doc: dict[str, Any] = {
                    "_id": chunk_id,
                    "doc_id": doc_id,
                    "dept_id": dept_id,
                    "chunk_index": i,
                    "section_path": chunk["section_path"],
                    "section_title": chunk["section_title"],
                    "content": content,
                    "content_hash": chunk["content_hash"],
                    "char_count": chunk["char_count"],
                    "embedding_id": chunk_id,
                    "keywords": extract_keywords(content),
                    "metadata": chunk["metadata"],
                }
                stored_chunks.append(chunk_doc)
                await self.vector_store.add(
                    chunk_id, vectors[i],
                    {"doc_id": doc_id, "dept_id": dept_id, "chunk_index": i},
                )
                self.bm25.add(chunk_doc)
            await self.store.insert_chunks(stored_chunks)
            await self.store.update_document(
                doc_id, {"status": "active", "vector_status": "ready", "chunk_count": len(stored_chunks)}
            )
        except Exception:
            # 避免失败入库留下可检索的半成品。
            await self.vector_store.delete_by_doc(doc_id)
            for c in stored_chunks:
                self.bm25.remove(c["_id"])
            await self.store.delete_chunks_by_doc(doc_id)
            await self.store.delete("documents", doc_id)
            raise

        # 新文件完整就绪后才删除旧文件（含切片和索引），保证替换是 fail-safe 的。
        for old in same_title:
            await self._remove_from_runtime_indexes(old["_id"])
            await self.store.delete_chunks_by_doc(old["_id"])
            await self.store.delete("documents", old["_id"])
            if self.organization_memory is not None:
                await self.organization_memory.invalidate_document(old["_id"], "document_replaced")
        logger.info("入库完成: %s (%d chunks, dept=%s)", file_path.name, len(stored_chunks), dept_id)
        return await self.store.get_document(doc_id) or doc

    async def reindex(self, doc_id: str) -> dict[str, Any]:
        """使用 MongoDB 中持久化的 chunk 正文重建向量和 BM25 索引。"""
        doc = await self.store.get_document(doc_id)
        if doc is None:
            raise KeyError(f"文档不存在: {doc_id}")
        old_chunks = await self.store.list_chunks_by_doc(doc_id)
        if not old_chunks:
            raise ValueError(f"文档没有可重建的 chunk: {doc_id}")
        for c in old_chunks:
            self.bm25.remove(c["_id"])
        await self.vector_store.delete_by_doc(doc_id)
        vectors = await self.embeddings.embed([c["content"] for c in old_chunks])
        for c, vector in zip(old_chunks, vectors):
            await self.vector_store.add(
                c["_id"], vector,
                {"doc_id": doc_id, "dept_id": c["dept_id"], "chunk_index": c["chunk_index"]},
            )
            if doc.get("status") == "active":
                self.bm25.add(c)
        await self.store.update_document(doc_id, {"vector_status": "ready", "updated_at": now_iso()})
        logger.info("文档 %s 索引已重建", doc_id)
        return await self.store.get_document(doc_id) or doc

    async def set_status(self, doc_id: str, status: str) -> dict[str, Any]:
        doc = await self.store.get_document(doc_id)
        if doc is None:
            raise KeyError(doc_id)
        if status == "active":
            await self.store.update_document(doc_id, {"status": status, "updated_at": now_iso()})
            return await self.reindex(doc_id)
        await self.store.update_document(doc_id, {"status": status, "updated_at": now_iso()})
        await self._remove_from_runtime_indexes(doc_id)
        if self.organization_memory is not None:
            await self.organization_memory.invalidate_document(doc_id, f"document_{status}")
        return await self.store.get_document(doc_id) or doc

    async def _remove_from_runtime_indexes(self, doc_id: str) -> None:
        for chunk in await self.store.list_chunks_by_doc(doc_id):
            self.bm25.remove(chunk["_id"])
        await self.vector_store.delete_by_doc(doc_id)
