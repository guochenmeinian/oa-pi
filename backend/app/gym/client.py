"""EnterpriseOps-Gym 环境客户端：每道题一个独立数据库，工具走 MCP，判分走 SQL。

一个 gym 服务（容器）= 一个领域的 MCP server，它对外有三类接口：
  POST /api/seed-database     用 SQL 快照建一个新库，返回 database_id（我们自己生成 id）
  POST /api/sql-runner        在某个库上执行 SQL（判分用，Agent 看不到）
  POST /mcp                   JSON-RPC：initialize / tools/list / tools/call；请求头 x-database-id 决定作用于哪个库

上下文（用户身份）放在请求头里：gym_servers_config.context 的每个键都作为 x-* 头发出去，例如
x-hr-token-access: hr_token_sarah_chen_001。
"""
from __future__ import annotations

import json
import random
import string
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

import httpx


def _headers(context: dict[str, Any] | None) -> dict[str, str]:
    out = {}
    for k, v in (context or {}).items():
        key = k if k.lower().startswith("x-") else f"x-{k.lower().replace('_', '-')}"
        out[key] = str(v)
    return out


def new_database_id() -> str:
    return f"db_{int(time.time() * 1000)}_{''.join(random.choices(string.ascii_lowercase + string.digits, k=9))}"


@dataclass
class GymServer:
    """一个领域的 gym 服务 + 本题的库。"""
    name: str                     # mcp_server_name，例如 sn-hr-internal
    url: str                      # http://localhost:8008
    seed_file: Optional[Path] = None
    context: dict[str, Any] = field(default_factory=dict)
    database_id: str = ""
    mcp_endpoint: str = "/mcp"
    _session: str = ""
    _rpc_id: int = 0

    # ------------------------------------------------------------------ 库
    async def seed(self, http: httpx.AsyncClient) -> str:
        sql = self.seed_file.read_text(encoding="utf-8") if self.seed_file else ""
        self.database_id = new_database_id()
        resp = await http.post(f"{self.url}/api/seed-database", timeout=1200, json={
            "database_id": self.database_id, "name": f"oa-gym {self.database_id}",
            "description": f"seeded from {self.seed_file.name if self.seed_file else 'sample'}", "sql_content": sql})
        resp.raise_for_status()
        return self.database_id

    async def drop(self, http: httpx.AsyncClient) -> None:
        if self.database_id:
            try:
                await http.request("DELETE", f"{self.url}/api/delete-database", json={"database_id": self.database_id},
                                   timeout=30)
            except httpx.HTTPError:
                pass

    async def sql(self, http: httpx.AsyncClient, query: str) -> Any:
        """执行 SQL，按官方 verifier 的规则取值：单行单列 → 标量，单行 → dict，多行 → list。"""
        resp = await http.post(f"{self.url}/api/sql-runner", timeout=30,
                               json={"query": query, "database_id": self.database_id},
                               headers={"x-database-id": self.database_id, **_headers(self.context)})
        resp.raise_for_status()
        return extract_value(resp.json())

    # ------------------------------------------------------------------ MCP
    async def _rpc(self, http: httpx.AsyncClient, method: str, params: dict[str, Any] | None = None,
                   notify: bool = False) -> Any:
        payload: dict[str, Any] = {"jsonrpc": "2.0", "method": method, "params": params or {}}
        if not notify:
            self._rpc_id += 1
            payload["id"] = self._rpc_id
        headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
                   "x-database-id": self.database_id, **_headers(self.context)}
        if self._session:
            headers["mcp-session-id"] = self._session
        resp = await http.post(f"{self.url}{self.mcp_endpoint}", json=payload, headers=headers, timeout=120)
        resp.raise_for_status()
        self._session = resp.headers.get("mcp-session-id", self._session)
        if notify:
            return None
        body = _parse_rpc(resp.text)
        if body.get("error"):
            raise RuntimeError(f"MCP {method} error: {body['error']}")
        return body.get("result")

    async def initialize(self, http: httpx.AsyncClient) -> None:
        await self._rpc(http, "initialize", {"protocolVersion": "2024-11-05", "capabilities": {},
                                             "clientInfo": {"name": "oa-gym", "version": "0.1"}})
        await self._rpc(http, "notifications/initialized", notify=True)

    async def list_tools(self, http: httpx.AsyncClient) -> list[dict[str, Any]]:
        return (await self._rpc(http, "tools/list")).get("tools", [])

    async def call_tool(self, http: httpx.AsyncClient, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        """返回 {"ok": bool, "text": str}；工具自身的业务错误（isError）不抛异常，交给模型处理。"""
        result = await self._rpc(http, "tools/call", {"name": name, "arguments": arguments or {}})
        text = "\n".join(c.get("text", "") for c in (result or {}).get("content", []) if c.get("type") == "text")
        return {"ok": not (result or {}).get("isError"), "text": text}


def _parse_rpc(text: str) -> dict[str, Any]:
    """MCP 的 Streamable HTTP 可能回 JSON，也可能回 SSE（data: {...}）。"""
    text = text.strip()
    if text.startswith("{"):
        return json.loads(text)
    for line in reversed(text.splitlines()):
        if line.startswith("data:"):
            return json.loads(line[5:].strip())
    raise ValueError(f"unexpected MCP response: {text[:200]}")


def extract_value(api_result: Any) -> Any:
    """与官方 benchmark/verifier.py::_extract_value_from_sql_result 一致的取值规则。"""
    if not isinstance(api_result, dict):
        return api_result
    for key in ("data", "rows"):
        if key in api_result:
            rows = api_result[key]
            if isinstance(rows, list) and len(rows) == 1:
                row = rows[0]
                if isinstance(row, dict) and len(row) == 1:
                    return next(iter(row.values()))
                if isinstance(row, list) and len(row) == 1:
                    return row[0]
                return row
            return rows
    if "result" in api_result:
        return api_result["result"]
    return api_result


def compare(actual: Any, expected: Any, how: str, *, lenient: bool = False) -> bool:
    """官方是严格比较（1 != "1"）。lenient=True 时把数字字符串当数字比，用来发现期望值类型写错的检查。"""
    if lenient:
        actual, expected = _num(actual), _num(expected)
    try:
        if how == "equals":
            return actual == expected
        if how == "greater_than":
            return actual > expected
        if how == "less_than":
            return actual < expected
        if how == "contains":
            return str(expected) in str(actual)
    except TypeError:
        return False
    return False


def _num(v: Any) -> Any:
    if isinstance(v, str):
        try:
            return float(v) if "." in v else int(v)
        except ValueError:
            return v
    return v
