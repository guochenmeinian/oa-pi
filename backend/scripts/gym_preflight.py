"""EnterpriseOps-Gym 题目质检：不跑 Agent，只在"刚建好、什么都没做"的库上检查每道题。

每道题打上标记（写入 data/gym/task_flags.json，评测时用来剔除或单独统计）：
  seed_error          建库失败
  missing_tools       selected_tools 里有服务端不存在的工具
  passes_on_seed      所有检查在空操作下就通过 → 什么都不做也能得分，题目无效
  sql_error           某个检查的 SQL 在种子库上执行报错（表/列名不对）
  type_mismatch       某个检查只因期望值类型写错（"1" vs 1）在官方严格比较下永远过不了
  hardcoded_new_id    检查里写死了要新生成记录的 ID（inc_101 之类，不在种子库和题目里）

用法（宿主机，gym 容器已启动）：
  PYTHONPATH=backend python backend/scripts/gym_preflight.py --domain hr
  PYTHONPATH=backend python backend/scripts/gym_preflight.py --domain all --concurrency 4
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
from collections import Counter

import httpx

from app.gym.tasks import DOMAINS, GYM_DIR, Task, build_servers, load_tasks, run_verifiers

LIT = re.compile(r"'((?:[^']|'')*)'")
NEW_ID = re.compile(r"^[a-z]{2,6}_?\d{2,}$")


def hardcoded_ids(task: Task, servers) -> list[str]:
    seed = " ".join(s.seed_file.read_text(encoding="utf-8", errors="ignore").lower()
                    for s in servers if s.seed_file and s.seed_file.exists())
    prompt = task.user_prompt.lower()
    found = []
    for v in task.verifiers:
        for lit in LIT.findall((v.get("validation_config") or {}).get("query", "")):
            low = lit.lower()
            if NEW_ID.match(low) and low not in seed and low not in prompt:
                found.append(lit)
    return sorted(set(found))


async def check(http: httpx.AsyncClient, task: Task) -> dict:
    servers = build_servers(task)
    rep: dict = {"task_id": task.task_id, "domain": task.domain, "flags": []}
    try:
        for s in servers:
            await s.seed(http)
            await s.initialize(http)
        names = {t["name"] for s in servers for t in await s.list_tools(http)}
        missing = [t for t in task.selected_tools if t not in names]
        if missing:
            rep["flags"].append("missing_tools")
            rep["missing_tools"] = missing
        checks = await run_verifiers(http, task, servers)
        rep["checks"] = [c.to_dict() for c in checks]
        if checks and all(c.passed for c in checks):
            rep["flags"].append("passes_on_seed")
        if any(c.error for c in checks):
            rep["flags"].append("sql_error")
        # 类型错误只能在"本该通过"时看出来：空库上严格比较失败、宽松比较通过，说明期望值类型和 SQL 返回不一致
        if any(c.lenient_passed and not c.passed for c in checks):
            rep["flags"].append("type_mismatch")
    except Exception as exc:  # noqa: BLE001
        rep["flags"].append("seed_error")
        rep["error"] = f"{type(exc).__name__}: {exc}"[:300]
    finally:
        for s in servers:
            await s.drop(http)
    ids = hardcoded_ids(task, servers)
    if ids:
        rep["flags"].append("hardcoded_new_id")
        rep["hardcoded_ids"] = ids
    return rep


async def main(args: argparse.Namespace) -> None:
    tasks = [t for t in load_tasks("oracle").values() if args.domain == "all" or t.domain == args.domain]
    if args.limit:
        tasks = tasks[: args.limit]
    sem = asyncio.Semaphore(args.concurrency)
    reports: list[dict] = []
    async with httpx.AsyncClient() as http:
        async def one(t: Task) -> None:
            async with sem:
                r = await check(http, t)
            reports.append(r)
            print(f"  {t.domain:8s} {t.task_id[-17:]}  {','.join(r['flags']) or 'ok'}", flush=True)
        await asyncio.gather(*(one(t) for t in tasks))

    flags_path = GYM_DIR / "task_flags.json"
    flags = json.loads(flags_path.read_text()) if flags_path.exists() else {}
    for r in reports:
        flags[r["task_id"]] = r["flags"]
    flags_path.write_text(json.dumps(flags, indent=1, ensure_ascii=False))
    out = GYM_DIR / f"preflight_{args.domain}.json"
    out.write_text(json.dumps(reports, indent=1, ensure_ascii=False, default=str))
    c = Counter(f for r in reports for f in r["flags"])
    clean = sum(1 for r in reports if not r["flags"])
    print(f"\n{len(reports)} 题，无标记 {clean}；标记分布 {dict(c)}\n详情 {out}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--domain", default="hr", choices=DOMAINS + ["all"])
    p.add_argument("--limit", type=int, default=0)
    p.add_argument("--concurrency", type=int, default=3)
    asyncio.run(main(p.parse_args()))
