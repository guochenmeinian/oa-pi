"""测试 fixtures。"""
from __future__ import annotations

import os

# 测试一律离线：不读 repo 根目录 .env 里的真实 key，存储用内存（环境变量优先于 env_file）
for _key in ("LLM_API_KEY", "DEEPSEEK_API_KEY", "RELAY_API_KEY"):
    os.environ[_key] = ""
os.environ.update({"STORAGE_MODE": "memory", "VECTOR_BACKEND": "memory", "PI_AGENT_ENABLED": "false",
                   "EMBEDDING_PROVIDER": "hash", "DEMO_SEED": "false"})

import pytest

from app.config import get_settings
from app.deps import build_container
from app.llm.embeddings import EmbeddingClient
from app.pipeline.parser import DocumentParser


@pytest.fixture(scope="session")
def settings():
    return get_settings()


@pytest.fixture(scope="session")
def container(settings):
    """离线容器（memory 存储 + hash 向量 + 无真实 LLM）。"""
    return build_container(settings)


@pytest.fixture
def fresh_container(settings):
    """每个测试独立的离线容器。"""
    return build_container(settings)


@pytest.fixture
def parser():
    return DocumentParser()


@pytest.fixture
def embeddings(settings):
    return EmbeddingClient(settings, relay=None)
