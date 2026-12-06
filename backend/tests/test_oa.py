"""企业 OA 层：HRService 权限、ToolAgent 规划与拒答、检索 ACL 过滤、/hr 与 /org 接口。

用一个 4 人的小组织，不依赖 data/org：
  E1 Ana Silva   经理（下属 E2）       people_ops 以外的普通经理
  E2 Ben Okafor  E1 的下属
  E3 Chloe Wu    无关同事
  E4 Dana Ito    people_ops（payslip:any / time_off:any / comp:any）
"""
from __future__ import annotations

import asyncio
from datetime import date

import pytest
from fastapi.testclient import TestClient

from app.auth import AuthService
from app.oa.context import UserContext, context_for_employee
from app.oa.hr_service import HRService, NotFound, PermissionDenied
from app.oa.tool_agent import ToolAgent

BASE_CAPS = ["docs:public", "payslip:self", "time_off:self"]
EMPLOYEES = [
    {"emp_id": "E1", "name": "Ana Silva", "username": "ana.silva", "dept_id": "dept_finance", "title": "Finance Manager",
     "level": "M1", "country": "Brazil", "entity": "remote-com", "manager_id": None, "direct_reports": ["E2"],
     "roles": ["employee", "manager"], "capabilities": BASE_CAPS + ["org:reports"]},
    {"emp_id": "E2", "name": "Ben Okafor", "username": "ben.okafor", "dept_id": "dept_finance", "title": "Accountant",
     "level": "IC2", "country": "Netherlands", "entity": "gitlab-bv", "manager_id": "E1", "direct_reports": [],
     "roles": ["employee"], "capabilities": BASE_CAPS},
    {"emp_id": "E3", "name": "Chloe Wu", "username": "chloe.wu", "dept_id": "dept_it", "title": "IT Analyst",
     "level": "IC2", "country": "United States", "entity": "gitlab-inc", "manager_id": None, "direct_reports": [],
     "roles": ["employee"], "capabilities": BASE_CAPS},
    {"emp_id": "E4", "name": "Dana Ito", "username": "dana.ito", "dept_id": "dept_people", "title": "People Ops Partner",
     "level": "IC3", "country": "Japan", "entity": "gitlab-gk", "manager_id": None, "direct_reports": [],
     "roles": ["employee", "people_ops"], "capabilities": BASE_CAPS + ["payslip:any", "time_off:any", "comp:any"]},
]
PASSWORD = "test-pass"


def _slip(emp_id: str, period: str, gross: float, net: float) -> dict:
    return {"_id": f"{emp_id}:{period}", "emp_id": emp_id, "period": period, "currency": "USD", "gross": gross,
            "deductions": {"income_tax": round(gross - net, 2)}, "net": net, "unpaid_leave_days": 0}


async def _seed(store) -> None:
    for e in EMPLOYEES:
        await store.upsert("employees", {"_id": e["emp_id"], **e})
        await store.upsert_user({**AuthService._to_user({"username": e["username"], "password": PASSWORD,
                                                         "name": e["name"], "dept_id": e["dept_id"]}),
                                 "emp_id": e["emp_id"], "roles": e["roles"], "capabilities": e["capabilities"]})
    await store.upsert("compensation", {"_id": "E2", "emp_id": "E2", "base_annual": 90000, "currency": "USD"})
    for emp_id, gross, net in [("E1", 12000.0, 9100.5), ("E2", 7500.0, 5812.25), ("E3", 8000.0, 6100.0)]:
        await store.upsert("payslips", _slip(emp_id, "2026-09", gross, net - 100))
        await store.upsert("payslips", _slip(emp_id, "2026-10", gross, net))
    await store.upsert("time_off", {"_id": "T1", "id": "T1", "emp_id": "E2", "type": "vacation",
                                    "start": "2026-07-06", "end": "2026-07-10", "days": 5, "status": "approved"})
    await store.upsert("time_off", {"_id": "T2", "id": "T2", "emp_id": "E2", "type": "sick",
                                    "start": "2026-03-02", "end": "2026-03-02", "days": 1, "status": "approved"})


@pytest.fixture
async def org(fresh_container):
    await _seed(fresh_container.store)
    ctx = {e["emp_id"]: await context_for_employee(fresh_container.store, e["emp_id"]) for e in EMPLOYEES}
    return fresh_container, ctx


# ---------- HRService ----------
@pytest.mark.asyncio
async def test_payslip_permissions(org):
    c, ctx = org
    hr = HRService(c.store)
    assert (await hr.get_payslip(ctx["E2"]))["period"] == "2026-10"  # 默认最近一期
    assert (await hr.get_payslip(ctx["E2"], period="2026-09"))["net"] == 5712.25
    with pytest.raises(PermissionDenied):  # 经理不能看下属工资
        await hr.get_payslip(ctx["E1"], "E2")
    with pytest.raises(PermissionDenied):
        await hr.list_payslips(ctx["E3"], "E2")
    assert (await hr.get_payslip(ctx["E4"], "E2"))["gross"] == 7500.0  # people_ops 可以
    with pytest.raises(NotFound):
        await hr.get_payslip(ctx["E2"], period="2025-01")


@pytest.mark.asyncio
async def test_time_off_and_employee_permissions(org):
    c, ctx = org
    hr = HRService(c.store)
    data = await hr.list_time_off(ctx["E1"], "E2", year=2026, type_="vacation")  # 直属经理可以
    assert data["total_days"] == 5 and len(data["records"]) == 1
    with pytest.raises(PermissionDenied):
        await hr.list_time_off(ctx["E3"], "E2")
    assert (await hr.list_time_off(ctx["E4"], "E2"))["total_days"] == 6

    public = await hr.get_employee(ctx["E3"], "E2")
    assert public["manager_id"] == "E1" and "compensation" not in public
    assert (await hr.get_employee(ctx["E4"], "E2"))["compensation"]["base_annual"] == 90000
    assert [r["emp_id"] for r in await hr.list_reports(ctx["E1"])] == ["E2"]


# ---------- ToolAgent ----------
@pytest.mark.asyncio
async def test_tool_agent_plan(org):
    c, ctx = org
    agent = ToolAgent(c.store, HRService(c.store), today=date(2026, 11, 15))
    p = await agent.plan("What was my net pay last month?", ctx["E2"])
    assert (p.tool, p.args) == ("get_payslip", {"emp_id": "E2", "period": "2026-10"})
    p = await agent.plan("Show me Ben Okafor's September payslip", ctx["E1"])
    assert (p.tool, p.args) == ("get_payslip", {"emp_id": "E2", "period": "2026-09"})
    p = await agent.plan("我上个月工资到手多少", ctx["E2"])
    assert p.tool == "get_payslip" and p.args["period"] == "2026-10"
    p = await agent.plan("What is Ben Okafor's gross pay?", ctx["E2"])  # 用自己的名字 = 问自己
    assert p.args == {"emp_id": "E2"}
    p = await agent.plan("How many vacation days has Ben Okafor taken in 2026?", ctx["E1"])
    assert (p.tool, p.args) == ("list_time_off", {"emp_id": "E2", "year": 2026, "type": "vacation"})
    assert (await agent.plan("Who reports to me?", ctx["E1"])).tool == "list_direct_reports"
    assert (await agent.plan("Who is Chloe Wu?", ctx["E2"])).tool == "find_employee"
    assert await agent.plan("What is the hotel limit for business travel?", ctx["E2"]) is None  # 走 RAG


@pytest.mark.asyncio
async def test_tool_agent_run_answers_and_refusals(org):
    c, ctx = org
    agent = ToolAgent(c.store, HRService(c.store), today=date(2026, 11, 15))
    ans = await agent.run(await agent.plan("What was my net pay last month?", ctx["E2"]), ctx["E2"])
    assert "net pay USD 5,812.25" in ans.content and not ans.verification.get("refused")

    ans = await agent.run(await agent.plan("Show me Ben Okafor's October payslip", ctx["E1"]), ctx["E1"])
    assert ans.verification["refused"] and ans.verification["reason"] == "permission_denied"
    assert "5,812.25" not in ans.content

    ans = await agent.run(await agent.plan("Who reports to me?", ctx["E2"]), ctx["E2"])  # 不在白名单
    assert ans.verification["reason"] == "not_in_whitelist"
    assert "list_direct_reports" not in agent.allowed_tools(ctx["E2"])

    ans = await agent.run(await agent.plan("Show me Ben Okafor's October payslip", ctx["E4"]), ctx["E4"])
    assert "gross USD 7,500.00" in ans.content


# ---------- 检索 ACL ----------
@pytest.mark.asyncio
async def test_retrieval_filters_restricted_docs(fresh_container, tmp_path):
    c = fresh_container
    await _seed(c.store)
    public = tmp_path / "travel.md"
    public.write_text("# Travel\nThe hotel limit for business travel is USD 250 per night.", encoding="utf-8")
    restricted = tmp_path / "ap.md"
    restricted.write_text("# Accounts Payable\nVendor payments run every Thursday via the AP batch.", encoding="utf-8")
    await c.indexer.ingest(public, "dept_finance", metadata={"title": "Travel", "acl": ["all"]})
    await c.indexer.ingest(restricted, "dept_finance", metadata={"title": "Accounts Payable", "acl": ["dept_finance"]})

    query = ["When do vendor payments run in the AP batch?"]
    docs = {d["_id"]: d for d in await c.store.list_documents()}

    def titles(hits):
        return {docs[h["doc_id"]]["title"] for h in hits}

    insider = await context_for_employee(c.store, "E2")  # dept_finance
    outsider = await context_for_employee(c.store, "E3")  # dept_it
    assert "Accounts Payable" in titles(await c.retrieval_agent.retrieve(query, top_k=5, user_ctx=insider))
    assert "Accounts Payable" not in titles(await c.retrieval_agent.retrieve(query, top_k=5, user_ctx=outsider))
    admin = UserContext(user_id="admin", is_admin=True)
    assert "Accounts Payable" in titles(await c.retrieval_agent.retrieve(query, top_k=5, user_ctx=admin))


# ---------- API ----------
def _login(client: TestClient, username: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": PASSWORD})
    assert r.status_code == 200
    return {"Authorization": f"Bearer {r.json()['data']['token']}"}


def test_hr_api_permissions():
    from app.main import app  # noqa: PLC0415
    with TestClient(app) as client:
        asyncio.run(_seed(client.app.state.container.store))
        ben, ana, dana = _login(client, "ben.okafor"), _login(client, "ana.silva"), _login(client, "dana.ito")

        me = client.get("/api/v1/hr/me", headers=ben).json()["data"]
        assert me["emp_id"] == "E2" and "list_direct_reports" not in me["tools"]
        assert client.get("/api/v1/hr/payslips/2026-10", headers=ben).json()["data"]["net"] == 5812.25
        assert client.get("/api/v1/hr/payslips/2025-01", headers=ben).status_code == 404

        assert client.get("/api/v1/hr/payslips", headers=ana, params={"emp_id": "E2"}).status_code == 403
        assert client.get("/api/v1/hr/time-off", headers=ana, params={"emp_id": "E2"}).status_code == 200
        assert client.get("/api/v1/hr/payslips", headers=dana, params={"emp_id": "E2"}).status_code == 200

        assert [r["emp_id"] for r in client.get("/api/v1/org/reports", headers=ana).json()["data"]] == ["E2"]
        emp = client.get("/api/v1/org/employees/E2", headers=ben).json()["data"]
        assert emp["name"] == "Ben Okafor" and "compensation" not in emp
        assert client.get("/api/v1/org/employees", headers=ben, params={"q": "chloe"}).json()["data"][0]["emp_id"] == "E3"


def test_dept_keywords_use_word_boundaries():
    from app.oa.departments import match_departments  # noqa: PLC0415
    assert match_departments("What is the hotel limit for business travel?")[0] == ["dept_finance"]  # "it" ⊄ "limit"
    assert match_departments("I need IT help with my laptop")[0] == ["dept_it"]
    assert match_departments("benefits in Canada")[0] == ["dept_total_rewards"]


# ---------- 元问题 / 相关性门槛 / 无 LLM 降级 ----------
def test_meta_classify():
    from app.oa import meta  # noqa: PLC0415
    for q in ["你能做点啥", "你能做什么？", "what can you do", "你是谁", "你好", "Hi!", "谢谢"]:
        assert meta.classify(q) is not None, q
    for q in ["What is the hotel limit for business travel?", "hi, how do I expense a laptop?", "上个月工资多少",
              "帮助我了解一下 parental leave 在英国怎么算，需要提前多久申请？"]:
        assert meta.classify(q) is None, q


def test_relevance_gate():
    from app.retrieval.relevance import filter_relevant  # noqa: PLC0415
    chunks = [{"content": "OWASP Top 10 2017 (Optional)"},
              {"content": "Hotel: the nightly limit for business travel lodging is USD 300."}]
    assert filter_relevant(["你能做点啥"], chunks) == []
    kept = filter_relevant(["What is the hotel limit for business travel?"], chunks)
    assert [c["content"][:5] for c in kept] == ["Hotel"]


@pytest.mark.asyncio
async def test_orchestrator_meta_and_no_evidence(org):
    c, ctx = org
    r = await c.orchestrator.answer("你能做点啥", user_id=ctx["E1"].user_id, user_ctx=ctx["E1"])
    assert r["route"]["type"] == "meta" and "工资条" in r["answer"] and "下属" in r["answer"]
    assert r["citations"] == []
    # 语料为空 / 无关：应拒答，不能把无关条款当作已验证回答
    r = await c.orchestrator.answer("How many moons does Jupiter have?", user_id=ctx["E2"].user_id, user_ctx=ctx["E2"])
    assert r["route"]["type"] == "rag" and r["citations"] == [] and "未找到" in r["answer"]
    assert r["verification"]["refused"] and r["verification"]["reason"] == "no_evidence"


@pytest.mark.asyncio
async def test_extractive_answer_is_not_marked_verified(fresh_container, tmp_path):
    c = fresh_container
    doc = tmp_path / "travel.md"
    doc.write_text("# Travel\nThe hotel limit for business travel is USD 250 per night.\n"
                   "Cell phone charges are reimbursed up to USD 100 per month.", encoding="utf-8")
    await c.indexer.ingest(doc, "dept_finance", metadata={"title": "Travel"})
    r = await c.orchestrator.answer("What is the hotel limit for business travel?", user_id="u1")
    v = r["verification"]
    assert v["mode"] == "extractive" and v["score"] == 0.0
    assert "USD 250" in r["answer"] and "未经生成与校验" in r["answer"]
