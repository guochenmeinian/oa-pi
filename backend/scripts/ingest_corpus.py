"""按 data/corpus/manifest.jsonl 入库 GitLab Handbook 语料。

每份制度只有一个版本；manifest 里的 title / acl / source_id 会写入文档元数据。

用法（在 backend/ 下）：
  python -m scripts.ingest_corpus [--dept dept_finance] [--limit 50]
"""
from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path
from typing import Any, Callable, Optional

from app.config import get_settings
from app.deps import build_container
from app.pipeline.indexer import DuplicateDocumentError
from scripts.data.config import CORPUS_DIR


def load_manifest(dept: str = "", limit: int = 0) -> list[dict[str, Any]]:
    rows = [json.loads(l) for l in (CORPUS_DIR / "manifest.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    if dept:
        rows = [r for r in rows if r["dept_id"] == dept]
    if limit:
        rows = sorted(rows, key=lambda r: r["source_id"])[:limit]
    return rows


# 演示问题会用到的页面：报销与差旅、育儿假、各法律实体福利（英国、加拿大、Remote.com、美国）
DEMO_PINNED = (
    "hb:finance/expenses.md", "hb:finance/travel/_index.md", "hb:total-rewards/benefits/parental-leave-toolkit.md",
    "hb:total-rewards/benefits/general-and-entity-benefits/ltd-benefits-uk.md",
    "hb:total-rewards/benefits/general-and-entity-benefits/canada-corp-benefits.md",
    "hb:total-rewards/benefits/general-and-entity-benefits/remote-com.md",
    "hb:total-rewards/benefits/general-and-entity-benefits/inc-benefits-us/_index.md",
)


def demo_rows(per_dept: int) -> list[dict[str, Any]]:
    """启动入库的语料。

    per_dept <= 0：全量核心语料（manifest 全部行），演示问题用到的固定页面排在最前，先入库先可检索。
    per_dept > 0 ：演示用小语料——固定页面 + 每个部门取有数字事实、篇幅适中的页面，受限文档至少保留 2 篇，便于演示 ACL。
    """
    manifest = load_manifest()
    pinned = [r for r in manifest if r["source_id"] in DEMO_PINNED]
    if per_dept <= 0:
        return pinned + [r for r in manifest if r["source_id"] not in DEMO_PINNED]
    by_dept: dict[str, list[dict[str, Any]]] = {}
    for r in manifest:
        if r["source_id"] in DEMO_PINNED:
            continue
        if 150 <= r.get("words", 0) <= 2500 and r.get("numeric_facts"):
            by_dept.setdefault(r["dept_id"], []).append(r)
    picked: list[dict[str, Any]] = list(pinned)
    for rows in by_dept.values():
        rows.sort(key=lambda r: (-r["numeric_facts"], r["source_id"]))
        restricted = [r for r in rows if r.get("acl") not in (None, ["all"])][:2]
        picked += restricted + [r for r in rows if r not in restricted][: max(per_dept - len(restricted), 0)]
    return picked


async def ingest_rows(
    container,
    rows: list[dict[str, Any]],
    verbose: bool = True,
    concurrency: int = 1,
    on_done: Optional[Callable[[dict[str, Any], str, dict[str, int]], None]] = None,
) -> dict[str, int]:
    """按 manifest 行入库；concurrency>1 时有界并发（LLM / 向量请求是 IO，并发可线性提速）。

    on_done(row, status, stats) 在每份文档结束后回调（status: ok | duplicate | fail），用于进度输出。
    """
    stats = {"ok": 0, "duplicate": 0, "fail": 0, "chunks": 0, "acl_updated": 0}
    sem = asyncio.Semaphore(max(concurrency, 1))
    existing: dict[str, dict[str, Any]] = {}

    async def sync_acl(r: dict[str, Any]) -> None:
        """已入库的文档：manifest 的 ACL 改了就同步到文档（不重新切片 / 向量化）。"""
        if not existing:
            for d in await container.store.list_documents():
                sid = (d.get("source") or {}).get("source_id")
                if sid and d.get("status") != "deleted":
                    existing[sid] = d
        doc = existing.get(r["source_id"])
        acl = r.get("acl") or ["all"]
        if doc is not None and (doc.get("acl") or ["all"]) != acl:
            await container.store.update_document(doc["_id"], {"acl": acl})
            doc["acl"] = acl
            stats["acl_updated"] += 1

    async def one(r: dict[str, Any]) -> None:
        meta = {k: r.get(k) for k in ("title", "effective_date", "acl", "source_id", "source_url")}
        meta["doc_type"] = "policy"
        async with sem:
            status = "ok"
            try:
                doc = await container.indexer.ingest(Path(CORPUS_DIR / r["file"]), dept_id=r["dept_id"],
                                                     uploaded_by="corpus", metadata=meta)
                stats["ok"] += 1
                stats["chunks"] += int(doc.get("chunk_count") or 0)
                if verbose:
                    print(f"[ok] {r['source_id']} -> {r['dept_id']} ({doc.get('chunk_count')} chunks)", flush=True)
            except DuplicateDocumentError:
                status = "duplicate"
                stats["duplicate"] += 1
                await sync_acl(r)
            except Exception as exc:  # noqa: BLE001
                status = "fail"
                stats["fail"] += 1
                print(f"[fail] {r['source_id']}: {exc}", flush=True)
            if on_done is not None:
                on_done(r, status, stats)
            # 缓存命中时整篇入库没有真正挂起的 await（纯 CPU），主动让出事件循环，避免后台入库卡住 HTTP 请求
            await asyncio.sleep(0)

    await asyncio.gather(*(one(r) for r in rows))
    return stats


async def main(dept: str, limit: int) -> None:
    container = build_container(get_settings())
    if container.mongo is not None:
        await container.mongo.connect()
    rows = load_manifest(dept, limit)
    print(f"待入库 {len(rows)} 个文件")
    print(await ingest_rows(container, rows))
    if container.mongo is not None:
        await container.mongo.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dept", default="")
    parser.add_argument("--limit", type=int, default=0, help="只入库前 N 份文档")
    args = parser.parse_args()
    asyncio.run(main(args.dept, args.limit))
