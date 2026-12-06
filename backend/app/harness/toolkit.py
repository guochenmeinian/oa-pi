"""Agent 工具注册表：所有 Agent 可调用的工具只在这里定义一次。

- Python 原生 Agent 循环（agent_runner.py）直接调用 handler；
- pi Runtime 通过 GET /internal/tools 拿到同一份 JSON Schema，执行时回调 POST /internal/tools/{name}。

权限分两层：工具白名单（用户能力决定模型能看到哪些工具）+ 数据级校验（HRService / 文档 ACL）。
工具返回 JSON 可序列化的 dict；出错时返回 {"error": ..., "code": ...}，交给模型向用户解释，不抛给编排层。
"""
from __future__ import annotations

import json
import uuid
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Literal, Optional

from app.oa.context import UserContext
from app.oa.hr_service import NotFound, PermissionDenied
from app.retrieval.relevance import filter_relevant

Scope = Literal["assistant", "reflect"]
MAX_RESULT_CHARS = 6000


@dataclass
class ToolSpec:
    name: str
    description: str
    parameters: dict[str, Any]
    capability: str          # 用户须具备的能力；reflect 工具要求 loop:admin
    scope: Scope
    handler: Callable[["ToolRun", dict[str, Any]], Awaitable[dict[str, Any]]]

    def openai_schema(self) -> dict[str, Any]:
        return {"type": "function", "function": {
            "name": self.name, "description": self.description, "parameters": self.parameters}}


# 进度订阅：/chat/stream 在调用 orchestrator 前设置，ToolRun 创建时取走
EVENT_SINK: ContextVar[Optional[Callable[[dict[str, Any]], None]]] = ContextVar("tool_event_sink", default=None)


@dataclass
class ToolRun:
    """一次 Agent 运行的上下文：当前用户、检索证据库、工具调用日志。pi 回调时按 run_id 找回。"""
    container: Any
    ctx: Optional[UserContext]
    scope: Scope = "assistant"
    dept_hint: list[str] = field(default_factory=list)
    extra_queries: list[str] = field(default_factory=list)   # 命中 Skill 追加的检索 query
    top_k: int = 5
    run_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    sources: list[dict[str, Any]] = field(default_factory=list)      # S1..Sn：制度证据（chunk）
    tool_results: list[dict[str, Any]] = field(default_factory=list)  # 数据工具的返回（含拒绝），供 Verifier 核对
    calls: list[dict[str, Any]] = field(default_factory=list)
    emit: Optional[Callable[[dict[str, Any]], None]] = field(default=None, repr=False)
    seq: int = 0  # 工具调用序号（并行调用时也唯一）

    def __post_init__(self) -> None:
        if self.emit is None:  # 创建时所在任务若订阅了进度（SSE），pi 回调走同一个 run 对象也能推送
            self.emit = EVENT_SINK.get()

    def notify(self, event: dict[str, Any]) -> None:
        if self.emit is not None:
            try:
                self.emit(event)
            except Exception:  # noqa: BLE001  进度推送失败不影响回答
                pass

    def add_source(self, chunk: dict[str, Any]) -> str:
        cid = chunk.get("_id") or chunk.get("id")
        for i, s in enumerate(self.sources, start=1):
            if (s.get("_id") or s.get("id")) == cid:
                return f"S{i}"
        self.sources.append(chunk)
        return f"S{len(self.sources)}"

    def source(self, sid: str) -> Optional[dict[str, Any]]:
        try:
            i = int(sid.lstrip("Ss"))
        except ValueError:
            return None
        return self.sources[i - 1] if 1 <= i <= len(self.sources) else None


def _err(code: str, message: str) -> dict[str, Any]:
    return {"error": message, "code": code}


def _emp_id(run: ToolRun, args: dict[str, Any]) -> Optional[str]:
    return (args.get("employee_id") or "").strip() or (run.ctx.emp_id if run.ctx else None)


# ---------------------------------------------------------------------------
# assistant 工具
# ---------------------------------------------------------------------------
async def _search_policies(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    c = run.container
    queries = [q for q in (args.get("queries") or []) if isinstance(q, str) and q.strip()][:3]
    if not queries:
        return _err("bad_arguments", "queries must contain 1-3 search strings")
    valid = {d["_id"] for d in await c.store.list_departments()}
    depts = [d for d in (args.get("departments") or []) if d in valid] or run.dept_hint or None
    all_queries = queries + [q for q in run.extra_queries if q not in queries]
    hits = await c.retrieval_agent.retrieve(all_queries, depts, top_k=run.top_k + 3, user_ctx=run.ctx)
    hits = filter_relevant(all_queries, hits)[: run.top_k]
    widened = False
    if not hits and depts:  # 部门猜错（如福利在 total_rewards 而非 people）：放宽到全部部门再搜一次
        hits = await c.retrieval_agent.retrieve(all_queries, None, top_k=run.top_k + 3, user_ctx=run.ctx)
        hits = filter_relevant(all_queries, hits)[: run.top_k]
        widened = bool(hits)
    docs = {d["_id"]: d for d in await c.store.list_documents()} if hits else {}
    results = []
    for h in hits:
        doc = docs.get(h.get("doc_id"), {})
        h.setdefault("doc_title", doc.get("title", ""))
        sid = run.add_source(h)
        results.append({
            "source_id": sid, "title": doc.get("title", ""), "department": h.get("dept_id", ""),
            "section": " / ".join(h.get("section_path") or []), "url": (doc.get("source") or {}).get("source_url", ""),
            "text": h.get("content", "")[:900],
        })
    return {"results": results, "searched_departments": "all" if widened or not depts else depts,
            "widened_from": depts if widened else None,
            "note": "" if results else "No relevant policy text found for these queries."}


async def _get_payslip(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    slip = await run.container.hr.get_payslip(run.ctx, _emp_id(run, args), args.get("period") or None)
    emp = await run.container.store.get("employees", slip["emp_id"]) or {}
    return {"employee": emp.get("name", slip["emp_id"]), **slip}


async def _list_time_off(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    year = args.get("year")
    return await run.container.hr.list_time_off(run.ctx, _emp_id(run, args), int(year) if year else None,
                                                args.get("type") or None)


async def _list_direct_reports(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    reports = await run.container.hr.list_reports(run.ctx)
    return {"count": len(reports), "reports": reports}


async def _find_employee(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    name = (args.get("name") or "").strip()
    rows = await run.container.hr.search_employees(run.ctx, name, limit=5)
    store = run.container.store
    for r in rows:
        mgr = await store.get("employees", r["manager_id"]) if r.get("manager_id") else None
        r["manager_name"] = mgr["name"] if mgr else None
    return {"matches": rows} if rows else _err("not_found", f"No employee matches '{name}'")


async def _get_fiscal_calendar(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    return {"calendar": await run.container.global_memory.get_calendar()}


async def _lookup_glossary(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    term = (args.get("term") or "").strip().lower()
    rows = await run.container.store.list_glossary()
    hits = [g for g in rows if term and (term in g.get("canonical", "").lower()
                                         or any(term in s.lower() for s in g.get("synonyms", [])))]
    return {"entries": [{"canonical": g["canonical"], "synonyms": g.get("synonyms", [])} for g in hits[:10]]}


# ---------------------------------------------------------------------------
# reflect 工具（Loop 反思 Agent）：只读 bad case / trace，只能提交待审核的候选，不能直接上线
# ---------------------------------------------------------------------------
async def _list_bad_cases(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    limit = min(int(args.get("limit") or 10), 30)
    rows = await run.container.feedback_collector.pending()
    bad = [r for r in rows if r.get("signal") in {"down", "correction", "verifier_fail", "follow_up"}][:limit]
    return {"cases": [{"feedback_id": r.get("_id"), "signal": r.get("signal"), "query": r.get("query", ""),
                       "answer": (r.get("answer") or "")[:400], "trace_id": (r.get("detail") or {}).get("trace_id")}
                      for r in bad]}


async def _get_trace(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    trace = await run.container.store.get("traces", args.get("trace_id") or "")
    if not trace:
        return _err("not_found", "trace not found")
    return {"query": trace.get("query"), "answer": trace.get("answer", "")[:800],
            "tools": trace.get("tools", []), "verification": trace.get("verification"),
            "retrieved": [{"doc_id": ch.get("doc_id"), "text": ch.get("content", "")[:300]}
                          for ch in (trace.get("retrieved_chunks") or [])[:5]]}


async def _propose(run: ToolRun, kind: str, args: dict[str, Any]) -> dict[str, Any]:
    from app.loop.artifacts import create_artifact  # noqa: PLC0415

    artifact = await create_artifact(run.container, kind, args, created_by="reflect_agent", force_pending=True)
    return {"proposed": kind, "id": artifact["_id"], "status": artifact["status"]}


async def _propose_rule(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    return await _propose(run, "rule", args)


async def _propose_skill(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    return await _propose(run, "skill", args)


async def _propose_hook(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    return await _propose(run, "hook", args)


def _obj(props: dict[str, Any], required: Optional[list[str]] = None) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required or [], "additionalProperties": False}


EMPLOYEE_ID = {"type": "string", "description": "Employee id such as E0042. Omit to mean the current user."}

TOOLS: list[ToolSpec] = [
    ToolSpec(
        "search_policies",
        "Search the company handbook (hybrid BM25 + vector search, filtered by what this employee may read). "
        "The handbook is in English: write 1-3 standalone English search queries using handbook vocabulary "
        "(e.g. 'hotel nightly limit business travel', 'parental leave UK statutory pay'). Resolve pronouns and "
        "follow-ups from the conversation before searching. Returns passages with source_id values to cite as [S1].",
        _obj({"queries": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 3},
              "departments": {"type": "array", "items": {"type": "string"},
                              "description": "Optional department ids to restrict the search, e.g. dept_finance."}},
             ["queries"]),
        "docs:public", "assistant", _search_policies),
    ToolSpec(
        "get_payslip",
        "Get a monthly payslip (gross, itemised deductions, net, currency). Defaults to the current user's latest "
        "payslip. Only People Ops may read other employees' payslips; managers may not read their reports' pay.",
        _obj({"period": {"type": "string", "description": "YYYY-MM, e.g. 2026-10. Omit for the latest."},
              "employee_id": EMPLOYEE_ID}),
        "payslip:self", "assistant", _get_payslip),
    ToolSpec(
        "list_time_off",
        "List time-off records and the total days taken. Allowed for the employee, their direct manager, and People Ops.",
        _obj({"employee_id": EMPLOYEE_ID, "year": {"type": "integer"},
              "type": {"type": "string", "enum": ["vacation", "sick", "family", "unpaid"]}}),
        "time_off:self", "assistant", _list_time_off),
    ToolSpec(
        "list_direct_reports",
        "List the current user's direct reports (name, employee id, title, country).",
        _obj({}), "org:reports", "assistant", _list_direct_reports),
    ToolSpec(
        "find_employee",
        "Look up colleagues by name: employee id, department, title, level, country and manager. "
        "Use it to get an employee_id before calling other tools about a named person.",
        _obj({"name": {"type": "string"}}, ["name"]), "docs:public", "assistant", _find_employee),
    ToolSpec(
        "get_fiscal_calendar",
        "Get the company fiscal calendar (fiscal year and quarter start/end dates, key deadlines).",
        _obj({}), "docs:public", "assistant", _get_fiscal_calendar),
    ToolSpec(
        "lookup_glossary",
        "Map an internal term or acronym to its canonical handbook term and synonyms (e.g. PTO, OOO, TMRG).",
        _obj({"term": {"type": "string"}}, ["term"]), "docs:public", "assistant", _lookup_glossary),

    ToolSpec("list_bad_cases", "List recent unresolved bad cases (negative feedback, verifier failures, follow-ups).",
             _obj({"limit": {"type": "integer"}}), "loop:admin", "reflect", _list_bad_cases),
    ToolSpec("get_trace", "Inspect one answered request: tools called, retrieved passages, verifier result.",
             _obj({"trace_id": {"type": "string"}}, ["trace_id"]), "loop:admin", "reflect", _get_trace),
    ToolSpec("search_policies", "Check whether the handbook actually covers a question (to tell retrieval misses "
             "from knowledge gaps). Same as the assistant tool.",
             _obj({"queries": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 3}},
                  ["queries"]), "loop:admin", "reflect", _search_policies),
    ToolSpec("propose_rule", "Propose an answering rule (a hard constraint for the answer agent). Goes to review.",
             _obj({"name": {"type": "string"}, "content": {"type": "string"}, "rationale": {"type": "string"},
                   "confidence": {"type": "number"}}, ["name", "content"]),
             "loop:admin", "reflect", _propose_rule),
    ToolSpec("propose_skill", "Propose a skill for a recurring question pattern: trigger keywords, extra search "
             "query and answer instructions. Goes to review and A/B testing.",
             _obj({"name": {"type": "string"}, "trigger_keywords": {"type": "array", "items": {"type": "string"}},
                   "search_query": {"type": "string"}, "instructions": {"type": "string"},
                   "confidence": {"type": "number"}}, ["name", "trigger_keywords"]),
             "loop:admin", "reflect", _propose_skill),
    ToolSpec("propose_hook", "Propose a cross-department hook: when a question contains these keywords, also "
             "search these departments. Goes to review.",
             _obj({"name": {"type": "string"}, "keywords": {"type": "array", "items": {"type": "string"}},
                   "departments": {"type": "array", "items": {"type": "string"}},
                   "confidence": {"type": "number"}}, ["name", "keywords", "departments"]),
             "loop:admin", "reflect", _propose_hook),
]


def tools_for(scope: Scope, ctx: Optional[UserContext]) -> list[ToolSpec]:
    """按场景和用户能力生成工具白名单。reflect 工具只给 Loop（系统身份，ctx=None）。"""
    if scope == "reflect":
        return [t for t in TOOLS if t.scope == "reflect"]
    if ctx is None:
        return [t for t in TOOLS if t.scope == "assistant" and t.capability == "docs:public"
                and t.name != "find_employee"]
    if not ctx.emp_id and not ctx.is_admin:
        return [t for t in TOOLS if t.scope == "assistant" and t.capability == "docs:public"]
    return [t for t in TOOLS if t.scope == "assistant" and (ctx.can(t.capability) or t.capability == "docs:public")]


def get_tool(scope: Scope, name: str) -> Optional[ToolSpec]:
    return next((t for t in TOOLS if t.scope == scope and t.name == name), None)


async def execute(run: ToolRun, name: str, args: dict[str, Any] | str) -> dict[str, Any]:
    """执行一次工具调用：白名单 → handler（数据级权限）→ 记录日志。永不抛异常。"""
    if isinstance(args, str):
        try:
            args = json.loads(args or "{}")
        except json.JSONDecodeError:
            args = {}
    allowed = {t.name for t in tools_for(run.scope, run.ctx)}
    tool = get_tool(run.scope, name)
    started = datetime.now(timezone.utc)
    run.seq += 1
    step = run.seq
    run.notify({"type": "tool_start", "tool": name, "args": args, "step": step})
    if tool is None or name not in allowed:
        result = _err("not_allowed", f"Tool {name} is not available to this user")
    else:
        try:
            result = await tool.handler(run, args)
        except PermissionDenied as exc:
            result = _err("permission_denied", str(exc))
        except NotFound as exc:
            result = _err("not_found", str(exc))
        except Exception as exc:  # noqa: BLE001
            result = _err("tool_error", f"{type(exc).__name__}: {exc}")
    status = result.get("code", "ok") if isinstance(result, dict) else "ok"
    run.calls.append({"tool": name, "args": args, "status": status,
                      "ms": int((datetime.now(timezone.utc) - started).total_seconds() * 1000)})
    if name != "search_policies" and run.scope == "assistant":
        # 拒绝 / 未找到也要留给 Verifier：否则"无权限"的正确回答会被判为无依据
        run.tool_results.append({"tool": name, "args": args, "status": status, "result": result})
    event = {"type": "tool_end", **run.calls[-1], "step": step}
    if name == "search_policies" and isinstance(result, dict):
        event["hits"] = [{"title": r.get("title"), "dept": r.get("department"), "source_id": r.get("source_id")}
                         for r in (result.get("results") or [])][:5]
        event["widened_from"] = result.get("widened_from")
    run.notify(event)
    return result


def dump(result: dict[str, Any]) -> str:
    text = json.dumps(result, ensure_ascii=False, default=str)
    return text if len(text) <= MAX_RESULT_CHARS else text[:MAX_RESULT_CHARS] + "...(truncated)"
