"""Function-calling Agent 路径：工具白名单、HR 权限拒绝、[S#] 引用重编号、Verifier 证据。

用脚本化的假 LLM 驱动（不联网）：最后一条是用户消息时发起工具调用，拿到工具结果后给出最终回答。
"""
from __future__ import annotations

import json

import pytest

from app.harness import toolkit
from tests.test_oa import org  # noqa: F401  (fixture: 4 人小组织)


def _script(monkeypatch, container, tool: str, args: dict, final: str) -> list[list[dict]]:
    seen: list[list[dict]] = []

    async def chat(messages, *, tools=None, temperature=None, max_tokens=None):
        seen.append(messages)
        if messages[-1]["role"] == "user" and tools:
            return {"role": "assistant", "content": "", "tool_calls": [
                {"id": "call_1", "type": "function", "function": {"name": tool, "arguments": json.dumps(args)}}]}
        return {"role": "assistant", "content": final, "tool_calls": []}

    async def verify_json(messages, **kwargs):
        return {"passed": True, "score": 0.95, "issues": []}

    monkeypatch.setattr(container.settings, "llm_api_key", "test-key")
    monkeypatch.setattr(container.llm, "chat", chat)
    monkeypatch.setattr(container.llm, "complete_json", verify_json)
    return seen


@pytest.mark.asyncio
async def test_agent_calls_hr_tool_for_own_payslip(org, monkeypatch):  # noqa: F811
    c, ctx = org
    seen = _script(monkeypatch, c, "get_payslip", {}, "Your net pay for 2026-10 was USD 5,812.25.")
    r = await c.orchestrator.answer("What was my net pay last month?", user_id=ctx["E2"].user_id, user_ctx=ctx["E2"])
    assert r["route"]["type"] == "agent" and r["route"]["runtime"] == "python"
    assert r["route"]["tools"][0]["tool"] == "get_payslip" and r["route"]["tools"][0]["status"] == "ok"
    assert r["intent_type"] == "personal_data" and r["verification"]["passed"]
    tool_msg = next(m for m in seen[-1] if m["role"] == "tool")
    assert json.loads(tool_msg["content"])["net"] == 5812.25  # 模型看到的是 HRService 的真实数据
    system = seen[0][0]["content"]
    assert "Ben Okafor (E2)" in system and "Has no direct reports" in system


@pytest.mark.asyncio
async def test_agent_manager_cannot_read_report_payslip(org, monkeypatch):  # noqa: F811
    c, ctx = org
    _script(monkeypatch, c, "get_payslip", {"employee_id": "E2"},
            "You don't have access to Ben Okafor's payslip; only People Ops can view it.")
    r = await c.orchestrator.answer("Show me Ben Okafor's payslip", user_id=ctx["E1"].user_id, user_ctx=ctx["E1"])
    assert r["route"]["tools"][0]["status"] == "permission_denied"
    assert r["verification"]["refused"] and r["verification"]["reason"] == "permission_denied"
    assert "5,812" not in r["answer"]


@pytest.mark.asyncio
async def test_agent_policy_citations_are_renumbered(org, monkeypatch, tmp_path):  # noqa: F811
    c, ctx = org
    doc = tmp_path / "travel.md"
    doc.write_text("# Travel\nThe hotel limit for business travel is USD 250 per night.\n", encoding="utf-8")
    await c.indexer.ingest(doc, "dept_finance", metadata={"title": "Travel"})
    _script(monkeypatch, c, "search_policies", {"queries": ["hotel limit business travel"]},
            "The hotel limit is USD 250 per night [S1]. Unknown source [S9] is dropped.")
    r = await c.orchestrator.answer("What is the hotel limit?", user_id=ctx["E2"].user_id, user_ctx=ctx["E2"])
    assert "[1]" in r["answer"] and "[S1]" not in r["answer"] and "[S9]" not in r["answer"]
    assert len(r["citations"]) == 1 and r["citations"][0]["doc_title"] == "Travel"
    assert r["intent_type"] == "policy" and r["verification"]["mode"] == "agent"


@pytest.mark.asyncio
async def test_tool_whitelist_follows_capabilities(org):  # noqa: F811
    c, ctx = org
    names = lambda e: {t.name for t in toolkit.tools_for("assistant", ctx[e])}  # noqa: E731
    assert "list_direct_reports" in names("E1") and "list_direct_reports" not in names("E2")
    assert {t.name for t in toolkit.tools_for("reflect", None)} >= {"list_bad_cases", "propose_rule"}
    run = toolkit.ToolRun(container=c, ctx=ctx["E2"])
    result = await toolkit.execute(run, "list_direct_reports", {})
    assert result["code"] == "not_allowed" and run.calls[0]["status"] == "not_allowed"
    result = await toolkit.execute(run, "propose_rule", {"name": "x", "content": "y"})  # reflect 工具不对员工开放
    assert result["code"] == "not_allowed"


@pytest.mark.asyncio
async def test_search_widens_when_department_guess_is_wrong(org, tmp_path):  # noqa: F811
    c, ctx = org
    for d in ("dept_people", "dept_total_rewards"):
        await c.store.upsert("departments", {"_id": d, "name": d})
    doc = tmp_path / "uk.md"
    doc.write_text("# UK Benefits\n## Paternity Leave\nStatutory Paternity Pay is paid for up to 2 weeks.\n", encoding="utf-8")
    await c.indexer.ingest(doc, "dept_total_rewards", metadata={"title": "UK Benefits"})
    run = toolkit.ToolRun(container=c, ctx=ctx["E2"])
    r = await toolkit.execute(run, "search_policies", {"queries": ["UK paternity leave weeks"], "departments": ["dept_people"]})
    assert r["results"] and r["widened_from"] == ["dept_people"] and r["searched_departments"] == "all"


@pytest.mark.asyncio
async def test_answer_events_stream_progress_then_result(org, monkeypatch):  # noqa: F811
    c, ctx = org
    _script(monkeypatch, c, "get_payslip", {}, "Your net pay for 2026-10 was USD 5,812.25.")
    events = [e async for e in c.orchestrator.answer_events("What was my net pay last month?",
                                                            user_id=ctx["E2"].user_id, user_ctx=ctx["E2"])]
    kinds = [(e["type"], e.get("stage") or e.get("tool")) for e in events]
    assert kinds[:3] == [("stage", "plan"), ("stage", "agent"), ("tool_start", "get_payslip")]
    assert ("tool_end", "get_payslip") in kinds and ("stage", "verify") in kinds
    assert events[-1]["type"] == "result" and events[-1]["data"]["verification"]["passed"]
