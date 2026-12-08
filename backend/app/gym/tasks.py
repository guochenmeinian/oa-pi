"""EnterpriseOps-Gym 题目：加载、构造环境、判分。

题目由 scripts/gym_import.py 从 HF parquet 转成 data/gym/tasks/<mode>/<domain>.jsonl；
种子库在 data/gym/dbs/<domain>/dbs/*.sql。字段与官方数据集一致：
  task_id, domain, system_prompt, user_prompt, selected_tools, restricted_tools,
  gym_servers_config[{mcp_server_name, mcp_server_url, seed_database_file, context}], verifiers[...]
"""
from __future__ import annotations

import base64
import hashlib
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


@dataclass
class Environment:
    """对话用的环境：一组 gym 服务各自的种子库和用户身份，取自题目里出现过的配置。

    同一领域里很多题共用一套（hr 的 102 题里 50 题用同一个库和身份）。领域规则取这些题里最常见的 system_prompt。
    """
    env_id: str
    domain: str
    servers: list[dict[str, Any]]
    system_prompt: str
    task_ids: list[str]

    def as_task(self) -> Task:
        """包成一道没有指令、不限工具、没有检查的“题”，交给 Episode 建库和发现工具。"""
        return Task(f"env:{self.env_id}", self.domain, self.system_prompt, "", [], [], self.servers, [])

    def public(self) -> dict[str, Any]:
        return {"env_id": self.env_id, "domain": self.domain, "tasks": len(self.task_ids),
                "servers": [{"server": c["mcp_server_name"],
                             "seed": (c.get("seed_database_file") or "").rsplit("/", 1)[-1].removesuffix(".sql"),
                             "identity": identity(c.get("context") or {})} for c in self.servers]}


def identity(context: dict[str, Any]) -> str:
    """请求头里能看懂的身份：邮箱、用户 id；只有 token 时显示 token 开头。"""
    for k in ("primary_email", "x-user-email", "user_id"):
        if context.get(k):
            return str(context[k])
    for v in context.values():
        s = str(v)
        if s.count(".") == 2 and s.startswith("eyJ"):   # JWT：取载荷里的邮箱 / 名字 / sub
            try:
                claims = json.loads(base64.urlsafe_b64decode(s.split(".")[1] + "=="))
                return str(claims.get("email") or claims.get("name") or claims.get("sub") or "")
            except ValueError:
                pass
        m = re.search(r"(?:token|tok)_([a-z]+(?:_[a-z]+)?)", s)
        if m:
            return m.group(1)
    return next((str(v)[:16] + "…" for v in context.values()), "")


@lru_cache(maxsize=None)
def environments(mode: str = "oracle") -> dict[str, Environment]:
    groups: dict[str, list[Task]] = {}
    for t in sorted(load_tasks(mode).values(), key=lambda t: t.task_id):
        key = json.dumps([[c["mcp_server_name"], c.get("seed_database_file"), c.get("context")] for c in t.servers],
                         sort_keys=True)
        groups.setdefault(f"{t.domain}|{key}", []).append(t)
    out: dict[str, Environment] = {}
    for key, ts in groups.items():
        env_id = hashlib.sha1(key.encode()).hexdigest()[:10]
        prompt = Counter(t.system_prompt for t in ts).most_common(1)[0][0]
        out[env_id] = Environment(env_id, ts[0].domain, ts[0].servers, prompt, [t.task_id for t in ts])
    return dict(sorted(out.items(), key=lambda kv: (DOMAINS.index(kv[1].domain) if kv[1].domain in DOMAINS else 99,
                                                    -len(kv[1].task_ids))))
