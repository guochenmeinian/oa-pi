# oa-gym-pi

公司内部助手的多 agent harness：调度 agent 接员工的请求，拆给各业务系统的 agent 去做。
沙盒和题目来自 [EnterpriseOps-Gym](https://github.com/ServiceNow/EnterpriseOps-Gym)，判分用题目自带的 SQL 检查。

![对话](docs/images/chat.png)

## 场景

一家 100 人的公司，四个系统：**HR、ITSM、CSM、Calendar**。员工用自己的身份登录，每个系统按他在那里的角色给权限。

例：Karen Watkins 说"Robin 离职了，开个 HR case，再开一张 IT 工单写上 case 号，约个离职面谈"。

| 步 | 调度 | 业务 agent |
|---|---|---|
| 1 | `delegate(hr, "给 Robin Monroe 开离职 case")` | HR：查人 → 建 case → `report {case: "HRC0001234"}` |
| 2 | `delegate(itsm, "开工单", {hr_case})` ‖ `delegate(calendar, "约离职面谈")` | 两个并行 |
| 3 | 汇总回答员工 | |

- **调度**只有 `delegate` 工具：互不依赖的子任务同一步并行发，有依赖的等 report 回来再发；分不清归哪个系统时先问员工。
- **业务 agent** 每次分派都是全新上下文，只看得到自己系统的工具，做完 `report({status, summary, facts})`；没调 report 就结束时，接着它的上下文提醒一次。
- **按需加载**：业务 agent 一开始只拿到本系统的工具目录（每个一行）和几个常用查询，用 `load_tools` 加载要用的工具和业务 skill。
- **写操作**执行前要员工在界面上点"批准"；业务 agent 改过库又报 done 时，另起一个只读的复核 agent 查库，有问题退回去改（最多两次）。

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

- harness 和 sandbox 之间只有工具列表和 `callTool(name, args)`，不关心背后是哪个系统。
- 一个会话一套库（按种子 SQL 新建，删会话一起删）；评测每题一套，跑完即删。
- 模型文字、工具调用、分派和 report 都经 SSE 实时推给前端。

为什么这样分层、每层的取舍和实测数据，见 [docs/architecture.md](docs/architecture.md)。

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

`.env` 里设 `COMPOSE_PROFILES=obs` 会一起起 Langfuse（http://localhost:3100）。每次对话、评测都是一条 trace，分派、工具调用、token 和耗时逐层展开。

![Langfuse](docs/images/langfuse.webp)

## 快速开始

```bash
cp .env.example .env                 # 填一个模型的 key
make gym-data                        # 下载题目和种子库到 data/gym（Node ≥ 22）
docker compose up -d --build         # http://localhost:3000
```

`make dev` 开发模式（挂源码、热重载），`make down` 停掉。

## 评测

```bash
docker compose exec agent node dist/cli/eval.js --sample 20     # 不给 --sample 跑全部
```

题池 206 道（HR 90 · CSM 64 · ITSM 49 · Calendar 1，加 2 道跨系统题）。每题新建一套库、出题员工登录，跑完用 SQL 检查判分。
指标：准确率、平均分派次数、并行分派占比、未 report 占比。网页 `/eval` 也能发起评测、逐题对比和回放。

看一批里失败的检查项：

```bash
python3 agent/scripts/failures.py <tag>      # 每道失败题列出没过的 SQL 检查
```

最近一次（gpt-5.4-mini，同一批 40 道，`--sample 40`）：

| 批次 | 改动 | pass@1 | 检查项通过 | 未 report | 费用 |
|---|---|---|---|---|---|
| base_s40 | — | 12.5% | 46.4% | 10.6% | $2.48 |
| fix1_s40 | 委派保留条件和全部后续动作；业务 agent 以员工原话为准补做；没 report 时提醒一次 | 12.5% | 47.4% | 0% | $2.64 |

逐题失败的检查项在 `data/reports/eval/`。剩下的失败多是实体认错（选错联系人、编造邮箱等）和漏做后续动作。

## 上下文优化

| 做法 | 效果 |
|---|---|
| 工具结果压紧：去外壳和空字段，超 8k 字符只留摘要字段 | 长列表一项不少，每项只留摘要字段 |
| 早轮工具结果折叠成一行占位 | 长对话输入 token 不再一直涨 |
| 只读工具并发，有写工具按顺序 | 查询快，写不乱序 |
| 调度只看 `report`，不看原始数据 | 每次分派只多几百字符 |
| 工具目录 + 按需加载工具和 skill，skill 作为工具结果返回 | 首步上下文中位数约 5.8k token（全量定义约 2 万），缓存命中约 84% |

## 代码

```
agent/src/
  agents/    调度和业务 agent、delegate / report、写操作确认
  harness/   agent 循环、上下文处理
  sandbox/   建库、MCP 工具、SQL 判分
  store/     Postgres / Redis
  obs/       OpenTelemetry trace
agent/prompts/  调度、业务 agent、复核的提示词
agent/skills/   各系统的业务 skill（SKILL.md）
agent/scripts/  评测结果分析
web/         Next.js：对话 / 和评测 /eval
```

## 许可

代码 Apache-2.0。EnterpriseOps-Gym 数据集 CC-BY-NC-4.0，仓库里不含数据，由 `make gym-data` 下载。
