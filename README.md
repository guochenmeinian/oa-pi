# oa-gym-pi

这是一个基于 [pi](https://github.com/earendil-works/pi) 二次开发的企业多 Agent 助手，员工用一句话提出需求后，调度 Agent 会把需求拆成子任务交给 HR、ITSM、CSM、Calendar 四个系统的业务 Agent 去完成。沙盒和测试题来自 [EnterpriseOps-Gym](https://github.com/ServiceNow/EnterpriseOps-Gym)，每道题用题目自带的 SQL 检查最终的数据库状态来判分。

![对话](docs/images/chat.png)

## 场景

一家 100 人的公司有 HR、ITSM、CSM、Calendar 四个系统，员工用自己的身份登录后，每个系统按他在该系统里的角色给出权限。

例如 Karen Watkins 说"Robin 离职了，开个 HR case，再开一张 IT 工单写上 case 号，约个离职面谈"，助手会按下面的步骤完成：

| 步 | 调度 Agent | 业务 Agent |
|---|---|---|
| 1 | `delegate(hr, "给 Robin Monroe 开离职 case")` | HR：查人 → 建 case → `report {case: "HRC0001234"}` |
| 2 | `delegate(itsm, "开工单", {hr_case})` ‖ `delegate(calendar, "约离职面谈")` | 两个并行 |
| 3 | 汇总回答员工 | |

## 做了什么

- **多 Agent 编排**：调度 Agent 只有 `delegate` 一个工具，它把互不依赖的子任务在同一步并行发出，把需要上游结果的子任务等 report 回来后带着结果再发，并在分不清请求归哪个系统时先向员工确认。
- **业务 Agent**：每次分派都从全新的上下文开始，只能看到自己系统的工具，完成后通过 `report({status, summary, facts})` 交回结果，没有交回就结束时会接着它自己的上下文被提醒补交一次。
- **按需加载**：业务 Agent 一开始只拿到本系统每个工具一行的目录和几个常用查询，再通过 `load_tools` 加载要用的工具和业务 skill，首步上下文因此从全量工具定义的约 2 万 token 降到中位数约 5.8k token，缓存命中率约 84%。
- **上下文压缩**：每个 Agent 都会去掉工具结果里的外壳和空字段并把较早轮次的大结果折叠成一行占位，调度 Agent 只看业务 Agent 交回的 report，所以长对话的输入 token 不会一直增长。
- **校验与安全**：调用未加载的工具或填错参数名的请求会被拦下，写操作执行前需要员工在界面上批准，业务 Agent 改过数据库并报告完成后由只读的复核 Agent 查库确认，发现问题就退回修改，每次分派最多退回两次。

## 架构

```mermaid
flowchart LR
  web[web · Next.js] -- HTTP + SSE --> api
  subgraph agent[agent · Node]
    api --> team[调度 + 业务 agent]
    team --> harness[harness · agent 循环]
    harness -- callTool --> sandbox[sandbox · 建库 / 判分]
  end
  sandbox -- MCP --> gym[(gym 容器 × 7)]
  api --> pg[(Postgres)] & redis[(Redis)]
  harness -. OTel .-> lf[Langfuse]
```

harness 和 sandbox 之间只通过工具列表和 `callTool(name, args)` 交互，所以 harness 不需要知道背后是哪个系统。每个会话会按种子 SQL 新建一套数据库并在删除会话时一起删掉，评测时每道题也单独建库并在跑完后删掉。模型输出、工具调用、分派和 report 都通过 SSE 实时推给前端。每层的取舍和实测数据见 [docs/architecture.md](docs/architecture.md)。

## 技术栈

| 部分 | 用的 |
|---|---|
| agent | TypeScript、Node 22、[pi](https://github.com/earendil-works/pi)（`pi-agent-core` / `pi-ai`）、Fastify |
| 模型 | 任意 OpenAI 兼容接口（DeepSeek、GPT、Claude、Qwen …） |
| 前端 | Next.js 15、React 19 |
| 存储 | Postgres（会话、评测、库登记）、Redis（会话锁、缓存） |
| 可观测 | OpenTelemetry → Langfuse |
| 沙盒 | EnterpriseOps-Gym，每个系统一个 MCP 服务 |

## 可观测

在 `.env` 里设置 `COMPOSE_PROFILES=obs` 会同时启动 Langfuse（http://localhost:3100），每次对话和评测都会记成一条 trace，分派、工具调用、token 和耗时都可以逐层展开查看。

![Langfuse](docs/images/langfuse.webp)

## 快速开始

```bash
cp .env.example .env                 # 填一个模型的 key
make gym-data                        # 下载题目和种子库到 data/gym（Node ≥ 22）
docker compose up -d --build         # http://localhost:3000
```

`make dev` 以开发模式启动并挂载源码热重载，`make down` 停止所有服务。

## 评测

```bash
docker compose exec agent node dist/cli/eval.js --sample 20     # 不给 --sample 跑全部
python3 agent/scripts/failures.py <tag>                         # 列出失败题没过的 SQL 检查
```

题池共 206 道题，包括 HR 90 道、CSM 64 道、ITSM 49 道、Calendar 1 道和 2 道自建的跨系统题。评测时每道题都会新建一套数据库并让出题员工登录，跑完后用题目的 SQL 检查判分，所有检查都通过才算这道题做对。网页 `/eval` 可以发起评测、逐题对比和回放执行过程。

## 代码

```
agent/src/
  agents/    调度和业务 agent、delegate / report、复核、写操作确认
  harness/   agent 循环、上下文压缩
  sandbox/   建库、MCP 工具、SQL 判分
  store/     Postgres / Redis
  obs/       OpenTelemetry trace
agent/prompts/  调度、业务 agent 和复核的提示词
agent/skills/   各系统的业务 skill（SKILL.md）
agent/scripts/  评测结果分析
web/         Next.js：对话 / 和评测 /eval
```

## 许可

代码使用 Apache-2.0 许可。EnterpriseOps-Gym 数据集使用 CC-BY-NC-4.0 许可，仓库里不包含数据，需要用 `make gym-data` 下载。
