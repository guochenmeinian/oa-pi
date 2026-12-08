"""对话：建库 → 多轮（history 原样传回、库一直保留）→ 检查 → 重置 → 删除。"""
from __future__ import annotations

import pytest

from app import chat as chat_mod
from app.chat import ChatError, ChatManager
from app.config import get_settings
from tests.fakes import MODEL, FakeGym, FakePi, make_task


@pytest.fixture
def setup(monkeypatch, tmp_path):
    monkeypatch.setattr(chat_mod, "get_task", lambda tid, mode="oracle": make_task() if tid == "task_fake_1" else None)
    gym = FakeGym()
    pi = FakePi([
        [("tool", "create_ticket", {"title": "VPN down"}), ("answer", "Created ticket 1.")],
        [("tool", "create_ticket", {"title": "Printer"}), ("answer", "Created ticket 2.")],
        [("answer", "fresh start")],
    ])
    mgr = ChatManager(tmp_path, get_settings().model_copy(), pi, http=gym.client())
    return mgr, gym, pi


async def test_multi_turn_keeps_db_and_history(setup):
    mgr, gym, pi = setup
    c = await mgr.create({"task_id": "task_fake_1"}, MODEL)
    assert c.tools == ["create_ticket"] and c.draft.startswith("Create a ticket") and c.id in mgr.live

    events: list[dict] = []
    m1 = await mgr.send(c.id, "Create a ticket titled 'VPN down'.", MODEL, events.append)
    m2 = await mgr.send(c.id, "One more for the printer.", MODEL, events.append)
    assert (m1["text"], m2["text"]) == ("Created ticket 1.", "Created ticket 2.")
    # 每条回答只带本轮的工具调用
    assert [x["args"]["title"] for x in m2["calls"]] == ["Printer"]
    # 第二轮收到第一轮结束时的完整上下文
    assert pi.seen[1]["history"] == [{"role": "user", "text": "Create a ticket titled 'VPN down'."},
                                     {"role": "tool", "text": '{"success": true, "id": 1}'},
                                     {"role": "assistant", "text": "Created ticket 1."}]
    assert pi.seen[0]["run_id"] == c.id and {"step_start", "text", "tool_start"} <= {e["type"] for e in events}
    # 同一个库：两张工单都在
    assert list(gym.dbs.values())[0]["tickets"] == 2

    saved = mgr.get(c.id)
    assert [m["role"] for m in saved.messages] == ["user", "assistant", "user", "assistant"]
    assert saved.draft == "" and mgr.list()[0]["turns"] == 2

    checks = await mgr.check(c.id)
    assert checks["passed"] is False and checks["checks"][0]["actual"] == 2   # 题目要求恰好 1 张

    c = await mgr.reset(c.id)
    assert c.history == [] and c.messages[-1]["role"] == "event" and len(gym.dropped) == 1
    await mgr.send(c.id, "hi", MODEL, events.append)
    assert pi.seen[2]["history"] == []

    await mgr.delete(c.id)
    assert c.id not in mgr.live and not gym.dbs and mgr.list() == []


async def test_dead_env_and_pi_error(setup):
    mgr, gym, pi = setup
    c = await mgr.create({"task_id": "task_fake_1"}, MODEL)
    pi.script = [[("fail", "pi 运行出错：boom")]]
    m = await mgr.send(c.id, "go", MODEL, lambda e: None)
    assert m["error"] == "pi 运行出错：boom" and mgr.get(c.id).history == []

    await mgr.close_all()                       # 相当于后端重启：会话还在，库没了
    with pytest.raises(ChatError) as e:
        await mgr.send(c.id, "again", MODEL, lambda e: None)
    assert e.value.status == 409 and mgr.list()[0]["live"] is False

    with pytest.raises(ChatError):
        mgr.get("../../etc/passwd")
