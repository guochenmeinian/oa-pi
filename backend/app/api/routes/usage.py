"""管理端 Token 用量统计：llm_calls（每次模型调用）+ run_logs（每个回答）。"""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps import require_admin
from app.api.schemas import ApiResponse
from app.llm import models

router = APIRouter(prefix="/admin", tags=["admin"])

SOURCE_LABELS = {
    "agent": "作答", "rewrite": "按意见重写", "verify": "事实核对", "memory": "记忆抽取", "query_rewrite": "检索改写",
    "intent": "意图识别（旧路径）", "answer_legacy": "作答（旧路径）", "route": "部门路由", "loop": "反馈循环",
    "review": "审核出题", "ingest": "文档入库", "script": "离线脚本", "other": "其他",
}


def _tok(text: str) -> int:
    """按 UTF-8 字节 / 4 估算 token：英文 JSON 约 4 字节 1 token，中文约 3 字节 0.75 token。"""
    return round(len((text or "").encode("utf-8")) / 4)


def _totals(rows: list[dict[str, Any]]) -> dict[str, Any]:
    prompt = sum(int(r.get("prompt") or 0) for r in rows)
    hit = sum(int(r.get("cache_read") or 0) for r in rows)
    return {"calls": len(rows), "prompt": prompt, "cache_read": hit, "uncached": prompt - hit,
            "output": sum(int(r.get("output") or 0) for r in rows), "hit_rate": round(hit / prompt, 3) if prompt else None}


def _pct(values: list[float], q: float) -> float:
    if not values:
        return 0
    v = sorted(values)
    return v[min(len(v) - 1, int(round(q * (len(v) - 1))))]


def _tool_messages(log: dict[str, Any]) -> list[tuple[str, str, bool]]:
    """(工具名, 返回文本, 是否出错)。pi 的消息自带 toolName；Python 循环按前一条 assistant 的调用顺序对齐。"""
    out = []
    for seg in log.get("transcript") or []:
        pending: list[str] = []
        for m in seg.get("messages") or []:
            if m.get("role") == "assistant":
                pending = [c.get("name", "") for c in m.get("toolCalls") or []]
            elif m.get("role") == "tool":
                name = m.get("toolName") or (pending.pop(0) if pending else "?")
                text = m.get("text") or ""
                bad = bool(m.get("isError"))
                if not bad:
                    try:
                        bad = isinstance(json.loads(text), dict) and "error" in json.loads(text)
                    except (ValueError, TypeError):
                        pass
                out.append((name, text, bad))
    return out


@router.get("/usage", response_model=ApiResponse)
async def usage(request: Request, days: int = Query(7, ge=1, le=90), _: dict = Depends(require_admin)):
    container = request.app.state.container
    settings = container.settings
    since = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    calls = [c for c in await container.store.find("llm_calls") if str(c.get("created_at", "")) >= since]
    logs = [r for r in await container.store.find("run_logs") if str(r.get("created_at", "")) >= since]

    main_id = models.main_model_id(settings)
    for c in calls:  # 早期 pi 通道的记录没有模型名，那时只有主模型
        c["model"] = c.get("model") or main_id
    t = _totals(calls)

    # 费用按模型分别计价；没配置单价的模型只统计 token
    model_map: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for c in calls:
        model_map[c["model"]].append(c)
    answers_by_model: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in logs:
        answers_by_model[r.get("model") or main_id].append(r)
    cost = cost_nc = 0.0
    unpriced = 0
    by_model = []
    for mid, rows in sorted(model_map.items(), key=lambda kv: -sum(int(r.get("prompt") or 0) for r in kv[1])):
        mt = _totals(rows)
        p = models.price_of(settings, mid)
        c1 = c2 = None
        if p:
            c1 = (mt["uncached"] * p[0] + mt["cache_read"] * p[1] + mt["output"] * p[2]) / 1e6
            c2 = (mt["prompt"] * p[0] + mt["output"] * p[2]) / 1e6
            cost, cost_nc = cost + c1, cost_nc + c2
        else:
            unpriced += mt["prompt"] + mt["output"]
        ans = answers_by_model.get(mid) or []
        by_model.append({
            "model": mid, "label": mid.split("/")[-1], "vendor": models._vendor(mid), **mt,
            "cost": round(c1, 6) if c1 is not None else None, "cost_without_cache": round(c2, 6) if c2 is not None else None,
            "price": dict(zip(("input_miss", "input_hit", "output"), p)) if p else None,
            "answers": len(ans),
            "per_answer_prompt": round(sum(int((r.get("usage_summary") or {}).get("prompt") or 0) for r in ans) / len(ans)) if ans else None,
            "latency_s": round(sum(float(r.get("latency_ms") or 0) for r in ans) / len(ans) / 1000, 1) if ans else None,
        })
    price = {"currency": settings.llm_price_currency, "unpriced_tokens": unpriced,
             "priced_models": sum(1 for m in by_model if m["price"])}

    sessions: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in logs:
        sessions[r.get("session_id", "")].append(r)
    tools = [x for r in logs for x in _tool_messages(r)]
    n_ans = len(logs) or 1
    ans_prompt = [float((r.get("usage_summary") or {}).get("prompt") or 0) for r in logs]
    ans_latency = [float(r.get("latency_ms") or 0) / 1000 for r in logs]

    by_source = []
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for c in calls:
        groups[c.get("source") or "other"].append(c)
    for src, rows in sorted(groups.items(), key=lambda kv: -sum(int(r.get("prompt") or 0) for r in kv[1])):
        by_source.append({"source": src, "label": SOURCE_LABELS.get(src, src), **_totals(rows)})

    days_map: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for c in calls:
        days_map[str(c.get("created_at", ""))[:10]].append(c)
    by_day = [{"day": d, **_totals(rows)} for d, rows in sorted(days_map.items())]

    tool_map: dict[str, list[tuple[str, bool]]] = defaultdict(list)
    for name, text, bad in tools:
        tool_map[name].append((text, bad))
    by_tool = sorted(({"tool": name, "calls": len(v), "errors": sum(b for _, b in v),
                       "avg_result_tokens": round(sum(_tok(x) for x, _ in v) / len(v)),
                       "total_result_tokens": sum(_tok(x) for x, _ in v)} for name, v in tool_map.items()),
                     key=lambda x: -x["total_result_tokens"])

    var_map: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in logs:
        v = r.get("variant") or {}
        if v:
            var_map[f"{v.get('tool_mode', '?')} + {v.get('prompt_layout', '?')}"].append(r)
    by_variant = []
    for key, rows in sorted(var_map.items()):
        us = [u for r in rows for u in r.get("usage") or []]
        by_variant.append({"variant": key, "answers": len(rows), **_totals(us)})

    rounds: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for r in logs:
        for i, u in enumerate([u for u in r.get("usage") or [] if u.get("phase") != "verify"], start=1):
            rounds[min(i, 6)].append(u)
    by_round = [{"round": i, **{k: v for k, v in _totals(rows).items() if k in ("calls", "prompt", "hit_rate")}}
                for i, rows in sorted(rounds.items())]

    per_answer_calls = sum(int((r.get("usage_summary") or {}).get("calls") or 0) for r in logs)
    return ApiResponse(data={
        "days": days, "since": since, "pricing": price,
        "totals": {**t, "answers": len(logs), "sessions": len(sessions), "tool_calls": len(tools),
                   "cost": round(cost, 6), "cost_without_cache": round(cost_nc, 6)},
        "averages": {
            "per_call": {"prompt": round(t["prompt"] / (t["calls"] or 1)), "output": round(t["output"] / (t["calls"] or 1))},
            "per_answer": {"prompt": round(sum(ans_prompt) / n_ans),
                           "output": round(sum(int((r.get("usage_summary") or {}).get("output") or 0) for r in logs) / n_ans),
                           "calls": round(per_answer_calls / n_ans, 1), "tool_calls": round(len(tools) / n_ans, 1),
                           "latency_s": round(sum(ans_latency) / n_ans, 1)},
            "per_session": {"prompt": round(sum(ans_prompt) / (len(sessions) or 1)),
                            "output": round(sum(int((r.get("usage_summary") or {}).get("output") or 0) for r in logs)
                                            / (len(sessions) or 1)),
                            "answers": round(len(logs) / (len(sessions) or 1), 1)},
            "per_tool_result": round(sum(_tok(x) for _, x, _ in tools) / (len(tools) or 1)),
        },
        "percentiles": {"answer_prompt_p50": _pct(ans_prompt, .5), "answer_prompt_p90": _pct(ans_prompt, .9),
                        "answer_latency_p50": round(_pct(ans_latency, .5), 1), "answer_latency_p90": round(_pct(ans_latency, .9), 1)},
        "by_source": by_source, "by_model": by_model, "by_day": by_day, "by_tool": by_tool, "by_variant": by_variant, "by_round": by_round,
    })
