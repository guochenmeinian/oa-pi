"""元数据提取：LLM 抽取 effective_date / doc_type / keywords / applicable_scope / cross_refs。

同时提供 jieba 关键词抽取（供 BM25 / chunk keywords 使用）。
"""
from __future__ import annotations

import asyncio
from collections import Counter
from typing import Any

from app.llm.client import ChatMessage, LLMClient
from app.storage.index_cache import sha1
from app.utils.logging import get_logger

logger = get_logger(__name__)

EXTRACT_PROMPT = """Extract metadata from a company handbook page. Return JSON only, no explanation.

Fields:
- effective_date: date the policy takes effect (YYYY-MM-DD) or null
- doc_type: one of policy | process | guide | benefits | form | other
- keywords: 3-8 short English key phrases an employee would search for
- applicable_scope: subset of all | managers | people_ops | contractors | new_hires
- cross_refs: titles of other handbook pages this page refers to ([] if none)

{{"effective_date": null, "doc_type": "...", "keywords": [], "applicable_scope": [], "cross_refs": []}}

Title: {title}

Text (excerpt):
{text}
"""


class MetadataExtractor:
    CACHE_KIND = "metadata"

    def __init__(self, llm: LLMClient, cache=None) -> None:
        self.llm = llm
        self.cache = cache  # app.storage.index_cache.IndexCache（可选）
        self.stats: Counter = Counter()

    async def extract(self, title: str, text: str) -> dict[str, Any]:
        text = text[:6000]  # 截断控制成本
        prompt = EXTRACT_PROMPT.format(title=title, text=text)
        # 缓存键 = sha1(提示词全文)：包含模板、标题与正文摘录；模板改动会自然失效
        cache_key = sha1(self.CACHE_KIND, prompt) if self.cache is not None else ""
        if self.cache is not None:
            cached = self.cache.get_json(self.CACHE_KIND, cache_key)
            if cached is not None:
                self.stats["cache_hit"] += 1
                return self._normalize(cached)
        messages = [
            ChatMessage.system("You extract structured metadata from company policy pages and return strict JSON."),
            ChatMessage.user(prompt),
        ]
        # 配置了 key 时对限流 / 网络抖动做两次退避重试；未配置（离线测试）直接走默认值
        attempts = 3 if getattr(self.llm, "api_key", "") else 1
        for attempt in range(attempts):
            try:
                data = await self.llm.complete_json(messages, temperature=0.0)
                result = self._normalize(data)
                self.stats["remote"] += 1
                if self.cache is not None and isinstance(data, dict):
                    self.cache.put_json(self.CACHE_KIND, cache_key, result)
                return result
            except Exception as exc:  # noqa: BLE001 - 元数据失败不阻断入库
                if attempt < attempts - 1:
                    await asyncio.sleep(2.0 * (attempt + 1))
                    continue
                logger.warning("元数据抽取失败(%s)，使用默认值", exc)
        self.stats["fallback"] += 1  # 默认值不写缓存，下次入库会重试
        return {
            "effective_date": None,
            "doc_type": "other",
            "keywords": [],
            "applicable_scope": ["all"],
            "cross_refs": [],
        }

    @staticmethod
    def _normalize(data: Any) -> dict[str, Any]:
        if not isinstance(data, dict):
            return {"effective_date": None, "doc_type": "other", "keywords": [], "applicable_scope": ["all"], "cross_refs": []}
        allowed_types = {"policy", "process", "guide", "benefits", "form", "other"}
        allowed_scope = {"all", "managers", "people_ops", "contractors", "new_hires"}
        return {
            "effective_date": data.get("effective_date") or None,
            "doc_type": data.get("doc_type") if data.get("doc_type") in allowed_types else "other",
            "keywords": [str(k) for k in (data.get("keywords") or [])][:8],
            "applicable_scope": [s for s in (data.get("applicable_scope") or []) if s in allowed_scope] or ["all"],
            "cross_refs": [str(r) for r in (data.get("cross_refs") or [])],
        }


def extract_keywords(text: str, top_k: int = 6) -> list[str]:
    """jieba TF-IDF 关键词抽取（纯本地，供 chunk keywords / BM25 增强）。"""
    try:
        import jieba.analyse  # 延迟导入

        return jieba.analyse.extract_tags(text, topK=top_k, withWeight=False)
    except Exception:  # noqa: BLE001
        return []
