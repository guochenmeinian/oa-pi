"""EnterpriseOps-Gym 批量评测：每题新建库 → Agent 跑 → 官方 SQL 检查判分 → 汇总 pass@1。

口径与官方 ReAct 基线一致：一道题所有检查都通过才算通过。默认剔除 preflight 标记过的坏题，
报告里同时给出含坏题的分数。

题目经后端 API 跑（POST /runs/stream）：Agent 循环在 pi 里，pi 执行工具时回调后端，后端要在自己进程里
找到这道题的 Episode，所以题目必须在后端服务进程里跑，脚本只当客户端。

用法（容器里 make eval D=hr N=20；宿主机 PYTHONPATH=backend python3 backend/scripts/gym_eval.py --api http://localhost:8000 ...）：
  python -m scripts.gym_eval --domain hr --limit 20
  python -m scripts.gym_eval --domain all --model deepseek-v4-pro --tag v4pro --resume
输出：每题一条运行记录 data/runs/<run_id>.json；汇总 data/reports/gym_<tag>.json
"""
from __future__ import annotations

import argparse
import asyncio
import json
import time
from collections import defaultdict
from typing import Any

import httpx

from app import llm
from app.config import DATA_DIR, get_settings
from app.gym.tasks import DOMAINS, MODES, Task, load_tasks
from app.log import setup_logging
from app.runs import RunStore, summary


def aggregate(rows: list[dict[str, Any]]) -> dict[str, Any]:
    n = len(rows)
    if not n:
        return {"n": 0}
    calls = sum(r["tool_calls"] for r in rows)
    costs = [r["cost"] for r in rows if r.get("cost") is not None]
    return {
        "n": n,
        "pass@1": round(sum(r["passed"] for r in rows) / n, 4),
        "check_rate": round(sum(r["checks_passed"] for r in rows) / max(1, sum(r["checks_total"] for r in rows)), 4),
        "avg_tool_calls": round(calls / n, 2),
        "tool_error_rate": round(sum(r["tool_errors"] for r in rows) / max(1, calls), 4),
        "run_errors": sum(bool(r.get("error")) for r in rows),
        "avg_seconds": round(sum(r["ms"] for r in rows) / n / 1000, 1),
        "tokens": {k: sum((r.get("tokens") or {}).get(k, 0) for r in rows) for k in ("prompt", "cache_read", "output")},
        "cost": round(sum(costs), 4) if costs else None,
    }


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    by_domain: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        by_domain[r["domain"]].append(r)
    block = lambda rs: {"clean": aggregate([r for r in rs if not r.get("task_flags")]), "all": aggregate(rs)}  # noqa: E731
    return {"overall": block(rows), "by_domain": {d: block(rs) for d, rs in sorted(by_domain.items())}}


def print_table(s: dict[str, Any]) -> None:
    print(f"\n{'domain':10s} {'n':>4s} {'pass@1':>7s} {'checks':>7s} {'calls':>6s} {'err%':>6s} {'sec':>6s}   含坏题 n / pass@1")
    for name, b in [*s["by_domain"].items(), ("ALL", s["overall"])]:
        c, a = b["clean"], b["all"]
        head = (f"{c['n']:4d} {c['pass@1']:7.1%} {c['check_rate']:7.1%} {c['avg_tool_calls']:6.1f} "
                f"{c['tool_error_rate']:6.1%} {c['avg_seconds']:6.1f}") if c["n"] else f"{0:4d}{'':36s}"
        print(f"{name:10s} {head}   {a['n']} / {a['pass@1']:.1%}")
    o = s["overall"]["all"]
    print(f"tokens {o['tokens']}" + (f"  cost {o['cost']}" if o.get("cost") is not None else ""))


async def run_via_api(api: httpx.AsyncClient, prefix: str, task_id: str, model: str, tag: str) -> dict[str, Any]:
    """经后端跑一题：读 SSE 直到 result 事件，再取完整记录。"""
    run_id = ""
    async with api.stream("POST", f"{prefix}/runs/stream", json={"task_id": task_id, "model": model, "tag": tag}) as r:
        r.raise_for_status()
        async for line in r.aiter_lines():
            if not line.startswith("data: ") or line == "data: [DONE]":
                continue
            ev = json.loads(line[6:])
            run_id = ev.get("run_id") or run_id
            if ev.get("type") == "result":
                break
    return (await api.get(f"{prefix}/runs/{run_id}")).json()["data"]


def pick_tasks(args: argparse.Namespace) -> list[Task]:
    tasks = sorted((t for t in load_tasks(args.mode).values() if args.domain == "all" or t.domain == args.domain),
                   key=lambda t: (t.domain, t.task_id))
    if not args.include_flagged:
        tasks = [t for t in tasks if not t.flags]
    return tasks[: args.limit] if args.limit else tasks


async def main(args: argparse.Namespace) -> None:
    settings = get_settings()
    option = llm.resolve(settings, args.model)
    if option is None:
        raise SystemExit(f"模型 {args.model or '(默认)'} 不可用；已配置：{[m.id for m in llm.catalog(settings)]}")
    tag = args.tag or f"{args.domain}_{option.label}_{args.mode}"
    store = RunStore(settings.runs_path)
    tasks = pick_tasks(args)
    done = {tid: r for tid, r in store.latest_by_task(tag).items() if not r.get("error")} if args.resume else {}
    todo = [t for t in tasks if t.task_id not in done]
    print(f"tag={tag} model={option.id} mode={args.mode}  "
          f"{len(tasks)} 题（已完成 {len(tasks) - len(todo)}，待跑 {len(todo)}），并发 {args.concurrency}", flush=True)

    api = httpx.AsyncClient(base_url=args.api.rstrip("/"), timeout=httpx.Timeout(10, read=settings.agent_timeout + 600))
    if todo:
        try:
            health = (await api.get("/health")).raise_for_status().json()
        except httpx.HTTPError as exc:
            raise SystemExit(f"后端 {args.api} 不可用：{exc}")
        if not health.get("pi"):
            raise SystemExit("后端没有配置 pi（PI_AGENT_URL / INTERNAL_API_TOKEN），跑不了题")
    sem = asyncio.Semaphore(args.concurrency)
    fresh: list[dict[str, Any]] = []
    t0 = time.perf_counter()

    async def one(t: Task) -> None:
        async with sem:
            rec = await run_via_api(api, settings.api_prefix, t.task_id, option.id, tag)
        fresh.append(summary(rec))
        print(f"[{len(fresh):3d}/{len(todo)}] {'PASS' if rec['passed'] else 'fail'} {t.domain:8s} {t.task_id[-17:]}  "
              f"checks {rec['checks_passed']}/{rec['checks_total']}  calls {rec['tool_calls']:2d}  "
              f"{rec['ms'] / 1000:5.1f}s{'  ERR ' + rec['error'][:80] if rec['error'] else ''}",
              flush=True)

    try:
        await asyncio.gather(*(one(t) for t in todo))
    finally:
        await api.aclose()

    wanted = {t.task_id for t in tasks}
    latest = {**{tid: r for tid, r in done.items() if tid in wanted}, **{r["task_id"]: r for r in fresh}}
    rows = sorted(latest.values(), key=lambda r: (r["domain"], r["task_id"]))
    result = summarize(rows)
    print_table(result)

    out = DATA_DIR / "reports" / f"gym_{tag}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({
        "tag": tag, "model": option.id, "mode": args.mode, "domain": args.domain,
        "include_flagged": args.include_flagged, "wall_seconds": round(time.perf_counter() - t0, 1),
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%S"), "summary": result, "tasks": rows,
    }, ensure_ascii=False, indent=1))
    print(f"\n报告 {out}")


if __name__ == "__main__":
    setup_logging("WARNING")
    p = argparse.ArgumentParser()
    p.add_argument("--domain", default="hr", choices=DOMAINS + ["all"])
    p.add_argument("--mode", default=get_settings().gym_mode, choices=MODES)
    p.add_argument("--limit", type=int, default=0, help="最多跑多少题（0 = 全部）")
    p.add_argument("--concurrency", type=int, default=2)
    p.add_argument("--model", default="", help="模型 id（默认主模型；可选项见 /api/v1/models）")
    p.add_argument("--api", default="http://localhost:8000", help="后端地址")
    p.add_argument("--tag", default="", help="一组评测的名字，用于 --resume 和报告文件名")
    p.add_argument("--resume", action="store_true", help="跳过同一 tag 下已成功跑完的题")
    p.add_argument("--include-flagged", action="store_true", help="连 preflight 标记的坏题一起跑")
    asyncio.run(main(p.parse_args()))
