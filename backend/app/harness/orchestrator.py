"""Orchestrator：总调度，编排一次问答。

  元问题    问候 / 能力 / 身份 → 按用户工具白名单直答（不调模型、不检索）
  Agent 路径（配置了对话模型）
            Python 控制面准备上下文：用户画像、Rules、命中的 Skills、Hook 建议部门、记忆
            → Function-calling Agent 循环（pi 运行时，失败回退 Python 原生循环）
              模型自主调用 search_policies / find_employee / load_skill，加载 skill 后再调业务工具 …
              工具白名单按用户能力生成，数据级权限由 HRService 与文档 ACL 再校验
            → Verifier 用检索证据 + 工具返回核对答案 → 不通过带意见重写一次 → 仍不通过则拒答
  离线路径（未配置对话模型）
            ToolAgent 规则规划查 HR 数据；制度问题走 Intent → Hook → Rewrite → Retrieve → 原文摘录
"""
from __future__ import annotations

import asyncio

import re
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, AsyncIterator, Optional

from app.config import Settings, chat_llm_configured
from app.llm import models as llm_models
from app.harness import agent_runner, toolkit
from app.llm import usage
from app.harness.agent_prompt import agent_intent_type, build_agent_prompt, renumber_citations
from app.harness.base import Intent
from app.harness.agents.answer_agent import REFUSAL, AnswerAgent
from app.harness.agents.dept_router import DeptRouter
from app.harness.agents.feedback_agent import FeedbackAgent
from app.harness.agents.intent_agent import IntentAgent
from app.harness.agents.query_rewriter import QueryRewriter
from app.harness.agents.retrieval_agent import RetrievalAgent
from app.harness.agents.verifier_agent import VerifierAgent
from app.harness.base import Answer, Citation
from app.integrations.dept_agent_client import DepartmentAgentClient
from app.loop.hook_engine import HookEngine
from app.loop.loop_engine import LoopEngine
from app.loop.rule_engine import RuleEngine
from app.loop.skill_executor import SkillExecutor
from app.memory.department import DepartmentMemory
from app.memory.working import WorkingMemory
from app.memory.episodic import EpisodicMemory
from app.memory.organization import OrganizationMemory
from app.memory.context_builder import MemoryContext, MemoryContextBuilder
from app.retrieval.relevance import filter_relevant
from app.skills.registry import visible_skills
from app.oa.context import UserContext
from app.oa.tool_agent import ToolAgent
from app.storage.store import DataStore
from app.utils.logging import get_logger
from app.utils import metrics

logger = get_logger(__name__)

MAX_VERIFY_RETRY = 2
CITE_NUM = re.compile(r"\s*\[\d+\]")
NON_DATA_TOOLS = {"search_policies", "find_employee", "load_skill"}
# 个人 / 业务数据工具：结果来自 HR 与业务系统，而不是手册
DATA_TOOLS = {t.name for t in toolkit.TOOLS if t.scope == "assistant"} - NON_DATA_TOOLS



@dataclass
class AgentContext:
    """一次 agent 运行的输入：系统提示、消息、工具运行上下文，以及给前端"理解问题"阶段的 plan 事件。"""
    run: toolkit.ToolRun
    system: str
    messages: list[dict[str, Any]]
    plan: dict[str, Any]
    suggested: list[str]
    matched_skills: list[dict[str, Any]]
    skill_plan: Any
    memory: MemoryContext


class Orchestrator:
    def __init__(
        self,
        settings: Settings,
        store: DataStore,
        working_memory: WorkingMemory,
        dept_memory: DepartmentMemory,
        episodic_memory: EpisodicMemory,
        memory_context_builder: MemoryContextBuilder,
        organization_memory: OrganizationMemory,
        intent_agent: IntentAgent,
        dept_router: DeptRouter,
        query_rewriter: QueryRewriter,
        retrieval_agent: RetrievalAgent,
        answer_agent: AnswerAgent,
        verifier_agent: VerifierAgent,
        feedback_agent: FeedbackAgent,
        loop_engine: LoopEngine,
        hook_engine: HookEngine,
        rule_engine: RuleEngine,
        skill_executor: SkillExecutor,
        dept_agent_client: Optional[DepartmentAgentClient] = None,
        tool_agent: Optional[ToolAgent] = None,
        pi_runtime: Any = None,
    ) -> None:
        self.settings = settings
        self.store = store
        self.working_memory = working_memory
        self.dept_memory = dept_memory
        self.episodic_memory = episodic_memory
        self.memory_context_builder = memory_context_builder
        self.organization_memory = organization_memory
        self.intent_agent = intent_agent
        self.dept_router = dept_router
        self.query_rewriter = query_rewriter
        self.retrieval_agent = retrieval_agent
        self.answer_agent = answer_agent
        self.verifier_agent = verifier_agent
        self.feedback_agent = feedback_agent
        self.loop_engine = loop_engine
        self.hook_engine = hook_engine
        self.rule_engine = rule_engine
        self.skill_executor = skill_executor
        self.dept_agent_client = dept_agent_client
        self.tool_agent = tool_agent
        self.pi_runtime = pi_runtime
        self.container: Any = None  # 由 build_container 注入，供工具 handler 访问 HR / 检索 / 存储

    async def answer(
        self,
        query: str,
        session_id: str = "",
        user_id: str = "anonymous",
        dept_ids: Optional[list[str]] = None,
        external_memory_context: str = "",
        user_ctx: Optional[UserContext] = None,
    ) -> dict[str, Any]:
        session_id = session_id or uuid.uuid4().hex
        with usage.scope(session_id=session_id, user_id=user_id):  # 这次回答里的所有模型调用都记到这个会话 / 用户
            return await self._answer(query, session_id, user_id, dept_ids, external_memory_context, user_ctx)

    async def _answer(
        self, query: str, session_id: str, user_id: str, dept_ids: Optional[list[str]],
        external_memory_context: str, user_ctx: Optional[UserContext],
    ) -> dict[str, Any]:
        started = time.perf_counter()

        if self.container is not None and chat_llm_configured(self.settings) and not self.settings.dept_id:
            return await self._answer_agentic(query, session_id, user_id, dept_ids, external_memory_context,
                                              user_ctx, started)

        # 离线工具路径：规则规划查个人 / 组织数据
        if self.tool_agent is not None and user_ctx is not None and user_ctx.emp_id:
            plan = await self.tool_agent.plan(query, user_ctx)
            if plan is not None:
                await self.working_memory.append_message(session_id, "user", query)
                await self.episodic_memory.append_event(session_id, user_id, "user_message", query)
                answer = await self.tool_agent.run(plan, user_ctx)
                await self._finalize(session_id, user_id, query, answer, "personal_data", [], started)
                return self._to_response(session_id, answer, [], "personal_data",
                                         route={"type": "tool", "tool": plan.tool, "args": plan.args})
        if user_ctx is not None and user_ctx.prompt_text():
            external_memory_context = "\n".join(t for t in [user_ctx.prompt_text(), external_memory_context] if t)

        # 0. 自动部门路由（用户未指定部门时，由 DeptRouter 匹配最符合的部门）
        route: Optional[dict[str, Any]] = None
        effective_dept_ids = dept_ids
        if self.settings.dept_id:
            if effective_dept_ids and any(d != self.settings.dept_id for d in effective_dept_ids):
                raise PermissionError("部门 Agent 禁止处理其它部门请求")
            effective_dept_ids = [self.settings.dept_id]
        if not effective_dept_ids:
            route = {"type": "rag", **await self.dept_router.route(query)}
            effective_dept_ids = route.get("dept_ids") or None

        # 会话/情景记忆：append-only 记录用户输入，并构建第一阶段上下文。
        previous = await self._session_history(session_id, user_id)
        if previous and previous[-1].get("role") == "assistant":
            # 同会话继续提问是一种弱负反馈，后续 Loop 会结合显式反馈共同判断。
            await self.loop_engine.feedback_collector.collect_implicit(
                session_id, user_id, query, previous[-1].get("content", ""), "follow_up",
                {"previous_answer": previous[-1].get("content", "")},
            )
        await self.working_memory.append_message(session_id, "user", query)
        await self.episodic_memory.append_event(session_id, user_id, "user_message", query)
        initial_memory = await self.memory_context_builder.build(
            session_id, user_id, query, effective_dept_ids, include_organization=False
        )

        # 1. 加载动态 Hooks；Rules 在部门范围确定后加载。
        hooks = await self.hook_engine.active_hooks()

        # 3. Intent
        initial_prompt = "\n".join(text for text in [external_memory_context, initial_memory.prompt_text()] if text)
        intent = await self.intent_agent.infer(query, user_id, initial_prompt)
        intent.raw["query"] = query
        await self.working_memory.set_intent(session_id, intent.raw)

        # 4. Hook 扩展（跨部门协同）
        resolved_depts = list(effective_dept_ids or intent.depts)
        matched_hooks = self.hook_engine.evaluate(hooks, query, intent)
        resolved_depts = await self.hook_engine.apply(matched_hooks, intent, resolved_depts)
        rules = await self.rule_engine.active_rules(resolved_depts)
        memory_context = await self.memory_context_builder.build(
            session_id, user_id, query, resolved_depts, role=intent.user_role, include_organization=True
        )
        memory_prompt = "\n".join(text for text in [external_memory_context, memory_context.prompt_text()] if text)

        if self.dept_agent_client is not None and self.dept_agent_client.enabled and resolved_depts:
            sub_answers, failed = await self.dept_agent_client.answer_many(
                query, resolved_depts, session_id, user_id, memory_prompt
            )
            if sub_answers:
                degraded: list[str] = []
                if failed:
                    fallback_chunks = await self.retrieval_agent.retrieve(
                        [query], failed, top_k=self.settings.hybrid_topk, user_ctx=user_ctx)
                    fallback_rules = await self.rule_engine.active_rules(failed)
                    fallback = await self.answer_agent.generate(query, fallback_chunks, rules=fallback_rules, intent=intent)
                    fallback = await self._enrich_citations(fallback)
                    if fallback.content:
                        sub_answers.append({
                            "answer": fallback.content, "citations": [c.to_dict() for c in fallback.citations],
                            "dept_ids": failed, "confidence": fallback.confidence,
                        })
                        degraded = list(failed)
                        failed = []
                merged = self._merge_department_answers(sub_answers, failed, degraded)
                trace_id = await self._finalize(session_id, user_id, query, merged, intent.type, [], started)
                await self.memory_context_builder.record_usage(memory_context, session_id, trace_id, user_id)
                return self._to_response(session_id, merged, [], intent.type, route=route)

        # 5. Query Rewrite
        queries = await self.query_rewriter.rewrite(query, intent, memory_prompt)
        matched_skills = await self.skill_executor.matching(query, resolved_depts)
        skill_plan = await self.skill_executor.prepare(
            query, queries, matched_skills, session_id=session_id, user_id=user_id
        )

        # 6. Retrieval
        chunks = await self.retrieval_agent.retrieve(
            skill_plan.queries, resolved_depts, top_k=skill_plan.top_k, user_ctx=user_ctx)
        # 组织记忆只能引导回查官方事实，其 source chunk 与普通检索证据统一去重。
        retrieved_chunks = list(chunks)
        chunks = []
        seen_chunks: set[str] = set()
        for source_chunk in memory_context.evidence_chunks:
            chunk_id = source_chunk.get("_id") or source_chunk.get("id")
            if user_ctx is not None and not await self._chunk_readable(source_chunk, user_ctx):
                continue
            if chunk_id and chunk_id not in seen_chunks:
                chunks.append(source_chunk)
                seen_chunks.add(chunk_id)
        for retrieved in retrieved_chunks:
            chunk_id = retrieved.get("_id") or retrieved.get("id")
            if chunk_id and chunk_id not in seen_chunks:
                chunks.append(retrieved)
                seen_chunks.add(chunk_id)
        # 相关性门槛：与问题无实质词重叠的召回直接丢弃；全部不达标则 chunks 为空，回答环节拒答
        chunks = filter_relevant([query, *skill_plan.queries], chunks)[: skill_plan.top_k]
        await self.working_memory.set_retrieved(session_id, chunks)

        # 7. Answer（注入 Skill workflow 的实际执行结果）
        skill_hints = "；".join(skill_plan.instructions)
        answer = await self.answer_agent.generate(
            query, chunks, rules=rules, intent=intent, extra_instructions=skill_hints,
            memory_context=memory_prompt,
        )
        answer = await self._enrich_citations(answer)

        # 8. Verify：每次重写后都重新复核；重试用尽仍不通过则拒答
        verdict = await self.verifier_agent.verify(query, answer, chunks)
        retries = 0
        while not verdict.passed and retries < MAX_VERIFY_RETRY:
            retries += 1
            logger.info("答案校验未通过（第 %d 次），打回重写: %s", retries, verdict.issues)
            answer = await self.answer_agent.generate(
                query, chunks, rules=rules, intent=intent,
                extra_instructions="上次回答存在以下问题，请修正：" + "; ".join(verdict.issues),
                memory_context=memory_prompt,
            )
            answer = await self._enrich_citations(answer)
            verdict = await self.verifier_agent.verify(query, answer, chunks)
        mode = (answer.verification or {}).get("mode", "llm")
        answer.verification = {**verdict.to_dict(), "retries": retries, "mode": mode}
        if not chunks:  # 没有通过相关性门槛的证据：明确标记为"无依据拒答"，而不是"已验证"
            answer.citations = []
            answer.verification = {"passed": True, "score": 0.0, "issues": [], "retries": 0, "mode": mode,
                                   "refused": True, "reason": "no_evidence"}
        if not verdict.passed:
            answer = Answer(
                content="根据现有制度文件未找到可靠依据回答这个问题，建议联系相关部门确认。",
                citations=[], dept_ids=answer.dept_ids, confidence=0.0,
                verification={**verdict.to_dict(), "retries": retries, "refused": True, "reason": "verify_failed"},
            )

        # 8.5 更新命中 Skill 的指标（触发次数 + 成功率）
        if matched_skills:
            await self._record_skill_usage(matched_skills, answer.verification.get("passed", True))

        # 9. 收尾：工作记忆 / trace / 自动反馈 / 用户&部门记忆
        trace_id = await self._finalize(session_id, user_id, query, answer, intent.type, chunks, started)
        await self.skill_executor.record_outcome(
            skill_plan.execution_ids, answer.verification.get("passed", True), trace_id
        )
        await self.memory_context_builder.record_usage(memory_context, session_id, trace_id, user_id)
        return self._to_response(session_id, answer, chunks, intent.type, route=route)

    async def assemble_context(
        self, query: str, session_id: str, user_id: str, dept_ids: Optional[list[str]],
        external_memory_context: str, user_ctx: Optional[UserContext], previous: list[dict[str, Any]],
    ) -> "AgentContext":
        """控制面：确定性地组装 agent 的全部输入（不调模型）。

        部门提示（关键词 + Hook）→ 规则 → 经验 Skill → 记忆 → 日历 → 组织关系 → 系统提示 + 消息。
        scripts/dump_agent_context.py 用它导出完整样例。"""
        # 控制面：Hook 建议部门、Rules、Skills、记忆
        suggested = (await self.dept_router.route(query, use_llm=False)).get("dept_ids") or []
        hook_intent = Intent(raw={"query": query})
        matched_hooks = self.hook_engine.evaluate(await self.hook_engine.active_hooks(), query, hook_intent)
        suggested = await self.hook_engine.apply(matched_hooks, hook_intent, list(suggested))
        rules = await self.rule_engine.active_rules(suggested or None)
        matched_skills = await self.skill_executor.matching(query, suggested or None)
        skill_plan = await self.skill_executor.prepare(query, [], matched_skills, session_id=session_id,
                                                       user_id=user_id)
        memory_context = await self.memory_context_builder.build(
            session_id, user_id, query, suggested or None, include_organization=False)

        variant = {"tool_mode": self.settings.agent_tool_mode, "prompt_layout": self.settings.agent_prompt_layout,
                   **toolkit.AGENT_VARIANT.get()}
        run = toolkit.ToolRun(container=self.container, ctx=user_ctx, scope="assistant",
                              dept_hint=list(dept_ids or []), extra_templates=skill_plan.templates,
                              top_k=max(self.settings.hybrid_topk, skill_plan.top_k), session_id=session_id,
                              fixed_tools=variant["tool_mode"] == "fixed")
        run.variant = variant
        usage.SCOPE.set({**usage.SCOPE.get(), "variant": variant})  # answer() 外层的 scope 结束时一并恢复
        biz = self.container.business
        quarter = await biz.fiscal_quarter()
        today = biz.today()
        monday = today - timedelta(days=today.weekday())
        week = lambda d: f"{d.isoformat()} – {(d + timedelta(days=6)).isoformat()}"  # noqa: E731
        calendar = {"today": f"{today.isoformat()} ({today:%A})", "this_week (Mon–Sun)": week(monday),
                    "next_week": week(monday + timedelta(days=7)), "current_fiscal_quarter": quarter,
                    "previous_fiscal_quarter": _previous_quarter(quarter),
                    **(await self.container.global_memory.get_calendar() or {})}
        calendar = {k: v for k, v in calendar.items() if v}
        memory_text = "\n".join(t for t in [external_memory_context, memory_context.prompt_text()] if t)
        catalog = [s.name for s in visible_skills(user_ctx)] if user_ctx else []
        org = await self._org_context(user_ctx)
        run.org_text = org
        plan = {"type": "stage", "stage": "plan", "suggested_depts": suggested, "org": bool(org),
                    "skills": [s.get("name") for s in matched_skills], "rules": len(rules),
                    "rule_names": [r.get("name") or r.get("content", "")[:40] for r in rules][:8],
                    "catalog": catalog, "memory_chars": len(memory_text), "calendar": bool(calendar),
                    "base_tools": [f["name"] for f in toolkit.agent_tool_schemas(run)], "variant": variant}
        system = build_agent_prompt(
            query, user_ctx, rules, skill_plan.treatment_skills, skill_plan.instructions,
            memory_text, suggested, calendar=calendar, org=org, layout=variant["prompt_layout"])
        messages = agent_runner.history_messages(previous) + [{"role": "user", "content": query}]
        return AgentContext(run=run, system=system, messages=messages, plan=plan, suggested=suggested,
                            matched_skills=matched_skills, skill_plan=skill_plan, memory=memory_context)

    async def _session_history(self, session_id: str, user_id: str) -> list[dict[str, str]]:
        """会话历史，以 conversation_events（Mongo，保留 90 天）为准。
        工作记忆（Redis）有 TTL，过期后只会从下一句重新攒，模型就看不到更早问过什么；
        所以每轮都从事件恢复最近几轮，并把工作记忆对齐。"""
        cached = await self.working_memory.history(session_id)
        kinds = {"user_message": "user", "assistant_message": "assistant"}
        events = await self.episodic_memory.session_events(session_id, user_id)
        durable = [{"role": kinds[e["type"]], "content": e.get("content", "")}
                   for e in events if e.get("type") in kinds and e.get("content")]
        if not durable:
            return cached
        if durable[-self.working_memory.max_history:] != cached:
            await self.working_memory.restore(session_id, durable)
        return durable  # 全量返回：history_messages 决定最近几轮原文、更早几轮截短

    # ---------- Agent 路径 ----------
    async def _answer_agentic(
        self, query: str, session_id: str, user_id: str, dept_ids: Optional[list[str]],
        external_memory_context: str, user_ctx: Optional[UserContext], started: float,
    ) -> dict[str, Any]:
        previous = await self._session_history(session_id, user_id)
        if previous and previous[-1].get("role") == "assistant":
            await self.loop_engine.feedback_collector.collect_implicit(
                session_id, user_id, query, previous[-1].get("content", ""), "follow_up",
                {"previous_answer": previous[-1].get("content", "")},
            )
        await self.working_memory.append_message(session_id, "user", query)
        await self.episodic_memory.append_event(session_id, user_id, "user_message", query)

        ac = await self.assemble_context(query, session_id, user_id, dept_ids, external_memory_context, user_ctx,
                                         previous)
        run, system, messages = ac.run, ac.system, ac.messages
        suggested, matched_skills, skill_plan, memory_context = ac.suggested, ac.matched_skills, ac.skill_plan, ac.memory
        run.notify(ac.plan)
        llm = self.answer_agent.llm

        run.notify({"type": "stage", "stage": "agent", "runtime": "pi" if self.pi_runtime else "python"})
        result = await agent_runner.run_agent(llm, run, system, messages, pi_runtime=self.pi_runtime)
        content = result.content
        run.notify({"type": "stage", "stage": "verify", "evidence": len(self._evidence(run))})
        verdict = await self._verify_agent_answer(query, content, run)
        self._notify_verdict(run, verdict)
        retries = 0
        if content and verdict is not None and not verdict.passed:
            retries = 1
            run.notify({"type": "stage", "stage": "rewrite", "issues": list(verdict.issues)[:3]})
            feedback = ("A reviewer checked your answer against the tool results and found these problems: "
                        + "; ".join(verdict.issues) + ". Rewrite the answer to fix them. Use only facts from tool "
                        "results, cite passages as [S#], and keep the user's language. The tool results you already "
                        "have are below; call tools again only if something is missing. Do not call prepare_request / decide_request "
                        "again: any confirmation card already created is still shown to the user.\n\n"
                        + "\n\n".join(f"[{e.get('label')}] {e.get('content', '')[:900]}" for e in self._evidence(run)))
            retry = await agent_runner.run_agent(
                llm, run, system, messages + [{"role": "assistant", "content": content},
                                              {"role": "user", "content": feedback}], pi_runtime=self.pi_runtime)
            if retry.content:
                content = retry.content
                run.notify({"type": "stage", "stage": "verify", "evidence": len(self._evidence(run))})
                verdict = await self._verify_agent_answer(query, content, run)
                self._notify_verdict(run, verdict)

        answer = self._agent_answer(content, run, verdict, retries, result, query)
        intent_type = agent_intent_type(run)
        route = {"type": "agent", "runtime": result.runtime, "steps": len(run.calls),
                 "tools": agent_runner.describe_calls(run), "suggested_depts": suggested}
        if matched_skills:
            await self._record_skill_usage(matched_skills, answer.verification.get("passed", True))
        trace_id = await self._finalize(session_id, user_id, query, answer, intent_type, run.sources, started,
                                        tools=route["tools"])
        usage = agent_runner.usage_summary(run.usage)
        chosen = llm_models.CURRENT.get()
        usage["model"] = chosen.id if chosen else ""
        await self._save_run_log(trace_id, session_id, user_id, query, system, messages, run, result.runtime,
                                 answer, usage, started)
        await self.skill_executor.record_outcome(skill_plan.execution_ids, answer.verification.get("passed", True),
                                                 trace_id)
        await self.memory_context_builder.record_usage(memory_context, session_id, trace_id, user_id)
        resp = self._to_response(session_id, answer, run.sources, intent_type, route=route, actions=run.actions)
        resp["cards"] = run.cards
        resp["usage"] = usage
        resp["trace_id"] = trace_id
        return resp

    async def _save_run_log(
        self, trace_id: str, session_id: str, user_id: str, query: str, system: str,
        messages: list[dict[str, Any]], run: toolkit.ToolRun, runtime: str, answer: Answer,
        usage: dict[str, Any], started: float,
    ) -> None:
        """完整运行记录（单独集合，trace 保持轻量）：系统提示、输入消息、模型逐轮看到的消息、每次调用的 token。"""
        try:
            await self.container.store.upsert("run_logs", {
                "_id": trace_id, "session_id": session_id, "user_id": user_id, "query": query,
                "created_at": datetime.now(timezone.utc).isoformat(), "runtime": runtime, "variant": run.variant,
                "model": usage.get("model", ""),
                "system_prompt": system, "input_messages": messages, "transcript": run.transcript,
                "usage": run.usage, "usage_summary": usage, "answer": answer.content,
                "verification": answer.verification, "latency_ms": int((time.perf_counter() - started) * 1000),
            })
        except Exception as exc:  # noqa: BLE001  记录失败不影响回答
            logger.warning("保存运行记录失败: %s", exc)

    @staticmethod
    def _notify_verdict(run: toolkit.ToolRun, verdict: Any) -> None:
        if verdict is None:
            run.notify({"type": "verdict", "skipped": True})
            return
        run.notify({"type": "verdict", "passed": bool(getattr(verdict, "passed", False)),
                    "score": getattr(verdict, "score", None), "issues": list(getattr(verdict, "issues", []) or [])[:5]})

    async def _verify_agent_answer(self, query: str, content: str, run: toolkit.ToolRun):
        evidence = self._evidence(run)
        if not content or not evidence:
            return None
        return await self.verifier_agent.verify(query, Answer(content=content, citations=[Citation()]), evidence,
                                                usage_sink=run.usage)

    @staticmethod
    def _evidence(run: toolkit.ToolRun) -> list[dict[str, Any]]:
        # 工具结果放前面：校验器最多看 10 条，多次检索时手册片段不能把个人数据挤掉。
        # 用户自己的组织关系（U1）也是模型看到的事实，"你的经理是 X" 要能对上。
        evidence = agent_runner.tool_evidence(run) + [{**c, "label": f"S{i}"} for i, c in enumerate(run.sources, start=1)]
        if evidence and run.org_text:
            evidence.append({"label": "U1", "content": "Current user's record: " + run.org_text})
        return evidence

    async def _org_context(self, ctx: Optional[UserContext]) -> str:
        """当前用户的组织关系：经理、部门、同组人数、直属下属。确定性查询，不调模型。"""
        if ctx is None or not ctx.emp_id:
            return ""
        store = self.container.store
        try:
            employees = await store.find("employees")
            depts = {d["_id"]: d for d in await store.list_departments()}
        except Exception:  # noqa: BLE001
            return ""
        by_id = {e["emp_id"]: e for e in employees}
        lines: list[str] = []
        mgr = by_id.get(ctx.manager_id or "")
        if mgr:
            lines.append(f"- Manager: {mgr['name']} ({mgr['emp_id']}), {mgr.get('title', '')}")
            skip = by_id.get(mgr.get("manager_id") or "")
            if skip:
                lines.append(f"- Manager's manager: {skip['name']} ({skip['emp_id']}), {skip.get('title', '')}")
            peers = [e for e in employees if e.get("manager_id") == ctx.manager_id and e["emp_id"] != ctx.emp_id]
            lines.append(f"- Peers (same manager): {len(peers)} — list them with find_employee(relation=\"peers\")")
        else:
            lines.append("- Manager: none (top of the organisation)")
        dept = depts.get(ctx.dept_id or "", {})
        size = sum(1 for e in employees if e.get("dept_id") == ctx.dept_id)
        head = by_id.get(dept.get("head_emp_id") or "")
        lines.append(f"- Department: {dept.get('name', ctx.dept_id)} ({ctx.dept_id}), {size} people"
                     + (f", head {head['name']} ({head['emp_id']})" if head else ""))
        if ctx.direct_reports:
            names = [by_id[r]["name"] for r in ctx.direct_reports if r in by_id]
            lines.append(f"- Direct reports ({len(names)}): " + ", ".join(names[:12]) + (" …" if len(names) > 12 else ""))
        return "\n".join(lines)

    def _agent_answer(self, content: str, run: toolkit.ToolRun, verdict: Any, retries: int,
                      result: agent_runner.AgentResult, query: str = "") -> Answer:
        data_calls = [c for c in run.calls if c["tool"] in DATA_TOOLS]
        denied = bool(data_calls) and all(c["status"] in {"permission_denied", "not_allowed"} for c in data_calls)
        ok_calls = [c for c in run.calls if c["status"] == "ok"]
        if not content:
            return Answer(content=_say(query, "抱歉，这次没能完成回答，请换个说法再试。",
                                       "Sorry, I couldn't complete this answer. Please try rephrasing."),
                          confidence=0.0, verification={"passed": False, "refused": True, "reason": "agent_error",
                                                        "error": result.error, "mode": "agent"})
        text, citations = renumber_citations(content, run)
        dept_ids = sorted({c.dept_id for c in citations if c.dept_id})
        if not ok_calls and not citations and any(c["status"] == "not_found" for c in run.calls):
            return Answer(content=text, dept_ids=dept_ids, confidence=1.0,
                          verification={"passed": True, "refused": True, "reason": "not_found", "mode": "agent"})
        if denied and not citations:
            return Answer(content=text, dept_ids=dept_ids, confidence=1.0,
                          verification={"passed": True, "refused": True, "reason": "permission_denied",
                                        "mode": "agent"})
        data_ok = any(c["tool"] in DATA_TOOLS and c["status"] == "ok" for c in run.calls)
        if REFUSAL.search(text) and len(CITE_NUM.sub("", text)) < 160 and not data_ok:
            # 模型自己说"没找到"：不能再挂引用、也不能显示"已验证"
            return Answer(content=CITE_NUM.sub("", text).strip(), dept_ids=[], confidence=0.0,
                          verification={"passed": True, "score": 0.0, "issues": [], "refused": True,
                                        "reason": "no_evidence", "mode": "agent"})
        if verdict is None and not run.calls:  # 没调用工具：追问 / 澄清，不算拒答
            return Answer(content=text, dept_ids=dept_ids, confidence=0.0,
                          verification={"passed": True, "score": 0.0, "issues": [], "mode": "agent", "kind": "clarify"})
        if verdict is None:  # 没有任何证据：模型应当已说明手册未覆盖
            return Answer(content=text, dept_ids=dept_ids, confidence=0.0,
                          verification={"passed": True, "score": 0.0, "issues": [], "refused": True,
                                        "reason": "no_evidence", "mode": "agent", "tool_calls": len(ok_calls)})
        if not verdict.passed and run.actions:
            # 已生成待确认单：卡片本身由系统校验，回答保留，用户在卡片里核对后再确认
            return Answer(content=text, citations=citations, dept_ids=dept_ids, confidence=verdict.score,
                          verification={**verdict.to_dict(), "retries": retries, "mode": "agent",
                                        "kind": "action"})
        if not verdict.passed:
            cards = "可以先看上面的查询结果，" if run.cards else ""
            return Answer(content=_say(query, f"这次的回答没能通过事实核对，为避免给出错误信息先不展示。{cards}或换个问法再试。",
                                       "This answer did not pass the fact check, so it is not shown. "
                                       "Please try rephrasing."),
                          dept_ids=dept_ids, confidence=0.0,
                          verification={**verdict.to_dict(), "retries": retries, "refused": True,
                                        "reason": "verify_failed", "mode": "agent"})
        return Answer(content=text, citations=citations, dept_ids=dept_ids, confidence=verdict.score,
                      verification={**verdict.to_dict(), "retries": retries, "mode": "agent"})

    async def answer_events(
        self, query: str, session_id: str = "", user_id: str = "anonymous",
        dept_ids: Optional[list[str]] = None, user_ctx: Optional[UserContext] = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """进度流：边执行边推送 stage / tool_start / tool_end 事件，最后一条是完整结果（同 answer）。"""
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        token = toolkit.EVENT_SINK.set(queue.put_nowait)
        try:  # create_task 复制当前 context，任务里创建的 ToolRun 会拿到这个 sink
            task = asyncio.create_task(self.answer(query, session_id=session_id, user_id=user_id,
                                                   dept_ids=dept_ids, user_ctx=user_ctx))
        finally:
            toolkit.EVENT_SINK.reset(token)
        try:
            while not task.done():
                getter = asyncio.ensure_future(queue.get())
                done, _ = await asyncio.wait({getter, task}, return_when=asyncio.FIRST_COMPLETED)
                if getter in done:
                    yield getter.result()
                else:
                    getter.cancel()
            while not queue.empty():
                yield queue.get_nowait()
            yield {"type": "result", "data": task.result()}
        finally:
            if not task.done():  # 客户端断开：不留后台任务
                task.cancel()

    @staticmethod
    def _merge_department_answers(
        results: list[dict[str, Any]], failed: list[str], degraded: Optional[list[str]] = None
    ) -> Answer:
        sections: list[str] = []
        citations: list[Citation] = []
        dept_ids: list[str] = []
        scores: list[float] = []
        for item in results:
            current = list(item.get("dept_ids") or [])
            dept_ids.extend(current)
            label = "、".join(current) or "相关部门"
            sections.append(f"【{label}】\n{item.get('answer', '')}")
            scores.append(float(item.get("confidence", 0.0)))
            for c in item.get("citations") or []:
                citations.append(Citation(
                    doc_id=c.get("doc_id", ""), doc_title=c.get("doc_title", ""),
                    dept_id=c.get("dept_id", ""), chunk_index=c.get("chunk_index", 0),
                    section_path=c.get("section_path", []), snippet=c.get("snippet", ""),
                ))
        if failed:
            sections.append("以下部门暂时不可用，已返回其余部门结果：" + "、".join(failed))
        if degraded:
            sections.append("以下部门服务超时，已使用共享检索降级回答：" + "、".join(degraded))
        return Answer(
            content="\n\n".join(sections), citations=citations,
            dept_ids=sorted(set(dept_ids)), confidence=sum(scores) / len(scores) if scores else 0.0,
            verification={
                "passed": bool(results), "partial": bool(failed),
                "failed_departments": failed, "degraded_departments": degraded or [],
            },
        )

    # ---------- 内部 ----------
    async def _chunk_readable(self, chunk: dict[str, Any], user_ctx: UserContext) -> bool:
        doc = await self.store.get_document(chunk.get("doc_id", ""))
        return doc is not None and user_ctx.can_read_doc(doc.get("acl"))

    async def _record_skill_usage(self, matched_skills: list[dict[str, Any]], passed: bool) -> None:
        """更新命中 Skill 的指标：触发次数 + 成功次数 + 成功率 + 最近触发时间。"""
        now = datetime.now(timezone.utc).isoformat()
        for s in matched_skills:
            metrics.SKILL_TRIGGER.labels(skill=s.get("name", s.get("_id", ""))).inc()
            m = dict(s.get("metrics") or {})
            m["trigger_count"] = int(m.get("trigger_count", 0)) + 1
            m["success_count"] = int(m.get("success_count", 0)) + (1 if passed else 0)
            m["success_rate"] = round(m["success_count"] / m["trigger_count"], 4)
            m["last_triggered"] = now
            s["metrics"] = m
            await self.store.upsert_skill(s)

    async def _enrich_citations(self, answer: Answer) -> Answer:
        """为引用补全文档标题与部门信息。"""
        for c in answer.citations:
            if c.doc_id and not c.doc_title:
                doc = await self.store.get_document(c.doc_id)
                if doc:
                    c.doc_title = doc.get("title", c.doc_title)
                    c.dept_id = doc.get("dept_id", c.dept_id)
        return answer

    async def _finalize(
        self,
        session_id: str,
        user_id: str,
        query: str,
        answer: Answer,
        intent_type: str,
        chunks: list[dict[str, Any]],
        started: float,
        tools: Optional[list[dict[str, Any]]] = None,
    ) -> str:
        latency_ms = int((time.perf_counter() - started) * 1000)
        await self.working_memory.append_message(session_id, "assistant", answer.content)

        # 自动反馈（Verifier 结果）
        signal = "verifier_pass" if answer.verification.get("passed", True) else "verifier_fail"
        await self.feedback_agent.collect(
            session_id=session_id,
            user_id=user_id,
            query=query,
            answer=answer,
            signal=signal,
            kind="auto",
            intent_type=intent_type,
        )

        # Trace（供 Loop 回放）
        trace = {
                "session_id": session_id,
                "user_id": user_id,
                "query": query,
                "intent": {"type": intent_type, "depts": answer.dept_ids},
                "retrieved_chunks": chunks[:10],
                "tools": tools or [],
                "answer": answer.content,
                "citations": [c.to_dict() for c in answer.citations],
                "verification": answer.verification,
                "latency_ms": latency_ms,
                "cost": 0.0,
                "success": answer.verification.get("passed", True),
            }
        await self.loop_engine.record_trace(trace)
        await self.episodic_memory.append_event(
            session_id, user_id, "assistant_message", answer.content, dept_ids=answer.dept_ids,
            trace_id=trace["_id"], metadata={"citations": [c.to_dict() for c in answer.citations]},
        )
        # 确定性滚动摘要，避免额外 LLM 调用；后续可由异步摘要器提升质量。
        context = await self.working_memory.get_context(session_id)
        recent = context.get("messages", [])[-4:]
        summary = " | ".join(f"{m.get('role')}:{m.get('content', '')[:240]}" for m in recent)
        await self.working_memory.set_summary(session_id, summary)
        await self.episodic_memory.update_summary(
            session_id, user_id, summary, entities=context.get("entities") or {},
            citation_ids=[c.to_dict().get("doc_id", "") + ":" + str(c.to_dict().get("chunk_index", 0)) for c in answer.citations],
        )

        # 部门热点；用户长期记忆在会话空闲后批量抽取，这里只记进度
        semantic = getattr(self.container, "user_semantic_memory", None)
        if semantic is not None and semantic.auto_extract and answer.content:
            await semantic.note_turn(user_id, session_id)
        for dept_id in answer.dept_ids:
            await self.dept_memory.bump_hot_query(dept_id, query)

        metrics.QUERY_TOTAL.labels(dept=",".join(answer.dept_ids) or "all", intent=intent_type).inc()
        metrics.QUERY_LATENCY.labels(dept=",".join(answer.dept_ids) or "all").observe(latency_ms / 1000.0)
        return trace["_id"]

    @staticmethod
    def _to_response(
        session_id: str,
        answer: Answer,
        chunks: list[dict[str, Any]],
        intent_type: str,
        route: Optional[dict[str, Any]] = None,
        actions: Optional[list[dict[str, Any]]] = None,
    ) -> dict[str, Any]:
        return {
            "actions": actions or [],
            "session_id": session_id,
            "answer": answer.content,
            "citations": [c.to_dict() for c in answer.citations],
            "dept_ids": answer.dept_ids,
            "confidence": answer.confidence,
            "intent_type": intent_type,
            "verification": answer.verification,
            "retrieved_count": len(chunks),
            "route": route,
        }


def _previous_quarter(quarter: str) -> str:
    """FY2027-Q4 → FY2027-Q3；FY2027-Q1 → FY2026-Q4。"""
    m = re.fullmatch(r"FY(\d{4})-Q([1-4])", quarter or "")
    if not m:
        return ""
    year, q = int(m.group(1)), int(m.group(2))
    return f"FY{year}-Q{q - 1}" if q > 1 else f"FY{year - 1}-Q4"


def _say(query: str, zh: str, en: str) -> str:
    """系统兜底文案跟随用户的语言，不再中英并列。"""
    return zh if re.search(r"[一-鿿]", query or "") else en
