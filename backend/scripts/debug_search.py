"""调试：用真实运行时的上下文（技能追加查询、部门提示、权限）重放一次 search_policies。

  python -m scripts.debug_search grace.patel "出差酒店每晚上限是多少？" "lodging hotel per night limit travel policy" ...
"""
from __future__ import annotations

import asyncio
import math
import sys
import time

from app.deps import build_container
from app.harness.toolkit import _search_policies
from app.oa.context import build_user_context
from app.retrieval.relevance import terms


async def main(username: str, question: str, queries: list[str]) -> None:
    c = build_container()
    await c.mongo.connect()
    await c.session_store.connect()
    user = (await c.store.find("users", {"username": username}))[0]
    ctx = await build_user_context(c.store, user)
    ac = await c.orchestrator.assemble_context(question, f"debug-{username}", ctx.user_id, None, "", ctx, [])
    run = ac.run
    print("技能检索模板:", run.extra_templates, "部门提示:", run.dept_hint, "top_k:", run.top_k)
    for q in queries:
        t = terms(q)
        print(f"  {q!r}: {len(t)} 个实词，门槛 {max(1, math.ceil(len(t) / 3))}")
    started = time.perf_counter()
    r = await _search_policies(run, {"queries": queries})
    print(f"用时 {time.perf_counter() - started:.1f}s")
    print("结果:", len(r["results"]), r["note"])
    for x in r["results"]:
        print("  ", x["title"], "|", x["section"][-60:])


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], sys.argv[2], sys.argv[3:]))
