"""入库持久化缓存（SQLite，默认 data/index/cache.sqlite3）。

两类条目：
- embeddings：key = sha1(model + dims + text) → float16 向量（3072 维约 6KB/条）
- llm_json  ：(kind, key) → JSON，缓存入库阶段每文档的 LLM 调用（元数据抽取、冲突判定）

设计要点：
- 只缓存“真实结果”：hash 回退向量、LLM 失败后的默认值由调用方负责不写入。
- 单连接 + 线程锁，WAL 模式；每次 put 是一个事务，构建中途崩溃不会留下半条记录。
- 多进程同时打开也安全（SQLite 文件锁 + busy timeout）。
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
from collections import Counter
from pathlib import Path
from typing import Any, Iterable, Optional, Union

import numpy as np

from app.utils.logging import get_logger

logger = get_logger(__name__)

DEFAULT_FILENAME = "cache.sqlite3"
_IN_CHUNK = 500  # SQLite 变量上限保守取值


def sha1(*parts: str) -> str:
    h = hashlib.sha1()
    for p in parts:
        h.update(p.encode("utf-8"))
        h.update(b"\x1f")
    return h.hexdigest()


class IndexCache:
    def __init__(self, path: Union[str, Path]) -> None:
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.path, timeout=30.0, check_same_thread=False, isolation_level=None)
        with self._lock:
            if self.path != ":memory:":
                self._conn.execute("PRAGMA journal_mode=WAL")
                self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.execute(
                "CREATE TABLE IF NOT EXISTS embeddings (key TEXT PRIMARY KEY, dim INTEGER NOT NULL, vec BLOB NOT NULL)"
            )
            self._conn.execute(
                "CREATE TABLE IF NOT EXISTS llm_json (kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, "
                "PRIMARY KEY (kind, key))"
            )
        self.stats: Counter = Counter()

    # ---------- embeddings ----------
    @staticmethod
    def embedding_key(model: str, dim: int, text: str) -> str:
        return sha1(model, str(dim), text)

    def get_embeddings(self, keys: Iterable[str]) -> dict[str, list[float]]:
        keys = list(dict.fromkeys(keys))
        out: dict[str, list[float]] = {}
        with self._lock:
            for i in range(0, len(keys), _IN_CHUNK):
                part = keys[i : i + _IN_CHUNK]
                rows = self._conn.execute(
                    f"SELECT key, vec FROM embeddings WHERE key IN ({','.join('?' * len(part))})", part
                ).fetchall()
                for key, blob in rows:
                    out[key] = np.frombuffer(blob, dtype=np.float16).astype(np.float32).tolist()
        self.stats["embed_hit"] += len(out)
        self.stats["embed_miss"] += len(keys) - len(out)
        return out

    def put_embeddings(self, items: list[tuple[str, list[float]]]) -> None:
        if not items:
            return
        rows = []
        for key, vec in items:
            arr = np.asarray(vec, dtype=np.float32)
            rows.append((key, int(arr.shape[0]), arr.astype(np.float16).tobytes()))
        with self._lock:
            self._conn.execute("BEGIN")
            try:
                self._conn.executemany("INSERT OR REPLACE INTO embeddings (key, dim, vec) VALUES (?, ?, ?)", rows)
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise
        self.stats["embed_put"] += len(rows)

    # ---------- per-doc LLM JSON ----------
    def get_json(self, kind: str, key: str) -> Optional[Any]:
        with self._lock:
            row = self._conn.execute("SELECT value FROM llm_json WHERE kind = ? AND key = ?", (kind, key)).fetchone()
        self.stats[f"{kind}_hit" if row else f"{kind}_miss"] += 1
        return json.loads(row[0]) if row else None

    def put_json(self, kind: str, key: str, value: Any) -> None:
        payload = json.dumps(value, ensure_ascii=False)
        with self._lock:
            self._conn.execute("INSERT OR REPLACE INTO llm_json (kind, key, value) VALUES (?, ?, ?)", (kind, key, payload))
        self.stats[f"{kind}_put"] += 1

    # ---------- misc ----------
    def counts(self) -> dict[str, int]:
        with self._lock:
            n_emb = self._conn.execute("SELECT COUNT(*) FROM embeddings").fetchone()[0]
            kinds = self._conn.execute("SELECT kind, COUNT(*) FROM llm_json GROUP BY kind").fetchall()
        return {"embeddings": n_emb, **{f"llm_json:{k}": n for k, n in kinds}}

    def disk_bytes(self) -> int:
        if self.path == ":memory:":
            return 0
        return sum(p.stat().st_size for p in Path(self.path).parent.glob(Path(self.path).name + "*") if p.is_file())

    def close(self) -> None:
        with self._lock:
            self._conn.close()


def default_cache_dir() -> Path:
    """repo 根目录下的 data/index（backend/app/storage/index_cache.py → parents[3]）。"""
    return Path(__file__).resolve().parents[3] / "data" / "index"


def build_index_cache(settings) -> Optional[IndexCache]:
    if not getattr(settings, "index_cache_enabled", True):
        return None
    directory = Path(settings.index_cache_dir) if getattr(settings, "index_cache_dir", "") else default_cache_dir()
    try:
        return IndexCache(directory / DEFAULT_FILENAME)
    except Exception as exc:  # noqa: BLE001 - 缓存不可用不应阻断启动
        logger.warning("入库缓存不可用(%s)，将每次重新计算向量 / 元数据", exc)
        return None
