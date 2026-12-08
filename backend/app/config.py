"""集中配置：从环境变量 / .env 读取。

DeepSeek 为主力对话模型；中转站（OpenAI 兼容）用于 bge 等非 DeepSeek 模型。
"""
from __future__ import annotations

from functools import lru_cache

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # 后端在 backend/ 下启动时也读取 repo 根目录的 .env（docker-compose 用的同一份）；后者优先
    model_config = SettingsConfigDict(env_file=("../.env", ".env"), env_file_encoding="utf-8", extra="ignore")

    # ---- 服务 ----
    app_name: str = "OA 助手 · 企业员工助手"
    host: str = "0.0.0.0"
    port: int = 8000
    log_level: str = "INFO"
    # 显式列出允许的前端来源（生产替换为实际域名）；带凭据请求不允许通配符
    cors_origins: str = "http://localhost:3000,http://localhost:8080"
    api_prefix: str = "/api/v1"

    # ---- DeepSeek（主力对话模型） ----
    deepseek_api_key: str = ""
    deepseek_base_url: str = "https://api.deepseek.com"
    deepseek_model: str = "deepseek-v4-flash"
    deepseek_temperature: float = 0.1
    deepseek_max_tokens: int = 2048
    deepseek_timeout: float = 60.0

    # ---- 通用对话模型（任意 OpenAI 兼容服务，如 Turing API）：配置了 LLM_API_KEY 就替代 DeepSeek ----
    llm_provider: str = ""  # 仅用于日志 / trace 标识，如 turing
    llm_api_key: str = ""
    llm_base_url: str = ""
    llm_model: str = ""

    @field_validator("llm_api_key", "deepseek_api_key", "relay_api_key", mode="before")
    @classmethod
    def _drop_placeholder_key(cls, v: object) -> object:
        """从 .env.example 复制过来的占位 key（sk-xxxx…）视为未配置，避免拿无效 key 反复请求被限流。"""
        if isinstance(v, str) and ("xxxx" in v.lower() or v.strip() in {"sk-", "your-key", "changeme"}):
            return ""
        return v

    # ---- 中转站（非 DeepSeek 模型，OpenAI 兼容） ----
    relay_api_key: str = ""
    relay_base_url: str = "https://yunwu.ai/v1"
    relay_model: str = "gpt-5.5"

    # ---- Embedding ----
    # provider: relay | local | hash
    # 注意：该中转站不提供 bge-m3 embedding，实测可用 text-embedding-3-large(3072)
    embedding_provider: str = "relay"
    embedding_model: str = "text-embedding-3-large"
    embedding_dim: int = 3072

    # ---- 业务日期 ----
    # 冻结业务系统的"今天"（YYYY-MM-DD）。合成数据停在某一天，评测要用固定日期才能复现
    # "上个月""这季度""下周三"这类相对时间的标准答案；留空 = 系统时钟。
    oa_today: str = ""

    # ---- 存储 ----
    storage_mode: str = "mongo"  # mongo | memory
    mongodb_uri: str = "mongodb://localhost:27017"
    mongodb_db: str = "oa_pi"
    redis_addr: str = "redis://localhost:6379"
    redis_db: int = 0
    async_stream_name: str = "oa:jobs"
    upload_storage_dir: str = "/tmp/oa-pi-uploads"

    # ---- Agent ----
    # progressive：初始只给 3 个基础工具，load_skill 后追加业务工具（工具列表变化会让后续轮次的前缀缓存失效）
    # fixed：一开始就给出用户有权用的全部工具（列表不变），仍要求先 load_skill 才能执行
    agent_tool_mode: str = "fixed"
    # default：用户画像在最前；cache：不变的内容在前，按"全员 → 按角色 → 按用户 → 按天 → 按请求"排序
    agent_prompt_layout: str = "cache"
    # ---- 可切换的对话模型（输入框右下角）：主模型 + 下面这些中转站模型 ----
    chat_models: str = ("deepseek-v4-pro,turing/gpt-5.5,turing/claude-sonnet-5-5,turing/gemini-3.8-flash,"
                        "qwen3.8-max,glm-5.4,kimi-k3.1-pro")
    default_chat_model: str = ""  # 空 = 主模型
    # 估算费用用的单价：MODEL_PRICES='{"模型名": [未命中输入, 命中缓存输入, 输出]}'（每百万 token）。
    # 不预置任何价格：网关价、合同价各不相同，没配的模型只统计 token，不估算费用
    llm_price_currency: str = "$"
    model_prices: str = ""

    # ---- 检索 ----
    vector_backend: str = "memory"  # memory | mongo | chroma | milvus
    hybrid_topk: int = 5
    bm25_top: int = 20
    vector_top: int = 20
    reranker_enabled: bool = True
    reranker_model: str = "BAAI/bge-reranker-v2-m3"
    # 入库持久化缓存（向量 + 每文档 LLM 元数据）：默认 <repo>/data/index/cache.sqlite3
    index_cache_enabled: bool = True
    index_cache_dir: str = ""
    # MongoVectorStore 进程内 numpy 缓存发现其它进程写入后，最短多久全量重载一次（秒）
    mongo_vector_refresh_seconds: float = 5.0

    # ---- pi 智能体服务（Harness + Loop 深度整合） ----
    # Python Harness 是唯一生产问答运行时；pi-agent 保留为实验服务，默认不接主链。
    pi_agent_enabled: bool = True
    pi_agent_url: str = "http://localhost:8100"
    pi_agent_timeout: float = 120.0
    pi_runtime_timeout_intent: float = 8.0
    pi_runtime_timeout_rewrite: float = 10.0
    pi_runtime_timeout_answer: float = 45.0
    pi_runtime_timeout_verify: float = 20.0
    pi_runtime_timeout_reflect: float = 45.0

    # ---- 部门 Agent 服务发现 ----
    dept_id: str = ""
    dept_agents_enabled: bool = False
    dept_agent_url_template: str = "http://dept-agent-{slug}:8000"
    dept_agent_timeout: float = 6.0
    dept_agent_partial_timeout: float = 2.0

    # ---- Loop 进化 ----
    loop_enabled: bool = True
    skill_min_cluster: int = 20      # 7 天窗口内同模式问题最小次数
    skill_sandbox_min_success: float = 0.85
    hook_high_confidence: float = 0.9  # 高置信度自动生效阈值
    loop_phase: str = "human_in_loop"  # human_in_loop | human_on_loop | human_out_of_loop（默认从 Phase 1 起步）
    loop_gray_percent: float = 0.1
    loop_rollback_min_samples: int = 10
    loop_rollback_margin: float = 0.1
    review_sample_rate: float = 0.1

    # ---- 记忆治理（事实平面 + 五个记忆平面）----
    memory_session_ttl_seconds: int = 1800
    memory_event_retention_days: int = 90
    memory_summary_retention_days: int = 180
    memory_user_retention_days: int = 180
    memory_topic_retention_days: int = 90
    memory_max_recent_messages: int = 10
    memory_context_max_chars: int = 6000
    memory_user_limit: int = 8
    memory_user_full_recall_max: int = 30      # 用户记忆不超过这么多条时全部注入，不做向量召回
    memory_extract_idle_seconds: int = 1800    # 会话空闲多久后做一次自动记忆抽取
    memory_extract_max_pending_turns: int = 10  # 未抽取轮数达到这么多时不等空闲，立即抽取
    memory_org_limit: int = 8

    # ---- 鉴权 ----
    auth_secret: str = "oa-pi-dev-secret-change-me"
    auth_token_ttl_hours: int = 24
    # 内部接口（/internal/*）共享 Token：为空则内部接口不可用（fail-closed）
    internal_api_token: str = ""
    # 演示种子账号开关：生产务必 SEED_DEMO_USERS=false（并删除已创建的演示账号）
    seed_demo_users: bool = True
    # 本地演示：启动时写入 data/org 员工数据，并后台入库制度语料（memory 模式用）。
    # demo_corpus_per_dept=0 表示入库 data/corpus/manifest.jsonl 全部核心语料；>0 时每个部门只取 N 篇演示子集。
    # 向量 / 元数据命中 data/index 缓存时全量入库只需本地 CPU 时间（先跑 scripts.build_index 预热）。
    demo_seed: bool = False
    demo_corpus_per_dept: int = 0
    demo_ingest_concurrency: int = 4
    # 登录限流（内存版，单进程有效）
    login_max_attempts: int = 5
    login_window_seconds: int = 300

    # ---- 上传限制 ----
    max_upload_mb: int = 20

    # ---- 人工审核 Loop（部门渐进退出）----
    review_question_count: int = 3       # 新文档入库后自动生成的测试题数量
    review_accuracy_threshold: float = 0.8   # 正确率超过该阈值后取消人工审核
    review_min_samples: int = 5          # 达到阈值所需的最小审核样本数

    # ---- 超时（全链路） ----
    timeout_intent: float = 1.0
    timeout_retrieval: float = 2.0
    timeout_answer: float = 5.0
    timeout_verify: float = 3.0

    @property
    def cors_origin_list(self) -> list[str]:
        if self.cors_origins.strip() == "*":
            return ["*"]
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()


def chat_llm_configured(settings: "Settings") -> bool:
    """是否配置了可用的对话模型（通用 LLM_* 或 DeepSeek）。"""
    return bool(settings.llm_api_key or settings.deepseek_api_key)
