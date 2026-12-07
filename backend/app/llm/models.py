"""可切换的对话模型目录，以及「本次请求用哪个模型」。

两类供应商（都走 OpenAI 兼容接口，pi 侧同名）：
  main   主模型：LLM_* 配置了就用它，否则 DEEPSEEK_*（直连 DeepSeek）
  relay  中转站：RELAY_BASE_URL / RELAY_API_KEY，一个 key 下有多家模型

目录 = 主模型 + CHAT_MODELS 里列出的中转站模型。前端选中的模型随请求带上（ChatRequest.model），
在请求范围内通过 ContextVar 生效：Python 的 LLMClient 和 pi_runtime 都按它发请求，所以 agent、事实核对、
记忆抽取用的是同一个模型，llm_calls 里记的也是实际模型。
"""
from __future__ import annotations

import json
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import asdict, dataclass
from typing import Any, Iterator, Optional

from app.config import Settings


@dataclass(frozen=True)
class ModelOption:
    id: str  # 发给供应商的模型名
    label: str
    provider: str  # main | relay
    vendor: str = ""  # 界面上的分组/标记
    # 每百万 token 的单价（未命中输入, 命中缓存的输入, 输出）；None = 未配置，费用不估算
    price: Optional[tuple[float, float, float]] = None

    def public(self, default: bool = False) -> dict[str, Any]:
        d = asdict(self)
        d["price"] = dict(zip(("input_miss", "input_hit", "output"), self.price)) if self.price else None
        d["default"] = default
        return d


CURRENT: ContextVar[Optional[ModelOption]] = ContextVar("chat_model", default=None)


def _vendor(model_id: str) -> str:
    m = model_id.lower().split("/")[-1]
    for key, name in (("deepseek", "DeepSeek"), ("gpt", "OpenAI"), ("claude", "Anthropic"), ("gemini", "Google"),
                      ("qwen", "Qwen"), ("glm", "Zhipu"), ("kimi", "Moonshot"), ("doubao", "ByteDance")):
        if m.startswith(key):
            return name
    return ""


def _label(model_id: str) -> str:
    return model_id.split("/")[-1]


def _prices(settings: Settings) -> dict[str, tuple[float, float, float]]:
    out = {}
    try:
        raw = json.loads(settings.model_prices or "{}")
    except ValueError:
        raw = {}
    for k, v in raw.items():
        if isinstance(v, (list, tuple)) and len(v) == 3:
            out[k] = (float(v[0]), float(v[1]), float(v[2]))
    return out


def main_model_id(settings: Settings) -> str:
    return (settings.llm_model or settings.deepseek_model) if settings.llm_api_key else settings.deepseek_model


def catalog(settings: Settings) -> list[ModelOption]:
    prices = _prices(settings)
    main = main_model_id(settings)
    out = [ModelOption(id=main, label=_label(main), provider="main", vendor=_vendor(main), price=prices.get(main))] \
        if (settings.llm_api_key or settings.deepseek_api_key) else []
    if settings.relay_api_key:
        for mid in (m.strip() for m in settings.chat_models.split(",")):
            if mid and mid != main and all(o.id != mid for o in out):
                out.append(ModelOption(id=mid, label=_label(mid), provider="relay", vendor=_vendor(mid),
                                       price=prices.get(mid)))
    return out


def default_model(settings: Settings) -> Optional[ModelOption]:
    models = catalog(settings)
    return next((m for m in models if m.id == settings.default_chat_model), models[0] if models else None)


def find(settings: Settings, model_id: Optional[str]) -> Optional[ModelOption]:
    """未知或未配置的模型返回 None（调用方回到默认模型）。"""
    if not model_id:
        return None
    return next((m for m in catalog(settings) if m.id == model_id), None)


def endpoint(settings: Settings, option: ModelOption) -> tuple[str, str]:
    """(base_url, api_key)。"""
    if option.provider == "relay":
        return settings.relay_base_url, settings.relay_api_key
    if settings.llm_api_key:
        return settings.llm_base_url, settings.llm_api_key
    return settings.deepseek_base_url, settings.deepseek_api_key


def price_of(settings: Settings, model_id: str) -> Optional[tuple[float, float, float]]:
    """按模型名查单价（MODEL_PRICES）；没配置返回 None。"""
    return _prices(settings).get(model_id)


@contextmanager
def use(option: Optional[ModelOption]) -> Iterator[None]:
    token = CURRENT.set(option)
    try:
        yield
    finally:
        CURRENT.reset(token)
