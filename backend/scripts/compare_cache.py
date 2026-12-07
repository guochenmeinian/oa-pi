"""前缀缓存对比：同一组问题分别用 A / B / C 三种 agent 变体各跑一遍，比较缓存命中、token 和行为。

  A progressive + default   现状：初始 3 个工具，load_skill 后追加；用户画像在系统提示最前
  B fixed + default         工具列表一开始给全（仍要求先 load_skill 才能执行）
  C fixed + cache           再把系统提示按变化频率排序：通用 → 角色 → 用户 → 日期 → 本次请求

走线上 HTTP（pi 回调需要服务进程里的 run），每题一个新的 eval- 会话，串行执行。
每个变体先跑一题预热（不计入），让三组从相同的"热"状态开始。

    docker exec -w /app oa-pi-backend-1 python -m scripts.compare_cache [--repeat 1]
输出：data/eval/reports/cache_compare_<ts>.json
"""
from __future__ import annotations

import argparse
import asyncio
import json
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx

from app.config import get_settings
from app.deps import build_container
from scripts.data.config import EVAL_DIR

ARMS = {
    "A": {"tool_mode": "progressive", "prompt_layout": "default"},
    "B": {"tool_mode": "fixed", "prompt_layout": "default"},
    "C": {"tool_mode": "fixed", "prompt_layout": "cache"},
}
WARMUP = ("E0081", "我的经理是谁？")
QUESTIONS = [
    ("E0081", "我今年休了几天假？还剩几天年假？"),
    ("E0081", "上个月工资到手多少？扣了哪些项？"),
    ("E0081", "我都有哪些同事"),
    ("E0081", "出差酒店每晚上限是多少？"),
    ("E0023", "我有哪些待审批"),
    ("E0023", "我们部门这季度各类预算还剩多少？"),
]


async def ask(h: httpx.AsyncClient, base: str, token: str, query: str, variant: dict[str, str]) -> dict[str, Any]:
    sid = f"eval-cache-{uuid.uuid4().hex[:8]}"
    headers = {"Authorization": f"Bearer {token}"}
    t0 = time.perf_counter()
    r = await h.post(f"{base}/api/v1/chat", json={"query": query, "session_id": sid, "variant": variant}, headers=headers)
    r.raise_for_status()
    data = r.json()["data"]
    ms = int((time.perf_counter() - t0) * 1000)
    log = (await h.get(f"{base}/api/v1/chat/{sid}/transcript", headers=headers)).json()["data"]["turns"]
    return {"query": query, "ms": ms, "result": data, "log": log[0] if log else {}}


def analyse(run: dict[str, Any]) -> dict[str, Any]:
    """一次回答 → 指标。usage 的 agent 条目与 transcript 里 assistant 消息一一对应（每次模型调用一条）。"""
    log = run["log"]
    usage = log.get("usage") or []
    agent_usage = [u for u in usage if u["phase"] != "verify"]
    asst = [m for seg in log.get("transcript") or [] for m in seg["messages"] if m["role"] == "assistant"]
    post_skill = [agent_usage[i + 1] for i, m in enumerate(asst[:len(agent_usage) - 1])
                  if any(c["name"] == "load_skill" for c in m.get("toolCalls") or [])]
    tools = (run["result"].get("route") or {}).get("tools") or []
    ver = run["result"].get("verification") or {}
    return {
        "query": run["query"], "ms": run["ms"],
        "prompt": sum(u["prompt"] for u in usage), "cache_read": sum(u["cache_read"] for u in usage),
        "agent_prompt": sum(u["prompt"] for u in agent_usage), "agent_cache": sum(u["cache_read"] for u in agent_usage),
        "first_prompt": agent_usage[0]["prompt"] if agent_usage else 0,
        "first_cache": agent_usage[0]["cache_read"] if agent_usage else 0,
        "post_skill_prompt": sum(u["prompt"] for u in post_skill), "post_skill_cache": sum(u["cache_read"] for u in post_skill),
        "model_calls": len(agent_usage), "tool_calls": len(tools),
        "not_allowed": sum(1 for t in tools if t.get("status") == "not_allowed"),
        "tools": [t["tool"] for t in tools],
        "passed": bool(ver.get("passed")) and not ver.get("refused"), "rewrites": int(ver.get("retries") or 0),
        "answer": (run["result"].get("answer") or "")[:300],
    }


def summarise(rows: list[dict[str, Any]]) -> dict[str, Any]:
    s = lambda k: sum(r[k] for r in rows)  # noqa: E731
    rate = lambda a, b: round(s(a) / s(b), 3) if s(b) else None  # noqa: E731
    n = len(rows) or 1
    return {
        "runs": len(rows),
        "hit_rate": rate("cache_read", "prompt"),
        "agent_hit_rate": rate("agent_cache", "agent_prompt"),
        "first_call_hit_rate": rate("first_cache", "first_prompt"),
        "post_skill_hit_rate": rate("post_skill_cache", "post_skill_prompt"),
        "prompt_tokens": s("prompt"), "uncached_tokens": s("prompt") - s("cache_read"),
        "avg_model_calls": round(s("model_calls") / n, 2), "avg_tool_calls": round(s("tool_calls") / n, 2),
        "not_allowed": s("not_allowed"), "passed": sum(r["passed"] for r in rows), "rewrites": s("rewrites"),
        "avg_latency_s": round(s("ms") / n / 1000, 1),
    }


async def main(args: argparse.Namespace) -> Path:
    container = build_container(get_settings())
    if container.mongo is not None:
        await container.mongo.connect()
    tokens = {}
    for emp in {e for e, _ in QUESTIONS + [WARMUP]}:
        row = await container.store.get("employees", emp)
        tokens[emp] = container.auth.issue_token(row["username"])
    report: dict[str, Any] = {"created_at": datetime.now().isoformat(timespec="seconds"), "arms": ARMS,
                              "questions": QUESTIONS, "results": {}, "summary": {}}
    async with httpx.AsyncClient(timeout=180) as h:
        for name, variant in ARMS.items():
            rows = []
            await ask(h, args.base_url, tokens[WARMUP[0]], WARMUP[1], variant)
            for _ in range(args.repeat):
                for emp, q in QUESTIONS:
                    row = analyse(await ask(h, args.base_url, tokens[emp], q, variant))
                    rows.append(row)
                    print(f"[{name}] {q[:16]:<16} calls={row['model_calls']} tools={row['tool_calls']} "
                          f"hit={row['cache_read']}/{row['prompt']} post_skill={row['post_skill_cache']}/{row['post_skill_prompt']} "
                          f"pass={row['passed']}", flush=True)
            report["results"][name] = rows
            report["summary"][name] = summarise(rows)
    out_dir = EVAL_DIR / "reports"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"cache_compare_{datetime.now():%Y%m%d_%H%M%S}.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(report["summary"], ensure_ascii=False, indent=1))
    return out


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--repeat", type=int, default=1)
    p.add_argument("--base-url", default="http://localhost:8000")
    print(asyncio.run(main(p.parse_args())))
