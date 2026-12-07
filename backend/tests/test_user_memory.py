"""用户记忆：回复偏好 + mem0 式自动抽取与合并（用假 LLM，离线）。"""
from __future__ import annotations

import pytest

from app.memory.user_semantic import UserSemanticMemory


class FakeLLM:
    """按顺序返回预设 JSON；记录收到的 prompt。"""

    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls: list[list[dict]] = []

    async def complete_json(self, messages, **_):
        self.calls.append(messages)
        return self.responses.pop(0)


def _memory(c, llm):
    return UserSemanticMemory(c.store, llm=llm, embeddings=c.embeddings, auto_extract=True)


@pytest.mark.asyncio
async def test_instructions_go_into_prompt_and_reject_sensitive(fresh_container):
    c = fresh_container
    await c.user_semantic_memory.set_settings("u1", instructions="先给结论，金额用表格")
    ctx = await c.memory_context_builder.build("s1", "u1", "报销", [])
    assert ctx.prompt_text().startswith("用户希望的回复方式")
    assert "先给结论" in ctx.prompt_text()
    with pytest.raises(ValueError):
        await c.user_semantic_memory.set_settings("u1", instructions="我的身份证是 123")


@pytest.mark.asyncio
async def test_first_facts_are_added_without_second_llm_call(fresh_container):
    c = fresh_container
    llm = FakeLLM({"facts": ["用户负责 APAC 区客户续约", "用户病假原因是健康问题"]})
    mem = _memory(c, llm)
    ops = await mem.observe_turn("u1", "我负责 APAC 续约，上周请病假了", "好的")
    assert [o["op"] for o in ops] == ["ADD"]            # 健康相关被规则拦下
    assert len(llm.calls) == 1                          # 没有已有记忆时不需要合并调用
    rows = await mem.list_items("u1")
    assert rows[0]["value"] == "用户负责 APAC 区客户续约" and rows[0]["source_type"] == "conversation"
    assert "embedding" in rows[0]


@pytest.mark.asyncio
async def test_update_and_delete_use_temp_ids(fresh_container):
    c = fresh_container
    mem = _memory(c, FakeLLM())
    old = await mem.remember_text("u1", "用户负责 APAC 区客户续约")
    fmt = await mem.remember_text("u1", "用户喜欢用表格看数字")
    mem.llm = FakeLLM(
        {"facts": ["用户改为负责 EMEA 区客户续约", "用户不再需要表格"]},
        {"ops": [{"op": "UPDATE", "id": "1", "text": "用户负责 EMEA 区客户续约"},
                 {"op": "DELETE", "id": "0"}, {"op": "UPDATE", "id": "99", "text": "编造的 id"}]},
    )
    # list_items 按时间倒序：[0]=表格，[1]=APAC
    ops = await mem.observe_turn("u1", "我调去 EMEA 了，以后不用表格", "收到")
    assert [o["op"] for o in ops] == ["UPDATE", "DELETE"]
    values = sorted(r["value"] for r in await mem.list_items("u1"))
    assert values == ["用户负责 EMEA 区客户续约"]
    assert (await c.store.get("user_memory_items", old["_id"]))["status"] == "superseded"
    assert (await c.store.get("user_memory_items", fmt["_id"]))["status"] == "deleted"


@pytest.mark.asyncio
async def test_auto_memory_switch_and_empty_turns(fresh_container):
    c = fresh_container
    llm = FakeLLM({"facts": []})
    mem = _memory(c, llm)
    assert await mem.observe_turn("u1", "出差酒店上限多少", "每晚 £150") == []
    await mem.set_settings("u1", auto_memory=False)
    assert await mem.observe_turn("u1", "我负责 APAC", "好") == []
    assert len(llm.calls) == 1
