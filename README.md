# oa-pi · 基于 Pi 的企业员工助手

> **已归档。** 这是原来的 oa-pi（OA 员工助手），停止开发，代码和数据保留在 `archive` 分支，不再维护。停掉的原因：没有可信的评测，没有真实的 OA 接口和员工数据，评测题和工具对不上。
>
> 现在的两条线：
>
> - `main`：**oa-gym-pi**，企业系统里的工具调用 Agent，用 EnterpriseOps-Gym 做环境和评测。
> - `rag`：企业文档检索问答，用 EnterpriseRAG-Bench 做评测。

面向企业员工的 OA 助手，参照飞书系列[《如何基于 Pi 开发自己的 Agent 项目》](https://my.feishu.cn/wiki/REE6wlLe4iQoPKkzfGQcjY6znHb)搭建：制度问答（People、Total Rewards、Finance、Legal、Security、IT 等部门的员工手册，带引用）、个人与业务数据查询（工资条、休假、团队、报销、预算、设备、系统权限），以及在对话里发起、撤回和审批申请（请假、报销、出差、采购、权限、证明信等 16 类），按员工身份做文档 ACL 和数据权限控制。
制度语料来自 GitLab Handbook，员工与业务数据为合成数据，见 [`data/README.md`](data/README.md)。

## 业务层：Skills 与审批

- **Skills（渐进式披露）**：[`backend/app/skills/library/`](backend/app/skills/library/) 下 13 个 SKILL.md，按业务对象划分（假期、薪酬、人事服务、找人、报销、出差、采购、权限、IT 支持、安全、法务、申请与审批、团队）。系统提示里只列按员工能力过滤后的目录（名称 + 一句话）；模型调用 `load_skill` 读正文，同时解锁该 skill 声明的业务工具和可起草的申请类型；需要时用 `load_skill(name, reference=…)` 读参考资料。
- **工具**：员工侧 14 个。基础 3 个（`search_policies`、`find_employee`、`load_skill`）始终可见，9 个只读业务工具和 2 个写操作工具要先加载对应 skill；权限在服务层检查（本人 / 直属经理 / People Ops / 财务 / 安全 / 系统负责人）。
- **写操作两段式**：`prepare_request(type, fields)` / `decide_request` 只做校验并生成待确认单，界面上出现确认卡片（额度检查、阻断项、审批链），用户点「确认提交」后才生成申请单。审批按审批矩阵逐级流转（直属经理 → 部门负责人 / 财务 / 法务 / 安全 / 系统负责人），每步记审计历史；通过后自动落地（请假入假期表、权限生效、报销入账）。
- **文档 ACL**：手册大部分全员可读，只有内部操作资料受限（安全运营、会计与 FP&A、People Analytics），经理类指南（人才评估、调薪沟通、绩效改进）按角色可见。

规则与数据结构见 [`docs/business-spec.md`](docs/business-spec.md)。

打通 **「文档入库 → 智能问答 → 自我进化」** 全链路：文档自动解析入库、多智能体协同精准问答（可溯源）、Loop Engineering 自我进化（自动沉淀 Skills/Hooks/Rules）、K8s 按部门弹性伸缩。


## 架构（前后端分离 + 模块分离）

```
┌────────────┐   REST    ┌──────────────────────────┐
│ Next.js     │ ───────► │ Python Orchestrator/API  │
└────────────┘           └────────────┬─────────────┘
                                      │ 并行部门路由
                         ┌────────────┼────────────┐
                         ▼            ▼            ▼
                    dept-agent   dept-agent   dept-agent
                         └────────────┬────────────┘
                                      ▼
                        MongoDB + Redis Stream + Worker
```

| 服务 | 目录 | 职责 |
|---|---|---|
| 前端 | `web/` | React + Next.js 聊天界面 |
| 后端 | `backend/` | FastAPI：文档解析/切片/向量化、BM25+向量混合检索、MongoDB/Redis 存储、对外 REST API |
| Agent 执行引擎 | `services/pi-agent/` | 统一执行 Intent/Rewrite/Answer/Verify/Reflect 的模型推理、Agent loop 和受控工具调用 |

> Python 是唯一控制平面：负责固定 DAG、鉴权、事实、记忆、部门隔离、动态策略、灰度和回滚。
> pi 是统一的概率性 Agent 执行引擎：负责 Agent loop、模型调用和受控 tool calling。pi 不直接决定数据权限或策略发布。

## 目录结构

```
program/
├── README.md                 # 本文件
├── docker-compose.yml        # 全栈编排（MongoDB/Redis/backend/worker/pi-agent/web）
├── docker-compose.dev.yml    # 开发覆盖：源码挂载 + 热重载（make dev）
├── docker-compose.memory.yml # 轻量演示覆盖（make up-memory）
├── .env.example              # 环境变量样例
├── Makefile
├── docs/                     # 架构 / API / 部署 / Loop 文档
├── docs/change-audit.md      # 代码修改与说明文档覆盖审计
├── backend/                  # Python 后端（见 backend/README.md）
├── services/pi-agent/        # pi 智能体服务（见 services/pi-agent/README.md）
├── web/                      # Next.js 前端（见 web/README.md）
├── deploy/                   # K8s / Helm 部署（见 deploy/README.md）
└── data/                     # 企业 OA 数据：GitLab Handbook 语料、合成组织数据、评测集（见 data/README.md）
```

## 运行与开发（只用 Docker）

开发、测试、数据构建都在容器里跑，宿主机只需要 [Docker Desktop](https://www.docker.com/products/docker-desktop/) 和 make，
不用装 Python / Node，大家的环境和部署时一致。

```bash
cp .env.example .env      # 填 LLM_*、RELAY_*、INTERNAL_API_TOKEN、AUTH_SECRET
make dev                  # 开发：全栈 + 源码挂载 + 热重载
```

| 服务 | 地址 |
|---|---|
| 前端 | http://localhost:3000（`WEB_HOST_PORT`） |
| 后端 API / OpenAPI | http://127.0.0.1:8000/docs（`BACKEND_HOST_PORT`） |

`make dev` 下改 `backend/app` 由 uvicorn 自动重载，改 `services/pi-agent/src` 由 tsx 重启，改 `web/src` 由 Next 热更新；
`data/` 整个挂进容器，`make data` / `make index` 生成的文件直接写回仓库。依赖（requirements.txt / package.json）变了再跑一次 `make dev` 即可。

| 命令 | 用途 |
|---|---|
| `make dev` | 开发模式 |
| `make up` / `make up-memory` | 生产镜像起全栈 / 轻量演示（不起 Mongo、Redis、worker） |
| `make test` / `make typecheck` | 后端 pytest / web 与 pi-agent 类型检查 |
| `make logs S=backend` / `make sh S=web` | 看日志 / 进容器 |
| `make ps` / `make down` / `make reset` | 状态 / 停止（保留数据卷）/ 连数据卷一起删 |

MongoDB、Redis、pi-agent 只在容器网络内可见。`DEMO_SEED=true`（默认）时后端启动会写入组织与业务数据并入库制度语料，
可以直接用演示账号登录。端口冲突、索引缓存、部署注意事项见 [`docs/deployment.md`](docs/deployment.md)。

## 环境变量（关键项）

| 变量 | 说明 | 默认 |
|---|---|---|
| `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | 主力对话模型 | — |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_MODEL` | 备用对话模型（未配置 `LLM_*` 时使用） | `deepseek-v4-flash` |
| `RELAY_API_KEY` / `RELAY_BASE_URL` | 中转站（Embedding、重排） | `https://yunwu.ai/v1` |
| `EMBEDDING_MODEL` | 向量模型（经中转站） | `text-embedding-3-large` |
| `RERANKER_MODEL` | bge 重排模型（经中转站） | `BAAI/bge-reranker-v2-m3` |
| `PI_AGENT_ENABLED` | 是否使用 pi 统一执行概率性 Agent；失败时自动回退 Python 本地实现 | `true` |
| `PI_RUNTIME_TIMEOUT_*` | pi Intent/Rewrite/Answer/Verify/Reflect 分阶段超时 | `8/10/45/20/45s` |
| `DEPT_AGENTS_ENABLED` / `DEPT_ID` | 全局部门路由开关 / 部门 Pod 强制范围 | `false` / 空 |
| `VECTOR_BACKEND` | 向量存储；K8s 使用共享 `mongo` | `memory` |
| `STORAGE_MODE` | `mongo` / `memory` | `mongo` |
| `AUTH_SECRET` | Token 签名密钥（**生产必须改为强随机值**） | dev 占位值 |
| `INTERNAL_API_TOKEN` | 内部接口 `/internal/*` 共享令牌（backend 与 pi-agent 一致） | 空（未配置则内部接口不可用） |
| `SEED_DEMO_USERS` | 是否创建演示账号（生产设 `false`） | `true` |
| `MAX_UPLOAD_MB` | 文档上传大小上限 | `20` |
| `LOGIN_MAX_ATTEMPTS` / `LOGIN_WINDOW_SECONDS` | 登录失败限流 | `5` / `300` |
| `MEMORY_SESSION_TTL_SECONDS` | Redis 工作记忆 TTL | `1800` |
| `MEMORY_EVENT_RETENTION_DAYS` / `MEMORY_SUMMARY_RETENTION_DAYS` | 情景事件/摘要保留期 | `90` / `180` |
| `MEMORY_EXTRACT_IDLE_SECONDS` / `MEMORY_EXTRACT_MAX_PENDING_TURNS` | 会话空闲多久或攒够几轮后抽取用户记忆 | `1800` / `10` |
| `MEMORY_USER_FULL_RECALL_MAX` | 用户记忆不超过这么多条时全部注入 | `30` |
| `MONGO_INITDB_ROOT_USERNAME` / `MONGO_INITDB_ROOT_PASSWORD` | MongoDB 根账号（compose 初始化） | `oa_admin` / 强随机 |
| `REDIS_PASSWORD` | Redis 口令（compose requirepass） | 强随机 |


## 各模块 README

- [`backend/README.md`](backend/README.md)
- [`services/pi-agent/README.md`](services/pi-agent/README.md)
- [`web/README.md`](web/README.md)
- [`deploy/README.md`](deploy/README.md)
- [`docs/architecture.md`](docs/architecture.md) · [`docs/api.md`](docs/api.md) · [`docs/deployment.md`](docs/deployment.md) · [`docs/loop-engineering.md`](docs/loop-engineering.md)

## 技术栈

Python 3.12 · FastAPI · MongoDB(motor) · Redis · Next.js 15 · React 19 · TypeScript ·
[pi](https://github.com/earendil-works/pi)（pi-agent-core + pi-ai）· OpenAI 兼容对话模型 ·
text-embedding-3-large / bge-reranker-v2-m3（经中转站）· Docker · Kubernetes · Helm

## 验证

```bash
make test        # 后端单元测试
make typecheck   # web 与 pi-agent
```

评测集位于 `data/eval/cases.jsonl`（构建方式见 `data/README.md`），`make eval` 按题型输出 Recall@5、MRR、引用正确率、答案一致性、拒答率和旧版误引率。
部门 Agent 的 1→20 副本负载测试见 `loadtest/README.md`。

## 记忆与事实边界

制度文档（`documents/chunks`）是唯一的事实来源，不算记忆；回答里的制度引用只能来自它。记忆分几层：

| 层 | 存在哪 | 作用 |
|---|---|---|
| 工作记忆 | Redis，30 分钟 | 最近 10 条消息、实体、本轮检索到的 chunk ID |
| 情景记忆 | `conversation_events` / `conversation_summaries` | 只追加的会话事件和摘要，也是自动记忆的原料 |
| 用户记忆 | `user_instructions` / `user_memory_items` | 用户自己写的回复偏好 + 一句话一条的长期记忆 |
| 组织记忆 | `org_memory_items` | 绑定官方来源的 FAQ / 流程提示，源文档失效即失效 |
| 程序性记忆 | Skills / Hooks / Rules / 实验 | 改变下一轮的执行方式，支持灰度和回滚 |

用户记忆的要点：

- **会话结束后批量抽取**：会话空闲 30 分钟（或攒够 10 轮）后，对整段对话做一次抽取、按需一次合并，每轮回答不额外调用 LLM。
- **带时效和来源**：每条记忆记下用户原话和成立时间；被新说法取代或否定时只标失效、不删除，用户在「个性化」面板里能看到依据。
- **记忆少就全给**：不超过 30 条时全部放进上下文，超过才按向量相似度和权威等级召回。

详见 [`backend/app/memory/README.md`](backend/app/memory/README.md)。

## 数据来源与许可

- 制度语料来自 [GitLab Handbook](https://handbook.gitlab.com/)，© GitLab Inc.，按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 使用；语料不随仓库分发，由脚本从原仓库重建。
- 员工、工资条、休假等人事数据全部为脚本生成的假数据，不对应任何真实个人。
