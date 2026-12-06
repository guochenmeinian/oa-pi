"""测试 Loop 层（规则/钩子引擎 + Skill Miner 聚类）。"""
from __future__ import annotations

import pytest

from app.harness.base import Intent
from app.loop.hook_engine import HookEngine
from app.loop.rule_engine import RuleEngine
from app.loop.skill_miner import SkillMiner
from app.storage.store import MemoryStore


@pytest.mark.asyncio
async def test_rule_engine_seed_and_active():
    store = MemoryStore()
    engine = RuleEngine(store)
    await engine.seed_defaults()
    rules = await engine.active_rules()
    assert any(r["name"] == "no_guess_rule" for r in rules)


@pytest.mark.asyncio
async def test_hook_engine_apply():
    store = MemoryStore()
    engine = HookEngine(store)
    await engine.seed_defaults()
    hooks = await engine.active_hooks()
    query = "Can I expense a new laptop?"
    assert [h["name"] for h in engine.evaluate(hooks, query, Intent(type="policy_query"))] == ["cross_dept_hook"]
    intent = Intent(type="policy_query", depts=["dept_finance"], raw={"query": query})
    depts = await engine.apply(hooks, intent, ["dept_finance"])
    assert depts == ["dept_finance", "dept_it"]  # 报销电脑：Finance + IT 设备标准


def test_skill_miner_cluster():
    miner = SkillMiner(MemoryStore(), llm=None, min_cluster=2)
    queries = ["报销截止时间是什么", "报销什么时候到账", "笔记本电脑怎么申请", "电脑申请流程是什么"]
    # 用 hash 向量近似（维度一致即可）
    vecs = [[0.1, 0.2], [0.1, 0.25], [0.9, 0.8], [0.9, 0.85]]
    clusters = miner.cluster(queries, vecs)
    assert clusters  # 至少有一个簇


def test_skill_miner_keyword_fallback():
    miner = SkillMiner(MemoryStore(), llm=None, min_cluster=2)
    queries = ["年假怎么申请", "年假可以休几天", "年假过期规则"]
    clusters = miner._keyword_group(queries)
    assert clusters
