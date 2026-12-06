"""Orchestrator：总调度，编排一次问答。

  元问题    问候 / 能力 / 身份 → 按用户工具白名单直答（不调模型、不检索）
  Agent 路径（配置了对话模型）
            Python 控制面准备上下文：用户画像、Rules、命中的 Skills、Hook 建议部门、记忆
            → Function-calling Agent 循环（pi 运行时，失败回退 Python 原生循环）
              模型自主调用 search_policies / get_payslip / list_time_off / list_direct_reports / find_employee …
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
from datetime import datetime, timezone
from typing import Any, AsyncIterator, Optional

from app.config import Settings, chat_llm_configured
from app.harness import agent_runner, toolkit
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
from app.memory.user import UserMemory
from app.memory.working import WorkingMemory
from app.memory.episodic import EpisodicMemory
from app.memory.organization import OrganizationMemory
from app.memory.context_builder import MemoryContext, MemoryContextBuilder
from app.oa import meta
from app.retrieval.relevance import filter_relevant
from app.oa.context import UserContext
from app.oa.tool_agent import ToolAgent
from app.storage.store import DataStore
from app.utils.logging import get_logger
from app.utils import metrics

logger = get_logger(__name__)

MAX_VERIFY_RETRY = 2
CITE_NUM = re.compile(r"\s*\[\d+\]")
DATA_TOOLS = {"get_payslip", "list_time_off", "list_direct_reports"}


class Orchestrator:
    def __init__(
        self,
        settings: Settings,
        store: DataStore,
        working_memory: WorkingMemory,
        user_memory: UserMemory,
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
        self.user_memory = user_memory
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
        started = time.perf_counter()

        # 元问题路径：问候 / 能力 / 身份 / 致谢，没有制度依据可查，直接按用户权限说明能做什么
        meta_kind = meta.classify(query)
        if meta_kind is not None:
            tools = [t.name for t in toolkit.tools_for("assistant", user_ctx)] if user_ctx and user_ctx.emp_id else []
            await self.working_memory.append_message(session_id, "user", query)
            await self.episodic_memory.append_event(session_id, user_id, "user_message", query)
            reply = Answer(content=meta.answer(meta_kind, query, user_ctx, tools), confidence=1.0,
                           verification={"passed": True, "mode": "meta", "kind": meta_kind})
            await self._finalize(session_id, user_id, query, reply, "meta", [], started)
            return self._to_response(session_id, reply, [], "meta", route={"type": "meta", "kind": meta_kind})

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
        previous = await self.working_memory.history(session_id)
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

    # ---------- Agent 路径 ----------
    async def _answer_agentic(
        self, query: str, session_id: str, user_id: str, dept_ids: Optional[list[str]],
        external_memory_context: str, user_ctx: Optional[UserContext], started: float,
    ) -> dict[str, Any]:
        previous = await self.working_memory.history(session_id)
        if previous and previous[-1].get("role") == "assistant":
            await self.loop_engine.feedback_collector.collect_implicit(
                session_id, user_id, query, previous[-1].get("content", ""), "follow_up",
                {"previous_answer": previous[-1].get("content", "")},
            )
        await self.working_memory.append_message(session_id, "user", query)
        await self.episodic_memory.append_event(session_id, user_id, "user_message", query)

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

        run = toolkit.ToolRun(container=self.container, ctx=user_ctx, scope="assistant",
                              dept_hint=list(dept_ids or []), extra_queries=skill_plan.queries,
                              top_k=max(self.settings.hybrid_topk, skill_plan.top_k))
        run.notify({"type": "stage", "stage": "plan", "suggested_depts": suggested,
                    "skills": [s.get("name") for s in matched_skills], "rules": len(rules)})
        system = build_agent_prompt(
            query, user_ctx, rules, skill_plan.treatment_skills, skill_plan.instructions,
            "\n".join(t for t in [external_memory_context, memory_context.prompt_text()] if t), suggested)
        messages = agent_runner.history_messages(previous) + [{"role": "user", "content": query}]
        llm = self.answer_agent.llm

        run.notify({"type": "stage", "stage": "agent", "runtime": "pi" if self.pi_runtime else "python"})
        result = await agent_runner.run_agent(llm, run, system, messages, pi_runtime=self.pi_runtime)
        content = result.content
        run.notify({"type": "stage", "stage": "verify", "evidence": len(self._evidence(run))})
        verdict = await self._verify_agent_answer(query, content, run)
        retries = 0
        if content and verdict is not None and not verdict.passed:
            retries = 1
            run.notify({"type": "stage", "stage": "rewrite", "issues": list(verdict.issues)[:3]})
            feedback = ("A reviewer checked your answer against the tool results and found these problems: "
                        + "; ".join(verdict.issues) + ". Rewrite the answer to fix them. Use only facts from tool "
                        "results, cite passages as [S#], and keep the user's language. The tool results you already "
                        "have are below; call tools again only if something is missing.\n\n"
                        + "\n\n".join(f"[{e.get('label')}] {e.get('content', '')[:900]}" for e in self._evidence(run)))
            retry = await agent_runner.run_agent(
                llm, run, system, messages + [{"role": "assistant", "content": content},
                                              {"role": "user", "content": feedback}], pi_runtime=self.pi_runtime)
            if retry.content:
                content = retry.content
                run.notify({"type": "stage", "stage": "verify", "evidence": len(self._evidence(run))})
                verdict = await self._verify_agent_answer(query, content, run)

        answer = self._agent_answer(content, run, verdict, retries, result)
        intent_type = agent_intent_type(run)
        route = {"type": "agent", "runtime": result.runtime, "steps": len(run.calls),
                 "tools": agent_runner.describe_calls(run), "suggested_depts": suggested}
        if matched_skills:
            await self._record_skill_usage(matched_skills, answer.verification.get("passed", True))
        trace_id = await self._finalize(session_id, user_id, query, answer, intent_type, run.sources, started,
                                        tools=route["tools"])
        await self.skill_executor.record_outcome(skill_plan.execution_ids, answer.verification.get("passed", True),
                                                 trace_id)
        await self.memory_context_builder.record_usage(memory_context, session_id, trace_id, user_id)
        return self._to_response(session_id, answer, run.sources, intent_type, route=route)

    async def _verify_agent_answer(self, query: str, content: str, run: toolkit.ToolRun):
        evidence = self._evidence(run)
        if not content or not evidence:
            return None
        return await self.verifier_agent.verify(query, Answer(content=content, citations=[Citation()]), evidence)

    @staticmethod
    def _evidence(run: toolkit.ToolRun) -> list[dict[str, Any]]:
        return [{**c, "label": f"S{i}"} for i, c in enumerate(run.sources, start=1)] + agent_runner.tool_evidence(run)

    def _agent_answer(self, content: str, run: toolkit.ToolRun, verdict: Any, retries: int,
                      result: agent_runner.AgentResult) -> Answer:
        data_calls = [c for c in run.calls if c["tool"] in DATA_TOOLS]
        denied = bool(data_calls) and all(c["status"] in {"permission_denied", "not_allowed"} for c in data_calls)
        ok_calls = [c for c in run.calls if c["status"] == "ok"]
        if not content:
            return Answer(content="抱歉，这次没能完成回答，请换个说法再试。/ Sorry, I couldn't complete this answer.",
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
        if not verdict.passed:
            return Answer(content="根据现有资料未能给出可靠答案，建议联系相关部门确认。"
                                  "/ I couldn't produce an answer I can back with the handbook or HR records.",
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

        # 用户记忆 / 部门热点
        await self.user_memory.record_query(user_id, query, intent_type)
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
    ) -> dict[str, Any]:
        return {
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
