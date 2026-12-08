"""模型目录与用量。"""
from __future__ import annotations

from app import llm
from app.config import Settings


def make(**kw) -> Settings:
    base = dict(llm_api_key="", deepseek_api_key="", relay_api_key="", chat_models="", default_chat_model="",
                model_prices="")
    return Settings(_env_file=None, **{**base, **kw})


def test_catalog_main_then_relay():
    s = make(deepseek_api_key="sk-real", relay_api_key="rk", chat_models="gpt-5.5, deepseek-v4-flash ,claude-x",
             model_prices='{"gpt-5.5": [1, 0.1, 8]}')
    ids = [(m.id, m.provider) for m in llm.catalog(s)]
    assert ids == [("deepseek-v4-flash", "main"), ("gpt-5.5", "relay"), ("claude-x", "relay")]
    gpt = llm.resolve(s, "gpt-5.5")
    assert gpt.base_url == s.relay_base_url and gpt.price == (1.0, 0.1, 8.0) and gpt.vendor == "OpenAI"
    assert llm.resolve(s, "").id == "deepseek-v4-flash" and llm.resolve(s, "nope") is None
    assert "api_key" not in gpt.public() and gpt.ref == {"provider": "relay", "id": "gpt-5.5"}


def test_llm_star_wins_over_deepseek_and_placeholder_ignored():
    s = make(llm_api_key="k", llm_base_url="http://gw/v1", llm_model="turing/gpt-5.4-mini", deepseek_api_key="sk-xxxx")
    [m] = llm.catalog(s)
    assert (m.id, m.base_url, m.label) == ("turing/gpt-5.4-mini", "http://gw/v1", "gpt-5.4-mini")
    assert make(deepseek_api_key="sk-xxxxxxxx").deepseek_api_key == ""
