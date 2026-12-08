# oa-gym-pi

一个工具调用 Agent 的 harness，环境用 [EnterpriseOps-Gym](https://github.com/ServiceNow/EnterpriseOps-Gym)（ServiceNow，arXiv 2603.13594）的 7 个企业系统沙盒（HR、ITSM、CSM、邮件、日历、网盘、Teams）。两种用法：

- **对话**：选一个环境，开一个专属的库，和 Agent 多轮对话。每一轮调了哪些工具、参数是什么、返回了什么，都显示在对话里。
- **评测**：649 道题，用官方的 SQL 检查判分，可以和论文的分数直接比。

这个仓库有三个分支，三条线：

| 分支 | 内容 |
|---|---|
| `main`（本分支） | **oa-gym-pi**：企业系统里的工具调用 Agent。环境和评测用 EnterpriseOps-Gym |
| `rag` | **RAG**：企业文档检索问答。评测用 [EnterpriseRAG-Bench](https://github.com/onyx-dot-app/EnterpriseRAG-Bench)（Onyx，arXiv 2605.05253） |
| `archive` | **原来的 oa-pi**：OA 员工助手（制度问答 + RAG + 记忆），已停止开发 |

`archive` 停掉的原因：它没有可信的评测，没有真实的 OA 接口和员工数据，评测题和工具对不上。现在两条线各用一个公开基准，基准自带沙盒或语料，判分是程序化的。

## 基准是什么

649 道题（oracle 模式），8 个领域：

| 领域 | 题数 | 服务 |
|---|---|---|
| hr | 102 | sn-hr-internal |
| itsm | 103 | gym-itsm-mcp |
| csm | 103 | sn-csm-server |
| email | 67 | gym-email-mcp |
| drive | 64 | gym-google-drive-mcp |
| calendar | 61 | gym-calendar |
| teams | 61 | gym-teams-mcp |
| hybrid | 88 | 以上若干个组合 |

每个领域服务是一个 Docker 容器，对外提供：

- MCP 工具：JSON-RPC 接口 `/mcp`，请求头 `x-database-id` 指定库，用户身份也放在请求头里。
- 建库接口：`/api/seed-database`。
- 判分用的 SQL 接口：`/api/sql-runner`。

**每道题都新建一个独立的库**，Agent 改的是这个库，跑完后用 SQL 查库来判分。

下面是一道 HR 题的样子，节选自 `data/gym/tasks/oracle/hr.jsonl`：

```jsonc
{
  "task_id": "task_20251212_194942_087_761f6b82_451ef3b7",
  "system_prompt": "…12515 字的领域规则（HR 流程、字段约束、权限）…",
  "user_prompt": "A high-severity HR compliance alert … Maria Garcia …\n1. Legal Case Initiation: Create a Critical Priority HR Case …\n4. Immediate Offboarding …\n5. Access Revocation: … remove her from the \"Field Support Team\" …",
  "selected_tools": ["get_user_using_name", "create_new_hr_service", "create_new_hr_case", "create_hr_case_task",
                     "create_checklist", "offboard_hr_profile", "update_user_details", "remove_group_membership", "…共 12 个"],
  "gym_servers_config": [{"mcp_server_name": "sn-hr-internal", "mcp_server_url": "http://localhost:8008",
                          "seed_database_file": "hr/dbs/db_1765529350682_48wb3wot7.sql",
                          "context": {"x-access-token": "hr_token_sarah_chen_001"}}],
  "verifiers": [   // 7 条，全部通过才算这道题通过
    {"name": "Verify User Deactivation", "verifier_type": "database_state", "gym_name": "sn-hr-internal",
     "validation_config": {"query": "SELECT count(*) FROM user WHERE email = 'maria.garcia@techcorp.com' AND active = 0;",
                           "expected_value": 1, "comparison_type": "equals"}}
  ]
}
```

这道题上 gpt-5.4-mini 跑了 8 次工具调用：

1. 建服务、建 case、建 task、加 checklist；
2. 调 `offboard_hr_profile` 办离职；
3. 查到 Maria 不在 Field Support Team 里。

7 条检查过了 6 条。漏掉的是"把账号停用"，也就是 `user.active = 0`，所以整题判不通过。

## 架构

```
  web（Next.js）  对话 /：会话列表、多轮对话、每轮的工具轨迹     评测 /eval：题目、运行、检查结果
        │ POST /api/v1/chats/{id}/messages（SSE）                    │ POST /api/v1/runs/stream（SSE）
        ▼                                                            ▼
  backend（FastAPI，只管环境）
    Episode = 一个环境：建库 → MCP initialize / tools/list → 过滤工具 → 执行工具调用 → 判分 → 删库
      对话：一个会话一个 Episode，库保留到重置或删除；pi 的上下文存在会话里，每轮传回
      评测：一道题一个 Episode，一轮，跑完判分、删库、写 data/runs/<run_id>.json
        │ POST /v1/agent/loop（规则、指令、工具、history）     ▲ POST /api/v1/internal/tools/{name}（run_id）
        ▼                                                      │
  pi-agent（TypeScript，pi-agent-core）：唯一的 Agent 循环 ── 模型决定调工具 ─┘
                                                                → backend 按 run_id 找回 Episode → MCP tools/call
  7 个 gym 容器（csm / teams / calendar / email / itsm / hr / drive）
```

**和官方 ReAct 基线保持一致**，这样分数可以和论文直接比：

- system 用题目自带的 `system_prompt`；
- user 用 `user_prompt`；
- 工具是 `selected_tools − restricted_tools`；
- 最多 50 步；
- 判分是严格比较，`1 != "1"`。

**Agent 循环只有一套，在 pi 里**。backend 只管环境：建库、执行工具、判分、存记录。

pi 本身不存状态，多轮对话这样实现：

1. 每一轮结束，pi 把完整的消息上下文返回给 backend。
2. backend 把它存在会话里。
3. 下一轮把它作为 `history` 原样传回给 pi。

pi 不可用或中途失败时，这一轮直接记失败。库可能已经被改过，所以不在同一个库上重跑。

## 对话

浏览器打开 http://localhost:3000 ，点"新对话"，先选领域和环境。

**环境**是"某个领域的一个种子库 + 一个用户身份"，取自题目里出现过的配置，共 214 套。比如 hr 领域最常用的一套：

- 种子库：`db_1765227945688_occ0a7ed3`
- 身份：`USER_039`
- 有 50 道题用它

**开对话时**：

- 新建一个专属的库；
- Agent 拿到这个服务的全部工具（hr 有 89 个）；
- 领域规则用这套环境下最常见的 system_prompt。

库一直保留，直到你"重置环境"或删除对话。

**也可以从评测页的某道题"在对话里打开"**：

- 用这道题的规则、库和工具；
- 题目指令预填在输入框里；
- 随时可以点"检查"，在当前库上跑这道题的 SQL 检查。

适合复现失败、追问模型为什么这样做。例如 calendar 题 `…bca89e7d_3e81ece9`：

- 题目要求是"从 11 月 14 日起第一个没有日程的日子"。
- 模型调 `query_freebusy` 看到 11-14 的 10:00–13:00 有日程，却仍然把会议排在 11-14。
- 检查期望的是 11-16，所以"Event Scheduled"这条判 0。

## 快速开始

```bash
cp .env.example .env
```

在 `.env` 里填一个对话模型的 key（`LLM_*` 或 `DEEPSEEK_API_KEY`），再填 `INTERNAL_API_TOKEN`。

```bash
make gym-data
```

下载题目和种子库，导入到 `data/gym/`（约 650 题、76 个种子库）。

```bash
make gym-pull
```

拉取 7 个 gym 镜像。镜像只有 linux/amd64 版本，在 Apple 芯片上走模拟，会比较慢。

```bash
make up
```

浏览器打开 http://localhost:3000。

## 题目质检

题目里有一部分本身就坏了，比如检查写死了 Agent 不可能知道的新记录 ID，或者期望值类型写错。`preflight` 会在刚建好、什么都没动的库上把每道题的检查跑一遍，给题目打上以下标记：

| 标记 | 含义 |
|---|---|
| `seed_error` | 建库失败 |
| `missing_tools` | `selected_tools` 里有服务端不存在的工具 |
| `passes_on_seed` | 什么都不做检查就能通过，这道题无效 |
| `sql_error` | 检查 SQL 在种子库上执行报错 |
| `type_mismatch` | 只因期望值类型写错（`"1"` 对 `1`）永远过不了 |
| `hardcoded_new_id` | 检查里写死了要新生成的记录 ID |

```bash
make preflight D=hr
```

结果写入 `data/gym/task_flags.json`，这个文件进 git。HR 的质检结果是：102 题里 97 题没有标记，5 题标记为 `hardcoded_new_id`。

评测默认剔除带标记的题，报告里同时给出含坏题的分数。

## 评测

```bash
make eval D=hr N=20
```

在 backend 容器里跑，经后端 API 走 pi（pi 回调工具时，后端要在自己进程里找到这道题的库）。

```bash
make eval D=all M=deepseek-v4-pro C=4
```

跑全部领域，指定模型，并发 4。

在宿主机上跑脚本也行，但它只是客户端，后端和 pi 要在跑：

```bash
PYTHONPATH=backend python3 backend/scripts/gym_eval.py --domain hr --api http://localhost:8000 --resume
```

每题一条运行记录，写在 `data/runs/<run_id>.json`（摘要追加到 `data/runs/index.jsonl`）。汇总报告写在 `data/reports/gym_<tag>.json`，含 token 用量；`.env` 里配了 `MODEL_PRICES` 时还有费用估算。

终端里会打印每个领域的这些指标：

| 指标 | 含义 |
|---|---|
| pass@1 | 整题通过率 |
| checks | 检查项通过率 |
| calls | 平均工具调用次数 |
| err% | 工具报错率 |
| sec | 平均耗时 |

用 `--resume` 可以跳过同一个 tag 下已经跑完的题，断了能接着跑。用 `--mode plus_10_tools` 会在可用工具里混入干扰工具。

## 目录

```
backend/app/
  config.py         环境变量配置；DATA_DIR（data/ 或容器里的 /data）
  llm.py            模型目录（主模型 + 中转站多模型，单价）与 chat/completions 客户端
  gym/client.py     一个 gym 服务：建库 / 删库、MCP（JSON 或 SSE 响应）、SQL；取值与比较规则与官方 verifier 一致
  gym/tasks.py      加载题目与质检标记、按题构造服务、跑 verifiers、整理对话用的环境
  agent/episode.py  一个环境：建库 → 发现并过滤工具 → 执行工具调用 → 判分 → 删库，记全部轨迹
  agent/loop.py     一轮：把规则、指令、工具和历史交给 pi
  agent/pi.py       pi-agent 客户端
  chat.py           会话：一个会话一个库，多轮，重置 / 检查 / 删除
  agent/runner.py   跑一道题并保存（API 和评测脚本共用）
  runs.py           运行记录：<run_id>.json + index.jsonl 摘要
  main.py           API
backend/scripts/    gym_import.py · gym_preflight.py · gym_eval.py
backend/tests/      假 gym 服务（httpx.MockTransport）+ 剧本式假 pi，测评测和多轮对话的完整流程
services/pi-agent/  pi Agent 运行时（Fastify，只有 /v1/agent/loop）
web/                Next.js：对话（/）和评测（/eval）
data/gym/           题目与种子库（不进 git，task_flags.json 除外）
data/runs/          运行记录（不进 git）
data/chats/         会话（不进 git）
data/reports/       评测汇总
```

## 开发

```bash
make dev
```

源码挂载、热重载。

```bash
make test
```

在容器里跑后端 pytest。

```bash
make typecheck
```

web 和 pi-agent 的 TypeScript 类型检查。

## 许可

- 代码：Apache-2.0。
- EnterpriseOps-Gym 数据集：CC-BY-NC-4.0。仓库里不包含数据，由 `make gym-data` 下载。
