"""预热入库缓存：把 data/corpus/manifest.jsonl 全部核心语料走一遍正常入库管线。

向量（text-embedding-3-large）与每文档 LLM 元数据写入 data/index/cache.sqlite3，
之后 DEMO_SEED 启动入库 / 再次运行本脚本几乎不再调用网关。

用法（在 backend/ 下）：
  .venv/bin/python -m scripts.build_index [--limit N] [--concurrency 8] [--dept dept_finance] [--bench 50]

默认强制 STORAGE_MODE=memory / VECTOR_BACKEND=memory（只为填充缓存，不写 Mongo）；
需要直接写入已配置的存储时加 --use-configured-storage。
"""
from __future__ import annotations

import argparse
import asyncio
import os
import sys
import time


def _parse() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="预热 data/index 入库缓存")
    p.add_argument("--limit", type=int, default=0, help="只入库前 N 份（按 source_id 排序）")
    p.add_argument("--dept", default="", help="只入库某个部门")
    p.add_argument("--concurrency", type=int, default=8, help="并发入库文档数")
    p.add_argument("--startup", action="store_true",
                   help="按启动入库的同一路径（demo_rows(DEMO_CORPUS_PER_DEPT) + DEMO_INGEST_CONCURRENCY）计时")
    p.add_argument("--bench", type=int, default=0, help="入库后测 N 次向量 / BM25 / 混合检索延迟")
    p.add_argument("--use-configured-storage", action="store_true", help="不强制 memory 存储")
    p.add_argument("--quiet", action="store_true", help="不逐篇打印")
    return p.parse_args()


def _fmt_bytes(n: int) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024:
            return f"{n:.1f}{unit}"
        n /= 1024
    return f"{n:.1f}TB"


async def _bench(container, n: int) -> None:
    import numpy as np  # noqa: PLC0415

    from app.retrieval.hybrid import HybridRetriever  # noqa: PLC0415
    from app.retrieval.reranker import HeuristicReranker  # noqa: PLC0415

    chunks = await container.store.list_active_chunks()
    if not chunks:
        print("[bench] 无 chunk，跳过")
        return
    rng = np.random.default_rng(0)
    picks = [chunks[i] for i in rng.choice(len(chunks), size=min(n, len(chunks)), replace=False)]
    queries = [" ".join(c["content"].split()[:12]) for c in picks]
    # 查询向量取自缓存（真实向量）；未命中时现场请求一次网关
    qvecs = await container.embeddings.embed(queries, cache_write=False)
    vs, bm25 = container.vector_store, container.bm25
    depts = sorted({c["dept_id"] for c in chunks})

    def pct(xs: list[float]) -> str:
        a = np.array(xs) * 1000
        return f"p50={np.percentile(a, 50):.2f}ms p95={np.percentile(a, 95):.2f}ms max={a.max():.2f}ms"

    t_vec, t_vec_dept, t_bm25, t_hybrid, self_hit = [], [], [], [], 0
    hybrid = HybridRetriever(bm25=bm25, vector_store=vs, reranker=HeuristicReranker(), top_k=5)
    for i, (q, v) in enumerate(zip(queries, qvecs)):
        t0 = time.perf_counter()
        hits = await vs.search(v, top_k=20)
        t_vec.append(time.perf_counter() - t0)
        self_hit += any(h["doc_id"] == picks[i]["doc_id"] for h in hits[:5])
        t0 = time.perf_counter()
        await vs.search(v, top_k=20, dept_id=depts[i % len(depts)])
        t_vec_dept.append(time.perf_counter() - t0)
        t0 = time.perf_counter()
        bm25.search(q, top_k=20)
        t_bm25.append(time.perf_counter() - t0)
        t0 = time.perf_counter()
        await hybrid.retrieve(q, v)
        t_hybrid.append(time.perf_counter() - t0)
    print(f"[bench] 向量规模 {await vs.count()} × {len(qvecs[0])} 维，{len(queries)} 次查询")
    print(f"[bench] 向量 top20（全库）     {pct(t_vec)}")
    print(f"[bench] 向量 top20（部门过滤） {pct(t_vec_dept)}")
    print(f"[bench] BM25 top20             {pct(t_bm25)}")
    print(f"[bench] 混合检索（BM25+向量+启发式重排） {pct(t_hybrid)}")
    print(f"[bench] 自检：用 chunk 前 12 词检索，原文档进入向量 top5 的比例 {self_hit}/{len(queries)}")


async def main(args: argparse.Namespace) -> int:
    if not args.use_configured_storage:
        os.environ["STORAGE_MODE"] = "memory"
        os.environ["VECTOR_BACKEND"] = "memory"
    os.environ.setdefault("PI_AGENT_ENABLED", "false")

    from app.config import get_settings  # noqa: PLC0415
    from app.deps import build_container  # noqa: PLC0415
    from scripts.ingest_corpus import demo_rows, ingest_rows, load_manifest  # noqa: PLC0415

    settings = get_settings()
    container = build_container(settings)
    if container.mongo is not None and settings.storage_mode == "mongo":
        await container.mongo.connect()
    cache = container.index_cache
    emb = container.embeddings
    if emb.provider != "relay" or not settings.relay_api_key:
        print(f"[warn] embedding_provider={emb.provider} / relay key 未配置：向量为 hash 回退，不会写入缓存")
    if cache is None:
        print("[warn] 入库缓存未启用（INDEX_CACHE_ENABLED=false 或打开失败）")

    if args.startup:
        rows = demo_rows(settings.demo_corpus_per_dept)
        concurrency = settings.demo_ingest_concurrency
    else:
        rows = load_manifest(args.dept, args.limit)
        concurrency = args.concurrency
    total = len(rows)
    print(f"待入库 {total} 份文档，并发 {concurrency}，embedding={emb.model}，cache={cache.path if cache else None}",
          flush=True)
    if cache is not None:
        print(f"缓存现有条目: {cache.counts()}", flush=True)

    started = time.perf_counter()
    done = 0
    report_every = 1 if args.limit and args.limit <= 50 else 25

    def on_done(row, status, stats) -> None:
        nonlocal done
        done += 1
        if done % report_every == 0 or done == total:
            el = time.perf_counter() - started
            rate = done / el if el else 0.0
            eta = (total - done) / rate if rate else 0.0
            meta_stats = dict(container.indexer.metadata_extractor.stats) if container.indexer.metadata_extractor else {}
            print(f"[{done}/{total}] {el:.0f}s eta {eta:.0f}s | docs {stats} | 向量 {dict(emb.stats)} | 元数据 {meta_stats}",
                  flush=True)

    # 事件循环卡顿监测：后台入库期间 HTTP 请求最坏要等多久才能被调度
    lags: list[float] = []

    async def lag_probe() -> None:
        while True:
            t0 = time.perf_counter()
            await asyncio.sleep(0.05)
            lags.append(time.perf_counter() - t0 - 0.05)

    probe = asyncio.create_task(lag_probe())
    stats = await ingest_rows(container, rows, verbose=not args.quiet, concurrency=concurrency, on_done=on_done)
    elapsed = time.perf_counter() - started
    probe.cancel()

    meta_stats = dict(container.indexer.metadata_extractor.stats) if container.indexer.metadata_extractor else {}
    print("=" * 72)
    print(f"文档: ok={stats['ok']} duplicate={stats['duplicate']} fail={stats['fail']} / {total}")
    print(f"chunks: {stats['chunks']}（向量库 {await container.vector_store.count()} 条）")
    print(f"向量: 缓存命中 {emb.stats.get('cache_hit', 0)}，网关请求 {emb.stats.get('remote', 0)}，"
          f"hash 回退 {emb.stats.get('fallback', 0)}（回退向量未写缓存，重跑会重试）")
    print(f"元数据: 缓存命中 {meta_stats.get('cache_hit', 0)}，LLM 请求 {meta_stats.get('remote', 0)}，"
          f"失败用默认值 {meta_stats.get('fallback', 0)}")
    print(f"用时: {elapsed:.1f}s（{elapsed / max(total, 1):.2f}s/篇）")
    if lags:
        lags.sort()
        print(f"事件循环卡顿: p50={lags[len(lags) // 2] * 1000:.0f}ms p99={lags[int(len(lags) * 0.99)] * 1000:.0f}ms "
              f"max={lags[-1] * 1000:.0f}ms（{len(lags)} 次采样）")
    if cache is not None:
        print(f"缓存: {cache.counts()}，磁盘 {_fmt_bytes(cache.disk_bytes())}（{cache.path}）")

    if args.bench:
        await _bench(container, args.bench)

    if container.mongo is not None and settings.storage_mode == "mongo":
        await container.mongo.close()
    if cache is not None:
        cache.close()
    return 0 if stats["fail"] == 0 else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main(_parse())))
