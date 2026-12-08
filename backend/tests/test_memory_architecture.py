"""事实平面 + 五个记忆平面的核心不变量。"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import asyncio

import pytest


async def _seed_fact(container, doc_id="doc1", dept_id="dept_finance", version="1.0"):
    await container.store.insert_document({
        "_id": doc_id, "dept_id": dept_id, "title": "员工报销办法",
        "version": version, "status": "active",
    })
    await container.store.insert_chunks([{
        "_id": f"{doc_id}:0", "doc_id": doc_id, "dept_id": dept_id,
        "chunk_index": 0, "content": "员工应在消费后 90 天内提交报销单。",
        "section_path": ["报销"], "section_title": "报销时限",
    }])


@pytest.mark.asyncio
async def test_fact_plane_only_returns_active_scoped_chunks(fresh_container):
    c = fresh_container
    await _seed_fact(c)
    assert await c.fact_plane.active_chunk("doc1:0", ["dept_finance"])
    assert await c.fact_plane.active_chunk("doc1:0", ["dept_people"]) is None
    await c.store.update_document("doc1", {"status": "archived"})
    assert await c.fact_plane.active_chunk("doc1:0") is None


@pytest.mark.asyncio
async def test_organization_memory_requires_and_rechecks_sources(fresh_container):
    c = fresh_container
    await _seed_fact(c)
    with pytest.raises(ValueError, match="官方来源"):
        await c.organization_memory.publish(
            "department", "faq", "报销", "90 天内", [], dept_id="dept_finance"
        )
    item = await c.organization_memory.publish(
        "department", "faq", "报销截止时间", "员工应在消费后 90 天内提交报销单",
        [{"doc_id": "doc1", "chunk_id": "doc1:0", "document_version": "1.0"}],
        dept_id="dept_finance",
    )
    assert (await c.organization_memory.recall("报销截止时间", ["dept_finance"]))[0]["_id"] == item["_id"]
    assert await c.organization_memory.recall("报销截止时间", ["dept_people"]) == []
    await c.store.update_document("doc1", {"status": "archived"})
    assert await c.organization_memory.recall("报销截止时间", ["dept_finance"]) == []
    assert (await c.store.get("org_memory_items", item["_id"]))["status"] == "stale"


@pytest.mark.asyncio
async def test_user_memory_consent_sensitivity_revision_and_forget(fresh_container):
    c = fresh_container
    with pytest.raises(ValueError, match="敏感"):
        await c.user_semantic_memory.remember("u1", "身份证", "123456")
    first = await c.user_semantic_memory.remember("u1", "answer_style", "concise", actor_id="u1")
    second = await c.user_semantic_memory.remember("u1", "answer_style", "detailed", actor_id="u1")
    assert second["revision"] == 2
    assert (await c.store.get("user_memory_items", first["_id"]))["status"] == "superseded"
    assert await c.user_semantic_memory.forget("u1", second["_id"], "u1")
    assert await c.user_semantic_memory.recall("u1") == []


@pytest.mark.asyncio
async def test_working_memory_stores_chunk_ids_and_context_respects_budget(fresh_container):
    c = fresh_container
    await c.working_memory.append_message("s1", "user", "报销截止时间")
    await c.working_memory.set_intent("s1", {"depts": ["dept_finance"], "entities": {"matter": "报销"}})
    await c.working_memory.set_retrieved("s1", [{"_id": "doc1:0", "content": "不应进入Redis"}])
    state = await c.working_memory.get_context("s1")
    assert state["retrieved"] == ["doc1:0"]
    assert "不应进入Redis" not in str(state)
    await c.user_semantic_memory.remember("u1", "answer_style", "concise")
    context = await c.memory_context_builder.build("s1", "u1", "报销", ["dept_finance"])
    assert context.session["entities"]["matter"] == "报销"
    assert "answer_style" in context.prompt_text()
    assert len(context.prompt_text()) <= c.settings.memory_context_max_chars


@pytest.mark.asyncio
async def test_episodic_sequence_history_and_retention(fresh_container):
    c = fresh_container
    first = await c.episodic_memory.append_event("s1", "u1", "user_message", "问题")
    second = await c.episodic_memory.append_event("s1", "u1", "assistant_message", "回答")
    assert (first["seq"], second["seq"]) == (1, 2)
    assert [e["content"] for e in await c.episodic_memory.session_events("s1", "u1")] == ["问题", "回答"]
    expired = {
        "_id": "expired", "session_id": "old", "user_id": "u1",
        "expires_at": datetime.now(timezone.utc) - timedelta(seconds=1),
    }
    await c.store.upsert("conversation_events", expired)
    report = await c.memory_retention.prune_expired()
    assert report["conversation_events"] == 1


@pytest.mark.asyncio
async def test_hot_topics_use_atomic_aggregate(fresh_container):
    c = fresh_container
    await c.dept_memory.bump_hot_query("dept_finance", "报销截止时间")
    await c.dept_memory.bump_hot_query("dept_finance", "报销截止时间")
    topics = await c.store.find("memory_topics", {"dept_id": "dept_finance"})
    assert len(topics) == 1 and topics[0]["count"] == 2


@pytest.mark.asyncio
async def test_hot_topics_concurrent_increment(fresh_container):
    c = fresh_container
    await asyncio.gather(*(c.dept_memory.bump_hot_query("dept_finance", "报销截止时间") for _ in range(20)))
    topics = await c.store.find("memory_topics", {"dept_id": "dept_finance"})
    assert topics[0]["count"] == 20


@pytest.mark.asyncio
async def test_memory_usage_and_user_deletion(fresh_container):
    c = fresh_container
    item = await c.user_semantic_memory.remember("u1", "answer_style", "concise")
    context = await c.memory_context_builder.build("s1", "u1", "回答风格", [])
    await c.memory_context_builder.record_usage(context, "s1", "trace1", "u1")
    usage = await c.store.find("memory_usage", {"user_id": "u1"})
    assert usage and usage[0]["memory_id"] == item["_id"]
    report = await c.memory_retention.delete_user("u1", "admin")
    assert report["user_memory_items"] == 1
    assert await c.store.find("memory_usage", {"user_id": "u1"}) == []


async def test_session_history_restored_after_working_memory_expires(fresh_container):
    """隔天回到同一会话：工作记忆已过期，历史要从 conversation_events 恢复，模型才知道上一问是什么。"""
    c = fresh_container
    await c.episodic_memory.append_event("s_exp", "u1", "user_message", "出差酒店每晚上限是多少？")
    await c.episodic_memory.append_event("s_exp", "u1", "assistant_message", "没找到明确规定。")
    await c.episodic_memory.append_event("s_exp", "u1", "user_feedback", "无关事件")
    assert await c.working_memory.history("s_exp") == []  # 模拟 TTL 过期

    history = await c.orchestrator._session_history("s_exp", "u1")
    assert history == [{"role": "user", "content": "出差酒店每晚上限是多少？"},
                       {"role": "assistant", "content": "没找到明确规定。"}]
    assert await c.working_memory.history("s_exp") == history  # 已回填，下一轮直接命中


async def test_session_history_repairs_partial_working_memory(fresh_container):
    """工作记忆过期后又攒了一句：缓存里只有后半段，也要以事件为准补全。"""
    c = fresh_container
    for kind, text in [("user_message", "出差酒店每晚上限是多少？"), ("assistant_message", "没找到。"),
                       ("user_message", "帮我问问"), ("assistant_message", "你想问什么？")]:
        await c.episodic_memory.append_event("s_part", "u1", kind, text)
    await c.working_memory.append_message("s_part", "user", "帮我问问")
    await c.working_memory.append_message("s_part", "assistant", "你想问什么？")
    history = await c.orchestrator._session_history("s_part", "u1")
    assert [m["content"] for m in history] == ["出差酒店每晚上限是多少？", "没找到。", "帮我问问", "你想问什么？"]


def test_history_messages_keep_first_question_when_long():
    from app.harness.agent_runner import history_messages
    history = [{"role": "user" if i % 2 == 0 else "assistant", "content": f"msg{i}"} for i in range(10)]
    history[0]["content"] = "出差酒店每晚上限是多少？"
    history[1]["content"] = "答" * 400
    out = history_messages(history)
    assert out[0] == {"role": "user", "content": "出差酒店每晚上限是多少？"}
    assert out[1]["content"].endswith("（已截断）") and len(out[1]["content"]) < 200
    assert [m["content"] for m in out[-6:]] == [f"msg{i}" for i in range(4, 10)]  # 最近 6 条原文
