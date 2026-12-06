"""Python 控制平面到 pi Agent Runtime 的协议、优先执行与降级测试。"""
from __future__ import annotations

import pytest

from app.config import Settings
from app.harness.agents.answer_agent import AnswerAgent
from app.harness.agents.intent_agent import IntentAgent
from app.harness.agents.query_rewriter import QueryRewriter
from app.harness.agents.verifier_agent import VerifierAgent
from app.harness.base import Answer, Citation
from app.integrations.pi_runtime import PiAgentRuntimeClient
from app.storage.store import MemoryStore


class FakeLLM:
    def __init__(self, json_result=None, text_result="local"):
        self.json_result = json_result or {}
        self.text_result = text_result
        self.calls = 0

    async def complete_json(self, *args, **kwargs):
        self.calls += 1
        return self.json_result

    async def complete(self, *args, **kwargs):
        self.calls += 1
        return self.text_result


class FakePi:
    def __init__(self, json_result=None, text_result=None):
        self.json_result = json_result
        self.text_result = text_result
        self.calls = []

    async def run_json(self, agent_type, system_prompt, prompt, **kwargs):
        self.calls.append((agent_type, kwargs))
        return self.json_result

    async def run_text(self, agent_type, system_prompt, prompt, **kwargs):
        self.calls.append((agent_type, kwargs))
        return self.text_result


@pytest.mark.asyncio
async def test_intent_prefers_pi_without_calling_local_llm():
    store = MemoryStore()
    await store.upsert_department({"_id": "dept_people", "name": "People Group"})
    local = FakeLLM(json_result={"type": "other"})
    pi = FakePi(json_result={
        "type": "deadline_query", "depts": ["dept_people"], "user_role": "employee",
        "entities": {"matter": "parental leave"}, "needs_cross_dept": False, "confidence": 0.9,
    })
    intent = await IntentAgent(local, store, pi, 1.0).infer("How far in advance must I request parental leave?", "eva.rossi")
    assert intent.type == "deadline_query"
    assert intent.depts == ["dept_people"] and intent.user_role == "employee"
    assert local.calls == 0
    assert pi.calls[0][0] == "intent"


@pytest.mark.asyncio
async def test_rewriter_falls_back_to_local_when_pi_unavailable():
    store = MemoryStore()
    local = FakeLLM(json_result={"queries": ["本地改写"]})
    pi = FakePi(json_result=None)
    queries = await QueryRewriter(local, store, pi, 1.0).rewrite("laptop refresh")
    assert queries == ["本地改写"]
    assert local.calls == 1


@pytest.mark.asyncio
async def test_answer_and_verifier_use_pi_outputs():
    store = MemoryStore()
    chunk = {
        "_id": "d1:0", "doc_id": "d1", "dept_id": "dept_finance",
        "chunk_index": 0, "content": "Expense reports must be submitted within 90 days of purchase.", "section_path": [],
    }
    local = FakeLLM(text_result="local answer", json_result={"passed": False})
    pi_answer = FakePi(text_result="Submit expense reports within 90 days of purchase. [来源1]")
    answer = await AnswerAgent(local, store, pi_answer, 5.0).generate("What is the expense report deadline?", [chunk])
    assert answer.content.startswith("Submit expense reports within 90 days")
    assert local.calls == 0

    pi_verify = FakePi(json_result={"passed": True, "score": 0.95, "issues": []})
    verdict = await VerifierAgent(local, pi_verify, 3.0).verify("What is the expense report deadline?", answer, [chunk])
    assert verdict.passed and verdict.score == 0.95
    assert local.calls == 0


def test_pi_runtime_requires_enabled_flag_and_internal_token():
    disabled = PiAgentRuntimeClient(Settings(pi_agent_enabled=False, internal_api_token="token"))
    missing_token = PiAgentRuntimeClient(Settings(pi_agent_enabled=True, internal_api_token=""))
    enabled = PiAgentRuntimeClient(Settings(pi_agent_enabled=True, internal_api_token="token"))
    assert not disabled.enabled
    assert not missing_token.enabled
    assert enabled.enabled


class _FakeResponse:
    def __init__(self, body):
        self._body = body

    def raise_for_status(self):
        return None

    def json(self):
        return self._body


class _FakeHttp:
    def __init__(self, body):
        self.body = body
        self.requests = []

    async def post(self, url, json=None, timeout=None, headers=None):
        self.requests.append({"url": url, "json": json, "headers": headers})
        return _FakeResponse(self.body)


def _enabled_client(body):
    client = PiAgentRuntimeClient(Settings(
        pi_agent_enabled=True, internal_api_token="token", pi_agent_url="http://pi:8100/",
    ))
    client._client = _FakeHttp(body)  # type: ignore[assignment]
    return client


@pytest.mark.asyncio
async def test_pi_run_posts_single_step_agent_protocol():
    client = _enabled_client({"code": 0, "data": {"output": {"queries": ["expense policy deadline"]}}})
    output = await client.run(
        "rewrite", "system", "expense deadline", output_mode="json", timeout_seconds=2.0, trace_id="trace-1",
    )
    assert output == {"queries": ["expense policy deadline"]}
    request = client._client.requests[0]
    assert request["url"] == "http://pi:8100/v1/agent/run"
    assert request["headers"] == {"X-Internal-Token": "token"}
    assert request["json"] == {
        "agentType": "rewrite", "systemPrompt": "system", "prompt": "expense deadline",
        "outputMode": "json", "timeoutMs": 2000, "traceId": "trace-1",
    }
    assert "allowedTools" not in request["json"]


@pytest.mark.asyncio
async def test_pi_run_agent_posts_loop_protocol_and_returns_output():
    client = _enabled_client({"code": 0, "data": {"output": "You have 12 PTO days left. [来源1]"}})
    tools = [{"name": "list_time_off", "description": "List time off", "parameters": {"type": "object"}}]
    messages = [{"role": "user", "content": "How many PTO days do I have left?"}]
    output = await client.run_agent(
        run_id="run-1", system_prompt="You are the OA assistant.", messages=messages,
        tools=tools, max_steps=4, timeout_seconds=30.0,
    )
    assert output == "You have 12 PTO days left. [来源1]"
    request = client._client.requests[0]
    assert request["url"] == "http://pi:8100/v1/agent/loop"
    assert request["json"] == {
        "runId": "run-1", "systemPrompt": "You are the OA assistant.", "messages": messages,
        "tools": tools, "maxSteps": 4, "timeoutMs": 30000,
    }


@pytest.mark.asyncio
async def test_pi_run_agent_returns_none_on_error_or_non_text_output():
    failed = _enabled_client({"code": 1, "message": "model error"})
    assert await failed.run_agent(run_id="r", system_prompt="s", messages=[], tools=[]) is None
    non_text = _enabled_client({"code": 0, "data": {"output": {"answer": "x"}}})
    assert await non_text.run_agent(run_id="r", system_prompt="s", messages=[], tools=[]) is None
