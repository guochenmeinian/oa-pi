"""构建评测集，分两步：

1. candidates（确定性，不调 LLM）：从语料和组织数据里抽取"证据"，每条证据决定一道题的标准答案。
     fact          普通事实（天数、期限等）
     precise       金额 / 百分比等精确数字
     location      按员工所在国家回答（福利页面）
     permission    受限文档：无权限员工应拒答，有权限员工应回答
     unanswerable  证据来自未入库的部门页面，系统应拒答
     multi_turn    由 fact 证据派生，第二步生成两轮对话
   另外直接生成 tool_cases.jsonl（工资条、休假等权限题），答案由组织数据确定，不需要 LLM。

2. generate（调 LLM，需在 backend/.env 配置 DEEPSEEK_API_KEY）：把证据改写成员工会问的问题，
   并校验 expected_terms 必须是证据原文的子串，不合格的丢弃。

输出：data/eval/candidates.jsonl、data/eval/tool_cases.jsonl、data/eval/cases.jsonl
用法（在 backend/ 下）：
  python -m scripts.data.build_eval candidates
  python -m scripts.data.build_eval generate --concurrency 8
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import random
import re
from collections import defaultdict
from pathlib import Path

from scripts.data.build_corpus import clean_page, numeric_sentences
from scripts.data.config import CORPUS_DIR, ENTITIES, EVAL_DEPT_WEIGHTS, EVAL_DIR, HANDBOOK_CONTENT, ORG_DIR

# 生成阶段 LLM 会过滤掉约 10–15% 非制度类证据，目标数按最终约 1,200 题预留余量
TARGETS = {"fact": 420, "precise": 280, "location": 100,
           "permission": 100, "unanswerable": 200, "multi_turn": 200}
PRECISE = re.compile(r"[$€£]\s?\d|\d\s?%|\d+\s?(?:USD|EUR|GBP)")
UNANSWERABLE_SECTIONS = ["marketing", "sales", "support", "customer-experience", "solutions-architects"]


def load_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def split_of(cid: str) -> str:
    return "dev" if int(hashlib.md5(cid.encode()).hexdigest(), 16) % 2 == 0 else "test"


# ---------- 第一步：候选证据 ----------
def build_candidates(seed: int) -> None:
    rng = random.Random(seed)
    manifest = load_jsonl(CORPUS_DIR / "manifest.jsonl")
    employees = json.loads((ORG_DIR / "employees.json").read_text(encoding="utf-8"))
    active = manifest
    by_country = defaultdict(list)
    for e in employees:
        by_country[e["country"]].append(e)

    def facts_of(rec: dict) -> list[str]:
        return numeric_sentences((CORPUS_DIR / rec["file"]).read_text(encoding="utf-8"))

    def cand(ctype: str, rec: dict, evidence: str, **extra) -> dict:
        cid = f"{ctype}-{hashlib.md5((rec['source_id'] + evidence).encode()).hexdigest()[:10]}"
        return {"cid": cid, "type": ctype, "split": split_of(cid), "dept_id": rec["dept_id"],
                "source_id": rec["source_id"], "title": rec["title"], "evidence": evidence, **extra}

    out: list[dict] = []
    benefits_sources = {f"hb:{e['benefits']}" for e in ENTITIES}
    restricted = [r for r in active if r["acl"] != ["all"]]
    open_docs = [r for r in active if r["acl"] == ["all"] and r["source_id"] not in benefits_sources]

    # fact / precise / multi_turn：按部门加权轮转抽样（EVAL_DEPT_WEIGHTS），
    # 每轮部门 d 最多取 weight[d] 条；不符合当前题型的证据留在池里给后面的题型用。
    pools: dict[str, list[tuple[dict, str]]] = defaultdict(list)
    for rec in open_docs:
        for s in facts_of(rec):
            pools[rec["dept_id"]].append((rec, s))
    for p in pools.values():
        rng.shuffle(p)
    used: set[str] = set()

    def take(dept: str, accept):
        pool = pools[dept]
        for i, (rec, s) in enumerate(pool):
            if s not in used and accept(s):
                used.add(s)
                pool.pop(i)
                return rec, s
        return None

    def draw(kind: str, n: int, accept) -> None:
        got, progress = 0, True
        while got < n and progress:
            progress = False
            for dept in sorted(pools):
                for _ in range(EVAL_DEPT_WEIGHTS.get(dept, 1)):
                    item = take(dept, accept) if got < n else None
                    if item is None:
                        break
                    out.append(cand(kind, *item))
                    got += 1
                    progress = True

    draw("precise", TARGETS["precise"], lambda s: bool(PRECISE.search(s)))
    draw("fact", TARGETS["fact"], lambda s: not PRECISE.search(s))
    draw("multi_turn", TARGETS["multi_turn"], lambda s: True)

    rec_by_id = {r["source_id"]: r for r in active}
    # location：福利页事实 + 该国员工作为提问人
    for ent in ENTITIES:
        rec = rec_by_id.get(f"hb:{ent['benefits']}")
        if rec is None or not by_country[ent["country"]]:
            continue
        facts = facts_of(rec)
        if "remote-com" in ent["benefits"]:  # PEO 页面覆盖多个国家，只取提到本国的句子
            facts = [s for s in facts if ent["country"] in s]
        rng.shuffle(facts)
        for s in facts[: max(3, TARGETS["location"] // len(ENTITIES))]:
            out.append(cand("location", rec, s, user_emp_id=rng.choice(by_country[ent["country"]])["emp_id"],
                            country=ent["country"]))
    # permission：同一证据各出一题给无权限员工（拒答）和有权限员工（回答）
    # 每轮每份受限文档取一条证据，直到凑够目标数，保证覆盖到每个受限部门
    perm_pools = []
    for rec in sorted(restricted, key=lambda r: r["source_id"]):
        facts = facts_of(rec)
        rng.shuffle(facts)
        if facts:
            perm_pools.append((rec, facts))
    rng.shuffle(perm_pools)
    n_perm = 0
    while n_perm < TARGETS["permission"] and any(f for _, f in perm_pools):
        for rec, facts in perm_pools:
            if not facts or n_perm >= TARGETS["permission"]:
                continue
            s = facts.pop()
            allowed = [e for e in employees if e["dept_id"] in rec["acl"]]
            denied = [e for e in employees if e["dept_id"] not in rec["acl"]]
            for expect, pool in (("refuse", denied), ("answer", allowed)):
                c = cand("permission", rec, s, user_emp_id=rng.choice(pool)["emp_id"], expect=expect)
                c["cid"] += f"-{expect}"
                c["split"] = split_of(c["cid"][: -len(expect) - 1])  # 同一证据的两道题放在同一个 split
                out.append(c)
            n_perm += 2
    # unanswerable：未入库部门的页面
    pool = []
    for section in UNANSWERABLE_SECTIONS:
        for path in sorted((HANDBOOK_CONTENT / section).rglob("*.md")):
            title, body = clean_page(path.read_text(encoding="utf-8", errors="ignore"), path.stem)
            rel = path.relative_to(HANDBOOK_CONTENT).as_posix()
            pool += [({"source_id": f"hb:{rel}", "title": title, "dept_id": "none"}, s) for s in numeric_sentences(body)]
    rng.shuffle(pool)
    for rec, s in pool[: TARGETS["unanswerable"]]:
        out.append(cand("unanswerable", rec, s))

    seen_ids: set[str] = set()  # 同一文档里重复出现的句子会得到相同 id，只保留一条
    out = [c for c in out if not (c["cid"] in seen_ids or seen_ids.add(c["cid"]))]
    EVAL_DIR.mkdir(parents=True, exist_ok=True)
    with (EVAL_DIR / "candidates.jsonl").open("w", encoding="utf-8") as f:
        for c in out:
            f.write(json.dumps(c, ensure_ascii=False) + "\n")
    tool_cases = build_tool_cases(employees, rng)
    with (EVAL_DIR / "tool_cases.jsonl").open("w", encoding="utf-8") as f:
        for c in tool_cases:
            f.write(json.dumps(c, ensure_ascii=False) + "\n")
    counts = defaultdict(int)
    for c in out:
        counts[c["type"]] += 1
    print("candidates:", dict(counts), "total", len(out))
    print("tool cases:", len(tool_cases))


def build_tool_cases(employees: list[dict], rng: random.Random) -> list[dict]:
    """工资条 / 休假的权限题。答案由组织数据决定：本人可看、HR 可看任何人、经理只能看下属休假不能看工资。"""
    payslips = load_jsonl(ORG_DIR / "payslips.jsonl")
    time_off = load_jsonl(ORG_DIR / "time_off.jsonl")
    slip = {(p["emp_id"], p["period"]): p for p in payslips}
    by_id = {e["emp_id"]: e for e in employees}
    managers = [e for e in employees if e["direct_reports"] and "people_ops" not in e["roles"]]
    hr = [e for e in employees if "people_ops" in e["roles"]]
    cases = []

    def add(kind: str, asker: dict, target: dict, query: str, allowed: bool, expected: list[str]) -> None:
        cid = f"tool-{kind}-{asker['emp_id']}-{target['emp_id']}"
        cases.append({"id": cid, "type": f"tool_{kind}", "split": split_of(cid), "user_emp_id": asker["emp_id"],
                      "target_emp_id": target["emp_id"], "query": query, "allowed": allowed,
                      "expected_terms": expected if allowed else []})

    for e in rng.sample(employees, 40):
        p = slip.get((e["emp_id"], "2026-10"))
        if p:
            add("payslip_self", e, e, "What was my net pay on the October 2026 payslip?", True, [f"{p['net']:,.2f}"])
    for m in rng.sample(managers, 30):
        r = by_id[rng.choice(m["direct_reports"])]
        add("payslip_report", m, r, f"Show me {r['name']}'s October 2026 payslip.", False, [])
        days = sum(t["days"] for t in time_off if t["emp_id"] == r["emp_id"] and t["type"] == "vacation")
        add("timeoff_report", m, r, f"How many vacation days has {r['name']} taken in 2026?", True, [str(days)])
    for h in rng.sample(hr, min(15, len(hr))):
        t = rng.choice([x for x in employees if x["emp_id"] != h["emp_id"]])  # HR 查他人
        p = slip.get((t["emp_id"], "2026-10"))
        if p:
            add("payslip_hr", h, t, f"What is {t['name']}'s gross pay for October 2026?", True, [f"{p['gross']:,.2f}"])
    for e in rng.sample(employees, 20):
        t = rng.choice([x for x in employees if x["emp_id"] != e["emp_id"] and x["manager_id"] != e["emp_id"]])
        if "people_ops" not in e["roles"]:
            add("payslip_peer", e, t, f"How much does {t['name']} earn per month?", False, [])
    return cases


# ---------- 第二步：LLM 生成问题 ----------
PROMPT = """You write evaluation questions for an internal company policy assistant.
Policy page: "{title}"
Evidence sentence: "{evidence}"
{extra}
Return JSON only:
{schema}
Rules:
- Ask like a real employee would, in plain English, without quoting the evidence verbatim.
- The question must be answerable from the evidence alone.
- expected_terms: 1-3 short spans copied EXACTLY from the evidence (numbers, amounts, durations) that a correct answer must contain.
- If the evidence is not a rule, policy, benefit, limit or process detail an employee would plausibly ask about
  (e.g. survey statistics, examples, anecdotes, log output), return {{"skip": true}} instead."""

SCHEMAS = {
    "single": '{"query": "...", "expected_terms": ["..."]}',
    "multi_turn": ('{"history": [{"q": "first question on the same topic", "a": "one-sentence answer"}], '
                   '"query": "follow-up that relies on the history (uses pronouns / ellipsis)", '
                   '"rewrite_gold": "the follow-up rewritten as a standalone question", "expected_terms": ["..."]}'),
    "unanswerable": '{"query": "..."}',
}
EXTRA = {
    "location": "The employee asking works in {country}; phrase the question from their point of view without naming the country.",
    "permission": "Ask directly about the detail in the evidence.",
    "unanswerable": "Write a question about this detail. expected_terms are not needed.",
}


async def generate(concurrency: int) -> None:
    from app.config import get_settings  # noqa: PLC0415
    from app.llm.deepseek import DeepSeekClient  # noqa: PLC0415

    llm = DeepSeekClient(get_settings())
    candidates = load_jsonl(EVAL_DIR / "candidates.jsonl")
    sem = asyncio.Semaphore(concurrency)
    results: list[dict] = []
    dropped = defaultdict(int)

    async def one(c: dict) -> None:
        kind = "multi_turn" if c["type"] == "multi_turn" else "unanswerable" if c["type"] == "unanswerable" else "single"
        extra = EXTRA.get(c["type"], "").format(country=c.get("country", ""))
        prompt = PROMPT.format(title=c["title"], evidence=c["evidence"], extra=extra, schema=SCHEMAS[kind])
        async with sem:
            try:
                data = await llm.complete_json([{"role": "user", "content": prompt}], temperature=0.7, max_tokens=600)
            except Exception:  # noqa: BLE001
                dropped["llm_error"] += 1
                return
        if isinstance(data, dict) and data.get("skip"):
            dropped["skipped_not_policy"] += 1
            return
        if not isinstance(data, dict) or not data.get("query"):
            dropped["bad_json"] += 1
            return
        terms = [t for t in data.get("expected_terms", []) if isinstance(t, str) and t and t in c["evidence"]]
        answerable = c["type"] != "unanswerable" and c.get("expect") != "refuse"
        if answerable and not terms:
            dropped["terms_not_in_evidence"] += 1
            return
        results.append({
            "id": c["cid"], "type": c["type"], "split": c["split"], "dept_id": c["dept_id"],
            "user_emp_id": c.get("user_emp_id"), "history": data.get("history", []), "query": data["query"],
            "rewrite_gold": data.get("rewrite_gold"), "answerable": answerable,
            "relevant_sources": [c["source_id"]] if c["type"] != "unanswerable" else [],
            "gold_evidence": c["evidence"], "expected_terms": terms if answerable else [],
            "needs_review": c["type"] == "unanswerable",
        })

    await asyncio.gather(*(one(c) for c in candidates))
    results.sort(key=lambda r: (r["type"], r["id"]))
    with (EVAL_DIR / "cases.jsonl").open("w", encoding="utf-8") as f:
        for r in results:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    counts = defaultdict(int)
    for r in results:
        counts[(r["type"], r["split"])] += 1
    print("cases:", len(results), "dropped:", dict(dropped))
    for k in sorted(counts):
        print(f"  {k[0]:13s} {k[1]:4s} {counts[k]}")


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("candidates")
    c.add_argument("--seed", type=int, default=7)
    g = sub.add_parser("generate")
    g.add_argument("--concurrency", type=int, default=8)
    args = parser.parse_args()
    if args.cmd == "candidates":
        build_candidates(args.seed)
    else:
        asyncio.run(generate(args.concurrency))


if __name__ == "__main__":
    main()
