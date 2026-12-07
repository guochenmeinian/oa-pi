"""主力对话模型客户端。

优先使用通用 OpenAI 兼容配置（LLM_API_KEY / LLM_BASE_URL / LLM_MODEL，例如 Turing API），
未配置时使用 DeepSeek（https://api.deepseek.com，deepseek-v4-flash）。
"""
from __future__ import annotations

from app.config import Settings
from app.llm.client import LLMClient


class DeepSeekClient(LLMClient):
    """主对话客户端：默认用主模型，请求里选了别的模型时按选中的发（见 app.llm.models）。"""

    follows_selection = True

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        generic = bool(settings.llm_api_key)
        super().__init__(
            base_url=settings.llm_base_url if generic else settings.deepseek_base_url,
            api_key=settings.llm_api_key if generic else settings.deepseek_api_key,
            model=(settings.llm_model or settings.deepseek_model) if generic else settings.deepseek_model,
            timeout=settings.deepseek_timeout,
            temperature=settings.deepseek_temperature,
            max_tokens=settings.deepseek_max_tokens,
        )
        self._name = (settings.llm_provider or "openai-compatible") if generic else "deepseek"

    def name(self) -> str:
        return self._name
