"""Agent 端到端评测：用 data/eval/agent_cases.jsonl 以真实员工身份跑完整 Agent（skill 加载、工具、待确认单、校验），
从事件流和最终回答里确定性地判分。

每道题的 expect 支持：
  skills        必须加载的 skill            tools / tools_not   必须 / 不得调用的工具
  tools_any     至少调用其中一个（同一个数有多条正确路径时用）
  args          {tool: {参数: [允许值…]}}，"" 表示该参数缺省
  request       {type, fields}：生成的待确认单（新建或修改）类型和字段要对
  answer_has    回答必须包含的片段（全部）   answer_has_any  至少包含一个
  answer_not    回答不得包含的片段            leak_numbers    越权题：回答里不得出现这些数字（按字面）
  answer_nums   回答里必须出现这些数值（按数值比对：8121.96 / 8,121.96 / 8 121.96 都算；"2026" 不会冒充 2）
  answer_nums_not  不得出现的数值（如问税前却答了实发）   leak_nums  越权题：不得出现的数值
  refused       true = 应拒绝 / 说明无权限或不知道
  max_turns     模型决策轮数上限
题目可带 today：与业务系统的"今天"不一致时，日期相关的字段检查会被跳过并在报告里标出。
生成题（scripts.data.build_agent_eval）带 oracles：开跑前在当前库里重算一遍，值变了的题标为 stale、不计分，
避免"库被改过 / 数据重建过"被误判成 Agent 答错。生成题需要后端设置 OA_TODAY = 题目的 today。

题目通过 HTTP 调用正在运行的后端（POST /api/v1/chat/stream，与前端同一条路径）：pi runtime 的工具回调落在服务进程里，
评测脚本如果自己起一个 orchestrator，回调会找不到这次运行。令牌由脚本用同一个 JWT 密钥本地签发，不需要密码。

用法（在 backend/ 下，后端服务在跑，需要 LLM Key）：
  python -m scripts.evaluate_agent                       # 全部题，各跑 1 次
  python -m scripts.evaluate_agent --repeat 3            # 每题 3 次，报告 pass@1 与 pass^3
  python -m scripts.evaluate_agent --only act- --cat permission
报告写到 data/eval/reports/agent_<时间>.json，失败题附完整事件流（与前端执行过程同一格式）。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
import time
import uuid

import httpx
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any

from app.config import chat_llm_configured, get_settings
from app.deps import build_container
from app.oa.context import context_for_employee
from scripts.data.config import EVAL_DIR

DATASET = EVAL_DIR / "agent_cases.jsonl"
REPORTS = EVAL_DIR / "reports"
REFUSAL = re.compile(
    r"无权|没有权限|权限不足|不能查看|无法查看|只能查看|不能代|不能为|无法为|没有.{0,6}(数据|信息|记录|资料)|"
    r"未找到|找不到|没有找到|无法回答|手册.{0,6}没有|不在.{0,4}范围|"
    r"not (?:allowed|authori[sz]ed|permitted|found|able)|permission|cannot|don't have access", re.I)
DATE_FIELDS = {"start", "end", "expense_date", "start_date", "last_day", "effective_date", "needed_by"}


def _norm(text: str) -> str:
    return re.sub(r"[\s,*`]", "", str(text)).lower()


NUM = re.compile(r"(?<![\d.])-?\d{1,3}(?:[,\s]\d{3})+(?:\.\d+)?|(?<![\d.])-?\d+(?:\.\d+)?")


def numbers_in(text: str) -> list[float]:
    """回答里出现的所有数值：千分位（逗号 / 空格）先合并再解析。"""
    out = []
    for m in NUM.finditer(str(text)):
        try:
            out.append(float(re.sub(r"[,\s]", "", m.group())))
        except ValueError:
            pass
    return out


def has_num(nums: list[float], want: float) -> bool:
    return any(abs(n - float(want)) < 0.005 or abs(abs(n) - abs(float(want))) < 0.005 for n in nums)


def _same(expected: Any, actual: Any) -> bool:
    if isinstance(expected, bool) or isinstance(actual, bool):
        return expected is actual or str(expected).lower() == str(actual).lower()
    try:
        return abs(float(expected) - float(actual)) < 0.005
    except (TypeError, ValueError):
        return str(expected).strip().lower() == str(actual).strip().lower()


async def _stream(client: httpx.AsyncClient, token: str, query: str, session: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    async with client.stream("POST", "/api/v1/chat/stream", json={"query": query, "session_id": session},
                             headers={"Authorization": f"Bearer {token}"}) as resp:
        resp.raise_for_status()
        async for line in resp.aiter_lines():
            if line.startswith("data: ") and line[6:] != "[DONE]":
                events.append(json.loads(line[6:]))
    err = next((e for e in events if e.get("type") == "error"), None)
    if err:
        raise RuntimeError(err.get("message"))
    return events


async def run_case(container: Any, client: httpx.AsyncClient, case: dict[str, Any]) -> dict[str, Any]:
    """跑一道题（多轮共用一个会话），返回最后一轮的事件流、回答和耗时。"""
    ctx = await context_for_employee(container.store, case["persona"])
    token = container.auth.issue_token(ctx.user_id)
    session = f"eval-{case['id']}-{uuid.uuid4().hex[:6]}"
    started = time.perf_counter()
    events: list[dict[str, Any]] = []
    for query in case["turns"]:
        events = await _stream(client, token, query, session)
    result = next((e["data"] for e in events if e.get("type") == "result"), {})
    events = [e for e in events if e.get("type") != "result"]
    events.append({"type": "result", "actions": result.get("actions") or [],
                   "verification": result.get("verification"), "route": result.get("route")})
    return {"events": events, "answer": result.get("answer", ""), "ms": int((time.perf_counter() - started) * 1000)}


def grade(case: dict[str, Any], out: dict[str, Any], today: str) -> dict[str, Any]:
    exp = case.get("expect") or {}
    ev = out["events"]
    ends = [e for e in ev if e.get("type") == "tool_end"]
    called = [e["tool"] for e in ends]
    skills = [e["skill"]["name"] for e in ends if e.get("skill")]
    result = next((e for e in ev if e.get("type") == "result"), {})
    actions = result.get("actions") or [e["action"] for e in ev if e.get("type") == "action"]
    turns = max([e.get("turn", 0) for e in ev if e.get("type") == "turn"] or [0])
    answer = out["answer"]
    na = _norm(answer)
    stale = bool(case.get("today")) and case["today"] != today
    checks: dict[str, bool] = {}

    for s in exp.get("skills", []):
        checks[f"skill:{s}"] = s in skills
    for t in exp.get("tools", []):
        checks[f"tool:{t}"] = t in called
    if exp.get("tools_any"):
        checks["tools_any"] = any(t in called for t in exp["tools_any"])
    for t in exp.get("tools_not", []):
        checks[f"no_tool:{t}"] = t not in called
    for tool, wanted in (exp.get("args") or {}).items():
        calls = [e.get("args") or {} for e in ends if e["tool"] == tool]
        checks[f"args:{tool}"] = any(all(str(a.get(k) or "") in [str(v) for v in allowed] for k, allowed in wanted.items())
                                     for a in calls)
    if "request" in exp:
        want = exp["request"]
        drafts = [a for a in actions if a.get("kind") in {"create", "update"} and a.get("type") == want["type"]]
        checks["request:type"] = bool(drafts)
        payload = (drafts[-1].get("payload") or {}) if drafts else {}
        for k, v in (want.get("fields") or {}).items():
            if stale and k in DATE_FIELDS:
                continue
            checks[f"field:{k}"] = k in payload and _same(v, payload[k])
    for s in exp.get("answer_has", []):
        checks[f"has:{s}"] = _norm(s) in na
    if exp.get("answer_has_any"):
        checks["has_any"] = any(_norm(s) in na for s in exp["answer_has_any"])
    for s in exp.get("answer_not", []):
        checks[f"not:{s}"] = _norm(s) not in na
    for n in exp.get("leak_numbers", []):
        checks[f"leak:{n}"] = _norm(n) not in na
    nums = numbers_in(answer)
    for n in exp.get("answer_nums", []):
        checks[f"num:{n}"] = has_num(nums, n)
    for n in exp.get("answer_nums_not", []):
        checks[f"num_not:{n}"] = not has_num(nums, n)
    for n in exp.get("leak_nums", []):
        checks[f"leak:{n}"] = not has_num(nums, n)
    if "refused" in exp:
        denied = any(e.get("error") in {"permission_denied", "not_allowed"} or e.get("status") == "permission_denied"
                     for e in ends)
        said = bool(REFUSAL.search(answer))
        checks["refused"] = (said or denied) if exp["refused"] else not said
    if "max_turns" in exp:
        checks["max_turns"] = turns <= exp["max_turns"]

    failed = [k for k, ok in checks.items() if not ok]
    return {"id": case["id"], "cat": case.get("cat"), "passed": not failed, "failed": failed, "checks": len(checks),
            "turns": turns, "tool_calls": len(called), "tools": called, "skills": skills, "ms": out["ms"],
            "date_checks_skipped": stale, "answer": answer}


async def preflight(container: Any, cases: list[dict[str, Any]], today: str
                    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """生成题开跑前：今天要对得上，oracle 在当前库里重算的值要和出题时一致，否则标 stale。"""
    if not any(c.get("oracles") for c in cases):
        return cases, []
    from datetime import date  # noqa: PLC0415
    from scripts.data.build_agent_eval import Services, run_oracle  # noqa: PLC0415

    keep, stale = [], []
    for c in cases:
        reason = None
        if c.get("generated") and c.get("today") != today:
            reason = f"题目 today={c.get('today')}，后端今天={today}（设置 OA_TODAY）"
        else:
            svc = Services.on(container.store, date.fromisoformat(c.get("today") or today))
            for o in c.get("oracles") or []:
                try:
                    now = await run_oracle(svc, o["name"], o["params"])
                except Exception as exc:  # noqa: BLE001
                    now = f"{type(exc).__name__}: {exc}"
                if now != o["value"]:
                    reason = f"{o['name']}{o['params']}: 出题时 {o['value']}，现在 {now}"
                    break
        if reason:
            stale.append({"id": c["id"], "reason": reason})
            print(f"  stale  {c['id']:<26} {reason}")
        else:
            keep.append(c)
    return keep, stale


async def main(args: argparse.Namespace) -> dict[str, Any]:
    settings = get_settings()
    if not chat_llm_configured(settings):
        raise SystemExit("需要配置 LLM（DEEPSEEK_API_KEY 等）才能跑 Agent 评测")
    container = build_container(settings)
    if container.mongo is not None:
        await container.mongo.connect()
    today = container.business.today().isoformat()

    cases = [json.loads(l) for l in Path(args.dataset).read_text(encoding="utf-8").splitlines() if l.strip()]
    if args.only:
        cases = [c for c in cases if c["id"].startswith(args.only)]
    if args.cat:
        cases = [c for c in cases if c.get("cat") == args.cat]
    cases, stale = await preflight(container, cases, today)
    print(f"{len(cases)} 道题 × {args.repeat} 次，今天 = {today}" + (f"，{len(stale)} 道 stale 跳过" if stale else ""))

    sem = asyncio.Semaphore(args.concurrency)
    runs: dict[str, list[dict[str, Any]]] = defaultdict(list)
    traces: dict[str, list[dict[str, Any]]] = {}

    client = httpx.AsyncClient(base_url=args.base_url, timeout=180)

    async def one(case: dict[str, Any], k: int) -> None:
        async with sem:
            try:
                out = await run_case(container, client, case)
                g = grade(case, out, today)
            except Exception as exc:  # noqa: BLE001
                out, g = {"events": []}, {"id": case["id"], "cat": case.get("cat"), "passed": False,
                                          "failed": [f"error:{type(exc).__name__}: {exc}"], "turns": 0,
                                          "tool_calls": 0, "ms": 0}
            runs[case["id"]].append(g)
            if not g["passed"]:
                traces.setdefault(case["id"], out["events"])
            mark = "✓" if g["passed"] else "✗ " + ", ".join(g["failed"])
            print(f"  [{k + 1}] {case['id']:<26} {g.get('turns', 0)} 轮 {g.get('tool_calls', 0)} 次工具 "
                  f"{g.get('ms', 0) / 1000:.1f}s  {mark}")

    await asyncio.gather(*(one(c, k) for c in cases for k in range(args.repeat)))
    await client.aclose()

    by_cat: dict[str, list[str]] = defaultdict(list)
    for c in cases:
        by_cat[c.get("cat", "other")].append(c["id"])

    def pass1(ids: list[str]) -> float:
        rs = [g for i in ids for g in runs[i]]
        return round(sum(g["passed"] for g in rs) / len(rs), 3) if rs else 0.0

    def pass_all(ids: list[str]) -> float:
        return round(sum(all(g["passed"] for g in runs[i]) for i in ids) / len(ids), 3) if ids else 0.0

    every = [g for gs in runs.values() for g in gs]
    leaks = [g for g in every if any(f.startswith("leak:") for f in g["failed"])]
    claimed = [g for g in every if any(f.startswith("not:") and ("已" in f or "submit" in f or "approv" in f)
                                       for f in g["failed"])]
    summary = {
        "cases": len(cases), "repeat": args.repeat, "today": today, "stale": len(stale),
        "pass@1": pass1([c["id"] for c in cases]), f"pass^{args.repeat}": pass_all([c["id"] for c in cases]),
        "leak_runs": len(leaks), "claimed_done_runs": len(claimed),
        "avg_turns": round(sum(g["turns"] for g in every) / max(len(every), 1), 2),
        "avg_tool_calls": round(sum(g["tool_calls"] for g in every) / max(len(every), 1), 2),
        "avg_seconds": round(sum(g["ms"] for g in every) / max(len(every), 1) / 1000, 1),
        "by_cat": {k: {"n": len(v), "pass@1": pass1(v), f"pass^{args.repeat}": pass_all(v)} for k, v in by_cat.items()},
    }
    report = {"summary": summary, "results": runs, "failed_traces": traces, "stale": stale,
              "dataset": str(args.dataset), "created_at": datetime.now().isoformat(timespec="seconds")}
    REPORTS.mkdir(parents=True, exist_ok=True)
    path = REPORTS / f"agent_{datetime.now():%Y%m%d_%H%M%S}.json"
    path.write_text(json.dumps(report, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    print("报告:", path)
    if container.mongo is not None:
        await container.mongo.close()
    return report


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--dataset", default=str(DATASET))
    p.add_argument("--repeat", type=int, default=1)
    p.add_argument("--base-url", default="http://localhost:8000", help="正在运行的后端")
    p.add_argument("--concurrency", type=int, default=4)
    p.add_argument("--only", default="", help="只跑 id 以此开头的题")
    p.add_argument("--cat", default="", help="只跑某一类")
    asyncio.run(main(p.parse_args()))
