"""申请 / 审批引擎与业务工具：用 data/org 的合成数据（固定"今天" 2026-12-06）。

覆盖：待确认单校验与阻断、确认后生成申请单、逐级审批与落地、权限（只能确认自己的单、只有当前审批人能审批）、
skill 渐进式披露（未加载 skill 时业务工具不可见）、skill 目录按能力过滤、HTTP 接口。
"""
from __future__ import annotations

import asyncio
import json
from datetime import date

import pytest

from app.harness import toolkit
from app.oa.business import BusinessService
from app.oa.context import context_for_employee
from app.oa.hr_service import NotFound, PermissionDenied
from app.oa.workflow import Workflow, WorkflowError
from app.skills import registry
from scripts.data.config import ORG_DIR
from scripts.seed_company import seed_business

TODAY = date(2026, 12, 6)
DIEGO, LUCAS, GRACE, ZARA = "E0081", "E0077", "E0023", "E0005"

pytestmark = pytest.mark.skipif(not (ORG_DIR / "policy_limits.json").exists(),
                                reason="needs data/org business data (python -m scripts.data.build_business)")


def run(coro):
    return asyncio.run(coro)


@pytest.fixture
def env(fresh_container):
    store = fresh_container.store

    async def seed():
        for e in json.loads((ORG_DIR / "employees.json").read_text(encoding="utf-8")):
            await store.upsert("employees", {"_id": e["emp_id"], **e})
        for line in (ORG_DIR / "time_off.jsonl").read_text(encoding="utf-8").splitlines():
            if line.strip():
                r = json.loads(line)
                await store.upsert("time_off", {"_id": r["id"], **r})
        await seed_business(store)
    run(seed())
    wf = Workflow(store, today=lambda: TODAY)
    biz = BusinessService(store, today=lambda: TODAY)
    fresh_container.workflow = wf
    fresh_container.business = biz
    return fresh_container


def ctx(container, emp_id):
    return run(context_for_employee(container.store, emp_id))


def test_expense_chain_confirm_and_approve(env):
    wf = env.workflow
    diego = ctx(env, DIEGO)
    action = run(wf.prepare(diego, "expense", {
        "category": "lodging", "amount": 840, "currency": "USD", "expense_date": "2026-11-20",
        "description": "Berlin 客户拜访酒店 2 晚", "has_receipt": True, "nights": 2}))
    assert not action["blocking"]
    assert any(c["level"] == "warn" and "$300" in c["text"] for c in action["checks"])  # $420/晚 超标
    roles = [s["role"] for s in action["approval_chain"]]
    assert roles[:2] == ["manager", "finance_ops"]
    assert action["approval_chain"][0]["approver_name"] == "Lucas Haddad"

    out = run(wf.confirm(diego, action["id"]))
    req = out["request"]
    assert req["_id"].startswith("EXP-2026-") and req["status"] == "pending"
    with pytest.raises(WorkflowError):          # 同一张单不能确认两次
        run(wf.confirm(diego, action["id"]))

    with pytest.raises(PermissionDenied):       # 申请人自己不能审批
        run(wf.decide(diego, req["_id"], "approve"))
    lucas = ctx(env, LUCAS)
    assert req["_id"] in [r["_id"] for r in run(wf.pending_for(lucas))]
    req = run(wf.decide(lucas, req["_id"], "approve", "ok"))
    assert req["status"] == "pending" and req["steps"][1]["status"] == "pending"
    with pytest.raises(PermissionDenied):       # 第二步是财务队列，经理不能再批
        run(wf.decide(lucas, req["_id"], "approve"))

    grace = ctx(env, GRACE)                     # grace.patel 在 finance_ops 队列
    req = run(wf.decide(grace, req["_id"], "approve"))
    assert req["status"] == "approved"
    assert req["steps"][1]["decided_by"] == GRACE
    claims = run(env.store.find("expense_claims", {"request_id": req["_id"]}))
    assert claims and claims[0]["amount_usd"] == 840


def test_blocking_checks_cannot_be_confirmed(env):
    wf = env.workflow
    diego = ctx(env, DIEGO)
    action = run(wf.prepare(diego, "expense", {
        "category": "other", "amount": 7200, "currency": "USD", "expense_date": "2026-11-30",
        "description": "团队显示器", "has_receipt": True}))
    assert action["blocking"]
    with pytest.raises(WorkflowError) as exc:
        run(wf.confirm(diego, action["id"]))
    assert exc.value.code == "conflict"


def test_only_owner_can_confirm(env):
    wf = env.workflow
    action = run(wf.prepare(ctx(env, DIEGO), "it_ticket", {
        "category": "software", "title": "Slack 无法登录", "description": "提示 SSO 错误"}))
    with pytest.raises(NotFound):
        run(wf.confirm(ctx(env, LUCAS), action["id"]))


def test_leave_overlap_and_apply(env):
    wf = env.workflow
    diego = ctx(env, DIEGO)
    action = run(wf.prepare(diego, "leave", {"leave_type": "vacation", "start": "2026-12-21", "end": "2026-12-24"}))
    assert action["summary"][2]["value"] == "4 天" and not action["blocking"]
    req = run(wf.confirm(diego, action["id"]))["request"]
    again = run(wf.prepare(diego, "leave", {"leave_type": "vacation", "start": "2026-12-23", "end": "2026-12-28"}))
    assert again["blocking"]                     # 与审批中的请假重叠
    run(wf.decide(ctx(env, LUCAS), req["_id"], "approve"))
    offs = run(env.store.find("time_off", {"request_id": req["_id"]}))
    assert offs and offs[0]["days"] == 4
    past = run(wf.prepare(diego, "leave", {"leave_type": "vacation", "start": "2026-11-02", "end": "2026-11-03"}))
    assert past["blocking"]                      # 只有病假能补报


def test_restricted_access_needs_duration_and_security(env):
    wf = env.workflow
    diego = ctx(env, DIEGO)
    systems = run(env.store.find("systems"))
    restricted = next(s for s in systems if s.get("sensitivity") == "restricted")
    role = restricted["roles"][0]
    have = {g["role"] for g in run(env.store.find("access_grants", {"emp_id": DIEGO,
                                                                     "system_id": restricted["system_id"]}))}
    role = next((r for r in restricted["roles"] if r not in have), role)
    no_duration = run(wf.prepare(diego, "access", {"system_id": restricted["system_id"], "role": role,
                                                   "justification": "排查线上问题"}))
    assert no_duration["blocking"]
    ok = run(wf.prepare(diego, "access", {"system_id": restricted["system_id"], "role": role,
                                          "justification": "排查线上问题", "duration_days": 30}))
    assert "security" in [s["role"] for s in ok["approval_chain"]]


def test_cancel_own_pending_request(env):
    wf = env.workflow
    diego = ctx(env, DIEGO)
    req = run(wf.confirm(diego, run(wf.prepare(diego, "letter", {
        "letter_type": "employment_verification", "addressee": "Embassy", "purpose": "签证"}))["id"]))["request"]
    cancel = run(wf.prepare_cancel(diego, req["_id"], "不需要了"))
    done = run(wf.confirm(diego, cancel["id"]))["request"]
    assert done["status"] == "cancelled"
    with pytest.raises(PermissionDenied):
        run(wf.prepare_cancel(ctx(env, LUCAS), req["_id"], ""))


def test_business_reads_respect_permissions(env):
    biz = env.business
    diego, lucas = ctx(env, DIEGO), ctx(env, LUCAS)
    assert run(biz.get_leave_summary(lucas, DIEGO))["emp_id"] == DIEGO   # 经理看直属下属
    with pytest.raises(PermissionDenied):
        run(biz.get_leave_summary(diego, LUCAS))
    with pytest.raises(PermissionDenied):
        run(biz.get_budget(diego))
    budget = run(biz.get_budget(ctx(env, GRACE)))
    assert budget["fiscal_quarter"] == "FY2027-Q4" and budget["lines"]
    with pytest.raises(PermissionDenied):                               # 经理不能看下属股权
        run(biz.get_equity_grant(lucas, DIEGO))


def test_skill_gating_and_catalog(env):
    diego, grace = ctx(env, DIEGO), ctx(env, GRACE)
    base = {t.name for t in toolkit.tools_for("assistant", diego)}
    assert "load_skill" in base and "prepare_request" not in base

    tr = toolkit.ToolRun(container=env, ctx=diego, session_id="s1")
    args = {"category": "books", "amount": 30, "currency": "USD", "expense_date": "2026-12-01",
            "description": "Designing Data-Intensive Applications", "has_receipt": True}
    req = {"type": "expense", "fields": args}
    assert run(toolkit.execute(tr, "prepare_request", req))["code"] == "not_allowed"
    loaded = run(toolkit.execute(tr, "load_skill", {"name": "expense"}))
    assert "prepare_request" in loaded["unlocked_tools"] and loaded["instructions"]
    assert [t["type"] for t in loaded["request_types"]] == ["expense"]
    assert "_tool_schemas" not in toolkit.dump(loaded)
    card = run(toolkit.execute(tr, "prepare_request", req))
    assert card["status"] == "awaiting_user_confirmation" and tr.actions[0]["id"] == card["action_id"]

    names_d = {s.name for s in registry.visible_skills(diego)}
    assert "team" not in names_d and "purchase" in names_d
    # purchase 对所有人可见，但 get_budget 只给有 budget:read 的人解锁
    assert "get_budget" not in run(toolkit.execute(tr, "load_skill", {"name": "purchase"}))["unlocked_tools"]
    tg = toolkit.ToolRun(container=env, ctx=grace)
    assert "get_budget" in run(toolkit.execute(tg, "load_skill", {"name": "purchase"}))["unlocked_tools"]
    assert run(toolkit.execute(tr, "load_skill", {"name": "team"}))["code"] == "not_found"


def test_skill_library_is_consistent():
    lib = registry.load_library()
    assert set(lib) == {p.parent.name for p in registry.LIBRARY.glob("*/SKILL.md")}
    assert len({(t.scope, t.name) for t in toolkit.TOOLS}) == len(toolkit.TOOLS)
    gated = {t.name for t in toolkit.TOOLS if t.scope == "assistant" and t.gated}
    declared = {name for s in lib.values() for name in s.tools}
    assert gated <= declared, gated - declared
    tool_names = {t.name for t in toolkit.TOOLS if t.scope == "assistant"}
    for s in lib.values():
        assert s.description and s.title and s.body and s.name == s.path.name, s.name
        assert set(s.tools) <= tool_names, (s.name, set(s.tools) - tool_names)


def test_document_acl_by_department_or_role():
    from app.oa.context import UserContext
    from scripts.data.config import acl_for

    ic = UserContext(user_id="u1", emp_id="E1", dept_id="dept_it", roles=["employee"])
    mgr = UserContext(user_id="u2", emp_id="E2", dept_id="dept_it", roles=["employee", "manager"])
    sec = UserContext(user_id="u3", emp_id="E3", dept_id="dept_security", roles=["employee", "security"])
    talent = acl_for("people-group/talent-assessment.md")
    assert not ic.can_read_doc(talent) and mgr.can_read_doc(talent)
    red_team = acl_for("security/security-operations/red-team/_index.md")
    assert sec.can_read_doc(red_team) and not mgr.can_read_doc(red_team)
    # 员工上报事件要用的页面保持公开
    assert ic.can_read_doc(acl_for("security/security-operations/sirt/severity-matrix.md"))
    assert acl_for("legal/legacy/legacy-psa-v1.md") == ["all"]


def test_new_it_ticket_is_visible_only_after_confirmation_and_to_its_owner(env):
    tr = toolkit.ToolRun(container=env, ctx=ctx(env, DIEGO))
    run(toolkit.execute(tr, "load_skill", {"name": "it-support"}))
    args = {"category": "network", "title": "VPN reconnect loop", "description": "Disconnects after login"}
    card = run(toolkit.execute(tr, "prepare_request", {"type": "it_ticket", "fields": args}))
    before = run(toolkit.execute(tr, "get_it_info", {"view": "tickets"}))["tickets"]
    req = run(env.workflow.confirm(tr.ctx, card["action_id"]))["request"]
    assert req["assigned_queue"] == "it_ops"
    assert all(t.get("request_id") != req["_id"] for t in before)
    after = run(toolkit.execute(tr, "get_it_info", {"view": "tickets", "status": "open"}))["tickets"]
    assert sum(t.get("request_id") == req["_id"] for t in after) == 1
    assert all(t.get("request_id") != req["_id"] for t in run(env.business.list_my_tickets(ctx(env, LUCAS))))


def test_access_revocation_checks_reporting_line_at_draft_and_confirmation(env):
    manager = ctx(env, LUCAS)
    assert manager.can("access:review")
    grant = run(env.store.find("access_grants", {"emp_id": DIEGO}))[0]
    args = {"employee_id": DIEGO, "system_id": grant["system_id"], "role": grant["role"],
            "action": "revoke", "justification": "Project ended"}
    draft = run(env.workflow.prepare(manager, "access", args))
    assert not draft["blocking"]
    employee = run(env.store.get("employees", DIEGO))
    run(env.store.upsert("employees", {**employee, "manager_id": GRACE}))
    with pytest.raises(PermissionDenied):
        run(env.workflow.prepare(manager, "access", args))
    with pytest.raises(PermissionDenied):
        run(env.workflow.confirm(manager, draft["id"]))


def test_skill_business_tools_reach_real_handlers(env):
    """Exercise every gated tool with employee identities, from skill loading to backend result."""
    from app.harness.business_tools import REQ_TYPES

    employee = ctx(env, DIEGO)
    manager = ctx(env, LUCAS)
    seen = set()

    def call(user, skill, tool, **args):
        tr = toolkit.ToolRun(container=env, ctx=user)
        loaded = run(toolkit.execute(tr, "load_skill", {"name": skill}))
        assert tool in loaded["unlocked_tools"], (skill, tool)
        spec = toolkit.get_tool("assistant", tool).parameters
        assert set(spec.get("required", [])) <= args.keys() <= spec["properties"].keys(), tool
        result = run(toolkit.execute(tr, tool, args))
        assert "code" not in result, (tool, result)
        seen.add(tool)
        return result

    grant = run(env.store.find("access_grants", {"emp_id": DIEGO}))[0]
    cases = {
        "leave": ("time-off", dict(leave_type="vacation", start="2026-12-21", end="2026-12-24")),
        "expense": ("expense", dict(category="books", amount=30, expense_date="2026-12-01",
                                    description="Database design book", has_receipt=True)),
        "travel": ("travel", dict(destination_city="London", destination_country="UK", purpose="customer",
                                  start="2027-03-01", end="2027-03-03")),
        "purchase": ("purchase", dict(vendor_name="Acme", description="Build server", amount=6000,
                                      category="hardware", handles_customer_or_personal_data=False)),
        "access": ("access", dict(system_id=grant["system_id"], role=grant["role"], action="revoke",
                                  justification="Project ended")),
        "equipment": ("it-support", dict(item="monitor", reason="Broken screen")),
        "it_ticket": ("it-support", dict(category="network", title="VPN", description="Login fails")),
        "security_report": ("security", dict(kind="lost_device", description="Laptop misplaced on train")),
        "letter": ("hr-services", dict(letter_type="employment_verification", addressee="Bank", purpose="Mortgage")),
        "contract": ("legal", dict(contract_type="nda", counterparty="Acme", description="Joint project")),
        "disclosure": ("legal", dict(kind="outside_employment", counterparty="Acme", description="Consulting")),
        "training": ("compensation", dict(title="Database tuning", provider="Acme", cost=500, start_date="2027-02-01")),
        "referral": ("hr-services", dict(candidate_name="Alex Lee", candidate_email="alex@example.org", role="SRE",
                                         relationship="Former colleague")),
        "profile_change": ("hr-services", dict(field="preferred_name", new_value="Dee")),
        "relocation": ("hr-services", dict(to_country="Canada", to_city="Toronto", effective_date="2027-06-01",
                                           reason="Family")),
        "offboarding": ("team", dict(employee_id=DIEGO, last_day="2027-01-31", reason="voluntary")),
    }
    assert set(cases) == set(REQ_TYPES) == set(Workflow.VALIDATORS)
    covered = {t for s in registry.load_library().values() for t in s.request_types}
    assert covered == set(REQ_TYPES)  # 每种申请都有 skill 负责
    cards = {}
    for kind, (skill, fields) in cases.items():
        card = call(manager if kind == "offboarding" else employee, skill, "prepare_request", type=kind, fields=fields)
        action = run(env.store.get("pending_actions", card["action_id"]))
        assert action["type"] == kind and action["status"] == "pending" and not action["result_request_id"]
        cards[kind] = card

    req = run(env.workflow.confirm(employee, cards["leave"]["action_id"]))["request"]["_id"]
    call(employee, "requests", "get_requests", request_id=req)
    call(employee, "requests", "decide_request", request_id=req, decision="cancel", comment="Plans changed")
    call(manager, "requests", "decide_request", request_id=req, decision="approve")
    for user, skill, tool, args in [
        (employee, "time-off", "get_time_off", {}), (employee, "compensation", "get_compensation", {"what": "equity"}),
        (manager, "team", "get_team", {}), (employee, "requests", "get_requests", {}),
        (manager, "requests", "get_requests", {"box": "to_approve"}),
        (employee, "expense", "get_policy_limits", {}), (employee, "expense", "get_expenses", {}),
        (ctx(env, GRACE), "purchase", "get_budget", {}),
        (employee, "it-support", "get_it_info", {"view": "assets"}),
        (employee, "access", "get_it_info", {"view": "systems"}),
        (employee, "access", "get_it_info", {"view": "access"}),
    ]:
        call(user, skill, tool, **args)
    call(employee, "purchase", "search_vendors", query="Salesforce")
    assert seen == {t.name for t in toolkit.TOOLS if t.scope == "assistant" and t.gated}


def test_update_own_request_restarts_approval(env):
    """修改审批中的申请：旧值 → 新值，与自身不算重叠，确认后从第一步重新审批并记入 history。"""
    wf = env.workflow
    diego = ctx(env, DIEGO)
    a = run(wf.prepare(diego, "leave", {"leave_type": "vacation", "start": "2026-12-16", "end": "2026-12-18"}))
    req = run(wf.confirm(diego, a["id"]))["request"]

    upd = run(wf.prepare_update(diego, req["_id"], {"start": "2026-12-17"}))
    assert upd["kind"] == "update" and not upd["blocking"], upd["checks"]
    assert any("2026-12-16 → 2026-12-17" in s["value"] for s in upd["summary"])
    nothing = run(wf.prepare_update(diego, req["_id"], {"start": "2026-12-17", "end": "2026-12-18"}))
    assert not nothing["blocking"]
    req2 = run(wf.confirm(diego, upd["id"]))["request"]
    assert req2["_id"] == req["_id"] and req2["payload"]["start"] == "2026-12-17" and req2["payload"]["days"] == 2
    assert req2["status"] == "pending" and req2["current_step"] == 0
    assert req2["history"][-1]["event"] == "updated" and "start" in req2["history"][-1]["changes"]

    same = run(wf.prepare_update(diego, req["_id"], {"start": "2026-12-17"}))
    assert same["blocking"]                                           # 没有字段变化
    with pytest.raises(PermissionDenied):
        run(wf.prepare_update(ctx(env, LUCAS), req["_id"], {"start": "2026-12-21"}))


def test_return_for_changes_then_resubmit(env):
    """审批人退回修改 → 申请人改完重新提交 → 回到第一步；退回必须写意见。"""
    wf = env.workflow
    diego, lucas = ctx(env, DIEGO), ctx(env, LUCAS)
    a = run(wf.prepare(diego, "expense", {"category": "books", "amount": 40, "currency": "USD",
                                          "expense_date": "2026-12-01", "description": "Kubernetes 书",
                                          "has_receipt": True}))
    req = run(wf.confirm(diego, a["id"]))["request"]
    with pytest.raises(WorkflowError):
        run(wf.decide(lucas, req["_id"], "return", ""))
    d = run(wf.prepare_decision(lucas, req["_id"], "return", "", ""))
    assert d["blocking"]                                              # 卡片上也阻断
    req = run(wf.decide(lucas, req["_id"], "return", "金额和发票对不上"))
    assert req["status"] == "returned" and req["steps"][0]["status"] == "returned"
    assert req["_id"] not in [r["_id"] for r in run(wf.pending_for(lucas))]

    upd = run(wf.prepare_update(diego, req["_id"], {"amount": 38.5}))
    assert not upd["blocking"], upd["checks"]
    req = run(wf.confirm(diego, upd["id"]))["request"]
    assert req["status"] == "pending" and req["history"][-1]["event"] == "resubmitted"
    assert req["_id"] in [r["_id"] for r in run(wf.pending_for(lucas))]

    # 被退回的单也能撤回
    req = run(wf.decide(lucas, req["_id"], "return", "金额再确认"))
    req = run(wf.cancel_request(diego, req["_id"], "不报了"))
    assert req["status"] == "cancelled"


def test_result_cards_for_data_tools(env):
    from app.harness.cards import card_for
    grace = ctx(env, GRACE)
    budget = run(env.business.get_budget(grace))
    card = card_for("get_budget", {}, budget)
    bars = next(b for b in card["blocks"] if b["kind"] == "bars")
    assert len(bars["items"]) == len(budget["lines"]) and all(i["segments"] for i in bars["items"])
    team = card_for("get_team", {}, run(env.business.get_team_overview(grace)))
    assert team["blocks"][0]["items"][0]["value"] == "9"
    assert card_for("get_compensation", {}, {"error": "permission_denied"}) is None
    assert card_for("search_policies", {}, {"results": []}) is None


def test_directory_open_to_every_employee(env):
    """通讯录对所有员工开放（只有公开字段）：同组同事、部门成员、某人的下属、我的经理。"""
    diego = ctx(env, DIEGO)  # 普通员工，经理 Lucas Haddad
    r = toolkit.ToolRun(container=env, ctx=diego)
    assert "find_employee" in {t.name for t in toolkit.tools_for("assistant", diego)}  # 不需要加载 skill

    peers = run(toolkit.execute(r, "find_employee", {"relation": "peers"}))
    assert peers["total"] == 10 and all(m["manager_id"] == LUCAS for m in peers["matches"])
    assert any(m.get("is_you") for m in peers["matches"])
    assert not any(k in m for m in peers["matches"] for k in ("compensation", "salary", "base_salary"))

    dept = run(toolkit.execute(r, "find_employee", {"department": "IT"}))
    assert dept["total"] == 17 and {m["dept_id"] for m in dept["matches"]} == {"dept_it"}

    reports = run(toolkit.execute(r, "find_employee", {"manager_id": LUCAS}))
    assert reports["total"] == 10
    mgr = run(toolkit.execute(r, "find_employee", {"relation": "my_manager"}))
    assert mgr["matches"][0]["emp_id"] == LUCAS
    assert run(toolkit.execute(r, "find_employee", {}))["code"] == "bad_arguments"

    card = r.cards[0]
    assert card["title"] == "同组同事" and card["blocks"][0]["items"][0]["value"] == "10"


def test_org_context_in_agent_prompt(env):
    from app.harness.agent_prompt import build_agent_prompt
    from app.harness.orchestrator import Orchestrator
    orch = Orchestrator.__new__(Orchestrator)
    orch.container = env
    org = run(orch._org_context(ctx(env, DIEGO)))
    assert "Manager: Lucas Haddad" in org and "Peers (same manager): 9" in org and "17 people" in org
    prompt = build_agent_prompt("我都有哪些同事", ctx(env, DIEGO), [], [], [], "", [], org=org)
    assert "## Organisation" in prompt and "relation=\"peers\"" in prompt


def test_fixed_tool_mode_keeps_tool_list_stable(env):
    """fixed：一开始给全工具（描述标明要先加载的 skill），load_skill 前后列表不变；未加载仍不能执行。"""
    diego = ctx(env, DIEGO)
    r = toolkit.ToolRun(container=env, ctx=diego, fixed_tools=True)
    before = toolkit.agent_tool_schemas(r)
    names = [f["name"] for f in before]
    assert {"get_time_off", "get_compensation", "prepare_request"} <= set(names) and "get_team" not in names
    assert next(f for f in before if f["name"] == "get_time_off")["description"].startswith("[Call load_skill first:")
    assert run(toolkit.execute(r, "get_time_off", {}))["code"] == "not_allowed"
    run(toolkit.execute(r, "load_skill", {"name": "time-off"}))
    assert toolkit.agent_tool_schemas(r) == before
    assert "error" not in run(toolkit.execute(r, "get_time_off", {}))
    # progressive：加载前只有 3 个基础工具
    p = toolkit.ToolRun(container=env, ctx=diego)
    assert [f["name"] for f in toolkit.agent_tool_schemas(p)] == ["search_policies", "find_employee", "load_skill"]


def test_cache_prompt_layout_puts_user_after_static_parts(env):
    from app.harness.agent_prompt import build_agent_prompt
    rules = [{"content": "必须引用来源"}]
    args = ("我都有哪些同事", ctx(env, DIEGO), rules, [], [], "最近对话：…", ["dept_people"])
    default = build_agent_prompt(*args, calendar={"today": "2026-12-07"}, org="- Manager: Lucas Haddad")
    cache = build_agent_prompt(*args, calendar={"today": "2026-12-07"}, org="- Manager: Lucas Haddad", layout="cache")
    assert default.index("## Current user") < default.index("## How to work")
    pos = [cache.index(h) for h in ("## How to work", "## Mandatory rules", "## Skill catalog", "## Current user",
                                    "## Fiscal calendar", "## Routing hint", "## Background")]
    assert pos == sorted(pos)
    grace = build_agent_prompt("我都有哪些同事", ctx(env, GRACE), rules, [], [], "", [], calendar={"today": "2026-12-07"},
                               layout="cache")
    # 不同用户（同样可见的技能目录时）共享到"当前用户"之前的整段前缀
    shared = cache.index("## Skill catalog")
    assert grace[:shared] == cache[:shared]


def test_llm_usage_recorded_with_scope(env):
    """每次模型调用记一条 llm_calls：会话 / 用户 / 来源来自 scope，没给来源时按调用模块推断。"""
    from app.api.routes.usage import _totals
    from app.llm import usage
    usage.configure(env.store)
    with usage.scope(session_id="s1", user_id="u1"):
        with usage.scope(source="verify"):
            run(usage.record({"prompt": 1000, "cache_read": 600, "output": 50}, runtime="pi"))
        run(usage.record({"prompt": 500, "cache_read": 0, "output": 20}, runtime="python"))
    run(usage.record({"prompt": 0, "output": 0}, runtime="python"))  # 空用量不记
    rows = run(env.store.find("llm_calls"))
    assert len(rows) == 2 and {r["session_id"] for r in rows} == {"s1"}
    assert {r["source"] for r in rows} >= {"verify"}
    t = _totals(rows)
    assert t["prompt"] == 1500 and t["cache_read"] == 600 and t["hit_rate"] == 0.4


def test_model_choice_routes_requests():
    """输入框右下角选的模型：目录 = 主模型 + CHAT_MODELS；选中后 LLMClient 和 pi 都按它发请求；未知模型回到默认。"""
    from app.config import Settings
    from app.integrations.pi_runtime import _model_ref
    from app.llm import models
    from app.llm.deepseek import DeepSeekClient
    from app.llm.relay import RelayClient
    s = Settings(llm_api_key="k-main", llm_base_url="https://gw/v1", llm_model="turing/gpt-5.4-mini",
                 relay_api_key="k-relay", relay_base_url="https://relay/v1/", chat_models="turing/gpt-5.5, glm-5.4,,",
                 model_prices='{"glm-5.4": [1, 0.1, 2]}', _env_file=None)
    cat = models.catalog(s)
    assert [m.id for m in cat] == ["turing/gpt-5.4-mini", "turing/gpt-5.5", "glm-5.4"]
    assert cat[0].provider == "main" and cat[1].vendor == "OpenAI" and cat[2].price == (1, 0.1, 2) and cat[0].price is None
    assert models.find(s, "not-a-model") is None and models.default_model(s).id == "turing/gpt-5.4-mini"

    chat, relay = DeepSeekClient(s), RelayClient(s)
    assert chat._target() == ("https://gw/v1", "k-main", "turing/gpt-5.4-mini") and _model_ref() == {}
    with models.use(models.find(s, "glm-5.4")):
        assert chat._target() == ("https://relay/v1", "k-relay", "glm-5.4")
        assert relay._target()[2] == relay.model  # embedding / rerank 客户端不跟随选择
        assert _model_ref() == {"model": {"provider": "relay", "id": "glm-5.4"}}
    assert chat._target()[2] == "turing/gpt-5.4-mini"
