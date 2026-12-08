"""BM25 关键词检索（jieba 中文分词 + 纯 Python 倒排表实现，无外部索引依赖）。"""
from __future__ import annotations

import asyncio
import hashlib
import heapq
import math
import re
import time
from collections import Counter
from typing import Any, Optional

from app.utils.logging import get_logger

logger = get_logger(__name__)


def tokenize(text: str) -> list[str]:
    """中文分词 + 英文小写分词。"""
    text = text.lower()
    tokens: list[str] = []
    try:
        import jieba  # 延迟导入

        tokens = [t for t in jieba.cut(text) if t.strip()]
    except ImportError:
        tokens = re.findall(r"[\u4e00-\u9fff]|[a-z0-9]+", text)
    # 过滤纯标点/空白
    tokens = [t for t in tokens if t.strip() and not re.fullmatch(r"[\W_]+", t)]
    return tokens


class BM25Index:
    """BM25 检索器，支持按部门过滤。

    倒排表实现：term → {chunk_id: tf}；查询只遍历命中 term 的 posting，
    2 万 chunk 规模下单次查询为毫秒级（旧实现对每个 query term 扫描全部 chunk）。
    """

    def __init__(self, k1: float = 1.5, b: float = 0.75) -> None:
        self.k1 = k1
        self.b = b
        self._docs: dict[str, dict[str, Any]] = {}  # id -> {content, dept_id, ...}
        self._postings: dict[str, dict[str, int]] = {}  # term -> {id: tf}
        self._doc_terms: dict[str, list[str]] = {}  # id -> 去重后的 term 列表（删除用）
        self._doc_len: dict[str, int] = {}
        self._total_len: int = 0
        self._avg_len: float = 0.0
        self._n: int = 0

    def index(self, docs: list[dict[str, Any]]) -> None:
        """docs: [{_id, content, dept_id, ...}]，全量重建索引。"""
        self.__init__(self.k1, self.b)
        for d in docs:
            self.add(d)

    def add(self, doc: dict[str, Any]) -> None:
        """增量添加单篇；同 id 重复添加视为替换。"""
        id_ = doc["_id"]
        toks = tokenize(doc.get("content", ""))
        if id_ in self._docs:
            self.remove(id_)
        if not toks:
            return
        tf = Counter(toks)
        self._docs[id_] = doc
        self._doc_terms[id_] = list(tf)
        for t, c in tf.items():
            self._postings.setdefault(t, {})[id_] = c
        self._doc_len[id_] = len(toks)
        self._total_len += len(toks)
        self._n = len(self._docs)
        self._avg_len = self._total_len / max(self._n, 1)

    def remove(self, doc_id: str) -> None:
        if doc_id not in self._docs:
            return
        for t in self._doc_terms.pop(doc_id, []):
            posting = self._postings.get(t)
            if posting is not None:
                posting.pop(doc_id, None)
                if not posting:
                    del self._postings[t]
        self._docs.pop(doc_id, None)
        self._total_len -= self._doc_len.pop(doc_id, 0)
        self._n = len(self._docs)
        self._avg_len = self._total_len / max(self._n, 1)

    @property
    def _df(self) -> Counter:
        """兼容旧属性：term → 文档频次。"""
        return Counter({t: len(p) for t, p in self._postings.items()})

    def search(self, query: str, top_k: int = 10, dept_id: Optional[str] = None) -> list[dict[str, Any]]:
        q_tokens = tokenize(query)
        if not q_tokens or self._n == 0:
            return []
        scores: dict[str, float] = {}
        qf = Counter(q_tokens)
        avg = max(self._avg_len, 1e-6)
        for t, qt in qf.items():
            posting = self._postings.get(t)
            if not posting:
                continue
            df = len(posting)
            idf = math.log(1 + (self._n - df + 0.5) / (df + 0.5))
            for id_, tf in posting.items():
                denom = tf + self.k1 * (1 - self.b + self.b * self._doc_len[id_] / avg)
                scores[id_] = scores.get(id_, 0.0) + idf * (tf * (self.k1 + 1)) / denom * qt

        # 部门过滤必须发生在 top-k 截断之前，否则其它部门的高分结果会
        # 挤掉目标部门本应返回的候选。
        items = scores.items()
        if dept_id:
            items = [item for item in items if self._docs[item[0]].get("dept_id") == dept_id]
        ranked = heapq.nlargest(top_k, items, key=lambda x: x[1])
        out = []
        for id_, score in ranked:
            doc = self._docs[id_]
            out.append({"id": id_, "score": float(score), **doc})
        return out


class SharedBM25Index:
    """多进程共享存储上的词法检索：索引缓存在进程内，存储里的文档变了才重建。

    以前每次 search 都把全部 active chunks（约 2 万段）读出来重新分词建索引，一次 7–8 秒，
    一次 search_policies 有 3–4 条 query 就要 30 多秒。现在用"active 文档清单 + chunk 总数"做指纹，
    最多每 CHECK_SECONDS 秒对一次指纹；入库、归档、替换文档都会改变指纹，下次搜索自动重建。
    只建一份全量索引，按部门检索时在打分后过滤（IDF 用全量语料，各部门口径一致）。
    """

    CHECK_SECONDS = 5.0

    def __init__(self, store, k1: float = 1.5, b: float = 0.75) -> None:
        self.store = store
        self.k1 = k1
        self.b = b
        self._index: Optional[BM25Index] = None
        self._fingerprint: Optional[str] = None
        self._checked_at = 0.0
        self._lock = asyncio.Lock()

    def index(self, docs: list[dict[str, Any]]) -> None:
        self.invalidate()

    def add(self, doc: dict[str, Any]) -> None:
        self.invalidate()

    def remove(self, doc_id: str) -> None:
        self.invalidate()

    def invalidate(self) -> None:
        """本进程改了语料时立即失效；其它进程改的靠指纹发现。"""
        self._checked_at = 0.0
        self._fingerprint = None

    async def _current_fingerprint(self) -> str:
        docs = await self.store.list_documents(status="active")
        key = sorted(f"{d['_id']}:{d.get('version', '')}:{d.get('updated_at', '')}" for d in docs)
        total = await self.store.count("chunks")
        return hashlib.sha1(("|".join(key) + f"#{total}").encode()).hexdigest()

    async def _ensure_index(self) -> BM25Index:
        now = time.monotonic()
        if self._index is not None and now - self._checked_at < self.CHECK_SECONDS:
            return self._index
        async with self._lock:
            if self._index is not None and time.monotonic() - self._checked_at < self.CHECK_SECONDS:
                return self._index
            fingerprint = await self._current_fingerprint()
            if self._index is None or fingerprint != self._fingerprint:
                fresh = BM25Index(k1=self.k1, b=self.b)
                fresh.index(await self.store.list_active_chunks(None))
                self._index, self._fingerprint = fresh, fingerprint
            self._checked_at = time.monotonic()
            return self._index

    async def search(self, query: str, top_k: int = 10, dept_id: Optional[str] = None) -> list[dict[str, Any]]:
        index = await self._ensure_index()
        return index.search(query, top_k=top_k, dept_id=dept_id)
