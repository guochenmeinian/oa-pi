"""EnterpriseOps-Gym 题目：加载、构造环境、判分。

题目由 scripts/gym_import.py 从 HF parquet 转成 data/gym/tasks/<mode>/<domain>.jsonl；
种子库在 data/gym/dbs/<domain>/dbs/*.sql。字段与官方数据集一致：
  task_id, domain, system_prompt, user_prompt, selected_tools, restricted_tools,
  gym_servers_config[{mcp_server_name, mcp_server_url, seed_database_file, context}], verifiers[...]
"""
from __future__ import annotations

import base64
import json
import os
import re
from collections import Counter
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any, Optional
from urllib.parse import urlparse

import httpx

from app.config import DATA_DIR
from app.gym.client import GymServer, compare

GYM_DIR = DATA_DIR / "gym"
DOMAINS = ["hr", "itsm", "csm", "email", "calendar", "drive", "teams", "hybrid"]
MODES = ["oracle", "plus_5_tools", "plus_10_tools", "plus_15_tools"]


@dataclass
class Task:
    task_id: str
    domain: str
    system_prompt: str
    user_prompt: str
    selected_tools: list[str]
    restricted_tools: list[str]
    servers: list[dict[str, Any]]
    verifiers: list[dict[str, Any]]
    flags: list[str] = field(default_factory=list)   # 质检标记，见 scripts/gym_preflight.py

    @classmethod
    def from_row(cls, r: dict[str, Any]) -> "Task":
        load = lambda v: json.loads(v) if isinstance(v, str) else (v or [])  # noqa: E731
        return cls(r["task_id"], r["domain"], r["system_prompt"], r["user_prompt"], list(load(r["selected_tools"])),
                   list(load(r["restricted_tools"])), list(load(r["gym_servers_config"])), list(load(r["verifiers"])),
                   list(r.get("flags") or []))


@lru_cache(maxsize=None)
def load_tasks(mode: str = "oracle") -> dict[str, Task]:
    out: dict[str, Task] = {}
    for path in sorted((GYM_DIR / "tasks" / mode).glob("*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                t = Task.from_row(json.loads(line))
                out[t.task_id] = t
    flags = GYM_DIR / "task_flags.json"
    if flags.exists():
        for tid, fl in json.loads(flags.read_text(encoding="utf-8")).items():
            if tid in out:
                out[tid].flags = fl
    return out


def server_url(name: str, configured: str) -> str:
    """题目里写的是 localhost:<port>。后端跑在容器里时用 GYM_HOST 换成宿主机地址，GYM_URL_<NAME> 可单独覆盖。"""
    env = os.environ.get("GYM_URL_" + name.upper().replace("-", "_"))
    if env:
        return env.rstrip("/")
    host = os.environ.get("GYM_HOST")
    if not host:
        return configured.rstrip("/")
    u = urlparse(configured)
    return f"{u.scheme}://{host}:{u.port}"


def build_servers(task: Task) -> list[GymServer]:
    return [GymServer(name=c["mcp_server_name"], url=server_url(c["mcp_server_name"], c["mcp_server_url"]),
                      seed_file=(GYM_DIR / "dbs" / c["seed_database_file"]) if c.get("seed_database_file") else None,
                      context=c.get("context") or {}) for c in task.servers]


@dataclass
class Check:
    name: str
    passed: bool
    expected: Any
    actual: Any
    how: str
    lenient_passed: bool = False   # 把 "1" 当 1 比较时是否通过（官方严格比较）
    error: str = ""

    def to_dict(self) -> dict[str, Any]:
        return self.__dict__.copy()


async def run_verifiers(http: httpx.AsyncClient, task: Task, servers: list[GymServer]) -> list[Check]:
    by_name = {s.name: s for s in servers}
    out: list[Check] = []
    for v in task.verifiers:
        cfg = v.get("validation_config") or {}
        if v.get("verifier_type") != "database_state":
            out.append(Check(v.get("name", ""), False, None, None, "", error=f"unsupported {v.get('verifier_type')}"))
            continue
        srv = by_name.get(v.get("gym_name") or "") or servers[0]
        how, exp = cfg.get("comparison_type", "equals"), cfg.get("expected_value")
        try:
            actual = await srv.sql(http, cfg["query"])
            out.append(Check(v.get("name", ""), compare(actual, exp, how), exp, actual, how,
                             lenient_passed=compare(actual, exp, how, lenient=True)))
        except Exception as exc:  # noqa: BLE001
            out.append(Check(v.get("name", ""), False, exp, None, how, error=f"{type(exc).__name__}: {exc}"[:300]))
    return out


def get_task(task_id: str, mode: str = "oracle") -> Optional[Task]:
    return load_tasks(mode).get(task_id)


def known_servers(mode: str = "oracle") -> dict[str, str]:
    """题目里出现过的所有 gym 服务：名字 → 地址（已应用 GYM_URL_* / GYM_HOST 覆盖）。"""
    out: dict[str, str] = {}
    for t in load_tasks(mode).values():
        for c in t.servers:
            out.setdefault(c["mcp_server_name"], server_url(c["mcp_server_name"], c["mcp_server_url"]))
    return dict(sorted(out.items()))


_INSERT = re.compile(r'INSERT\s+INTO\s+[`"]?(\w+)[`"]?', re.I)


@lru_cache(maxsize=None)
def seed_tables(seed_file: str) -> tuple[tuple[str, int], ...]:
    """种子 SQL 里每张表插了多少行（多行 INSERT：每行以 "(" 开头），按行数从多到少。"""
    path = GYM_DIR / "dbs" / seed_file if seed_file else None
    if not path or not path.exists():
        return ()
    rows: Counter[str] = Counter()
    table = ""
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        m = _INSERT.match(line.strip())
        if m:
            table = m.group(1)
            rows[table] += 0
            values = line[line.upper().find("VALUES") + 6:] if "VALUES" in line.upper() else ""
            if values.strip().startswith("("):
                rows[table] += 1
        elif table and line.lstrip().startswith("("):
            rows[table] += 1
    return tuple(rows.most_common())


_EMAIL_KEYS = ("x-user-email", "primary_email", "email")


def user_of(c: dict[str, Any]) -> Optional[dict[str, str]]:
    """题目里这个服务以谁的身份操作：优先 user_info（name / email），其次 context 里的邮箱，再其次 JWT 载荷。
    都没有（只有不透明 token）就返回 None，不去猜。"""
    info = c.get("user_info") if isinstance(c.get("user_info"), dict) else {}
    ctx = {k.strip().lower(): v for k, v in (c.get("context") or {}).items()}
    name, email = str(info.get("name") or ""), str(info.get("email") or "")
    email = email or next((str(ctx[k]) for k in _EMAIL_KEYS if ctx.get(k)), "")
    if not (name or email):
        for v in ctx.values():
            parts = str(v).split(".")
            if len(parts) == 3 and parts[0].startswith("eyJ"):
                try:
                    claims = json.loads(base64.urlsafe_b64decode(parts[1] + "=="))
                except ValueError:
                    continue
                name, email = str(claims.get("name") or ""), str(claims.get("email") or "")
                if name or email:
                    break
    return {"name": name, "email": email} if name or email else None


def task_user(t: Task) -> Optional[dict[str, str]]:
    return next((u for c in t.servers if (u := user_of(c))), None)


def seed_name(c: dict[str, Any]) -> str:
    return (c.get("seed_database_file") or "").rsplit("/", 1)[-1].removesuffix(".sql")


def task_detail(t: Task) -> dict[str, Any]:
    """题目的全部原始字段，外加每个服务种子库的表和行数、各 mode 下给模型的工具数。"""
    servers = [{"server": c["mcp_server_name"], "url": c.get("mcp_server_url", ""),
                "seed_database_file": c.get("seed_database_file") or "", "context": c.get("context") or {},
                "user_info": c.get("user_info") or None, "user": user_of(c),
                "table_rows": [{"table": n, "rows": r} for n, r in seed_tables(c.get("seed_database_file") or "")]}
               for c in t.servers]
    verifiers = []
    for v in t.verifiers:
        cfg = v.get("validation_config") or {}
        verifiers.append({"name": v.get("name"), "server": v.get("gym_name") or "", "type": v.get("verifier_type"),
                          "query": cfg.get("query"), "expected": cfg.get("expected_value"),
                          "how": cfg.get("comparison_type")})
    modes = {m: len(mt.selected_tools) for m in MODES if (mt := get_task(t.task_id, m))}
    return {"task_id": t.task_id, "domain": t.domain, "system_prompt": t.system_prompt, "user_prompt": t.user_prompt,
            "selected_tools": t.selected_tools, "restricted_tools": t.restricted_tools, "flags": t.flags,
            "servers": servers, "verifiers": verifiers, "modes": modes}
