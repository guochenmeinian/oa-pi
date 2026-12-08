"""pytest 根配置：测试不连模型、不连 pi，gym 服务用假的 httpx 传输层模拟。"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

os.environ.setdefault("PI_AGENT_ENABLED", "false")
os.environ.setdefault("DEEPSEEK_API_KEY", "")
os.environ.setdefault("LLM_API_KEY", "")
os.environ.setdefault("RELAY_API_KEY", "")
