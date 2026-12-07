"""从 GitLab Handbook 构建制度语料：清洗 Markdown、按部门归档、标注权限。

每份制度只保留当前版本，不保留历史版本。

输出（data/corpus/）：
  <dept_id>/<slug>.md   清洗后的制度文档
  manifest.jsonl        每个文件一行元数据，入库和评测都以它为准

用法（在 backend/ 下）：
  python -m scripts.data.build_corpus --scope core
前置：data/raw/handbook 为 handbook 仓库的浅克隆（见 data/README.md）。
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
from pathlib import Path

from scripts.data.config import (
    CORPUS_DIR, HANDBOOK_CONTENT, HANDBOOK_URL, RAW_HANDBOOK, SCOPE_ORDER,
    acl_for, depts_in_scope, section_to_dept,
)

MIN_WORDS = 80
SHORTCODE = re.compile(r"\{\{[<%].*?[%>]\}\}", re.S)
HTML_COMMENT = re.compile(r"<!--.*?-->", re.S)
HTML_TAG = re.compile(r"</?(?:div|span|br|img|iframe|details|summary|p|a|i|b|figure|figcaption|table|thead|tbody|tr|td|th|ul|ol|li|sup|sub|strong|em|code|u|small|kbd|hr|h[1-6]|blockquote|pre|center|font|style|script|svg|path|button|input|label|section|nav|header|footer)\b[^>]*>", re.I)
IMAGE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
LINK = re.compile(r"\[([^\]]+)\]\([^)]*\)")
REF_LINK_DEF = re.compile(r"^\s*\[[^\]]+\]:\s*\S+.*$", re.M)
NUMERIC = re.compile(
    r"[$€£]\s?\d|\d[\d,.]*\s?(?:%|percent|days?|weeks?|months?|years?|hours?|USD|EUR|GBP|K\b)|\b\d{2,}[\d,]*\b"
)


# ---------- 清洗 ----------
def split_front_matter(text: str) -> tuple[dict, str]:
    if not text.startswith("---"):
        return {}, text
    end = text.find("\n---", 3)
    if end == -1:
        return {}, text
    meta: dict = {}
    for line in text[3:end].splitlines():
        m = re.match(r"^(\w[\w-]*):\s*(.*)$", line)
        if m:
            meta[m.group(1)] = m.group(2).strip().strip('"').strip("'")
    return meta, text[end + 4:]


def clean_body(body: str) -> str:
    body = HTML_COMMENT.sub("", body)
    body = SHORTCODE.sub("", body)
    body = IMAGE.sub("", body)
    body = LINK.sub(r"\1", body)
    body = REF_LINK_DEF.sub("", body)
    body = HTML_TAG.sub("", body)
    body = re.sub(r"[ \t]+\n", "\n", body)
    body = re.sub(r"\n{3,}", "\n\n", body)
    return body.strip()


def clean_page(raw: str, fallback_title: str) -> tuple[str, str]:
    meta, body = split_front_matter(raw)
    title = meta.get("title") or fallback_title
    return title, clean_body(body)


def numeric_sentences(text: str) -> list[str]:
    """抽取含数字的句子/列表项，作为事实候选与版本差异的比较单元。"""
    out: list[str] = []
    in_code = False
    for line in text.splitlines():
        if line.strip().startswith(("```", "~~~")):
            in_code = not in_code
            continue
        if in_code or line.startswith(("    ", "\t")):
            continue
        line = line.strip().lstrip("-*0123456789. ").strip()
        if not line or line.startswith(("#", "|", ">")) or "`" in line:
            continue
        for sent in re.split(r"(?<=[.!?])\s+(?=[A-Z])", line):
            sent = sent.replace("**", "").strip()
            if 30 <= len(sent) <= 400 and NUMERIC.search(sent) and _prose_like(sent):
                out.append(sent)
    return out


def _prose_like(sent: str) -> bool:
    """过滤日志、命令、表格残片等非制度文字：字母占比足够、单词数足够。"""
    letters = sum(c.isalpha() for c in sent)
    return letters / len(sent) >= 0.6 and len(sent.split()) >= 6 and "http" not in sent


# ---------- 路径 ----------
def rel_of(path: Path) -> str:
    return path.relative_to(HANDBOOK_CONTENT).as_posix()


def slug_of(rel: str) -> str:
    rel = rel[:-len("/_index.md")] if rel.endswith("/_index.md") else rel[:-3]
    return rel.replace("/", "__")


def url_of(rel: str) -> str:
    rel = rel[:-len("_index.md")] if rel.endswith("_index.md") else rel[:-3] + "/"
    return HANDBOOK_URL + rel


def snapshot_date() -> str:
    """Handbook 快照日期（克隆时 HEAD 的提交日期），作为全部文档的生效日期。"""
    out = subprocess.run(["git", "-C", str(RAW_HANDBOOK), "log", "-1", "--format=%cs"],
                         capture_output=True, text=True, check=False).stdout.strip()
    return out or "unknown"


# ---------- 主流程 ----------
def build(scope: str) -> None:
    depts = {d["_id"] for d in depts_in_scope(scope)}
    sec2dept = {s: d for s, d in section_to_dept().items() if d in depts}
    snapshot = snapshot_date()
    CORPUS_DIR.mkdir(parents=True, exist_ok=True)

    records: list[dict] = []
    for section, dept_id in sorted(sec2dept.items()):
        for path in sorted((HANDBOOK_CONTENT / section).rglob("*.md")):
            rel = rel_of(path)
            if "-old" in path.stem:
                continue
            title, body = clean_page(path.read_text(encoding="utf-8", errors="ignore"), path.stem)
            words = len(body.split())
            if words < MIN_WORDS:
                continue
            out = CORPUS_DIR / dept_id / f"{slug_of(rel)}.md"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(f"# {title}\n\n{body}\n", encoding="utf-8")
            records.append({
                "source_id": f"hb:{rel}", "file": out.relative_to(CORPUS_DIR).as_posix(),
                "title": title, "dept_id": dept_id, "section": section, "acl": acl_for(rel),
                "effective_date": snapshot, "source_url": url_of(rel), "words": words,
                "numeric_facts": len(numeric_sentences(body)),
            })

    with (CORPUS_DIR / "manifest.jsonl").open("w", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    print(f"scope={scope} snapshot={snapshot}")
    print(f"docs: {len(records)}  words: {sum(r['words'] for r in records):,}")
    print(f"restricted docs: {sum(1 for r in records if r['acl'] != ['all'])}")
    by_dept: dict[str, int] = {}
    for r in records:
        by_dept[r["dept_id"]] = by_dept.get(r["dept_id"], 0) + 1
    for d, n in sorted(by_dept.items(), key=lambda x: -x[1]):
        print(f"  {d:22s} {n}")


def refresh_acl() -> None:
    """只按 ACL_RULES 重算 manifest 的 acl 字段（不重新抽取语料）。"""
    path = CORPUS_DIR / "manifest.jsonl"
    rows = [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]
    changed = 0
    for r in rows:
        acl = acl_for(r["source_id"].removeprefix("hb:"))
        changed += acl != r.get("acl")
        r["acl"] = acl
    path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    restricted: dict[str, int] = {}
    for r in rows:
        if r["acl"] != ["all"]:
            restricted[",".join(r["acl"])] = restricted.get(",".join(r["acl"]), 0) + 1
    print(f"acl changed: {changed}  restricted: {sum(restricted.values())}/{len(rows)}")
    for k, n in sorted(restricted.items(), key=lambda x: -x[1]):
        print(f"  {n:3d}  {k}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--scope", choices=list(SCOPE_ORDER), default="core")
    parser.add_argument("--acl-only", action="store_true", help="只按 ACL_RULES 更新 manifest 的 acl，不重新抽取")
    args = parser.parse_args()
    if args.acl_only:
        refresh_acl()
        return
    if not HANDBOOK_CONTENT.exists():
        raise SystemExit(f"未找到 {HANDBOOK_CONTENT}，请先按 data/README.md 克隆 handbook")
    build(args.scope)


if __name__ == "__main__":
    main()
