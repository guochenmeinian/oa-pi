"""依赖装配：构建全局单例容器（LLM / 存储 / 检索 / Agents / Loop）。"""
from __future__ import annotations
from datetime import date
from typing import Callable, Optional

from dataclasses import dataclass

from app.auth import AuthService
from app.llm import usage
from app.oa.business import BusinessService
from app.oa.hr_service import HRService
from app.oa.workflow import Workflow
from app.oa.tool_agent import ToolAgent
from app.config import Settings, chat_llm_configured, get_settings
from app.harness.agents.answer_agent import AnswerAgent
from app.harness.agents.dept_router import DeptRouter
from app.harness.agents.feedback_agent import FeedbackAgent
from app.harness.agents.intent_agent import IntentAgent
from app.harness.agents.query_rewriter import QueryRewriter
from app.harness.agents.retrieval_agent import RetrievalAgent
from app.harness.agents.verifier_agent import VerifierAgent
from app.harness.orchestrator import Orchestrator
from app.integrations.dept_agent_client import DepartmentAgentClient
from app.integrations.pi_runtime import PiAgentRuntimeClient
from app.llm.deepseek import DeepSeekClient
from app.llm.embeddings import EmbeddingClient
from app.llm.relay import RelayClient
from app.loop.feedback_collector import FeedbackCollector
from app.loop.hook_engine import HookEngine
from app.loop.loop_engine import LoopEngine
from app.loop.rule_engine import RuleEngine
from app.loop.skill_miner import SkillMiner
from app.loop.skill_executor import SkillExecutor
from app.loop.strategy_evaluator import StrategyEvaluator
from app.memory.department import DepartmentMemory
from app.memory.global_memory import GlobalMemory
from app.memory.working import WorkingMemory
from app.memory.episodic import EpisodicMemory
from app.memory.user_semantic import UserSemanticMemory
from app.memory.organization import OrganizationMemory
from app.memory.learning import LearningMemory
from app.memory.context_builder import MemoryContextBuilder
from app.memory.facts import FactPlane
from app.memory.retention import MemoryRetentionManager
from app.pipeline.conflict_detector import ConflictDetector
from app.pipeline.indexer import Indexer
from app.retrieval.bm25 import BM25Index, SharedBM25Index
from app.review.review_engine import ReviewEngine
from app.retrieval.hybrid import HybridRetriever
from app.retrieval.reranker import build_reranker
from app.retrieval.vector_store import build_vector_store
from app.storage.mongodb import MongoDB
from app.storage.redis_store import build_session_store
from app.storage.store import build_store
from app.storage.index_cache import IndexCache, build_index_cache
from app.storage.job_queue import JobQueue
from app.utils.logging import get_logger
from app.utils.ratelimit import MemoryRateLimiter

logger = get_logger(__name__)


@dataclass
class Container:
    settings: Settings
    store: object
    session_store: object
    mongo: Optional[MongoDB]
    bm25: BM25Index
    vector_store: object
    llm: DeepSeekClient
    relay: RelayClient
    embeddings: EmbeddingClient
    index_cache: Optional[IndexCache]
    indexer: Indexer
    conflict_detector: ConflictDetector
    retrieval_agent: RetrievalAgent
    working_memory: WorkingMemory
    dept_memory: DepartmentMemory
    global_memory: GlobalMemory
    episodic_memory: EpisodicMemory
    user_semantic_memory: UserSemanticMemory
    organization_memory: OrganizationMemory
    learning_memory: LearningMemory
    memory_context_builder: MemoryContextBuilder
    fact_plane: FactPlane
    memory_retention: MemoryRetentionManager
    orchestrator: Orchestrator
    dept_agent_client: DepartmentAgentClient
    pi_runtime: PiAgentRuntimeClient
    loop_engine: LoopEngine
    feedback_collector: FeedbackCollector
    hook_engine: HookEngine
    rule_engine: RuleEngine
    skill_miner: SkillMiner
    skill_executor: SkillExecutor
    strategy_evaluator: StrategyEvaluator
    feedback_agent: FeedbackAgent
    dept_router: DeptRouter
    auth: AuthService
    review_engine: ReviewEngine
    login_limiter: MemoryRateLimiter
    job_queue: JobQueue
    hr: HRService
    tool_agent: ToolAgent
    business: BusinessService
    workflow: Workflow


def business_clock(settings: Settings) -> Optional[Callable[[], date]]:
    """OA_TODAY 设置时返回固定日期，否则 None（服务用系统时钟）。"""
    if not settings.oa_today:
        return None
    fixed = date.fromisoformat(settings.oa_today)
    return lambda: fixed


def build_container(settings: Optional[Settings] = None) -> Container:
    settings = settings or get_settings()

    mongo = MongoDB(settings)
    store = build_store(mongo)
    usage.configure(store)  # 每次模型调用的 token 记到 llm_calls
    session_store = build_session_store(settings)
    job_queue = JobQueue(store, session_store, settings.async_stream_name)

    llm = DeepSeekClient(settings)
    relay = RelayClient(settings)
    index_cache = build_index_cache(settings)
    embeddings = EmbeddingClient(settings, relay, cache=index_cache)
    pi_runtime = PiAgentRuntimeClient(settings)

    vector_store = build_vector_store(
        settings.vector_backend, store, refresh_seconds=settings.mongo_vector_refresh_seconds
    )
    bm25 = SharedBM25Index(store) if settings.vector_backend == "mongo" else BM25Index()
    reranker = build_reranker(settings.reranker_enabled, settings.reranker_model, relay=relay)
    hybrid = HybridRetriever(
        bm25=bm25,
        vector_store=vector_store,
        reranker=reranker,
        bm25_top=settings.bm25_top,
        vector_top=settings.vector_top,
        top_k=settings.hybrid_topk,
    )

    indexer = Indexer(store=store, vector_store=vector_store, embeddings=embeddings, bm25=bm25, llm=llm, cache=index_cache)
    conflict_detector = ConflictDetector(
        store=store, vector_store=vector_store, embeddings=embeddings, llm=llm, cache=index_cache
    )

    working_memory = WorkingMemory(
        session_store, ttl=settings.memory_session_ttl_seconds, max_history=settings.memory_max_recent_messages
    )
    dept_memory = DepartmentMemory(store, settings.memory_topic_retention_days)
    global_memory = GlobalMemory(store)
    episodic_memory = EpisodicMemory(
        store, settings.memory_event_retention_days, settings.memory_summary_retention_days
    )
    user_semantic_memory = UserSemanticMemory(
        store, settings.memory_user_retention_days, llm=llm, embeddings=embeddings,
        auto_extract=chat_llm_configured(settings) and not settings.dept_id,
        full_recall_max=settings.memory_user_full_recall_max,
        idle_seconds=settings.memory_extract_idle_seconds,
        max_pending_turns=settings.memory_extract_max_pending_turns,
    )
    organization_memory = OrganizationMemory(store)
    indexer.organization_memory = organization_memory
    learning_memory = LearningMemory(store)
    fact_plane = FactPlane(store)
    memory_retention = MemoryRetentionManager(store)
    memory_context_builder = MemoryContextBuilder(
        store, working_memory, episodic_memory, user_semantic_memory, organization_memory, learning_memory,
        max_chars=settings.memory_context_max_chars, user_limit=settings.memory_user_limit,
        org_limit=settings.memory_org_limit, recent_limit=settings.memory_max_recent_messages,
    )

    intent_agent = IntentAgent(llm, store, pi_runtime, settings.pi_runtime_timeout_intent)
    dept_router = DeptRouter(llm, store)
    query_rewriter = QueryRewriter(llm, store, pi_runtime, settings.pi_runtime_timeout_rewrite)
    retrieval_agent = RetrievalAgent(hybrid, embeddings, store)
    answer_agent = AnswerAgent(llm, store, pi_runtime, settings.pi_runtime_timeout_answer)
    verifier_agent = VerifierAgent(llm, pi_runtime, settings.pi_runtime_timeout_verify)
    feedback_agent = FeedbackAgent(store)

    rule_engine = RuleEngine(store)
    hook_engine = HookEngine(store)
    skill_miner = SkillMiner(store, llm, min_cluster=settings.skill_min_cluster)
    skill_executor = SkillExecutor(store, default_top_k=settings.hybrid_topk)
    feedback_collector = FeedbackCollector(store)
    dept_agent_client = DepartmentAgentClient(settings)

    auth = AuthService(store, settings)
    hr = HRService(store)
    tool_agent = ToolAgent(store, hr)
    login_limiter = MemoryRateLimiter(
        max_attempts=settings.login_max_attempts,
        window_seconds=settings.login_window_seconds,
    )
    review_engine = ReviewEngine(
        settings=settings,
        store=store,
        llm=llm,
        retrieval_agent=retrieval_agent,
        answer_agent=answer_agent,
        rule_engine=rule_engine,
        feedback_collector=feedback_collector,
    )
    strategy_evaluator = StrategyEvaluator(
        retrieval_agent, answer_agent, verifier_agent, rule_engine, skill_executor
    )

    loop_engine = LoopEngine(
        settings=settings,
        store=store,
        llm=llm,
        embeddings=embeddings,
        skill_miner=skill_miner,
        hook_engine=hook_engine,
        rule_engine=rule_engine,
        feedback_collector=feedback_collector,
        strategy_evaluator=strategy_evaluator,
        pi_runtime=pi_runtime,
    )

    orchestrator = Orchestrator(
        settings=settings,
        store=store,
        working_memory=working_memory,
        dept_memory=dept_memory,
        episodic_memory=episodic_memory,
        memory_context_builder=memory_context_builder,
        organization_memory=organization_memory,
        intent_agent=intent_agent,
        dept_router=dept_router,
        query_rewriter=query_rewriter,
        retrieval_agent=retrieval_agent,
        answer_agent=answer_agent,
        verifier_agent=verifier_agent,
        feedback_agent=feedback_agent,
        loop_engine=loop_engine,
        hook_engine=hook_engine,
        rule_engine=rule_engine,
        skill_executor=skill_executor,
        dept_agent_client=dept_agent_client,
        tool_agent=tool_agent,
        pi_runtime=pi_runtime,
    )

    container = Container(
        settings=settings,
        store=store,
        session_store=session_store,
        mongo=mongo,
        bm25=bm25,
        vector_store=vector_store,
        llm=llm,
        relay=relay,
        embeddings=embeddings,
        index_cache=index_cache,
        indexer=indexer,
        conflict_detector=conflict_detector,
        retrieval_agent=retrieval_agent,
        working_memory=working_memory,
        dept_memory=dept_memory,
        global_memory=global_memory,
        episodic_memory=episodic_memory,
        user_semantic_memory=user_semantic_memory,
        organization_memory=organization_memory,
        learning_memory=learning_memory,
        memory_context_builder=memory_context_builder,
        fact_plane=fact_plane,
        memory_retention=memory_retention,
        orchestrator=orchestrator,
        dept_agent_client=dept_agent_client,
        pi_runtime=pi_runtime,
        loop_engine=loop_engine,
        feedback_collector=feedback_collector,
        hook_engine=hook_engine,
        rule_engine=rule_engine,
        skill_miner=skill_miner,
        skill_executor=skill_executor,
        strategy_evaluator=strategy_evaluator,
        feedback_agent=feedback_agent,
        dept_router=dept_router,
        auth=auth,
        review_engine=review_engine,
        login_limiter=login_limiter,
        job_queue=job_queue,
        hr=hr,
        tool_agent=tool_agent,
        business=BusinessService(store, today=business_clock(settings)),
        workflow=Workflow(store, today=business_clock(settings)),
    )
    orchestrator.container = container  # 工具 handler 通过 container 访问 HR / 检索 / 存储
    loop_engine.container = container
    return container
