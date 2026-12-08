"""对话模型目录：有哪些模型可选、怎么告诉 pi 用哪个、单价。模型由 pi 调用，后端不直接调模型。

两类供应商（pi 侧同名）：
  main   主模型：LLM_* 配置了就用它，否则 DEEPSEEK_*
  relay  中转站：RELAY_BASE_URL / RELAY_API_KEY，一个 key 下有多家模型（CHAT_MODELS 列出）
选哪个模型显式传 ModelOption，不走全局状态。
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Optional

from app.config import Settings

VENDORS = (("deepseek", "DeepSeek"), ("gpt", "OpenAI"), ("claude", "Anthropic"), ("gemini", "Google"),
           ("qwen", "Qwen"), ("glm", "Zhipu"), ("kimi", "Moonshot"), ("doubao", "ByteDance"))


@dataclass(frozen=True)
class ModelOption:
    id: str                       # 发给供应商的模型名
    provider: str                 # main | relay
    base_url: str = field(repr=False, default="")
    api_key: str = field(repr=False, default="")
    price: Optional[tuple[float, float, float]] = None   # 每百万 token：未命中输入、命中缓存输入、输出

    @property
    def label(self) -> str:
        return self.id.split("/")[-1]

    @property
    def vendor(self) -> str:
        m = self.label.lower()
        return next((name for key, name in VENDORS if m.startswith(key)), "")

    @property
    def ref(self) -> dict[str, str]:
        """发给 pi 的模型引用（pi 按 provider 名找地址和 key）。"""
        return {"provider": self.provider, "id": self.id}

    def public(self, default: bool = False) -> dict[str, Any]:
        price = dict(zip(("input_miss", "input_hit", "output"), self.price)) if self.price else None
        return {"id": self.id, "label": self.label, "provider": self.provider, "vendor": self.vendor,
                "price": price, "default": default}

    def cost(self, usage: list[dict[str, int]]) -> Optional[float]:
        """按单价估算费用（美元或单价所用货币）；没配单价返回 None。"""
        if not self.price:
            return None
        miss, hit, out = self.price
        total = 0.0
        for u in usage:
            cached = u.get("cache_read", 0)
            total += (u.get("prompt", 0) - cached) * miss + cached * hit + u.get("output", 0) * out
        return round(total / 1e6, 6)


def _prices(settings: Settings) -> dict[str, tuple[float, float, float]]:
    try:
        raw = json.loads(settings.model_prices or "{}")
    except ValueError:
        return {}
    return {k: (float(v[0]), float(v[1]), float(v[2])) for k, v in raw.items()
            if isinstance(v, (list, tuple)) and len(v) == 3}


def catalog(settings: Settings) -> list[ModelOption]:
    prices = _prices(settings)
    out: list[ModelOption] = []
    if settings.llm_api_key:
        mid = settings.llm_model or settings.deepseek_model
        out.append(ModelOption(mid, "main", settings.llm_base_url, settings.llm_api_key, prices.get(mid)))
    elif settings.deepseek_api_key:
        mid = settings.deepseek_model
        out.append(ModelOption(mid, "main", settings.deepseek_base_url, settings.deepseek_api_key, prices.get(mid)))
    if settings.relay_api_key:
        for mid in (m.strip() for m in settings.chat_models.split(",")):
            if mid and all(o.id != mid for o in out):
                out.append(ModelOption(mid, "relay", settings.relay_base_url, settings.relay_api_key, prices.get(mid)))
    return out


def default_model(settings: Settings) -> Optional[ModelOption]:
    models = catalog(settings)
    return next((m for m in models if m.id == settings.default_chat_model), models[0] if models else None)


def resolve(settings: Settings, model_id: str = "") -> Optional[ModelOption]:
    """按 id 找模型；空 id → 默认模型；未知 id → None。"""
    if not model_id:
        return default_model(settings)
    return next((m for m in catalog(settings) if m.id == model_id), None)
