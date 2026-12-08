"""检索相关性门槛：去掉与问题没有实质词重叠的召回结果。

混合检索总会返回 top-k；向量回退到 hash 或问题本身不在语料覆盖范围时，top-k 可能全是无关条款。
回答前先过一道词面门槛：问题（含改写后的各条 query）的实词至少要在 chunk 里出现一个，
且至少有一条证据覆盖"某一条 query"实词的三分之一，否则视为没有依据，交给拒答逻辑。
门槛按单条 query 计算：多条 query 的词合在一起算会把门槛越抬越高（例如再追加一条中文原问题，
英文段落永远凑不够），召回明明对了也会被整体判成"没找到"。
"""
from __future__ import annotations

import math
import re
from typing import Any, Iterable

STOPWORDS = {
    # 英文功能词与问句里的泛词
    "the", "and", "for", "are", "was", "were", "with", "that", "this", "what", "which", "who", "whom", "how", "when",
    "where", "why", "does", "did", "can", "could", "should", "would", "will", "may", "might", "must", "have", "has",
    "had", "you", "your", "our", "their", "they", "them", "there", "here", "from", "into", "about", "any", "all",
    "some", "much", "many", "more", "most", "than", "then", "also", "not", "but", "per", "get", "got", "use", "used",
    "need", "want", "know", "tell", "please", "is", "am", "be", "do", "of", "to", "in", "on", "at", "by", "or", "an",
    "a", "i", "me", "my", "we", "us", "it", "its", "if", "as", "so", "policy", "policies", "gitlab", "team", "member",
    "members", "company", "rule", "rules",
    # 中文泛词
    "什么", "怎么", "如何", "哪些", "多少", "可以", "能否", "是否", "我们", "你们", "他们", "公司", "规定", "制度",
    "一下", "需要", "要求", "问题", "请问", "这个", "那个", "有没有",
}
WORD = re.compile(r"[a-z][a-z0-9'-]{2,}|\d+(?:\.\d+)?")
CJK = re.compile(r"[一-鿿]+")


def _stem(w: str) -> str:
    for suf in ("ies", "es", "s"):
        if w.endswith(suf) and len(w) - len(suf) >= 3:
            return w[: -len(suf)] + ("y" if suf == "ies" else "")
    return w


def terms(text: str) -> set[str]:
    text = text.lower()
    out = {_stem(w) for w in WORD.findall(text) if w not in STOPWORDS}
    for seg in CJK.findall(text):
        try:
            import jieba  # noqa: PLC0415  延迟导入

            toks = jieba.cut(seg)
        except ImportError:
            toks = [seg[i:i + 2] for i in range(len(seg) - 1)]
        out |= {t for t in toks if len(t) >= 2 and t not in STOPWORDS}
    return out


def filter_relevant(queries: Iterable[str], chunks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """返回通过门槛的 chunks（保持原顺序）；整体不达标时返回空列表。"""
    per_query = [t for t in (terms(q) for q in queries) if t]
    if not per_query:
        return []
    q_terms = set().union(*per_query)
    kept, passed = [], False
    for c in chunks:
        c_terms = terms(c.get("content", ""))
        overlap = len(q_terms & c_terms)
        c["term_overlap"] = overlap
        if overlap >= 1:
            kept.append(c)
        if not passed:
            passed = any(len(t & c_terms) >= max(1, math.ceil(len(t) / 3)) for t in per_query)
    return kept if passed else []
