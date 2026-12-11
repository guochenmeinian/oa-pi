# oa-gym agent

整个后端：一个基于 [pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`）的 TypeScript 服务，
在 EnterpriseOps-Gym 的企业系统沙盒里跑工具调用 Agent。

## 分层

```
api/       HTTP 路由、SSE                         ← web
store/     Postgres：会话、评测记录、批次、库登记；KV（Redis）：锁、缓存
obs/       OTel 埋点 → Langfuse：trace / generation / tool span，判分 → score
agents/    调度 + 业务 agent，传话协议，写操作确认
harness/   一个 agent 的一轮：pi 的 Agent 循环、上下文压缩；单题评测、批量评测  ← 只认 ToolSpec[] 和 callTool()
sandbox/   环境：建库、MCP 工具、SQL 判分          ← gym 容器
prompts/   提示词（.md，pi 的 loadPromptTemplates 加载）：调度、业务 agent、各系统说明、上下文说明（notes）
skills/    领域 skill（<name>/SKILL.md，pi 的 loadSkills 加载）：每个系统按业务场景几份流程知识，按需加载
```

harness 和 sandbox 之间只有两个东西：

- `ToolSpec[]`：给模型看的工具（名字 + 描述 + JSON Schema），来自 `Episode.toolSpecs()`；
- `callTool(name, args, turn) → {ok, text}`：执行一次工具调用，来自 `Episode.callTool()`。

harness 不知道背后是哪个 gym 服务、哪个库、用户身份是谁；sandbox 不知道调用它的是哪个模型。
换 Agent 实现（比如迁到 pi 的 `AgentHarness`）只动 `harness/`，换环境只动 `sandbox/`。

对话和评测用的是同一套：全公司环境（HR / ITSM / CSM / Calendar 四个系统，工具名带系统前缀），调度 + 业务 agent。
每个 agent 内部都有同样的上下文处理（`harness/context.ts`）：工具结果去空字段、超预算时列表缩成摘要或截断并注明总数，
更早轮次的大工具结果折叠成一句占位。

### 调度 + 业务 agent

```
用户 ──► 调度 agent（prompts/orchestrator.md，工具只有 delegate，上下文 = 整个对话）
           │ 同一步发几个 delegate = 并行；同一个业务 agent 的分派排队；要用上游结果的等下一步、值写进 context
           ├─► HR agent        prompts/worker.md + agents/hr.md + skills/hr-* 目录 + HR 的 policy；工具 = hr__* + report；每次分派全新上下文
           ├─► CSM agent       …
           └─► Calendar agent  … 写工具执行前 → confirm（pi 的 beforeToolCall）→ 前端确认框 → POST /chats/:id/confirm
         ◄── report {status, summary, facts}：调度只看到这份交回，看不到业务系统的原始输出
```

- 路由分三层：
  1. 入口：官方题每道只针对一个系统，调度的提示词里写明员工从哪个系统的工作台进来（`prompts/entry.md`），默认派给它。
     评测加 `--no-entry` 可以关掉，量路由的损失；自由对话和跨系统题没有入口。
  2. 业务边界：提示词里写明各系统的编号格式（HRC… / INC-… / CS-…）、特有对象和容易混的词，能直接判断就直接派。
  3. 分不清时：自由对话里问员工一句；评测没人回答，就派给最可能的系统。业务 agent 发现子任务不归自己系统，
     就报 blocked 并说出该归哪个系统，调度改派一次。调度只有 `delegate` 一个工具。
- 业务 agent 收到的是调度写的指令 + 上游的值 + 和员工的对话记录（员工的话和助手的回复，不含分派和工具调用；名字、引号里的文本以对话为准）；
  policy 只给自己系统的那份。
- 工具按需加载（`agents/toolbox.ts`）：业务 agent 的 system prompt 里是本系统的工具目录（每个一行，约 1.7k token），
  一开始能调 `report`、`load_tools` 和几个常用查询（找人、找组）；`load_tools` 点名的工具、读的 skill 的「## Tools」一节列的工具，从下一步起可用。
  pi 手里是全部工具，发给模型的定义只有已加载的。直接调没加载的工具不执行，返回它的完整定义并加载上；参数名不在定义里也不执行。
  一次分派实际只用 8～9 个工具，不用每步都发 90 个工具的定义（约 2 万 token）。
- 领域 skill 按需加载（`agents/skills.ts`，`skills/<name>/SKILL.md`）：业务 agent 的 system prompt 里列出本系统的 skill
  （名字前缀 hr- / itsm- / csm- / calendar-，每个一行）；第一步调 `load_tools({names, skills})`，工具和 skill 一次加载，skill 全文作为工具结果返回，
  不改工具列表，不影响前缀缓存。skill 讲一个业务场景的对象、生命周期、默认值和枚举含义、惯例的后续动作、步骤和自查；
  只从各系统的 policy 和工具说明整理，不针对具体题目。和题目自带的 policy 冲突时以 policy 为准。
- 调度只转达员工要什么，不替业务 agent 决定类型、状态、优先级、关联方式，也不加员工没要求的删除 / 替换（`orchestrator.md` 的 What you leave to the specialist）。
- report 格式不对（status 不合法，或整份报告塞进了 summary）：退回一次。
- 业务 agent 没调 report 就结束：接着它自己的上下文提醒一次（重读子任务和员工原话，没做完的补做，再 report）；
  还不交就用它最后的回答兜底成 done，记一次 `unreported`。
- 调度写子任务时保留员工请求的每个部分：条件和两个分支、后续动作（通知、关联、标记）、复数（所有、每个）；
  检查和动作在同一系统就整个派给它，跨系统才拆。业务 agent 以员工原话为准，子任务漏掉的本系统部分也补做。
- 检查 agent（`agents/review.ts`、`prompts/reviewer.md`）：业务 agent 改过库又报 done 时，另起一个只读的 agent 查库，
  看改得对不对、全不全。它看得到子任务、对话、业务 agent 做过的写操作清单和本系统的 policy / skill，看不到业务 agent 的 summary。
  有问题就把查库确认过的具体问题退回给业务 agent 改；改完再报 done 会再查一次，一次分派最多查两次，
  第二次还有问题就照收，问题写进交给调度的 summary。只读的分派不检查。
- 查询类工具什么都没查到：结果后面接一句提示，换个查法再下结论（pi 的 afterToolCall，每次分派最多 3 次）。

每个 agent 都是 `piRunner` 跑的一个 pi Agent；“业务 agent”就是 `delegate` 这个工具的执行函数（agent as tool）。
delegate 的工具 span 下面挂着业务 agent 的 agent span，Langfuse 里是一棵树。

## 一道题怎么跑（评测）

```
hqTask(task)       把题放进全公司环境：四个系统的默认库，出题员工登录四个系统，判分 SQL 不变
Episode.setup()    每个系统建一个新库 db_…（POST /api/seed-database），tools/list
teamRunner(req)    调度 agent 一步步 delegate；业务 agent 各自跑完交回 report
Episode.verify()   题目的 SQL 检查全部通过才算这题对；checks_passed/total 只作参考
Episode.teardown() 删库
```

每道题的记录里除了对错、调用数、token、费用，还有调度和业务 agent 配合的情况：
`delegation_count`（分派几次）、`parallel`（有没有同一步分派多个）、`unreported`（几次业务 agent 没调 report 就结束）、
`failed`（几次交回 failed / blocked）。批次报告按领域汇总成 pass@1、平均分派、并行率、未交回率。

每一步的 `step_start / text / step_end / tool_start / tool_end / delegate_*` 事件经 SSE 推给前端；
`usage` 里 prompt 是全部输入 token，cache_read 是其中命中前缀缓存的部分。

## 命令

```bash
npm run dev          # 本地跑服务（读 ../.env 和 ./.env），默认 :8000
npm test             # 单元测试（node --test，不需要模型和 gym）
npm run typecheck
npm run doctor       # 自检：模型连通 + 一轮工具调用
npm run eval -- --sample 20      # 全公司题池按领域比例抽 20 道；--model / --source custom / --tag / --resume
npm run preflight -- --domain hr  # 题目质检，坏题写进 data/gym/task_flags.json
npm run gym:import -- --download
python3 scripts/failures.py <tag>   # 一批评测里失败题没过的 SQL 检查（读 API，默认 localhost:8000）
```
