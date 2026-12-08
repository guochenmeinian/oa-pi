"""运行记录：每次运行一个 <run_id>.json（完整轨迹），另有 index.jsonl 存摘要（列表、最近结果、--resume 只读它）。"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Optional

SUMMARY_KEYS = ("run_id", "task_id", "domain", "task_flags", "model", "passed", "checks_passed",
                "checks_total", "tool_calls", "tool_errors", "steps", "ms", "tokens", "cost", "error", "tag",
                "created_at")
RUN_ID = re.compile(r"^[0-9a-f]{32}$")


class RunStore:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.index = root / "index.jsonl"

    def save(self, record: dict[str, Any]) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        (self.root / f"{record['run_id']}.json").write_text(
            json.dumps(record, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
        with self.index.open("a", encoding="utf-8") as f:
            f.write(json.dumps(summary(record), ensure_ascii=False, default=str) + "\n")

    def list(self, task_id: str = "", tag: str = "", limit: int = 50) -> list[dict[str, Any]]:
        """最新的在前。"""
        if not self.index.exists():
            return []
        out = []
        for line in reversed(self.index.read_text(encoding="utf-8").splitlines()):
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if (task_id and r.get("task_id") != task_id) or (tag and r.get("tag") != tag):
                continue
            out.append(r)
            if limit and len(out) >= limit:
                break
        return out

    def latest_by_task(self, tag: str = "") -> dict[str, dict[str, Any]]:
        latest: dict[str, dict[str, Any]] = {}
        for r in self.list(tag=tag, limit=0):
            latest.setdefault(r["task_id"], r)
        return latest

    def get(self, run_id: str) -> Optional[dict[str, Any]]:
        p = self.root / f"{run_id}.json"
        if not RUN_ID.match(run_id) or not p.exists():
            return None
        return json.loads(p.read_text(encoding="utf-8"))


def summary(record: dict[str, Any]) -> dict[str, Any]:
    return {k: record.get(k) for k in SUMMARY_KEYS}
