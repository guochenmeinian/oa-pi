"""Agent 工具注册表：所有 Agent 可调用的工具只在这里定义一次。

- Python 原生 Agent 循环（agent_runner.py）直接调用 handler；
- pi Runtime 通过 GET /internal/tools 拿到同一份 JSON Schema，执行时回调 POST /internal/tools/{name}。

权限分两层：工具白名单（用户能力决定模型能看到哪些工具）+ 数据级校验（HRService / 文档 ACL）。
工具返回 JSON 可序列化的 dict；出错时返回 {"error": ..., "code": ...}，交给模型向用户解释，不抛给编排层。
"""
from __future__ import annotations

import json
import re
import uuid
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Literal, Optional

from app.harness.cards import card_for
from app.oa.context import UserContext
from app.oa.hr_service import NotFound, PermissionDenied
from app.oa.workflow import WorkflowError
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
    gated: bool = False      # True：只有加载了声明它的 skill 后才可见（渐进式披露）

    def openai_schema(self) -> dict[str, Any]:
        return {"type": "function", "function": {
            "name": self.name, "description": self.description, "parameters": self.parameters}}


# 实验变体（只给评测会话用）：{"tool_mode": "fixed", "prompt_layout": "cache"}，覆盖 settings 里的默认值
AGENT_VARIANT: ContextVar[dict[str, str]] = ContextVar("agent_variant", default={})

# 进度订阅：/chat/stream 在调用 orchestrator 前设置，ToolRun 创建时取走
EVENT_SINK: ContextVar[Optional[Callable[[dict[str, Any]], None]]] = ContextVar("tool_event_sink", default=None)


@dataclass
class ToolRun:
    """一次 Agent 运行的上下文：当前用户、检索证据库、工具调用日志。pi 回调时按 run_id 找回。"""
    container: Any
    ctx: Optional[UserContext]
    scope: Scope = "assistant"
    dept_hint: list[str] = field(default_factory=list)
    extra_queries: list[str] = field(default_factory=list)   # 命中 Skill 追加的检索 query（离线路径）
    extra_templates: list[str] = field(default_factory=list)  # Skill 检索模板，{matter} 用模型的第一条检索词填
    top_k: int = 5
    run_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    sources: list[dict[str, Any]] = field(default_factory=list)      # S1..Sn：制度证据（chunk）
    tool_results: list[dict[str, Any]] = field(default_factory=list)  # 数据工具的返回（含拒绝），供 Verifier 核对
    calls: list[dict[str, Any]] = field(default_factory=list)
    emit: Optional[Callable[[dict[str, Any]], None]] = field(default=None, repr=False)
    seq: int = 0  # 工具调用序号（并行调用时也唯一）
    session_id: str = ""
    loaded_skills: list[str] = field(default_factory=list)   # 本轮已加载的 skill
    unlocked: set[str] = field(default_factory=set)          # skill 解锁的业务工具
    actions: list[dict[str, Any]] = field(default_factory=list)  # 本轮生成的待确认单
    cards: list[dict[str, Any]] = field(default_factory=list)    # 数据工具结果整理成的展示卡片（cards.py）
    request_types: set[str] = field(default_factory=set)     # skill 放开的申请类型（prepare_request 可用）
    turn: int = 0            # 当前是模型的第几轮决策（跨重写累计），工具事件带上它，前端按轮分组
    turn_offset: int = 0     # pi 每次运行从第 1 轮数起；重写时加上之前的轮数
    usage: list[dict[str, Any]] = field(default_factory=list)       # 每次模型调用：phase / prompt / cache_read / output
    transcript: list[dict[str, Any]] = field(default_factory=list)  # 模型实际看到的消息序列（按 phase 分段）
    org_text: str = ""
    fixed_tools: bool = False  # True：工具列表一开始就给全（见 settings.agent_tool_mode）
    variant: dict[str, str] = field(default_factory=dict)       # 当前用户的组织关系（系统提示里的 Organisation 段），也作为校验证据 U1
    started: float = field(default_factory=lambda: __import__("time").perf_counter(), repr=False)

    def __post_init__(self) -> None:
        if self.emit is None:  # 创建时所在任务若订阅了进度（SSE），pi 回调走同一个 run 对象也能推送
            self.emit = EVENT_SINK.get()

    def elapsed_ms(self) -> int:
        import time  # noqa: PLC0415
        return int((time.perf_counter() - self.started) * 1000)

    def notify(self, event: dict[str, Any]) -> None:
        if self.emit is not None:
            try:
                self.emit({**event, "t": self.elapsed_ms()})
            except Exception:  # noqa: BLE001  进度推送失败不影响回答
                pass

    def begin_turn(self, turn: int, **info: Any) -> None:
        """模型开始第 turn 轮决策（python 循环在调用模型前，pi 在本轮第一次回调工具时）。"""
        if turn > self.turn:
            self.turn = turn
            self.notify({"type": "turn", "turn": turn, **info})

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
    queries, expanded = await _expand_with_glossary(c.store, queries)
    valid = {d["_id"] for d in await c.store.list_departments()}
    depts = [d for d in (args.get("departments") or []) if d in valid] or run.dept_hint or None
    # Skill 模板用模型写的英文检索词填，而不是用户的中文原话：语料是英文，原话只会稀释检索和相关性门槛
    extra = [t.replace("{matter}", queries[0]) for t in run.extra_templates]
    all_queries = list(dict.fromkeys(queries + extra))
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
            "widened_from": depts if widened else None, "_expanded": expanded,
            "note": "" if results else "No relevant policy text found for these queries."}


RELATIONS = ("peers", "my_department", "my_reports", "my_manager")


async def _find_employee(run: ToolRun, args: dict[str, Any]) -> dict[str, Any]:
    """公司通讯录（所有员工可用，只有公开字段）：按姓名、部门、汇报对象或"和我的关系"查人。"""
    name = (args.get("name") or "").strip()
    dept = (args.get("department") or "").strip()
    manager = (args.get("manager_id") or "").strip()
    relation = (args.get("relation") or "").strip()
    ctx = run.ctx
    if relation:
        if relation not in RELATIONS:
            return _err("bad_arguments", f"relation must be one of {', '.join(RELATIONS)}")
        if ctx is None or not ctx.emp_id:
            return _err("not_found", "The current user has no employee record")
        if relation == "peers":
            if not ctx.manager_id:
                return _err("not_found", "The current user has no manager, so no peers")
            manager = ctx.manager_id
        elif relation == "my_department":
            dept = ctx.dept_id
        elif relation == "my_reports":
            manager = ctx.emp_id
        elif relation == "my_manager":
            if not ctx.manager_id:
                return _err("not_found", "The current user has no manager")
            name = ctx.manager_id
    if dept and not dept.startswith("dept_"):
        deps = await run.container.store.list_departments()
        if not deps:  # 部门表未初始化时退回员工记录里出现过的 dept_id
            ids = sorted({e.get("dept_id") for e in await run.container.store.find("employees") if e.get("dept_id")})
            deps = [{"_id": i, "name": i[5:]} for i in ids]
        q = dept.lower().replace(" ", "_")
        exact = [d["_id"] for d in deps if q in (d.get("name", "").lower().replace(" ", "_"), d["_id"][5:])]
        words = [d["_id"] for d in deps if dept.lower() in re.split(r"[^a-z]+", d.get("name", "").lower())]
        hit = (exact or words or [None])[0]
        if hit is None:
            return _err("not_found", f"No department '{dept}'. Known: " + ", ".join(d["_id"] for d in deps))
        dept = hit
    if not (name or dept or manager):
        return _err("bad_arguments", "Give at least one of name, department, manager_id or relation")
    limit = max(1, min(int(args.get("limit") or 30), 50))
    res = await run.container.hr.directory(ctx, name=name, dept_id=dept, manager_id=manager, limit=limit)
    if not res["total"]:
        return _err("not_found", "No employee matches " + ", ".join(
            f"{k}={v}" for k, v in {"name": name, "department": dept, "manager_id": manager}.items() if v))
    out: dict[str, Any] = {"filter": {k: v for k, v in {"relation": relation, "name": name, "department": dept,
                                                         "manager_id": manager}.items() if v},
                           "total": res["total"], "matches": res["employees"]}
    if res["total"] > len(res["employees"]):
        out["note"] = f"Showing {len(res['employees'])} of {res['total']}; narrow the filter or raise limit (max 50)."
    return out


async def _expand_with_glossary(store: Any, queries: list[str]) -> tuple[list[str], list[dict[str, str]]]:
    """术语标准化：query 里出现同义词（PTO、maternity leave …）时补上手册里的标准说法，模型不需要单独查术语表。"""
    try:
        glossary = await store.list_glossary()
    except Exception:  # noqa: BLE001
        return queries, []
    out, expanded = [], []
    for q in queries:
        low = q.lower()
        extra = []
        for g in glossary:
            canonical = g.get("canonical", "")
            # 术语表是从手册抽的，偶有整句当成"标准说法"（如 Training → The entire Handbook is …），这类不补
            if not canonical or canonical.lower() in low or canonical.endswith(".") or len(canonical.split()) > 6:
                continue
            hit = next((syn for syn in g.get("synonyms", [])
                        if re.search(rf"(?<![a-z]){re.escape(syn.lower())}(?![a-z])", low)), None)
            if hit:
                extra.append(canonical)
                if not any(x["canonical"] == canonical for x in expanded):
                    expanded.append({"term": hit, "canonical": canonical})
        out.append(f"{q} {' '.join(extra)}" if extra else q)
    return out, expanded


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
        "find_employee",
        "Company directory, open to every employee (public fields only: name, title, level, department, country, "
        "work email, manager). Filters combine: name (or employee_id), department (id or name), manager_id "
        "(that person's direct reports), or relation relative to the current user — peers (same manager), "
        "my_department, my_reports, my_manager. Returns total plus up to `limit` people; is_you marks the user. "
        "Use it for 'who are my colleagues / teammates', 'who is in Finance', 'who reports to X', and to get an "
        "employee_id before other tools. It never returns pay, leave or other private data. The list is shown to the "
        "user as a table card: reply with the count (total includes the user when is_you is present, so colleagues = "
        "total − 1) and a one-line summary plus a few names, never the full list. For 'my colleagues' prefer peers and "
        "offer the wider department.",
        _obj({"name": {"type": "string", "description": "Name fragment or employee_id"},
              "department": {"type": "string", "description": "e.g. dept_it or 'IT'"},
              "manager_id": {"type": "string", "description": "List this person's direct reports"},
              "relation": {"type": "string", "enum": list(RELATIONS)},
              "limit": {"type": "integer", "description": "Default 30, max 50"}}),
        "docs:public", "assistant", _find_employee),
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


def tools_for(scope: Scope, ctx: Optional[UserContext], unlocked: Optional[set[str]] = None,
              include_gated: bool = False) -> list[ToolSpec]:
    """按场景和用户能力生成工具白名单。reflect 工具只给 Loop（系统身份，ctx=None）。

    gated 业务工具默认不可见，只有 unlocked（load_skill 解锁）里的才出现；include_gated 用于列出用户
    理论上能用的全部工具（个人资料页展示）。
    """
    if scope == "reflect":
        return [t for t in TOOLS if t.scope == "reflect"]
    if ctx is None:
        return [t for t in TOOLS if t.scope == "assistant" and t.capability == "docs:public" and not t.gated
                and t.name not in {"find_employee", "load_skill"}]
    if not ctx.emp_id and not ctx.is_admin:
        return [t for t in TOOLS if t.scope == "assistant" and t.capability == "docs:public" and not t.gated
                and t.name != "load_skill"]
    unlocked = unlocked or set()
    return [t for t in TOOLS if t.scope == "assistant" and (ctx.can(t.capability) or t.capability == "docs:public")
            and (not t.gated or include_gated or t.name in unlocked)]


def agent_tool_schemas(run: ToolRun) -> list[dict[str, Any]]:
    """发给模型的工具定义。fixed 模式下一次给全，gated 工具的描述里写明要先加载哪个 skill；描述固定不变，
    这样整个运行过程中工具列表都不变，前缀缓存不会因为 load_skill 失效。"""
    if not run.fixed_tools:
        return [t.openai_schema()["function"] for t in tools_for(run.scope, run.ctx, run.unlocked)]
    from app.skills.registry import skills_for_tool  # noqa: PLC0415
    out = []
    for t in tools_for(run.scope, run.ctx, include_gated=True):
        fn = t.openai_schema()["function"]
        if t.gated:
            skills = skills_for_tool(t.name, run.ctx)
            if not skills:
                continue
            fn = {**fn, "description": f"[Call load_skill first: {' / '.join(skills)}] " + fn["description"]}
        out.append(fn)
    return out


def get_tool(scope: Scope, name: str) -> Optional[ToolSpec]:
    return next((t for t in TOOLS if t.scope == scope and t.name == name), None)


async def execute(run: ToolRun, name: str, args: dict[str, Any] | str) -> dict[str, Any]:
    """执行一次工具调用：白名单 → handler（数据级权限）→ 记录日志。永不抛异常。"""
    if isinstance(args, str):
        try:
            args = json.loads(args or "{}")
        except json.JSONDecodeError:
            args = {}
    allowed = {t.name for t in tools_for(run.scope, run.ctx, run.unlocked)}
    tool = get_tool(run.scope, name)
    started = datetime.now(timezone.utc)
    run.seq += 1
    step = run.seq
    run.notify({"type": "tool_start", "tool": name, "args": args, "step": step, "turn": run.turn})
    if tool is None or name not in allowed:
        hint = " — load the skill that lists it first" if tool is not None and tool.gated else ""
        result = _err("not_allowed", f"Tool {name} is not available to this user{hint}")
    else:
        try:
            result = await tool.handler(run, args)
        except PermissionDenied as exc:
            result = _err("permission_denied", str(exc))
        except NotFound as exc:
            result = _err("not_found", str(exc))
        except WorkflowError as exc:
            result = _err(exc.code, str(exc))
        except Exception as exc:  # noqa: BLE001
            result = _err("tool_error", f"{type(exc).__name__}: {exc}")
    status = result.get("code", "ok") if isinstance(result, dict) else "ok"
    run.calls.append({"tool": name, "args": args, "status": status, "turn": run.turn,
                      "ms": int((datetime.now(timezone.utc) - started).total_seconds() * 1000)})
    if name not in {"search_policies", "load_skill"} and run.scope == "assistant":
        # 拒绝 / 未找到也要留给 Verifier：否则"无权限"的正确回答会被判为无依据
        run.tool_results.append({"tool": name, "args": args, "status": status, "result": result})
    event = {"type": "tool_end", **run.calls[-1], "step": step, "preview": _preview(name, result)}
    if name == "search_policies" and isinstance(result, dict):
        event["hits"] = [{"title": r.get("title"), "dept": r.get("department"), "source_id": r.get("source_id"),
                          "section": r.get("section")} for r in (result.get("results") or [])][:5]
        event["widened_from"] = result.get("widened_from")
        event["expanded"] = result.get("_expanded") or []
    if name == "load_skill" and isinstance(result, dict) and "error" not in result and "instructions" in result:
        event["skill"] = {"name": result.get("name"), "title": result.get("title"),
                          "unlocked_tools": result.get("unlocked_tools"),
                          "request_types": [t["type"] for t in result.get("request_types") or []],
                          "chars": len(result.get("instructions") or "")}
    if isinstance(result, dict) and result.get("error"):
        event["error"] = result.get("error")
    card = card_for(name, args, result) if run.scope == "assistant" else None
    if card:
        card["seq"] = step
        run.cards.append(card)
        event["card"] = card
    run.notify(event)
    return result


def _preview(name: str, result: Any) -> str:
    """给前端执行过程看的结果摘要：去掉内部字段和大段正文，截断到 1200 字符。"""
    if not isinstance(result, dict):
        return str(result)[:1200]
    data = {k: v for k, v in result.items() if not str(k).startswith("_")}
    if name == "load_skill":
        data = {k: v for k, v in data.items() if k not in {"instructions", "content"}}
    if name == "search_policies":
        data = {"results": [{"source_id": r.get("source_id"), "title": r.get("title"), "text": (r.get("text") or "")[:160]}
                            for r in data.get("results") or []], "note": data.get("note")}
    text = json.dumps(data, ensure_ascii=False, default=str, indent=1)
    return text if len(text) <= 1200 else text[:1200] + "\n…"


SKILL_RESULT_CHARS = 14000  # load_skill 带正文和申请 schema，比普通工具结果长，不能截断


def dump(result: dict[str, Any], limit: int = MAX_RESULT_CHARS) -> str:
    """给模型看的工具结果：去掉以 _ 开头的内部字段（如 load_skill 给 pi 的工具 schema）。"""
    if isinstance(result, dict):
        result = {k: v for k, v in result.items() if not str(k).startswith("_")}
    text = json.dumps(result, ensure_ascii=False, default=str)
    return text if len(text) <= limit else text[:limit] + "...(truncated)"


# 业务工具（skill、只读查询、待确认单）在单独模块定义，避免本文件过长
from app.harness.business_tools import BUSINESS_TOOLS  # noqa: E402

TOOLS.extend(BUSINESS_TOOLS)
