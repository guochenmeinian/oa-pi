# OA 助手 pi Agent Runtime

基于 [pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`）实现的 Agent 执行引擎，
服务于企业 OA 员工助手（公司制度问答 + 工资条 / 休假 / 组织信息等 HR 工具）。

> Python 后端是唯一控制平面；pi Runtime 只负责执行 Agent 循环与模型调用，不读业务数据库、不判定权限。

## 架构职责

| 服务 | 职责 |
|---|---|
| **pi Runtime（本服务）** | Function-calling Agent 循环、单步结构化 Agent（intent / rewrite / answer / verify）的模型调用与 JSON 解析 |
| **Python 控制平面** | 鉴权、元问题路由、工具注册表与权限白名单（`app/harness/toolkit.py`）、HRService 数据级权限、事实检索、记忆、系统提示词（`app/harness/agent_prompt.py`）、Verifier、Loop 策略发布与回滚 |

一次 Agent 循环的数据流：

```
Python agent_runner ──POST /v1/agent/loop──▶ pi（runId + systemPrompt + messages + 工具 JSON Schema）
                                              │ 模型决定调用工具，例如 get_payslip / search_policies
pi ──POST {BACKEND_URL}/api/v1/internal/tools/{name}（run_id + args，X-Internal-Token）──▶ Python toolkit
                                              │ Python 按 run_id 找回用户权限上下文与证据库，执行并返回结果
pi ◀──────────────────────────────────────────┘ 直到模型给出最终答案 → 返回 data.output（字符串）
```

工具列表随每次请求下发，且已按当前员工能力（employee / manager / people_ops / admin）过滤；pi 无法扩大工具权限。

## 目录结构

```
services/pi-agent/
├── src/
│   ├── config.ts        # 环境配置（LLM_* 优先，DEEPSEEK_* 备选）
│   ├── providers.ts     # pi-ai 提供方（OpenAI chat-completions 兼容端点）
│   ├── runtime.ts       # 运行时装配（model + streamFn）
│   ├── agents.ts        # runAgent（单步结构化 Agent）+ runToolLoop（Function-calling 循环）
│   ├── backend.ts       # 回调 Python /api/v1/internal/tools/{name}
│   ├── server.ts        # Fastify HTTP 服务
│   ├── doctor.ts        # pi 侧自检（模型连通 + 一轮工具调用）
│   └── index.ts         # 入口
├── Dockerfile
└── package.json
```

## 接口

所有业务接口仅供 Python 后端调用，要求请求头 `X-Internal-Token`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 探活 |
| POST | `/v1/agent/run` | 单步结构化 Agent：`agentType`（intent / rewrite / answer / verify）、`systemPrompt`、`prompt`、`outputMode`（text / json）、`timeoutMs`、`traceId`，返回 `data.output` |
| POST | `/v1/agent/loop` | Function-calling Agent 循环：`runId`、`systemPrompt`、`messages`、`tools`、`maxSteps`、`timeoutMs`，返回 `data.output`（最终答案文本） |

## 本地运行

```bash
cd services/pi-agent
npm install
npm run doctor       # 验证 pi + 对话模型是否可用
npm run dev          # tsx watch 开发模式（:8100）
npm run build && npm start   # 生产模式
```

## 环境变量

| 变量 | 说明 |
|---|---|
| `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | 通用 OpenAI 兼容对话模型（如 Turing）；配置了 `LLM_API_KEY` 时优先，与后端读取同一组变量 |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` | 未配置 `LLM_API_KEY` 时使用的备选提供方 |
| `BACKEND_URL` | Python 后端地址（工具回调 `{BACKEND_URL}/api/v1/internal/tools/{name}`） |
| `INTERNAL_API_TOKEN` | 内部接口共享令牌，必须与后端一致 |
| `PORT` / `HOST` | 监听地址，默认 `0.0.0.0:8100` |

模板见 [`.env.example`](./.env.example)。

## 关键设计

1. **工具由 Python 定义**：pi 不内置任何业务工具；工具 schema 随请求到达，执行一律回调后端，
   权限、数据过滤（如员工只能看本人工资条、经理可看直属下属休假）和证据登记都在 Python 侧完成。
2. **提示词由 Python 管理**：系统提示词在 `app/harness/agent_prompt.py`，pi 只负责执行。
3. **Loop 边界**：生产 Loop 由 Python `LoopEngine` + Redis Stream Worker 控制；Reflect 阶段同样通过
   `/v1/agent/loop` 执行，使用 reflect 工具（`list_bad_cases` / `get_trace` / `propose_rule` / `propose_skill` / `propose_hook`），
   提案一律进入待审核状态，pi 不负责策略发布。
4. **故障降级**：Runtime 不可用、超时或输出不合法时，Python 回退到原生 Agent 循环 / 本地 LLM / 规则路径。
