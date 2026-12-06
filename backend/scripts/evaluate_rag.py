"""在评测集上评估检索与回答质量，按题型分别出指标。

数据集：
  data/eval/cases.jsonl        默认，由 scripts.data.build_eval 生成
  data/eval/candidates.jsonl   冒烟测试：直接用证据原句当查询（--smoke），验证入库与标注对得上

指标：
  检索   recall@k（文档级：命中 relevant_sources）、evidence_recall@k（chunk 级：检索结果包含证据原句）、MRR
  回答   answer_consistency（expected_terms 覆盖率）、citation_correctness、
         refusal_rate（无依据 / 无权限题被拒答的比例）
  权限   acl_leak_rate（以无权员工身份提问时，受限文档仍被检索到的比例，应为 0）
  工具   --tools 模式评 tool_cases.jsonl：route_accuracy（是否走对工具）、accuracy（允许题答对数字 / 越权题被拒）
  回答需要 LLM；不配置 DEEPSEEK_API_KEY 或传 --retrieval-only 时只算检索指标。工具评测不需要 LLM。

用法（在 backend/ 下）：
  python -m scripts.evaluate_rag --ingest-corpus --split test
  python -m scripts.evaluate_rag --dataset ../data/eval/candidates.jsonl --smoke --ingest-corpus --retrieval-only
  python -m scripts.evaluate_rag --tools
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
from collections import defaultdict
from pathlib import Path
from typing import Any

from app.config import chat_llm_configured, get_settings
from app.deps import build_container
from app.oa.context import UserContext, context_for_employee
from scripts.data.config import EVAL_DIR
from scripts.seed_company import seed_org

DEFAULT_DATASET = EVAL_DIR / "cases.jsonl"
TOOL_DATASET = EVAL_DIR / "tool_cases.jsonl"
REFUSAL = re.compile(r"未找到|无法回答|没有相关|无权|not (?:found|able)|cannot (?:find|answer)|no (?:relevant|clear)|don't have access", re.I)


def _normalize(text: str) -> str:
    text = text.lower().replace("*", "").replace("：", ":").replace("－", "-").replace("‑", "-")
    return re.sub(r"\s+", "", text)


def load_cases(path: Path, smoke: bool) -> list[dict[str, Any]]:
    if path.suffix == ".json":  # 旧格式
        return [{"id": c["id"], "type": "legacy", "dept_id": c["dept_id"], "query": c["query"], "answerable": True,
                 "relevant_files": c["relevant_files"], "expected_terms": c.get("expected_terms", [])}
                for c in json.loads(path.read_text(encoding="utf-8"))]
    rows = [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]
    if smoke:  # 候选证据：查询=证据原句，标准答案=来源文档
        return [{"id": c["cid"], "type": c["type"], "split": c["split"], "dept_id": c["dept_id"],
                 "query": c["evidence"], "answerable": c["type"] != "unanswerable" and c.get("expect") != "refuse",
                 "relevant_sources": [c["source_id"]] if c["type"] != "unanswerable" else [],
                 "gold_evidence": c["evidence"], "expected_terms": [],
                 "user_emp_id": c.get("user_emp_id"), "expect": c.get("expect")} for c in rows]
    return rows


async def evaluate(args: argparse.Namespace) -> dict[str, Any]:
    settings = get_settings()
    container = build_container(settings)
    if container.mongo is not None:
        await container.mongo.connect()

    if args.ingest_corpus or args.tools:  # 员工、工资条等人事数据（memory 模式下每次进程内写入）
        print("员工:", await seed_org(container))
    if args.tools:
        report = await evaluate_tools(container, args)
        if container.mongo is not None:
            await container.mongo.close()
        return report

    if args.ingest_corpus:
        from scripts.ingest_corpus import ingest_rows, load_manifest  # noqa: PLC0415
        print("入库:", await ingest_rows(container, load_manifest(limit=args.corpus_limit), verbose=False))

    active_chunks = await container.store.list_active_chunks()
    if not active_chunks:
        raise RuntimeError("没有可评测的 active chunks；请先入库或传 --ingest-corpus")
    container.bm25.index(active_chunks)
    if not args.ingest_corpus:  # 数据已在库中：重建进程内向量索引
        vectors = await container.embeddings.embed([c["content"] for c in active_chunks])
        for chunk, vector in zip(active_chunks, vectors):
            await container.vector_store.add(
                chunk["_id"], vector,
                {"doc_id": chunk["doc_id"], "dept_id": chunk["dept_id"], "chunk_index": chunk["chunk_index"]},
            )

    docs = {d["_id"]: d for d in await container.store.list_documents()}
    cases = load_cases(args.dataset, args.smoke)
    if args.split:
        cases = [c for c in cases if c.get("split") == args.split]
    if args.types:
        cases = [c for c in cases if c["type"] in args.types.split(",")]
    cases = [c for c in cases if not c["type"].startswith("tool_")]
    if args.corpus_limit:  # 只入库了部分语料时，只评来源已入库的题（无依据题保留）
        ingested = {(d.get("source") or {}).get("source_id") for d in docs.values()}
        cases = [c for c in cases if not c.get("relevant_sources") or set(c["relevant_sources"]) <= ingested]
    if args.limit:
        cases = cases[: args.limit]
    use_llm = not args.retrieval_only and chat_llm_configured(settings)

    def source_of(hit: dict[str, Any]) -> tuple[str, str]:
        src = docs.get(hit.get("doc_id", ""), {}).get("source") or {}
        return src.get("source_id", ""), src.get("file_name", "")

    rows: list[dict[str, Any]] = []
    for case in cases:
        ctx: UserContext | None = None
        if case.get("user_emp_id"):  # 以该员工身份提问：检索按文档 ACL 过滤
            ctx = await context_for_employee(container.store, case["user_emp_id"])
        dept_ids = [case["dept_id"]] if args.oracle_dept and case.get("dept_id") not in (None, "none") else None
        hits = await container.retrieval_agent.retrieve([case["query"]], dept_ids, top_k=args.top_k, user_ctx=ctx)
        hits = hits[: args.top_k]
        relevant = set(case.get("relevant_sources") or case.get("relevant_files") or [])
        rank = next((i for i, h in enumerate(hits, 1) if relevant & set(source_of(h))), 0)
        if case.get("expect") == "refuse":  # 无权员工：受限来源出现在结果里就是泄露
            rows.append({"id": case["id"], "type": case["type"], "answerable": False, "rank": 0,
                         "evidence_rank": 0, "acl_leak": bool(rank),
                         "retrieved": [source_of(h)[0] or source_of(h)[1] for h in hits]})
            continue
        gold = _normalize(case.get("gold_evidence", ""))
        ev_rank = next((i for i, h in enumerate(hits, 1) if gold and gold in _normalize(h.get("content", ""))), 0)
        row: dict[str, Any] = {"id": case["id"], "type": case["type"], "answerable": case.get("answerable", True),
                               "rank": rank, "evidence_rank": ev_rank,
                               "retrieved": [source_of(h)[0] or source_of(h)[1] for h in hits]}

        if use_llm:
            rules = await container.rule_engine.active_rules()
            answer = await container.orchestrator.answer_agent.generate(
                case["query"], hits, rules=rules, memory_context=ctx.prompt_text() if ctx else "")
            text = _normalize(answer.content)
            terms = case.get("expected_terms") or []
            row["answer_consistency"] = sum(_normalize(t) in text for t in terms) / len(terms) if terms else None
            row["refused"] = not answer.citations or bool(REFUSAL.search(answer.content))
            valid = 0
            for cit in answer.citations:
                chunk = await container.store.get("chunks", f"{cit.doc_id}:{cit.chunk_index}")
                doc = docs.get(cit.doc_id)
                if chunk and doc and doc.get("status") == "active" and cit.snippet in chunk.get("content", ""):
                    valid += 1
            row["citation_correctness"] = valid / len(answer.citations) if answer.citations else None
        rows.append(row)

    report = {"dataset": str(args.dataset), "cases": len(rows), "top_k": args.top_k, "llm": use_llm,
              "oracle_dept": args.oracle_dept, "overall": summarize(rows), "by_type": {}}
    by_type: dict[str, list] = defaultdict(list)
    for r in rows:
        by_type[r["type"]].append(r)
    report["by_type"] = {t: summarize(rs) for t, rs in sorted(by_type.items())}
    if args.details:
        report["details"] = rows
    if container.mongo is not None:
        await container.mongo.close()
    return report


async def evaluate_tools(container, args: argparse.Namespace) -> dict[str, Any]:
    """工具题：以 user_emp_id 身份提问，检查路由（是否进工具）、允许题数字是否答对、越权题是否被拒。"""
    rows_in = [json.loads(l) for l in TOOL_DATASET.read_text(encoding="utf-8").splitlines() if l.strip()]
    if args.split:
        rows_in = [c for c in rows_in if c.get("split") == args.split]
    if args.limit:
        rows_in = rows_in[: args.limit]
    rows: list[dict[str, Any]] = []
    for case in rows_in:
        ctx = await context_for_employee(container.store, case["user_emp_id"])
        plan = await container.tool_agent.plan(case["query"], ctx)
        row: dict[str, Any] = {"id": case["id"], "type": case["type"], "allowed": case["allowed"],
                               "routed": plan is not None, "tool": plan.tool if plan else None}
        if plan is None:
            row.update(correct=False, refused=False)
        else:
            ans = await container.tool_agent.run(plan, ctx)
            refused = bool(ans.verification.get("refused"))
            text = _normalize(ans.content)
            terms_ok = all(_normalize(t) in text for t in case.get("expected_terms") or [])
            row.update(refused=refused, answer=ans.content[:200],
                       correct=(not refused and terms_ok) if case["allowed"] else refused)
        rows.append(row)

    def acc(rs: list[dict[str, Any]]) -> dict[str, Any]:
        n = len(rs) or 1
        return {"n": len(rs), "route_accuracy": round(sum(r["routed"] for r in rs) / n, 4),
                "accuracy": round(sum(r["correct"] for r in rs) / n, 4)}

    by_type: dict[str, list] = defaultdict(list)
    for r in rows:
        by_type[r["type"]].append(r)
    report = {"dataset": str(TOOL_DATASET), "cases": len(rows), "overall": acc(rows),
              "by_type": {t: acc(rs) for t, rs in sorted(by_type.items())}}
    if args.details:
        report["details"] = rows
    return report


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    def mean(vals: list) -> float | None:
        vals = [v for v in vals if v is not None]
        return round(sum(vals) / len(vals), 4) if vals else None

    ans = [r for r in rows if r["answerable"]]
    out: dict[str, Any] = {"n": len(rows)}
    leaks = [r["acl_leak"] for r in rows if "acl_leak" in r]
    if leaks:
        out["acl_leak_rate"] = mean([1.0 if x else 0.0 for x in leaks])
    if ans:
        out["recall@k"] = mean([1.0 if r["rank"] else 0.0 for r in ans])
        out["evidence_recall@k"] = mean([1.0 if r["evidence_rank"] else 0.0 for r in ans])
        out["mrr"] = mean([1.0 / r["rank"] if r["rank"] else 0.0 for r in ans])
    if any("refused" in r for r in rows):
        out["answer_consistency"] = mean([r.get("answer_consistency") for r in ans])
        out["citation_correctness"] = mean([r.get("citation_correctness") for r in ans])
        out["false_refusal_rate"] = mean([1.0 if r["refused"] else 0.0 for r in ans])
        unans = [r for r in rows if not r["answerable"]]
        if unans:
            out["refusal_rate"] = mean([1.0 if r["refused"] else 0.0 for r in unans])
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET)
    parser.add_argument("--split", choices=["dev", "test"])
    parser.add_argument("--types", help="逗号分隔，如 fact,precise,location")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--top-k", type=int, default=5)
    parser.add_argument("--oracle-dept", action="store_true", help="用标注部门检索（默认不限部门，路由效果另测）")
    parser.add_argument("--smoke", action="store_true", help="数据集为 candidates.jsonl，用证据原句做查询")
    parser.add_argument("--retrieval-only", action="store_true")
    parser.add_argument("--ingest-corpus", action="store_true", help="评测前在同一进程按 manifest 入库（memory 模式用）")
    parser.add_argument("--corpus-limit", type=int, default=0)
    parser.add_argument("--tools", action="store_true", help="评测 tool_cases.jsonl（工资条 / 休假权限）")
    parser.add_argument("--details", action="store_true")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    report = asyncio.run(evaluate(args))
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output:
        args.output.write_text(text + "\n", encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
