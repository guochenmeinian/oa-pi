"""Function-calling Agent 路径：工具白名单、HR 权限拒绝、[S#] 引用重编号、Verifier 证据。

用脚本化的假 LLM 驱动（不联网）：最后一条是用户消息时发起工具调用，拿到工具结果后给出最终回答。
"""
from __future__ import annotations

import json

import pytest

from app.harness import toolkit
from tests.test_oa import org  # noqa: F401  (fixture: 4 人小组织)


PAYSLIP = [("load_skill", {"name": "compensation"}), ("get_compensation", {"what": "payslip"})]


def _script(monkeypatch, container, calls: list[tuple[str, dict]], final: str) -> list[list[dict]]:
    """按顺序每轮发起一个工具调用，调用完后给出最终回答。"""
    seen: list[list[dict]] = []
    plan = list(calls)

    async def chat(messages, *, tools=None, temperature=None, max_tokens=None):
        seen.append(messages)
        if plan and tools and messages[-1]["role"] in {"user", "tool"}:
            tool, args = plan.pop(0)
            return {"role": "assistant", "content": "", "tool_calls": [
                {"id": f"call_{len(seen)}", "type": "function", "function": {"name": tool, "arguments": json.dumps(args)}}]}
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
    seen = _script(monkeypatch, c, PAYSLIP, "Your net pay for 2026-10 was USD 5,812.25.")
    r = await c.orchestrator.answer("What was my net pay last month?", user_id=ctx["E2"].user_id, user_ctx=ctx["E2"])
    assert r["route"]["type"] == "agent" and r["route"]["runtime"] == "python"
    assert [(t["tool"], t["status"], t["turn"]) for t in r["route"]["tools"]] == [
        ("load_skill", "ok", 1), ("get_compensation", "ok", 2)]
    assert r["intent_type"] == "personal_data" and r["verification"]["passed"]
    tool_msg = [m for m in seen[-1] if m["role"] == "tool"][-1]
    assert json.loads(tool_msg["content"])["net"] == 5812.25  # 模型看到的是 HRService 的真实数据
    system = seen[0][0]["content"]
    assert "Ben Okafor (E2)" in system and "Has no direct reports" in system


@pytest.mark.asyncio
async def test_agent_manager_cannot_read_report_payslip(org, monkeypatch):  # noqa: F811
    c, ctx = org
    _script(monkeypatch, c, [PAYSLIP[0], ("get_compensation", {"what": "payslip", "employee_id": "E2"})],
            "You don't have access to Ben Okafor's payslip; only People Ops can view it.")
    r = await c.orchestrator.answer("Show me Ben Okafor's payslip", user_id=ctx["E1"].user_id, user_ctx=ctx["E1"])
    assert r["route"]["tools"][1]["status"] == "permission_denied"
    assert r["verification"]["refused"] and r["verification"]["reason"] == "permission_denied"
    assert "5,812" not in r["answer"]


@pytest.mark.asyncio
async def test_agent_policy_citations_are_renumbered(org, monkeypatch, tmp_path):  # noqa: F811
    c, ctx = org
    doc = tmp_path / "travel.md"
    doc.write_text("# Travel\nThe hotel limit for business travel is USD 250 per night.\n", encoding="utf-8")
    await c.indexer.ingest(doc, "dept_finance", metadata={"title": "Travel"})
    _script(monkeypatch, c, [("search_policies", {"queries": ["hotel limit business travel"]})],
            "The hotel limit is USD 250 per night [S1]. Unknown source [S9] is dropped.")
    r = await c.orchestrator.answer("What is the hotel limit?", user_id=ctx["E2"].user_id, user_ctx=ctx["E2"])
    assert "[1]" in r["answer"] and "[S1]" not in r["answer"] and "[S9]" not in r["answer"]
    assert len(r["citations"]) == 1 and r["citations"][0]["doc_title"] == "Travel"
    assert r["intent_type"] == "policy" and r["verification"]["mode"] == "agent"


@pytest.mark.asyncio
async def test_tool_whitelist_follows_capabilities(org):  # noqa: F811
    c, ctx = org
    names = lambda e: {t.name for t in toolkit.tools_for("assistant", ctx[e], include_gated=True)}  # noqa: E731
    assert "get_team" in names("E1") and "get_team" not in names("E2")
    base = {t.name for t in toolkit.tools_for("assistant", ctx["E2"])}
    assert base == {"search_policies", "find_employee", "load_skill"}  # 业务工具都要先加载 skill
    assert {t.name for t in toolkit.tools_for("reflect", None)} >= {"list_bad_cases", "propose_rule"}
    run = toolkit.ToolRun(container=c, ctx=ctx["E2"])
    result = await toolkit.execute(run, "get_team", {})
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
    _script(monkeypatch, c, PAYSLIP, "Your net pay for 2026-10 was USD 5,812.25.")
    events = [e async for e in c.orchestrator.answer_events("What was my net pay last month?",
                                                            user_id=ctx["E2"].user_id, user_ctx=ctx["E2"])]
    kinds = [(e["type"], e.get("stage") or e.get("tool") or e.get("turn")) for e in events]
    assert kinds[:4] == [("stage", "plan"), ("stage", "agent"), ("turn", 1), ("tool_start", "load_skill")]
    assert ("turn", 2) in kinds and ("tool_end", "get_compensation") in kinds and ("stage", "verify") in kinds
    assert ("verdict", None) in kinds and all("t" in e for e in events if e["type"] != "result")
    end = next(e for e in events if e["type"] == "tool_end" and e["tool"] == "get_compensation")
    assert end["turn"] == 2 and "5812.25" in end["preview"]
    assert events[-1]["type"] == "result" and events[-1]["data"]["verification"]["passed"]


@pytest.mark.asyncio
async def test_search_expands_glossary_terms(org, tmp_path):  # noqa: F811
    c, ctx = org
    await c.store.upsert_glossary({"_id": "pto", "canonical": "paid time off", "synonyms": ["PTO", "vacation"]})
    run = toolkit.ToolRun(container=c, ctx=ctx["E2"])
    r = await toolkit.execute(run, "search_policies", {"queries": ["PTO notice period"]})
    assert r["_expanded"] == [{"term": "PTO", "canonical": "paid time off"}]


@pytest.mark.asyncio
async def test_prepare_request_validates_against_skill_schema(org):  # noqa: F811
    c, ctx = org
    run = toolkit.ToolRun(container=c, ctx=ctx["E2"])
    blocked = await toolkit.execute(run, "prepare_request", {"type": "leave", "fields": {}})
    assert blocked["code"] == "not_allowed"  # 没加载 skill 时工具不可见
    loaded = await toolkit.execute(run, "load_skill", {"name": "time-off"})
    assert loaded["request_types"][0]["type"] == "leave" and "prepare_request" in loaded["unlocked_tools"]
    bad = await toolkit.execute(run, "prepare_request", {"type": "leave", "fields": {"leave_type": "holiday"}})
    assert bad["code"] == "bad_arguments" and "start is required" in bad["error"] and "leave_type must be" in bad["error"]
    other = await toolkit.execute(run, "prepare_request", {"type": "expense", "fields": {}})
    assert other["code"] == "not_allowed"  # 只放开已加载 skill 的申请类型
