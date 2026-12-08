"""一道题的完整流程：建库 → 工具过滤 → pi 跑一轮（工具经 ACTIVE 回调）→ 判分 → 删库 → 保存。"""
from __future__ import annotations

import pytest

from app.agent.episode import ACTIVE, Episode, safe_tool_name
from app.agent.loop import run_agent
from app.agent.runner import run_task
from app.config import get_settings
from app.gym.tasks import run_verifiers
from app.runs import RunStore
from tests.fakes import MODEL, FakeGym, FakePi, make_task


@pytest.fixture
def settings():
    return get_settings().model_copy()


def test_safe_tool_name():
    assert safe_tool_name("Delete-All") == "delete_all"
    assert safe_tool_name("2fa_reset") == "t_2fa_reset"


async def _episode(gym: FakeGym) -> Episode:
    ep = Episode(task=make_task(), http=gym.client())
    await ep.setup()
    return ep


async def test_setup_filters_restricted_tools():
    gym = FakeGym()
    ep = await _episode(gym)
    assert list(ep.tools) == ["create_ticket"]          # Delete-All 在 restricted_tools 里，不给模型
    assert ep.tool_schemas()[0]["parameters"]["required"] == ["title"]
    await ep.teardown()


async def test_verifiers_fail_on_untouched_db_and_pass_after_action():
    gym = FakeGym()
    ep = await _episode(gym)
    assert not (await run_verifiers(ep.http, ep.task, ep.servers))[0].passed
    await ep.call_tool("create_ticket", {"title": "VPN down"})
    assert (await ep.verify())[0].passed and ep.passed
    await ep.teardown()


async def test_agent_turn_end_to_end(settings):
    gym = FakeGym()
    ep = await _episode(gym)
    pi = FakePi([[("tool", "create_ticket", {}),                 # 第一次漏参数 → 工具报错
                  ("tool", "create_ticket", {"title": "VPN down"}),
                  ("answer", "Created ticket 1.")]])
    await run_agent(ep, settings, pi, MODEL)
    await ep.verify()
    rec = ep.record()
    assert rec["passed"] and rec["answer"] == "Created ticket 1."
    assert rec["tool_calls"] == 2 and rec["tool_errors"] == 1
    # system = 题目的领域规则，user = 题目指令，工具已过滤
    assert pi.seen[0]["system_prompt"] == "You are an ITSM agent."
    assert pi.seen[0]["prompt"] == "Create a ticket titled 'VPN down'." and pi.seen[0]["tools"] == ["create_ticket"]
    assert rec["transcript"][1]["text"].startswith("ERROR: title is required")
    assert ep.run_id not in ACTIVE
    await ep.teardown()
    assert gym.dropped and not gym.dbs


async def test_pi_failure_is_recorded(settings):
    gym = FakeGym()
    ep = await _episode(gym)
    await run_agent(ep, settings, FakePi([[("fail", "pi 不可用：ConnectError")]]), MODEL)
    assert ep.error.startswith("pi 不可用") and ep.run_id not in ACTIVE
    await ep.teardown()


async def test_run_task_saves_record_and_cost(settings, tmp_path):
    gym = FakeGym()
    store = RunStore(tmp_path)
    events: list[dict] = []
    pi = FakePi([[("tool", "create_ticket", {"title": "x"}), ("answer", "done")]])
    rec = await run_task(make_task(), settings, MODEL, pi, emit=events.append, tag="t", store=store, http=gym.client())
    assert rec["passed"] and rec["tag"] == "t" and rec["model"] == "fake-model"
    # 1 次模型调用：((1000-400)*1 + 400*0.1 + 50*2) / 1e6
    assert rec["cost"] == pytest.approx(740 / 1e6)
    assert [r["run_id"] for r in store.list()] == [rec["run_id"]]
    assert store.latest_by_task("t")[rec["task_id"]]["passed"] is True
    assert store.get(rec["run_id"])["calls"][0]["tool"] == "create_ticket"
    assert store.get("../etc/passwd") is None
    types = [e["type"] for e in events]
    assert types[0] == "status" and "tool_start" in types and types[-2:] == ["verify", "result"]


async def test_seed_failure_is_recorded_not_raised(settings):
    task = make_task()
    task.servers[0]["mcp_server_url"] = "http://127.0.0.1:9"   # 没有服务
    rec = await run_task(task, settings, MODEL, FakePi([]))
    assert not rec["passed"] and rec["error"]
