"""向量模型客户端。

provider:
- relay：经中转站调用 bge-m3（默认）
- local：本地 sentence-transformers（离线 fallback）
- hash ：确定性哈希向量（仅开发/测试，无网络可用）
"""
from __future__ import annotations
from typing import Optional

import asyncio
import hashlib
import math
import re
from collections import Counter

from app.config import Settings
from app.llm.relay import RelayClient
from app.utils.logging import get_logger

logger = get_logger(__name__)
EMBED_BATCH = 32


class EmbeddingClient:
    def __init__(self, settings: Settings, relay: Optional[RelayClient] = None, cache=None) -> None:
        self.settings = settings
        self.provider = settings.embedding_provider.lower()
        self.model = settings.embedding_model
        self.dim = settings.embedding_dim
        self.relay = relay
        self.cache = cache  # app.storage.index_cache.IndexCache（可选）：只缓存真实向量，不缓存 hash 回退
        self._local_model = None
        self.stats: Counter = Counter()

    def _cache_key(self, text: str) -> str:
        return self.cache.embedding_key(self.model, self.settings.embedding_dim, text)

    async def embed(self, texts: list[str], *, cache_write: bool = True) -> list[list[float]]:
        if not texts:
            return []
        if self.provider == "relay":
            if self.relay is None or not self.settings.relay_api_key:
                logger.warning("未配置中转站 key，回退到 hash 向量（仅开发用）")
                return [self._hash_embed(t) for t in texts]
            if self.cache is None:
                return await self._relay_embed(texts, None)
            keys = [self._cache_key(t) for t in texts]
            found = self.cache.get_embeddings(keys)
            self.stats["cache_hit"] += sum(1 for k in keys if k in found)
            missing: dict[str, str] = {}
            for k, t in zip(keys, texts):
                if k not in found:
                    missing.setdefault(k, t)
            if missing:
                vecs = await self._relay_embed(list(missing.values()), list(missing.keys()) if cache_write else None)
                found.update(zip(missing.keys(), vecs))
            return [found[k] for k in keys]
        if self.provider == "local":
            return self._local_embed(texts)
        return [self._hash_embed(t) for t in texts]

    async def _relay_embed(self, texts: list[str], cache_keys: Optional[list[str]]) -> list[list[float]]:
        """分批请求（大文档一次上百个 chunk 会触发网关超时），每批失败重试一次，仍失败才回退 hash 向量。

        cache_keys 不为空时，把成功拿到的真实向量写入缓存（hash 回退向量绝不写入）。
        """
        out: list[list[float]] = []
        for i in range(0, len(texts), EMBED_BATCH):
            batch = texts[i : i + EMBED_BATCH]
            for attempt in (1, 2):
                try:
                    vecs = await self.relay.embed(batch, model=self.model)
                    if len(vecs) != len(batch):
                        raise ValueError(f"返回 {len(vecs)} 条向量，期望 {len(batch)}")
                    self.dim = len(vecs[0])
                    out.extend(vecs)
                    self.stats["remote"] += len(batch)
                    if self.cache is not None and cache_keys is not None:
                        try:
                            self.cache.put_embeddings(list(zip(cache_keys[i : i + EMBED_BATCH], vecs)))
                        except Exception as exc:  # noqa: BLE001 - 缓存写失败不影响入库
                            logger.warning("向量缓存写入失败: %s", exc)
                    break
                except Exception as exc:  # noqa: BLE001 - 向量失败不应阻断入库主流程
                    if attempt == 2:
                        logger.warning("中转站向量失败(%s)，该批 %d 条回退 hash 向量", exc, len(batch))
                        self.stats["fallback"] += len(batch)
                        out.extend(self._hash_embed(t) for t in batch)
                    else:
                        await asyncio.sleep(2.0)
        return out

    async def embed_query(self, text: str) -> list[float]:
        # 查询向量只读缓存、不写入：避免把用户提问持久化到磁盘，也避免缓存无限增长
        vecs = await self.embed([text], cache_write=False)
        return vecs[0]

    def _local_embed(self, texts: list[str]) -> list[list[float]]:
        try:
            from sentence_transformers import SentenceTransformer  # 延迟导入，可选依赖
        except ImportError:
            logger.warning("未安装 sentence-transformers，回退 hash 向量")
            return [self._hash_embed(t) for t in texts]
        if self._local_model is None:
            self._local_model = SentenceTransformer(self.model)
        vecs = self._local_model.encode(texts, normalize_embeddings=True)
        return [v.tolist() for v in vecs]

    def _hash_embed(self, text: str) -> list[float]:
        """确定性哈希向量：对字符 n-gram 做 hashing 得到稀疏向量，再归一化。

        仅用于离线开发/测试，不具备真实语义，但保证 cosine 可计算且文本相似者相近。
        """
        text = self._normalize(text)
        dim = max(self.dim, 128)
        vec = [0.0] * dim
        ngrams = [text]
        if len(text) > 2:
            ngrams += [text[i : i + 2] for i in range(len(text) - 1)]
        for ng in ngrams:
            for suffix in ("", " "):
                h = hashlib.md5((ng + suffix).encode("utf-8")).digest()
                idx = int.from_bytes(h[:4], "big") % dim
                sign = 1.0 if h[4] % 2 == 0 else -1.0
                vec[idx] += sign
        norm = math.sqrt(sum(x * x for x in vec)) or 1.0
        return [x / norm for x in vec]

    @staticmethod
    def _normalize(text: str) -> str:
        text = re.sub(r"\s+", "", text)
        return text.lower()
