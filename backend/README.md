# OA 助手后端（Python + FastAPI）

企业 OA 员工助手的控制平面：员工用自然语言查询公司制度（GitLab Handbook 语料：报销、差旅、休假、福利、IT 设备、安全合规等）
以及本人的 HR 数据（工资条、休假记录、下属、同事信息）。实现 L1 接入层（API）、L2 Harness 协同层、L3 Loop 进化层、L4 数据与检索层。

## 目录结构

```
backend/
├── app/
│   ├── main.py              # FastAPI 入口 + lifespan + /metrics + 种子账号/字段回填
│   ├── config.py            # 环境配置（LLM_* / DeepSeek / 中转站 / 存储 / Loop / 鉴权 / 审核）
│   ├── deps.py              # 依赖装配（构建全局单例容器，含 auth / review_engine）
│   ├── auth.py              # 鉴权：用户账号 + HMAC Token + 角色（employee/admin，能力由员工属性推导）
│   ├── api/                 # L1 接入层
│   │   ├── router.py        # 路由汇总
│   │   ├── schemas.py       # 请求/响应模型
│   │   ├── deps.py          # 鉴权依赖（get_optional_user / require_user / require_admin）
│   │   └── routes/          # auth / chat / hr / documents / departments / feedback / memory / admin / internal / health
│   ├── oa/                  # 企业 OA 领域：用户上下文与能力、HRService 数据权限、部门路由关键词、元问题、离线 ToolAgent
│   ├── harness/             # L2 协同层
│   │   ├── orchestrator.py  # 总调度：元问题 → Agent 循环 → Verifier → 重写/拒答；离线路径
│   │   ├── agent_runner.py  # Function-calling Agent 循环（pi 运行时优先，失败回退 Python 原生循环）
│   │   ├── toolkit.py       # 唯一工具注册表 + 权限白名单 + 工具执行（问答工具与 reflect 工具）
│   │   ├── agent_prompt.py  # Agent 系统提示词（英文）与引用重编号
│   │   ├── base.py          # Intent / Answer / Citation / Verification 类型
│   │   └── agents/          # Intent / DeptRouter / Rewriter / Retrieval / Answer / Verifier / Feedback（结构化单步 Agent 与离线回退）
│   ├── integrations/
│   │   └── pi_runtime.py    # pi Agent Runtime 客户端（/v1/agent/run、/v1/agent/loop）
│   ├── loop/                # L3 Loop 进化层
│   │   ├── loop_engine.py   # Execute→Observe→Reflect→Adapt→Deploy（Reflect 走 reflect 工具的 Agent 循环）
│   │   ├── skill_miner.py   # DBSCAN 聚类 + Skill 草稿 + 沙箱回测
│   │   ├── default_skills.py # 3 条幂等可执行基线 Skill
│   │   ├── skill_executor.py # workflow、灰度分桶和 outcome
│   │   ├── hook_engine.py   # 事件响应钩子（如报销电脑 → Finance + IT）
│   │   ├── rule_engine.py   # 硬约束规则
│   │   └── feedback_collector.py
│   ├── review/              # 人工审核 Loop（人在环中/环上/环外）
│   │   └── review_engine.py # 自动出题 → 系统作答 → 审核单 → 累计正确率 → 渐进退出
│   ├── memory/              # 事实平面 + 会话/情景/用户/组织/学习五个记忆平面 + 全局记忆（财年日历、术语表）
│   ├── retrieval/           # L4 BM25 + 向量 + 混合检索 + 重排
│   ├── pipeline/            # 文档解析 / 清洗 / 切片 / 元数据 / 索引 / 冲突检测
│   ├── llm/                 # 通用 OpenAI 兼容 LLM / DeepSeek / 中转站客户端 + Embedding
│   ├── storage/             # MongoDB / Redis / 统一存储(含内存回退)
│   └── utils/               # 日志 / Prometheus 指标
├── scripts/                 # seed_company（组织/员工/工资条/财年日历）/ ingest_corpus（Handbook 语料）/ 评测 / Worker / 自检
├── tests/                   # 单元 + 端到端冒烟测试（conftest 强制离线配置）
├── requirements.txt
├── pyproject.toml
└── Dockerfile
```

## 环境要求

- Python 3.9+（推荐 3.11）
- MongoDB 7.0（可选，`STORAGE_MODE=memory` 时无需）
- Redis 7（可选，memory 模式回退内存）

## 安装

### 方式一：Docker（推荐）

```bash
# 在项目根目录 program/ 下
docker compose up --build
```

### 方式二：本地

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# 配置密钥
cp ../.env.example ../.env   # 编辑填入 LLM_API_KEY/LLM_BASE_URL/LLM_MODEL（或 DEEPSEEK_API_KEY）与 RELAY_API_KEY

# 内存模式启动（无需 MongoDB/Redis，快速体验）
export STORAGE_MODE=memory
export EMBEDDING_PROVIDER=hash   # 无网络时用确定性向量
uvicorn app.main:app --reload --port 8000
```

### 可选依赖

- 向量检索：`pip install chromadb`（或设置 `VECTOR_BACKEND=chroma`）
- 本地向量：`pip install sentence-transformers`（`EMBEDDING_PROVIDER=local`）
- OCR 扫描件：`pip install paddleocr paddlepaddle`（体积大，按需）

## 环境变量（关键）

| 变量 | 说明 |
|---|---|
| `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | 通用 OpenAI 兼容对话模型（如 Turing）；配置了 `LLM_API_KEY` 时优先于 DeepSeek，pi-agent 读取同一组变量 |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` | 备选对话模型（未配置 `LLM_API_KEY` 时使用，默认 `deepseek-v4-flash`） |
| `PI_AGENT_ENABLED` / `PI_AGENT_URL` / `INTERNAL_API_TOKEN` | pi Agent Runtime 开关、地址与内部接口令牌 |
| `RELAY_API_KEY` / `RELAY_BASE_URL` | 中转站（OpenAI 兼容），用于 bge 等非 DeepSeek 模型 |
| `EMBEDDING_PROVIDER` / `EMBEDDING_MODEL` | `relay`(`text-embedding-3-large`) / `local` / `hash` |
| `STORAGE_MODE` | `mongo` / `memory` |
| `LOOP_PHASE` | `human_in_loop` / `human_on_loop` / `human_out_of_loop` |
| `AUTH_SECRET` | Token 签名密钥（生产务必修改） |
| `REVIEW_QUESTION_COUNT` / `REVIEW_ACCURACY_THRESHOLD` / `REVIEW_MIN_SAMPLES` | 人工审核 Loop：出题数 / 退出阈值 / 最小样本 |

## 运行与验证

```bash
# 种子数据（部门/员工/工资条/同义词/财年日历/默认规则）
python -m scripts.seed_company

# 入库制度语料（需先按 ../data/README.md 构建数据）
python -m scripts.ingest_corpus

# 预热入库缓存：全量 1,081 篇核心语料走一遍入库管线，向量与 LLM 元数据写入 ../data/index/cache.sqlite3
# （默认强制 memory 存储，只填缓存；--limit N 试跑，--bench 50 顺带测检索延迟，--startup 模拟启动入库计时）
.venv/bin/python -m scripts.build_index --concurrency 8

# 测试
pytest
```

## 关键设计说明

1. **问答主链（配置了对话模型）**：元问题路由（问候 / 能力 / 身份，按用户工具白名单直答）→
   Function-calling Agent 循环（`harness/agent_runner.py`）→ Verifier 用检索证据与工具返回核对 →
   不通过带意见重写一次 → 仍不通过则拒答。系统提示词在 `harness/agent_prompt.py`（英文）。
2. **单一工具注册表**：`harness/toolkit.py` 定义全部工具——问答工具 `search_policies` / `get_payslip` /
   `list_time_off` / `list_direct_reports` / `find_employee` / `get_fiscal_calendar` / `lookup_glossary`，
   Reflect 工具 `list_bad_cases` / `get_trace` / `propose_rule` / `propose_skill` / `propose_hook`。
   工具白名单按用户能力（employee / manager / people_ops / admin）生成，数据级权限再由 `HRService` 与文档 ACL 校验
   （例如员工只能查本人工资条，经理可查直属下属的休假）。
3. **pi 执行面**：Agent 循环优先交给 pi（`POST /v1/agent/loop`，随请求下发 runId、系统提示词、消息与工具 JSON Schema）；
   pi 执行工具时回调 `POST /api/v1/internal/tools/{name}`（带 run_id），由 Python 找回该次运行的权限上下文与证据库。
   结构化单步 Agent（intent / rewrite / answer / verify）走 `POST /v1/agent/run`。pi 不可用时回退 Python 原生循环。
4. **离线路径（未配置对话模型）**：规则 `ToolAgent`（`oa/tool_agent.py`）查 HR 数据；制度问题走
   Intent → Hook → Rewrite → 混合检索 → 原文摘录（extractive RAG），系统不因模型不可用而崩溃。
5. **混合检索**：BM25（jieba，中英文，倒排表）+ 向量（`text-embedding-3-large`/local/hash）RRF 融合 + 重排。
   向量库为 numpy float32 矩阵（归一化行 + 部门编码掩码 + argpartition top-k）；`VECTOR_BACKEND=mongo` 时向量持久化在
   Mongo、查询走进程内 numpy 缓存（`vector_meta.revision` 发现其它 Pod 写入后重载，间隔 `MONGO_VECTOR_REFRESH_SECONDS`）。
   入库缓存（`INDEX_CACHE_ENABLED` / `INDEX_CACHE_DIR`，默认 `<repo>/data/index/`）：向量按 sha1(模型+维度+文本)、
   元数据抽取 / 冲突判定按 sha1(提示词) 缓存；hash 回退向量和 LLM 失败默认值不写缓存。`DEMO_SEED=true` 启动时后台
   入库全量核心语料（`DEMO_CORPUS_PER_DEPT=0`；>0 则每部门 N 篇演示子集），缓存预热后不再调用网关。
6. **Loop 自进化**：反馈队列 → Reflect Agent 归因（调用 reflect 工具）→ Skill/Hook/Rule 提案（pending）→
   人工审核 + 灰度 A/B → 失败自动回滚，按 `LOOP_PHASE` 控制人在环中/环上/环外。
7. **统一存储抽象**：`DataStore` 接口 + Mongo/Memory 双实现，离线可跑、可测。
8. **鉴权与角色**：登录签发带 `iat/exp` 的 HMAC Token；身份只从 Token 获取，能力由员工属性（是否有下属、所在部门等）推导。
9. **人工审核 Loop**：新制度入库自动出题 → 系统作答 → 发部门管理员审核单 → 累计题库/反馈，
   部门正确率超阈值且样本达标后进入 `human_out_of_loop`，并保留稳定抽检和错误回退。
10. **可信记忆**：官方制度文档保持独立事实平面；`MemoryContextBuilder` 选择性注入五类记忆，
    组织 FAQ 必须回查 active 原始 chunk，用户可查看和删除自己的低敏长期记忆；财年日历与术语表在全局记忆中。
11. **可观测 Loop 作业**：手动 Loop 经 Redis Stream 异步执行，作业持续记录阶段进度并返回结构化报告。

## API 文档

启动后访问 http://localhost:8000/docs 。接口清单见 [../docs/api.md](../docs/api.md)。
