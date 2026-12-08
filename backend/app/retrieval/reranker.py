"""重排序。

优先级：
1. RelayReranker —— 经中转站调用 bge-reranker-v2-m3（需中转站 key，且中转站要提供该重排模型；
   当前中转站的模型列表里没有任何 rerank 模型，调用会 400 并回退启发式）
2. CrossEncoderReranker —— 本地 sentence-transformers（可选）
3. HeuristicReranker —— 关键词重叠启发式（零成本回退）
"""
from __future__ import annotations

import re
from typing import Any, Optional

from app.llm.relay import RelayClient
from app.retrieval.bm25 import tokenize
from app.utils.logging import get_logger

logger = get_logger(__name__)


class Reranker:
    """重排序接口。"""

    async def rerank(self, query: str, candidates: list[dict[str, Any]], top_k: int = 5) -> list[dict[str, Any]]:
        raise NotImplementedError


RRF_MAX = 2.0 / 61  # BM25 和向量都排第一时的 RRF 分（RRF_K=60）


class HeuristicReranker(Reranker):
    """启发式重排：RRF 融合分 + 查询词覆盖率 + 条款编号命中（零成本回退）。

    分数落在 0–1 附近，不同 query 的结果可以直接比较。以前的基础分用的是 c["score"]——
    对 BM25 命中就是未归一化的原始分（常在 10–20），覆盖率那 0.3 几乎不起作用，向量一路也被忽略；
    结果是只因为出现了 "business" 这种泛词，"Business Cards" 能排到 "Hotels" 前面。"""

    async def rerank(self, query: str, candidates: list[dict[str, Any]], top_k: int = 5) -> list[dict[str, Any]]:
        q_tokens = set(tokenize(query))
        for c in candidates:
            content = c.get("content", "")
            c_tokens = set(tokenize(content))
            overlap = len(q_tokens & c_tokens) / max(len(q_tokens), 1)
            clause_hit = 1.0 if re.search(r"第[一二三四五六七八九十百0-9]+条", content) else 0.0
            fused = min(float(c.get("_rrf", 0.0)) / RRF_MAX, 1.0)
            c["rerank_score"] = 0.5 * fused + 0.5 * overlap + 0.1 * clause_hit
        ranked = sorted(candidates, key=lambda x: x.get("rerank_score", 0.0), reverse=True)
        return ranked[:top_k]


class RelayReranker(Reranker):
    """经中转站调用 bge-reranker（bge-reranker-v2-m3）。"""

    def __init__(self, relay: RelayClient, model_name: str = "BAAI/bge-reranker-v2-m3") -> None:
        self.relay = relay
        self.model_name = model_name

    async def rerank(self, query: str, candidates: list[dict[str, Any]], top_k: int = 5) -> list[dict[str, Any]]:
        if not candidates:
            return []
        docs = [c.get("content", "") for c in candidates]
        try:
            scores = await self.relay.rerank(query, docs, model=self.model_name)
        except Exception as exc:  # noqa: BLE001 - 重排失败回退启发式
            logger.warning("中转站 rerank 失败(%s)，回退启发式", exc)
            return await HeuristicReranker().rerank(query, candidates, top_k)
        for c, s in zip(candidates, scores):
            c["rerank_score"] = float(s)
        ranked = sorted(candidates, key=lambda x: x.get("rerank_score", 0.0), reverse=True)
        return ranked[:top_k]


class CrossEncoderReranker(Reranker):
    """本地 cross-encoder 重排（可选，需 sentence-transformers）。"""

    def __init__(self, model_name: str = "BAAI/bge-reranker-v2-m3") -> None:
        self.model_name = model_name
        self._model = None

    async def rerank(self, query: str, candidates: list[dict[str, Any]], top_k: int = 5) -> list[dict[str, Any]]:
        if self._model is None:
            from sentence_transformers import CrossEncoder  # 延迟导入

            self._model = CrossEncoder(self.model_name)
        pairs = [(query, c.get("content", "")) for c in candidates]
        scores = self._model.predict(pairs)
        for c, s in zip(candidates, scores):
            c["rerank_score"] = float(s)
        ranked = sorted(candidates, key=lambda x: x.get("rerank_score", 0.0), reverse=True)
        return ranked[:top_k]


def build_reranker(enabled: bool, model_name: str = "BAAI/bge-reranker-v2-m3", relay: Optional[RelayClient] = None) -> Reranker:
    if enabled:
        if relay is not None and relay.api_key:
            return RelayReranker(relay, model_name)
        try:
            import sentence_transformers  # noqa: F401

            return CrossEncoderReranker(model_name)
        except ImportError:
            logger.warning("未配置中转站 key 且未安装 sentence-transformers，回退启发式重排")
    return HeuristicReranker()
