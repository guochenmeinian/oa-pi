"""业务工具：skill 加载、只读业务查询、写操作（只生成待确认单）。规格见 docs/business-spec.md §3。

工具尽量少，按"业务对象"而不是"场景"划分：
- load_skill 始终可见（渐进式披露的第 2、3 层：读正文 / 读参考资料）；
- 只读工具 gated=True：只有加载了在 frontmatter 里声明它的 skill 之后才对模型可见；
- 写操作只有两个：prepare_request(type, fields) 起草任意类型的申请，decide_request 撤回 / 审批已有申请。
  每类申请的字段 schema 不放在函数签名里，而是随 load_skill 下发（skill frontmatter 的 request_types），
  服务端在调用 Workflow 前按同一份 schema 校验。
"""
from __future__ import annotations

from typing import Any

from app.harness.toolkit import EMPLOYEE_ID, ToolRun, ToolSpec, _err, _obj
from app.skills import registry

CONFIRM_NOTE = ("A confirmation card is now shown to the user. Ask them to review it and click Confirm. "
                "Nothing has been submitted yet — never say it was submitted or approved.")
BLOCKED_NOTE = ("This draft has blocking checks and cannot be confirmed. Explain each blocking check to the user "
                "and what they could change.")


def _int(v: Any) -> Any:
    try:
        return int(v) if v not in (None, "") else None
    except (TypeError, ValueError):
        return None


S = {"type": "string"}
NUM = {"type": "number"}
INT = {"type": "integer"}
BOOL = {"type": "boolean"}
DATE = {"type": "string", "description": "YYYY-MM-DD"}
CUR = {"type": "string", "description": "ISO currency code (USD, GBP, EUR, JPY, …). Omit for the employee's local currency."}


def _enum(*values: str, desc: str = "") -> dict[str, Any]:
    d: dict[str, Any] = {"type": "string", "enum": list(values)}
    if desc:
        d["description"] = desc
    return d


# ---------------------------------------------------------------------------
# 申请类型 schema：load_skill 时下发给模型，prepare_request 时在服务端校验
# ---------------------------------------------------------------------------
REQUEST_SCHEMAS: dict[str, dict[str, Any]] = {
    "leave": {"title": "Leave request", "properties": {
        "leave_type": _enum("vacation", "sick", "family", "parental", "unpaid", "public_holiday_swap"),
        "start": DATE, "end": DATE, "note": S}, "required": ["leave_type", "start", "end"]},
    "expense": {"title": "Expense claim (reimbursement)", "properties": {
        "category": _enum("lodging", "travel_meals", "client_meals", "ground_transport", "internet_travel", "books",
                          "business_cards", "coworking", "home_office_equipment", "home_internet",
                          "office_supplies", "training", "other"),
        "amount": NUM, "currency": CUR, "expense_date": DATE, "description": S, "has_receipt": BOOL,
        "nights": INT, "days": INT, "attendees": INT},
        "required": ["category", "amount", "expense_date", "description", "has_receipt"]},
    "travel": {"title": "Business travel pre-approval", "properties": {
        "destination_city": S, "destination_country": S, "start": DATE, "end": DATE,
        "purpose": _enum("customer", "conference", "team", "other"), "est_flight": NUM,
        "est_lodging_per_night": NUM, "est_other": NUM, "currency": CUR},
        "required": ["destination_city", "destination_country", "start", "end", "purpose"]},
    "purchase": {"title": "Purchase request (procurement)", "properties": {
        "vendor_name": S, "description": S, "amount": NUM, "currency": CUR,
        "category": _enum("software", "services", "hardware", "events", "other"),
        "handles_customer_or_personal_data": BOOL, "term_months": INT},
        "required": ["vendor_name", "description", "amount", "category", "handles_customer_or_personal_data"]},
    "access": {"title": "System access request (or a manager revoking a report's access)", "properties": {
        "system_id": S, "role": S, "justification": S, "duration_days": INT,
        "action": _enum("grant", "revoke"), "employee_id": EMPLOYEE_ID},
        "required": ["system_id", "role", "justification"]},
    "equipment": {"title": "Equipment request (laptop refresh, monitor …)", "properties": {
        "item": _enum("laptop_refresh", "monitor", "headset", "keyboard", "other"), "reason": S, "asset_id": S},
        "required": ["item", "reason"]},
    "it_ticket": {"title": "IT helpdesk ticket", "properties": {
        "category": _enum("hardware", "software", "access", "network", "account", "other"), "title": S,
        "description": S, "urgency": _enum("low", "normal", "high")},
        "required": ["category", "title", "description"]},
    "security_report": {"title": "Security incident report", "properties": {
        "kind": _enum("phishing", "lost_device", "suspicious_activity", "data_exposure", "other"),
        "description": S, "occurred_at": S, "asset_id": S}, "required": ["kind", "description"]},
    "letter": {"title": "Employment / income / visa support letter", "properties": {
        "letter_type": _enum("employment_verification", "income", "visa_support",
                             desc="visa_support whenever the letter is for a visa / consulate, even if it only "
                                  "confirms employment"), "addressee": S, "purpose": S,
        "include_salary": BOOL}, "required": ["letter_type", "addressee", "purpose"]},
    "contract": {"title": "Contract request for Legal", "properties": {
        "contract_type": _enum("nda", "vendor_agreement", "customer_contract_review", "other"), "counterparty": S,
        "description": S, "value_usd": NUM, "needed_by": DATE},
        "required": ["contract_type", "counterparty", "description"]},
    "disclosure": {"title": "Conflict-of-interest / outside employment / gift disclosure", "properties": {
        "kind": _enum("conflict_of_interest", "outside_employment", "gift_received", "gift_given"),
        "counterparty": S, "description": S, "value_usd": NUM}, "required": ["kind", "counterparty", "description"]},
    "training": {"title": "Growth & Development fund request", "properties": {
        "title": S, "provider": S, "kind": _enum("course", "conference", "certification", "coaching", "degree"),
        "cost": NUM, "currency": CUR, "start_date": DATE}, "required": ["title", "provider", "cost", "start_date"]},
    "referral": {"title": "Candidate referral", "properties": {
        "candidate_name": S, "candidate_email": S, "role": S, "relationship": S, "note": S},
        "required": ["candidate_name", "candidate_email", "role", "relationship"]},
    "profile_change": {"title": "Personal profile change", "properties": {
        "field": _enum("address", "legal_name", "emergency_contact", "preferred_name"), "new_value": S},
        "required": ["field", "new_value"]},
    "relocation": {"title": "Long-term relocation", "properties": {
        "to_country": S, "to_city": S, "effective_date": DATE, "reason": S},
        "required": ["to_country", "to_city", "effective_date", "reason"]},
    "offboarding": {"title": "Offboarding of a direct report", "capability": "people:offboard", "properties": {
        "employee_id": S, "last_day": DATE, "reason": _enum("voluntary", "involuntary"), "notes": S},
        "required": ["employee_id", "last_day", "reason"]},
}
REQ_TYPES = list(REQUEST_SCHEMAS)


def _type_cap(type_: str) -> str:
    return REQUEST_SCHEMAS.get(type_, {}).get("capability", "requests:self")


def request_schema(type_: str) -> dict[str, Any]:
    spec = REQUEST_SCHEMAS[type_]
    return {"type": type_, "title": spec["title"],
            "fields": _obj(spec["properties"], spec["required"])}


def validate_fields(type_: str, fields: dict[str, Any]) -> list[str]:
    """按申请类型 schema 做轻量校验：必填、枚举、未知字段、基本类型。返回问题列表（空 = 通过）。"""
    spec = REQUEST_SCHEMAS[type_]
    props, problems = spec["properties"], []
    for k in spec["required"]:
        if fields.get(k) in (None, ""):
            problems.append(f"{k} is required")
    for k, v in fields.items():
        p = props.get(k)
        if p is None:
            problems.append(f"unknown field {k}")
            continue
        if v in (None, ""):
            continue
        if "enum" in p and v not in p["enum"]:
            problems.append(f"{k} must be one of {', '.join(p['enum'])}")
        elif p.get("type") == "boolean" and not isinstance(v, bool):
            problems.append(f"{k} must be true or false")
        elif p.get("type") in {"number", "integer"} and not isinstance(v, (int, float)):
            try:
                float(v)
            except (TypeError, ValueError):
                problems.append(f"{k} must be a number")
    return problems


# ---------------------------------------------------------------------------
# skill
# ---------------------------------------------------------------------------
async def _load_skill(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    name = (args.get("name") or "").strip()
    skill = registry.get_skill(name)
    if skill is None or not skill.visible_to(run.ctx):
        names = [s.name for s in registry.visible_skills(run.ctx)]
        return _err("not_found", f"No skill named '{name}'. Available: {', '.join(names)}")
    ref = (args.get("reference") or "").strip()
    if ref:  # 第 3 层：按需读参考资料
        text = skill.read_reference(ref)
        if text is None:
            return _err("not_found", f"No reference '{ref}' in {name}. Available: {', '.join(skill.references)}")
        return {"skill": name, "reference": ref, "content": text}
    if name not in run.loaded_skills:
        run.loaded_skills.append(name)
    from app.harness.toolkit import TOOLS  # noqa: PLC0415
    usable = [t for t in TOOLS if t.scope == "assistant" and t.name in skill.tools
              and run.ctx is not None and (run.ctx.can(t.capability) or t.capability == "docs:public")]
    run.unlocked.update(t.name for t in usable)
    types = [t for t in skill.request_types if t in REQUEST_SCHEMAS and run.ctx is not None
             and run.ctx.can(_type_cap(t))]
    run.request_types.update(types)
    out: dict[str, Any] = {"name": skill.name, "title": skill.title, "instructions": skill.body,
                           "references": list(skill.references), "unlocked_tools": [t.name for t in usable],
                           "_tool_schemas": [t.openai_schema()["function"] for t in usable]}
    if types:
        out["request_types"] = [request_schema(t) for t in types]
    return out


# ---------------------------------------------------------------------------
# 只读业务
# ---------------------------------------------------------------------------
def _biz(run: ToolRun):
    return run.container.business


def _wf(run: ToolRun):
    return run.container.workflow


async def _get_time_off(run, a):
    """汇总（按类型天数、即将休假、审批中、病假滚动 12 个月、法定最低）+ 明细记录。"""
    emp = (a.get("employee_id") or "").strip() or None
    summary = await _biz(run).get_leave_summary(run.ctx, emp, _int(a.get("year")))
    records = await run.container.hr.list_time_off(run.ctx, summary["emp_id"], summary["year"], a.get("type") or None)
    return {**summary, "records": records["records"]}


async def _get_compensation(run, a):
    what = a.get("what") or "payslip"
    emp = (a.get("employee_id") or "").strip() or (run.ctx.emp_id if run.ctx else None)
    if what == "equity":
        return await _biz(run).get_equity_grant(run.ctx, emp)
    slip = await run.container.hr.get_payslip(run.ctx, emp, a.get("period") or None)
    who = await run.container.store.get("employees", slip["emp_id"]) or {}
    return {"employee": who.get("name", slip["emp_id"]), **slip}


async def _get_team(run, a):
    overview = await _biz(run).get_team_overview(run.ctx, _int(a.get("days_ahead")) or 14)
    tasks = await _biz(run).list_onboarding_tasks(run.ctx, None, "open")
    return {**overview, "open_onboarding_tasks": tasks}


def _brief(r: dict[str, Any]) -> dict[str, Any]:
    step = None
    i = r.get("current_step")
    steps = r.get("steps") or []
    if r.get("status") == "pending" and isinstance(i, int) and 0 <= i < len(steps):
        step = {"label": steps[i].get("label"), "approver_name": steps[i].get("approver_name")}
    return {"request_id": r["_id"], "type": r.get("type"), "title": r.get("title"), "status": r.get("status"),
            "requester_name": r.get("requester_name"), "amount_usd": r.get("amount_usd"),
            "created_at": str(r.get("created_at", ""))[:10], "waiting_on": step}


async def _get_requests(run, a):
    rid = (a.get("request_id") or "").strip()
    if rid:
        r = await _wf(run).get(run.ctx, rid)
        return {k: v for k, v in r.items() if k not in {"_id", "action_id"}} | {"request_id": r["_id"]}
    if a.get("box") == "to_approve":
        out = []
        for r in await _wf(run).pending_for(run.ctx, a.get("type") or None):
            b = _brief(r)
            b["checks"] = [c for c in r.get("checks") or [] if c.get("level") != "ok"]
            b["summary"] = r.get("payload")
            out.append(b)
        return {"box": "to_approve", "requests": out, "count": len(out)}
    rows = await _wf(run).list_mine(run.ctx, a.get("type") or None, a.get("status") or None)
    return {"box": "mine", "requests": [_brief(r) for r in rows], "count": len(rows)}


async def _get_policy_limits(run, a):
    return await _biz(run).get_policy_limits(a.get("category") or None)


async def _get_expenses(run, a):
    res = await _biz(run).list_my_expenses(run.ctx, a.get("status") or None, a.get("category") or None,
                                           a.get("since") or None)
    res["growth_fund_used_this_year_usd"] = await _wf(run).training_used(run.ctx.emp_id, _wf(run).today().year)
    return res


async def _get_budget(run, a):
    return await _biz(run).get_budget(run.ctx, a.get("dept_id") or None, a.get("quarter") or None)


async def _search_vendors(run, a):
    rows = await _biz(run).search_vendors(a.get("query") or "", a.get("category") or None)
    return {"vendors": rows} if rows else _err("not_found", f"No vendor matches '{a.get('query')}' — "
                                                            "it has not been onboarded")


async def _get_it_info(run, a):
    view = a.get("view") or "assets"
    if view == "systems":
        return {"view": view, "systems": await _biz(run).list_systems(a.get("query") or "")}
    if view == "access":
        return {"view": view, **await _biz(run).get_my_access(run.ctx, a.get("employee_id") or None)}
    if view == "tickets":
        return {"view": view, "tickets": await _biz(run).list_my_tickets(run.ctx, a.get("status") or None)}
    return {"view": "assets", "assets": await _biz(run).list_my_assets(run.ctx, bool(a.get("include_returned")))}


# ---------------------------------------------------------------------------
# 写操作：生成待确认单
# ---------------------------------------------------------------------------
def _card(run: ToolRun, action: dict[str, Any]) -> dict[str, Any]:
    run.actions.append(action)
    run.notify({"type": "action", "action": action})
    return {"action_id": action["id"], "status": "blocked" if action["blocking"] else "awaiting_user_confirmation",
            "title": action["title"], "summary": action["summary"], "checks": action["checks"],
            "approval_chain": [{"label": s["label"], "approver_name": s.get("approver_name")}
                               for s in action["approval_chain"]],
            "note": BLOCKED_NOTE if action["blocking"] else CONFIRM_NOTE}


async def _prepare_request(run, a):
    type_ = (a.get("type") or "").strip()
    fields = a.get("fields") if isinstance(a.get("fields"), dict) else {}
    rid = (a.get("request_id") or "").strip()
    if rid:  # 修改已有申请：只传要改的字段，类型以原申请为准
        original = await _wf(run).get(run.ctx, rid)
        type_ = original["type"]
    if type_ not in REQUEST_SCHEMAS:
        return _err("bad_arguments", f"type must be one of {', '.join(REQ_TYPES)}")
    if type_ not in run.request_types:
        return _err("not_allowed", f"Load the skill that handles '{type_}' requests first (it returns the fields).")
    if rid:
        problems = [p for p in validate_fields(type_, fields) if not p.endswith("is required")]
    else:
        problems = validate_fields(type_, fields)
    if problems:
        return _err("bad_arguments", "; ".join(problems) + ". Ask the user for anything missing; do not invent values.")
    if rid:
        action = await _wf(run).prepare_update(run.ctx, rid, fields, run.session_id)
    else:
        action = await _wf(run).prepare(run.ctx, type_, fields, session_id=run.session_id, tool="prepare_request")
    return _card(run, action)


async def _decide_request(run, a):
    rid, decision, comment = a.get("request_id") or "", a.get("decision") or "", a.get("comment") or ""
    if decision == "cancel":
        action = await _wf(run).prepare_cancel(run.ctx, rid, comment, run.session_id)
    else:
        action = await _wf(run).prepare_decision(run.ctx, rid, decision, comment, run.session_id)
    return _card(run, action)


BUSINESS_TOOLS: list[ToolSpec] = [
    ToolSpec("load_skill",
             "Load a skill (an operating procedure) from the skill catalog in the system prompt. Returns its "
             "instructions, the request types it can draft (with their fields) and unlocks the tools it needs. "
             "Load the matching skill before looking up business records or starting / withdrawing / approving a "
             "request. Pass `reference` to read one of the reference files a loaded skill lists.",
             _obj({"name": {"type": "string", "description": "Skill name from the catalog"},
                   "reference": {"type": "string", "description": "Optional, e.g. references/entity-pages.md"}},
                  ["name"]),
             "docs:public", "assistant", _load_skill),

    # 只读
    ToolSpec("get_time_off", "Time off of one employee for a year: days taken by type, upcoming leave, leave "
             "requests in approval, rolling-12-month sick days, the country's statutory minimum and every record. "
             "Self, direct manager or People Ops.",
             _obj({"employee_id": EMPLOYEE_ID, "year": INT,
                   "type": _enum("vacation", "sick", "family", "parental", "unpaid", "public_holiday_swap",
                                 desc="Only filters the records list")}),
             "time_off:self", "assistant", _get_time_off, gated=True),
    ToolSpec("get_compensation", "Pay data. what=payslip: a monthly payslip (earnings: base / annual bonus / on-call / spot bonus, gross, itemised deductions, net, "
             "currency; latest if no period). what=equity: stock option / RSU grants and vesting. Self only; "
             "People Ops may look up anyone; managers may not read their reports' pay.",
             _obj({"what": _enum("payslip", "equity"), "period": {"type": "string", "description": "YYYY-MM"},
                   "employee_id": EMPLOYEE_ID}),
             "payslip:self", "assistant", _get_compensation, gated=True),
    ToolSpec("get_team", "Manager view of direct reports: members, who is away in the next N days, pending "
             "requests per person, items waiting for my approval and open onboarding tasks of new hires.",
             _obj({"days_ahead": {"type": "integer", "description": "Default 14"}}), "org:reports", "assistant",
             _get_team, gated=True),
    ToolSpec("get_requests", "Requests (leave, expense, travel, access …). With request_id: full detail, checks, "
             "approval steps and history. Otherwise box=mine lists my requests with who they wait on; "
             "box=to_approve lists requests waiting for my decision.",
             _obj({"request_id": {"type": "string", "description": "e.g. EXP-2026-0412"},
                   "box": _enum("mine", "to_approve"), "type": _enum(*REQ_TYPES),
                   "status": _enum("pending", "returned", "approved", "rejected", "cancelled", "open", "in_progress",
                                   "resolved", "submitted")}),
             "requests:self", "assistant", _get_requests, gated=True),
    ToolSpec("get_policy_limits", "Structured spending / policy limits (hotel per night, meals per day, client "
             "meals per person, G&D fund, laptop refresh, gifts …) with their handbook source. Omit category to "
             "list all.",
             _obj({"category": {"type": "string", "description": "e.g. lodging, travel_meals, client_meals, "
                                                                 "ground_transport, books, training_fund"}}),
             "docs:public", "assistant", _get_policy_limits, gated=True),
    ToolSpec("get_expenses", "My expense claims, this month's reimbursed total in USD, this year's totals by "
             "category and the Growth & Development fund used this year.",
             _obj({"status": _enum("approved", "paid", "rejected"), "category": S,
                   "since": {"type": "string", "description": "YYYY-MM-DD"}}),
             "requests:self", "assistant", _get_expenses, gated=True),
    ToolSpec("get_budget", "Department quarterly budget by category: allocated, spent, committed, remaining (USD).",
             _obj({"dept_id": S, "quarter": {"type": "string", "description": "e.g. FY2027-Q4. Omit for current."}}),
             "budget:read", "assistant", _get_budget, gated=True),
    ToolSpec("search_vendors", "Vendor directory: onboarding status, contract on file, data access level.",
             _obj({"query": S, "category": S}), "docs:public", "assistant", _search_vendors, gated=True),
    ToolSpec("get_it_info", "IT records. view=assets: equipment assigned to me (model, serial, age). "
             "view=access: system access grants (mine, or a direct report's). view=tickets: my helpdesk tickets. "
             "view=systems: system catalog with owner, sensitivity and requestable roles.",
             _obj({"view": _enum("assets", "access", "tickets", "systems"), "employee_id": EMPLOYEE_ID,
                   "query": {"type": "string", "description": "systems: search text"},
                   "status": _enum("open", "in_progress", "resolved"), "include_returned": BOOL}, ["view"]),
             "requests:self", "assistant", _get_it_info, gated=True),

    # 写操作
    ToolSpec("prepare_request", "Draft a new request of one of the types returned by load_skill, with the fields "
             "listed there. To change my own request that is still in approval or was returned for changes, also "
             "pass request_id and only the fields that change (approval restarts from the first step). Creates a "
             "draft for the user to confirm in a card; does not submit.",
             _obj({"type": _enum(*REQ_TYPES), "fields": {"type": "object", "description": "Fields of this type"},
                   "request_id": {"type": "string", "description": "Only when changing an existing request"}},
                  ["type", "fields"]),
             "requests:self", "assistant", _prepare_request, gated=True),
    ToolSpec("decide_request", "Draft a decision on an existing request: cancel (withdraw my own request still in "
             "approval or returned to me) or approve / reject / return (send back to the requester for changes; "
             "comment says what to change) for a request waiting on me. Creates a draft for the user to confirm.",
             _obj({"request_id": S, "decision": _enum("cancel", "approve", "reject", "return"),
                   "comment": {"type": "string", "description": "Reason / approval comment"}},
                  ["request_id", "decision"]),
             "requests:self", "assistant", _decide_request, gated=True),
]

WRITE_TOOLS = {"prepare_request", "decide_request"}
