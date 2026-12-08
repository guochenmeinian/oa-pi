"""API：pi 回调接口的鉴权与路由。"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.agent.episode import ACTIVE


@pytest.fixture
def client(monkeypatch, tmp_path):
    from app import main
    monkeypatch.setattr(main.settings, "internal_api_token", "secret")
    monkeypatch.setattr(main.store, "root", tmp_path)
    monkeypatch.setattr(main.store, "index", tmp_path / "index.jsonl")
    with TestClient(main.app) as c:
        yield c


def test_health(client):
    assert client.get("/health").json()["status"] == "ok"


def test_internal_tool_requires_token(client):
    r = client.post("/api/v1/internal/tools/x", json={"run_id": "r1"}, headers={"X-Internal-Token": "wrong"})
    assert r.status_code == 401


def test_internal_tool_routes_to_active_episode(client):
    class Ep:
        async def call_tool(self, name, args, turn=0):
            return {"ok": name == "good", "text": f"{name}:{args}"}

    ACTIVE["r1"] = Ep()
    try:
        h = {"X-Internal-Token": "secret"}
        ok = client.post("/api/v1/internal/tools/good", json={"run_id": "r1", "arguments": {"a": 1}}, headers=h)
        assert ok.json()["data"]["result"] == "good:{'a': 1}"
        bad = client.post("/api/v1/internal/tools/bad", json={"run_id": "r1"}, headers=h)
        assert bad.json()["data"]["result"].startswith("ERROR: ")
        assert client.post("/api/v1/internal/tools/good", json={"run_id": "nope"}, headers=h).status_code == 404
    finally:
        ACTIVE.pop("r1", None)
