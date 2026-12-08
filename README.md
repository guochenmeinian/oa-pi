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

数据规模：

- 3,496 条 verifier。oracle 模式下平均每题 7.6 个工具。
- 4 个 mode 用的是同一批题，区别只在工具数：
  - `oracle` 只给这道题需要的工具；
  - `plus_5_tools`、`plus_10_tools`、`plus_15_tools` 再混入 5、10、15 个干扰工具。
  - 例如第一道 HR 题，4 个 mode 下分别是 12、17、22、27 个工具。
- 76 份种子库（SQL 快照），共 76.7 MB，最大的一份 4.1 MB。

数据之间是否相通：

- **同一领域内共用快照。** 种子库复用很多，例如 `hr/dbs/db_1765227945688_occ0a7ed3.sql` 有 90 道 HR 题在用。这些题面对的是同一家公司、同一批人。
- **跨领域不相通。** 没有任何一份种子库被两个领域同时使用。
- **hybrid 题跨两个服务。** 561 道题只连 1 个服务，88 道 hybrid 题连 2 个，并且每个服务各用一份 hybrid 专用库。两个库之间没有外键，只靠同一个人串起来。例如一道题同时连 `gym-calendar` 和 `sn-csm-server`，两边的身份都是 `aaron.le@servicenow.com`。
- **运行时互相隔离。** 每次运行都从快照新建一个库，A 题改的数据 B 题看不到。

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

`gym_servers_config` 是这道题要连的服务清单，每项一个服务：

| 字段 | 含义 |
|---|---|
| `mcp_server_name` | 用 7 个服务里的哪一个 |
| `mcp_server_url` | 原论文环境里的地址。我们按服务名映射到 compose 里的容器 |
| `seed_database_file` | 种子库，即这道题开始时公司里的全部数据（员工、工单、邮件、日程等）。每次运行都用它新建一个库 |
| `context` | 身份请求头，每次工具调用都带上。服务端拿 token 去种子库的用户表里查出"我是谁"，再据此判断权限 |
| `user_info` | 可选，直接写明用户的 name、email、id |

界面上显示的用户名和头像，按以下顺序取：

1. `user_info`；
2. 请求头里的邮箱；
3. 用 token 去种子库的用户表里查。

例如 `hr_token_sarah_chen_001` 查出来是 Sarah Chen。649 道题里只有 3 道查不到身份，显示为"未知用户"。

这道题上 gpt-5.4-mini 跑了 8 次工具调用：

1. 建服务、建 case、建 task、加 checklist；
2. 调 `offboard_hr_profile` 办离职；
3. 查到 Maria 不在 Field Support Team 里。

7 条检查过了 6 条。漏掉的是"把账号停用"，也就是 `user.active = 0`，所以整题判不通过。

## 架构

一个 TypeScript 服务（`agent/`，基于 [pi](https://github.com/earendil-works/pi)）加上 web 和 7 个 gym 容器。agent 内部分三层，Agent 只通过 `tools` 和 `callTool` 两个接口碰沙盒：

```
  web（Next.js）  对话 /：会话列表、多轮对话、每轮的工具轨迹     评测 /eval：题目、运行、检查结果
        │ POST /api/v1/chats/{id}/messages（SSE）                    │ POST /api/v1/runs/stream（SSE）
        ▼                                                            ▼
  agent（Node + TypeScript，一个进程）
    api/        HTTP 路由、SSE
    store/      会话（data/chats）、运行记录（data/runs）
    harness/    一轮 Agent：pi-agent-core 的 Agent 循环、步数预算、用量（prompt / cache_read / output）
        │ tools（名字 + JSON Schema）     ▲ callTool(name, args) → {ok, text}
        ▼                                 │
    sandbox/    Episode = 一个环境：建库 → MCP initialize / tools/list → 过滤工具 → 执行工具调用 → 判分 → 删库
      对话：一个会话一个 Episode，库保留到重置或删除；Agent 的上下文存在会话里，每轮传回
      评测：一道题一个 Episode，一轮，跑完判分、删库、写 data/runs/<run_id>.json
        │ HTTP：/api/seed-database · /mcp（x-database-id）· /api/sql-runner
        ▼
  7 个 gym 容器（csm / teams / calendar / email / itsm / hr / drive）

  redis：环境租约、会话锁、工具列表缓存（见下面“状态与 Redis”）
```

**和官方 ReAct 基线保持一致**，这样分数可以和论文直接比：

- system 用题目自带的 `system_prompt`；
- user 用 `user_prompt`；
- 工具是 `selected_tools − restricted_tools`；
- 最多 50 次模型调用，每次都给全部工具；第 50 次如果还调工具，执行完就停（官方 `react.py` 就是这样，没有“最后一步收尾”）；
- `temperature=0`、`max_tokens=4096`，模型调用失败最多试 3 次（指数退避加抖动）；
- 发给模型的工具 schema 先过官方的 `_clean_json_schema`（`["string","null"]` → `"string"` 并移出 required 等）；
- 工具名原样（不改大小写）；模型看到的工具结果是 `json.dumps(MCP result)`：`{"content": [{"type": "text", "text": "..."}], "isError": false}`；
- 判分是严格比较，`1 != "1"`；`contains` 是 `expected in str(actual)`，`str` 按 Python 的写法（`None`、单引号）。

这些都集中在 `agent/src/harness/bench.ts` 和 `agent/src/sandbox/gym.ts`。

**有意不同的两处。**

一是**参数校验**：官方把模型给的参数原样交给 gym；我们先按 gym 的原始 schema 校验并做类型转换（`"1"` → `1`），缺必填参数这类错误直接回给模型（`Validation failed for tool ...`），不打到 gym。

二是**只读工具并行**。 模型一步里经常同时调几个工具。官方一律按顺序执行；我们看这一批里有没有写工具：

| 这一步调了 | 执行方式 | 例子 |
|---|---|---|
| 全是只读工具 | 并发 | `get_user` + `list_groups` + `count_open_tickets` |
| 有一个写工具 | 整批按模型给的顺序串行 | `get_user` + `update_user` |

只读工具之间没有先后依赖，并发不改变结果，只是快。gym 的工具没有 `readOnlyHint` 之类的标注，所以按名字的动词判断（`isReadOnlyTool`）：

- 只读：`get_ list_ find_ count_ avg_ average_ total_ retrieve_ fetch_ query_ search_ check_` 开头，或 `_count` 结尾；`email_` 是领域前缀，看第二个词。455 个工具里 200 个。
- 其余都当写（255 个）：`update_ create_ delete_ add_ remove_ send_ set_ register_ link_ watch_ patch_ …`，没见过的动词也算写，宁可慢不冒并发写的风险。

## 状态与 Redis

服务进程里不放需要活过重启的状态，这些都在 Redis 里（`agent/src/store/kv.ts`、`agent/src/sandbox/leases.ts`）：

| 键 | 类型 | TTL | 作用 |
|---|---|---|---|
| `oa:envs` | 哈希表 | 不过期 | 环境登记：环境 id → 各服务的 `database_id` |
| `oa:env:<id>` | 字符串 | `ENV_TTL`（默认 2 小时），每次使用续期 | 租约：存在就说明环境还活着 |
| `oa:lock:chat:<id>` | 字符串 | 单轮上限 + 1 分钟 | 会话锁，`SET NX PX` 加锁，Lua 比较后删除 |
| `oa:tools:<服务名>` | 字符串 | 1 小时 | tools/list 结果缓存 |

- **服务重启**不删库。会话下次被用到时，按登记的 `database_id` 接回原来的库。接回前先用 SQL 确认库还在，因为 gym 的 MCP 接口遇到不存在的库会悄悄建一个空库。
- **闲置过期**：回收器每分钟扫一次 `oa:envs`，把租约已经过期的环境的库删掉。评测跑题时也会登记，进程中途被杀，库同样会被回收。
- 没配 `REDIS_URL` 时退回内存实现，行为和以前一样（重启就丢）。

多轮对话：每一轮结束时，pi 的完整消息上下文存进会话（`data/chats/<id>.json` 的 `history`），下一轮原样传回。
Agent 中途失败时这一轮直接记失败，上下文不更新。库可能已经被改过，所以不在同一个库上重跑。

## 对话

浏览器打开 http://localhost:3000 ，点"新对话"。

先选题：
- 可以按领域筛选，也可以搜索；
- 可以切换 mode（oracle、+5、+10、+15）；
- 点一道题卡片，能看到它的全部原始字段：`user_prompt`、工具、`gym_servers_config`（含种子库每张表的行数）、`system_prompt`、verifiers。

**一个对话 = 一道题 + 一个 mode + 一个专属的库**：

- 按这道题的 `gym_servers_config` 新建库，用户身份也取自题目；
- 工具 = 这个 mode 下的 `selected_tools − restricted_tools`，system prompt 用题目自带的；
- 题目指令预填在输入框里，可以照发，也可以改；
- 每说一句话是一轮，Agent 带着之前的完整上下文调工具、回答，和评测用的是同一套 harness；
- 执行过程逐步流式显示：每次模型调用一行，包括调了哪些工具、参数和返回；回答完成后，执行过程收起为一行摘要；
- 随时可以点"跑 verifiers"，在当前库上跑这道题的 SQL 检查；
- 历史对话支持多选删除。

库一直保留，直到你"重置环境"、删除对话，或闲置超过 `ENV_TTL` 被回收。

适合复现失败、追问模型为什么这样做。例如 calendar 题 `…bca89e7d_3e81ece9`：

- 题目要求是"从 11 月 14 日起第一个没有日程的日子"。
- 模型调 `query_freebusy` 看到 11-14 的 10:00–13:00 有日程，却仍然把会议排在 11-14。
- 检查期望的是 11-16，所以"Event Scheduled"这条判 0。

## 快速开始

```bash
cp .env.example .env
```

在 `.env` 里填一个对话模型的 key（`LLM_*` 或 `DEEPSEEK_API_KEY`）。想放在单独的文件里也可以写进 `agent/.env`，它的同名变量优先。

```bash
make gym-data
```

下载题目和种子库，导入到 `data/gym/`（约 650 题、76 个种子库）。在宿主机上跑，需要 Node ≥ 22。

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

在 agent 容器里跑。题目直接在脚本进程里跑（沙盒层和 harness 在同一个包里），不需要经过 HTTP 服务。

```bash
make eval D=all M=deepseek-v4-pro C=4
```

跑全部领域，指定模型，并发 4。

在宿主机上跑也行（gym 容器要在跑，地址用题目里写的 `localhost:<port>`）：

```bash
cd agent && npm run eval -- --domain hr --limit 20 --resume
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
agent/src/
  config.ts           环境变量配置；dataDir（data/ 或容器里的 /data）
  models.ts           模型目录（主模型 + 中转站多模型，单价）与 pi-ai 注册
  sandbox/gym.ts      一个 gym 服务：建库 / 删库、MCP（JSON 或 SSE 响应）、SQL；取值与比较规则与官方 verifier 一致
  sandbox/tasks.ts    题库：加载题目与质检标记、按题构造服务、跑 verifiers、种子库表行数、题目里的用户身份
  sandbox/episode.ts  一个环境：建库 → 发现并过滤工具 → 执行工具调用 → 判分 → 删库，记全部工具调用
  harness/loop.ts     一轮 Agent（pi-agent-core）：步数上限、读写分批执行、流式事件、用量和 transcript 提取
  harness/bench.ts    与官方对齐的细节：采样参数、重试、schema 清洗、工具读写分类
  harness/run.ts      评测跑一道题并生成记录（API 和评测脚本共用）
  store/chats.ts      会话：一个会话一个库，多轮，重置 / 检查 / 删除
  store/runs.ts       运行记录：<run_id>.json + index.jsonl 摘要
  store/kv.ts         KV 接口：Redis 实现 + 内存实现（测试用），分布式锁
  sandbox/leases.ts   环境租约与回收器
  api/server.ts       HTTP API（Fastify）
  cli/                import.ts（导入数据）· preflight.ts（题目质检）· eval.ts（批量评测）
  doctor.ts           自检：模型连通 + 一轮工具调用
agent/test/           假 gym 服务（注入的 fetch）+ 剧本式假 Agent + 可快进的时钟，测评测、多轮对话、重启接回、过期回收
web/                  Next.js：对话（/）和评测（/eval）
data/gym/             题目与种子库（不进 git，task_flags.json 除外）
data/runs/            运行记录（不进 git）
data/chats/           会话（不进 git）
data/reports/         评测汇总
```

## 开发

```bash
make dev
```

源码挂载、热重载。

```bash
make test
```

在容器里跑 agent 的单元测试（`node --test`）。也可以在宿主机上 `cd agent && npm test`。

```bash
make typecheck
```

web 和 agent 的 TypeScript 类型检查。

```bash
make doctor M=gpt-5.5
```

自检：模型能不能连上，一轮工具调用能不能跑通。

## 许可

- 代码：Apache-2.0。
- EnterpriseOps-Gym 数据集：CC-BY-NC-4.0。仓库里不包含数据，由 `make gym-data` 下载。
