"""判分取值与比较：必须和官方 verifier 的口径一致，否则分数不可比。"""
from __future__ import annotations

import pytest

from app.gym.client import GymServer, _headers, _parse_rpc, compare, extract_value
from tests.fakes import FakeGym


def test_extract_value_follows_official_rules():
    assert extract_value({"data": [{"count": 3}]}) == 3                      # 单行单列 → 标量
    assert extract_value({"data": [{"a": 1, "b": 2}]}) == {"a": 1, "b": 2}   # 单行多列 → dict
    assert extract_value({"data": [{"a": 1}, {"a": 2}]}) == [{"a": 1}, {"a": 2}]
    assert extract_value({"rows": [[7]]}) == 7
    assert extract_value({"data": []}) == []
    assert extract_value({"result": "x"}) == "x"


def test_compare_is_strict_like_official():
    assert compare(1, 1, "equals")
    assert not compare(1, "1", "equals")                 # 官方严格：类型不同就不等
    assert compare(1, "1", "equals", lenient=True)       # 宽松比较只用来发现坏题
    assert compare(5, 3, "greater_than") and compare(2, 3, "less_than")
    assert compare("ticket VPN down", "VPN", "contains")
    assert not compare(None, 3, "greater_than")          # None > 3 是 TypeError → False
    assert not compare(1, 1, "weird")


def test_context_becomes_x_headers():
    assert _headers({"hr_token_access": "t1", "x-custom": "v"}) == {"x-hr-token-access": "t1", "x-custom": "v"}


def test_parse_rpc_json_and_sse():
    assert _parse_rpc('{"id": 1, "result": {}}')["id"] == 1
    assert _parse_rpc('event: message\ndata: {"id": 2, "result": {}}\n\n')["id"] == 2
    with pytest.raises(ValueError):
        _parse_rpc("<html>")


@pytest.mark.parametrize("sse", [False, True])
async def test_server_roundtrip(sse):
    gym = FakeGym(sse=sse)
    srv = GymServer(name="gym-itsm-mcp", url="http://fake", context={"itsm_token": "tok"})
    async with gym.client() as http:
        db = await srv.seed(http)
        await srv.initialize(http)
        assert [t["name"] for t in await srv.list_tools(http)] == ["create_ticket", "Delete-All"]
        assert (await srv.call_tool(http, "create_ticket", {"title": "a"}))["ok"]
        bad = await srv.call_tool(http, "create_ticket", {})
        assert not bad["ok"] and "required" in bad["text"]
        assert await srv.sql(http, "SELECT 1") == 1
        await srv.drop(http)
    assert gym.dropped == [db]
    # 每个 MCP 请求都带上了库 id、用户上下文和会话 id
    last = gym.headers_seen[-1]
    assert last["x-database-id"] == db and last["x-itsm-token"] == "tok" and last["mcp-session-id"] == "s1"
