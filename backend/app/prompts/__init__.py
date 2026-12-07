"""所有 LLM prompt 的唯一存放处：每个 prompt 一个 Markdown 文件，按角色分目录，索引见 README.md。

文件内容就是发给模型的原文，花括号 {xxx} 是 str.format 占位符（字面花括号写成 {{ }}）。
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

PROMPT_DIR = Path(__file__).resolve().parent


@lru_cache(maxsize=None)
def load_prompt(name: str) -> str:
    """name 如 "agent/system"，对应 app/prompts/agent/system.md。"""
    return (PROMPT_DIR / f"{name}.md").read_text(encoding="utf-8")
