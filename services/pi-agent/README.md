# oa-gym-pi · pi Agent Runtime

基于 [pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`）的 Agent 执行引擎，
在 EnterpriseOps-Gym 的题目里跑 function-calling 循环。

> Python 后端是控制平面：建库、发现与过滤工具、判分、记录都在后端；pi 只负责 Agent 循环和模型调用。

一次运行的数据流：

```
backend ──POST /v1/agent/loop──▶ pi（runId + 题目的 system_prompt + user_prompt + 本题工具的 JSON Schema）
                                  │ 模型决定调用工具，例如 create_new_hr_case
pi ──POST {BACKEND_URL}/api/v1/internal/tools/{name}（run_id + args，X-Internal-Token）──▶ backend
                                  │ backend 按 run_id 找回本题 Episode，转发到 gym 的 MCP 服务（带 x-database-id）
pi ◀──────────────────────────────┘ 结果原文回给模型（业务错误以 "ERROR: " 开头）；直到模型给出最终回复
```

## 目录结构

```
services/pi-agent/src/
├── config.ts     # 环境配置（LLM_* 优先，DEEPSEEK_* 备选）
├── providers.ts  # 模型注册（main / relay 两个供应商，与后端同名）+ 运行时装配
├── loop.ts       # function-calling 循环、用量与 transcript 提取
├── backend.ts    # 回调后端 /api/v1/internal/tools/{name}
├── server.ts     # Fastify：/health、/v1/agent/loop
├── doctor.ts     # 自检（模型连通 + 一轮工具调用）
└── index.ts      # 入口
```

## 接口

仅供后端调用，要求请求头 `X-Internal-Token`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 探活 |
| POST | `/v1/agent/loop` | `runId`、`systemPrompt`、`prompt`、`tools`、`maxSteps`（≤60）、`timeoutMs`、`model?`（`{provider, id}`），返回 `output`、`usage`（每次模型调用）、`transcript`、`steps` |

## 运行

在仓库根目录：`make dev` 时容器跑 `tsx watch`，挂载 `src/` 自动重启；`make up` 用编译后的生产镜像。
`make pi-doctor` 验证 pi + 对话模型是否可用，`make typecheck` 做类型检查。服务只在容器网络内（:8100），由 backend 调用。

## 环境变量

| 变量 | 说明 |
|---|---|
| `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | 通用 OpenAI 兼容对话模型；配置了 `LLM_API_KEY` 时优先，与后端读取同一组变量 |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` | 未配置 `LLM_API_KEY` 时使用的备选提供方 |
| `RELAY_API_KEY` / `RELAY_BASE_URL` | 中转站（provider `relay`），后端选了中转站模型时用 |
| `BACKEND_URL` | Python 后端地址（工具回调 `{BACKEND_URL}/api/v1/internal/tools/{name}`） |
| `INTERNAL_API_TOKEN` | 内部接口共享令牌，必须与后端一致 |
| `PORT` / `HOST` | 监听地址，默认 `0.0.0.0:8100` |

模板见 [`.env.example`](./.env.example)。

## 关键设计

1. **工具由后端下发**：pi 不内置任何工具；每道题的工具 schema（来自 gym 的 MCP `tools/list`，已按 selected_tools −
   restricted_tools 过滤，名字规整成 `^[a-z][a-z0-9_]{1,63}$`）随请求到达，执行一律回调后端。
2. **提示词来自题目**：system 就是题目自带的领域规则，和官方 ReAct 基线一致，pi 不加料。
3. **只有这一套 Agent 循环**：后端不再有 Python 版的备用循环；pi 不可用时这一轮直接记失败（库可能已被改过，不在同一个库上重跑）。
4. **不存状态，多轮靠 history**：每次请求就是一轮。返回的 `messages` 是本轮结束时的完整上下文，后端存在会话里，
   下一轮作为 `history` 原样传回（`initialState.messages`）；`transcript` 和 `usage` 只含本轮新增的部分。
