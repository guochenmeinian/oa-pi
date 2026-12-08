"""配置：全部来自环境变量（compose 注入；本地读仓库根目录 .env 和 backend/.env）。"""
from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# 题目、种子库、运行记录的根目录；容器里是 /data（compose 挂载 ./data）
DATA_DIR = Path(os.environ.get("OA_DATA_DIR") or Path(__file__).resolve().parents[2] / "data")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=("../.env", ".env"), env_file_encoding="utf-8", extra="ignore")

    log_level: str = "INFO"
    cors_origins: str = "http://localhost:3000"
    api_prefix: str = "/api/v1"

    # ---- 主模型：LLM_*（任意 OpenAI 兼容端点）优先，否则 DEEPSEEK_* ----
    llm_provider: str = ""
    llm_api_key: str = ""
    llm_base_url: str = ""
    llm_model: str = ""
    deepseek_api_key: str = ""
    deepseek_base_url: str = "https://api.deepseek.com"
    deepseek_model: str = "deepseek-v4-flash"

    # ---- 中转站：一个 key 下多家模型，用于横向对比 ----
    relay_api_key: str = ""
    relay_base_url: str = "https://yunwu.ai/v1"
    chat_models: str = ""          # 逗号分隔，可选的中转站模型
    default_chat_model: str = ""   # 空 = 主模型
    model_prices: str = ""         # '{"模型名": [未命中输入, 命中缓存输入, 输出]}'，每百万 token

    @field_validator("llm_api_key", "deepseek_api_key", "relay_api_key", mode="before")
    @classmethod
    def _drop_placeholder_key(cls, v: object) -> object:
        """.env.example 里的占位 key 视为未配置。"""
        if isinstance(v, str) and ("xxxx" in v.lower() or v.strip() in {"sk-", "your-key", "changeme"}):
            return ""
        return v

    # ---- pi Agent 运行时（不可用时退回 Python 循环） ----
    pi_agent_enabled: bool = True
    pi_agent_url: str = "http://localhost:8100"
    internal_api_token: str = ""   # backend ↔ pi 回调用的共享密钥

    # ---- Agent（与官方 ReAct 基线一致：最多 50 步） ----
    agent_max_steps: int = 50
    agent_timeout: float = 900.0   # 单题墙钟上限（秒）；amd64 镜像在 arm 上走模拟，较慢

    # ---- EnterpriseOps-Gym ----
    gym_mode: str = "oracle"       # oracle | plus_5_tools | plus_10_tools | plus_15_tools
    runs_dir: str = ""             # 运行记录目录，空 = data/runs

    @property
    def runs_path(self) -> Path:
        return Path(self.runs_dir) if self.runs_dir else DATA_DIR / "runs"

    @property
    def chats_path(self) -> Path:
        return DATA_DIR / "chats"


@lru_cache
def get_settings() -> Settings:
    return Settings()
