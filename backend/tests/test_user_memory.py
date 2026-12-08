"""用户记忆：回复偏好、会话级批量抽取、时效与来源、全量召回（用假 LLM，离线）。"""
from __future__ import annotations

import asyncio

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


def _memory(c, llm, **kw):
    kw.setdefault("idle_seconds", 3600)
    return UserSemanticMemory(c.store, llm=llm, embeddings=c.embeddings, auto_extract=True, **kw)


async def _turn(c, mem, session, user, question, answer="好的"):
    """模拟一轮对话：写情景事件，然后像 orchestrator 一样 note_turn。"""
    await c.episodic_memory.append_event(session, user, "user_message", question)
    await c.episodic_memory.append_event(session, user, "assistant_message", answer)
    await mem.note_turn(user, session)


def _cancel_timers(mem):
    for task in mem._timers.values():
        task.cancel()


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
async def test_session_is_extracted_once_with_verified_quotes(fresh_container):
    c = fresh_container
    llm = FakeLLM({"facts": [
        {"text": "用户负责 APAC 区客户续约", "quote": "我负责 APAC 续约"},
        {"text": "用户常去深圳出差", "quote": "我经常飞北京"},          # 原话对不上 → 只留事实
        {"text": "用户病假原因是健康问题", "quote": "上周请病假了"},      # 敏感 → 整条丢弃
    ]})
    mem = _memory(c, llm)
    await _turn(c, mem, "s1", "u1", "我负责 APAC 续约，上周请病假了")
    await _turn(c, mem, "s1", "u1", "下周去深圳出差，酒店能报多少？", "每晚 600 元")
    assert llm.calls == []                               # 每轮不再调用 LLM

    assert await mem.consolidate_session("s1") == []     # 还没空闲，不处理
    ops = await mem.consolidate_session("s1", force=True)
    _cancel_timers(mem)
    assert [o["op"] for o in ops] == ["ADD", "ADD"]
    assert len(llm.calls) == 1                           # 整段会话一次抽取；没有已有记忆，不需要合并调用
    transcript = llm.calls[0][1]["content"]
    assert "[用户] 我负责 APAC 续约" in transcript and "[助手] 每晚 600 元" in transcript

    rows = {r["value"]: r for r in await mem.list_items("u1")}
    apac = rows["用户负责 APAC 区客户续约"]
    assert apac["source"]["quote"] == "我负责 APAC 续约" and apac["source"]["session_id"] == "s1"
    assert apac["valid_at"] and apac["invalid_at"] is None and "embedding" in apac
    assert rows["用户常去深圳出差"]["source"]["quote"] == ""

    # 水位线：再整理一次没有新对话，不会重复抽取
    assert await mem.consolidate_session("s1", force=True) == []
    assert len(llm.calls) == 1


@pytest.mark.asyncio
async def test_update_keeps_old_version_and_invalidate_records_reason(fresh_container):
    c = fresh_container
    mem = _memory(c, FakeLLM())
    old = await mem.remember_text("u1", "用户负责 APAC 区客户续约")
    fmt = await mem.remember_text("u1", "用户喜欢用表格看数字")
    mem.llm = FakeLLM(
        {"facts": [{"text": "用户负责 EMEA 区客户续约", "quote": "我下个月转去 EMEA 了"},
                   {"text": "用户不再需要表格", "quote": "以后不用表格"}]},
        {"ops": [{"op": "UPDATE", "id": "1", "text": "用户负责 EMEA 区客户续约", "from": "N1"},
                 {"op": "INVALIDATE", "id": "0", "from": "N2"},
                 {"op": "UPDATE", "id": "99", "text": "编造的 id"}]},
    )
    # list_items 按时间倒序：[0]=表格，[1]=APAC
    await _turn(c, mem, "s2", "u1", "我下个月转去 EMEA 了，以后不用表格", "收到")
    ops = await mem.consolidate_session("s2", force=True)
    _cancel_timers(mem)
    assert [o["op"] for o in ops] == ["UPDATE", "INVALIDATE"]
    assert "[N1] 用户负责 EMEA 区客户续约（原话：我下个月转去 EMEA 了）" in mem.llm.calls[1][0]["content"]

    active = await mem.list_items("u1")
    assert [r["value"] for r in active] == ["用户负责 EMEA 区客户续约"]
    assert active[0]["replaces"] == {"id": old["_id"], "value": "用户负责 APAC 区客户续约"}
    assert active[0]["source"]["quote"] == "我下个月转去 EMEA 了"

    apac = await c.store.get("user_memory_items", old["_id"])
    assert apac["status"] == "superseded" and apac["invalid_at"] and apac["invalidated_by"] == active[0]["_id"]
    table = await c.store.get("user_memory_items", fmt["_id"])
    assert table["status"] == "invalidated" and table["invalid_source"]["quote"] == "以后不用表格"

    history = await mem.history("u1")
    assert {r["_id"] for r in history} == {old["_id"], fmt["_id"]}
    await mem.forget("u1", active[0]["_id"], "u1")       # 用户自己删除的不进「已失效」
    assert {r["_id"] for r in await mem.history("u1")} == {old["_id"], fmt["_id"]}


@pytest.mark.asyncio
async def test_idle_sweep_pending_limit_and_switch(fresh_container):
    c = fresh_container
    llm = FakeLLM({"facts": []}, {"facts": []})
    mem = _memory(c, llm, idle_seconds=0)
    await _turn(c, mem, "s3", "u1", "出差酒店上限多少", "每晚 £150")
    _cancel_timers(mem)
    assert await mem.sweep_idle() == 1                   # 空闲会话被 Worker 兜底处理
    assert len(llm.calls) == 1
    assert await mem.sweep_idle() == 0                   # 已处理过

    # 攒够轮数立即抽取，不等空闲
    mem2 = _memory(c, llm, max_pending_turns=2)
    await _turn(c, mem2, "s4", "u1", "第一问")
    assert not mem2._timers["s4"].done()
    await _turn(c, mem2, "s4", "u1", "第二问")
    await asyncio.wait_for(mem2._timers.get("s4") or asyncio.sleep(0), 1)
    assert len(llm.calls) == 2

    # 关掉自动记忆：会话照样推进水位线，但不调用 LLM
    await mem.set_settings("u1", auto_memory=False)
    await _turn(c, mem, "s5", "u1", "我负责 APAC")
    _cancel_timers(mem)
    assert await mem.consolidate_session("s5", force=True) == []
    assert len(llm.calls) == 2
    assert (await c.store.get("memory_extraction_state", "s5"))["extracted_seq"] == 2


@pytest.mark.asyncio
async def test_small_memory_is_fully_recalled(fresh_container):
    c = fresh_container
    mem = _memory(c, FakeLLM(), full_recall_max=3)
    for text in ["用户负责 APAC 区客户续约", "用户喜欢先看结论", "用户常去深圳出差"]:
        await mem.remember_text("u1", text)
    assert len(await mem.recall("u1", "酒店报销", limit=1)) == 3     # 不超过阈值：全给，忽略 limit
    await mem.remember_text("u1", "用户每月月底集中报销")
    assert len(await mem.recall("u1", "酒店报销", limit=1)) == 1     # 超过阈值：按相似度召回


@pytest.mark.asyncio
async def test_summary_only_injected_when_working_memory_expired(fresh_container):
    c = fresh_container
    await c.working_memory.append_message("s9", "user", "上海酒店能报多少")
    await c.episodic_memory.update_summary("s9", "u1", "user:上海酒店能报多少 | assistant:每晚 600 元")
    text = (await c.memory_context_builder.build("s9", "u1", "那北京呢", [])).prompt_text()
    assert "最近对话" in text and "会话摘要" not in text        # 工作记忆还在：不重复放摘要
    await c.working_memory.clear("s9")                            # 30 分钟后 Redis 过期
    text = (await c.memory_context_builder.build("s9", "u1", "那北京呢", [])).prompt_text()
    assert "会话摘要：user:上海酒店能报多少" in text and "最近对话" not in text
