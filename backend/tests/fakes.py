"""测试替身：一个内存里的假 gym 服务（httpx.MockTransport）和一个按剧本运行的假 pi。"""
from __future__ import annotations

import json
from typing import Any

import httpx

from app.agent.episode import ACTIVE
from app.agent.pi import PiResult
from app.gym.tasks import Task
from app.llm import ModelOption


class FakeGym:
    """模拟一个领域服务：建库、MCP（initialize / tools/list / tools/call）、SQL runner、删库。

    每个库只有一个计数器 tickets；工具 create_ticket 让它 +1，判分 SQL 读它。
    """

    TOOLS = [
        {"name": "create_ticket", "description": "Create a ticket", "inputSchema": {
            "type": "object", "properties": {"title": {"type": "string"}}, "required": ["title"]}},
        {"name": "Delete-All", "description": "Dangerous", "inputSchema": {"type": "object", "properties": {}}},
    ]

    def __init__(self, sse: bool = False) -> None:
        self.dbs: dict[str, dict[str, Any]] = {}
        self.dropped: list[str] = []
        self.headers_seen: list[dict[str, str]] = []
        self.sse = sse

    def handler(self, req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content or b"{}")
        path = req.url.path
        if path == "/api/seed-database":
            self.dbs[body["database_id"]] = {"tickets": 0, "titles": []}
            return httpx.Response(200, json={"ok": True})
        if path == "/api/delete-database":
            self.dropped.append(body["database_id"])
            self.dbs.pop(body["database_id"], None)
            return httpx.Response(200, json={"ok": True})
        if path == "/api/sql-runner":
            db = self.dbs[body["database_id"]]
            if "bad_column" in body["query"]:
                return httpx.Response(500, json={"detail": "no such column"})
            return httpx.Response(200, json={"data": [{"count": db["tickets"]}]})
        if path == "/mcp":
            self.headers_seen.append(dict(req.headers))
            if "id" not in body:
                return httpx.Response(202)
            result = self._rpc(req.headers.get("x-database-id", ""), body["method"], body.get("params") or {})
            msg = {"jsonrpc": "2.0", "id": body["id"], "result": result}
            if self.sse:
                return httpx.Response(200, text=f"event: message\ndata: {json.dumps(msg)}\n\n",
                                      headers={"content-type": "text/event-stream", "mcp-session-id": "s1"})
            return httpx.Response(200, json=msg, headers={"mcp-session-id": "s1"})
        return httpx.Response(404)

    def _rpc(self, db_id: str, method: str, params: dict[str, Any]) -> Any:
        if method == "initialize":
            return {"protocolVersion": "2024-11-05", "capabilities": {}}
        if method == "tools/list":
            return {"tools": self.TOOLS}
        if method == "tools/call":
            if params["name"] != "create_ticket":
                return {"isError": True, "content": [{"type": "text", "text": "not allowed"}]}
            if not params["arguments"].get("title"):
                return {"isError": True, "content": [{"type": "text", "text": "title is required"}]}
            db = self.dbs[db_id]
            db["tickets"] += 1
            db["titles"].append(params["arguments"]["title"])
            return {"content": [{"type": "text", "text": json.dumps({"success": True, "id": db["tickets"]})}]}
        raise AssertionError(method)

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self.handler))


def make_task(expected: Any = 1, how: str = "equals", query: str = "SELECT COUNT(*) AS count FROM tickets") -> Task:
    return Task(
        task_id="task_fake_1", domain="itsm", system_prompt="You are an ITSM agent.",
        user_prompt="Create a ticket titled 'VPN down'.",
        selected_tools=["create_ticket", "Delete-All"], restricted_tools=["Delete-All"],
        servers=[{"mcp_server_name": "gym-itsm-mcp", "mcp_server_url": "http://fake-itsm:8006",
                  "seed_database_file": "", "context": {"itsm_token": "tok_1"}}],
        verifiers=[{"name": "ticket created", "verifier_type": "database_state", "gym_name": "gym-itsm-mcp",
                    "validation_config": {"query": query, "expected_value": expected, "comparison_type": how}}],
    )


MODEL = ModelOption("fake-model", "main", "http://fake-llm", "sk-test", price=(1.0, 0.1, 2.0))
USAGE = {"prompt": 1000, "cache_read": 400, "output": 50}


class FakePi:
    """按剧本跑一轮：剧本里的工具调用像真 pi 一样经 ACTIVE[run_id] 回调到 Episode，最后给出回答。

    script 是若干轮，每轮是一串步骤：("tool", name, args) 或 ("answer", text) 或 ("fail", message)。
    messages 用简化格式 {"role", "text"}，只为验证多轮时 history 原样传回。
    """

    enabled = True

    def __init__(self, script: list[list[tuple]]) -> None:
        self.script = list(script)
        self.seen: list[dict[str, Any]] = []

    async def run_loop(self, *, run_id, system_prompt, prompt, tools, max_steps, timeout, model, history=None,
                       on_event=None):
        self.seen.append({"run_id": run_id, "system_prompt": system_prompt, "prompt": prompt,
                          "tools": [t["name"] for t in tools], "history": list(history or []), "model": model.id})
        ep = ACTIVE[run_id]
        fresh: list[dict[str, Any]] = [{"role": "user", "text": prompt}]
        out = ""
        if on_event:
            on_event({"type": "step_start", "step": 1})
        for step in (self.script.pop(0) if self.script else [("answer", "done")]):
            if step[0] == "fail":
                return PiResult(error=step[1])
            if step[0] == "tool":
                res = await ep.call_tool(step[1], step[2], turn=1)
                fresh.append({"role": "tool", "text": res["text"] if res["ok"] else "ERROR: " + res["text"]})
            else:
                out = step[1]
                fresh.append({"role": "assistant", "text": out})
                if on_event:
                    on_event({"type": "text", "step": 1, "delta": out})
        return PiResult(out, "", [USAGE], fresh, [*(history or []), *fresh])
