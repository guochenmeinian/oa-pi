# oa-gym agent

这是整个后端，一个基于 [pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`）的 TypeScript 服务，它在 EnterpriseOps-Gym 的企业系统沙盒里运行调用工具的 Agent。

## 分层

```
api/       HTTP 路由、SSE                         ← web
store/     Postgres：会话、评测记录、批次、库登记 · Redis：锁、缓存
obs/       OTel 埋点 → Langfuse：trace / generation / tool span，判分 → score
agents/    调度 + 业务 agent、传话协议、复核、写操作确认
harness/   一个 agent 的一轮（pi 的 Agent 循环）、上下文压缩、单题与批量评测  ← 只认 ToolSpec[] 和 callTool()
sandbox/   环境：建库、MCP 工具、SQL 判分          ← gym 容器
prompts/   提示词（pi 的 loadPromptTemplates 加载）：调度、业务 agent、复核、各系统说明
skills/    业务 skill（<name>/SKILL.md，pi 的 loadSkills 加载）：每个系统按业务场景整理的流程知识
```

harness 和 sandbox 之间只通过两样东西交互，一是 `Episode.toolSpecs()` 给出的 `ToolSpec[]`（工具名、描述和 JSON Schema），二是 `Episode.callTool(name, args, turn) → {ok, text}` 执行一次工具调用。harness 不知道背后是哪个 gym 服务、哪个库和哪个用户身份，sandbox 也不知道调用它的是哪个模型，所以换 Agent 实现只需要改 `harness/`，换环境只需要改 `sandbox/`。

对话和评测用的是同一套全公司环境，HR、ITSM、CSM、Calendar 四个系统的工具名都带系统前缀，由调度 Agent 和业务 Agent 协作完成。

## 调度 + 业务 agent

```
用户 ──► 调度 agent（prompts/orchestrator.md，工具只有 delegate，上下文 = 整个对话）
           │ 同一步发几个 delegate = 并行；同一个业务 agent 的分派排队；要用上游结果的等下一步、值写进 context
           ├─► HR agent        prompts/worker.md + agents/hr.md + skills/hr-* 目录 + HR 的 policy；工具 = hr__* + report；每次分派全新上下文
           ├─► CSM agent       …
           └─► Calendar agent  … 写工具执行前 → confirm（pi 的 beforeToolCall）→ 前端确认框 → POST /chats/:id/confirm
         ◄── report {status, summary, facts}：调度只看到这份交回，看不到业务系统的原始输出
```

- **路由**：官方题每道只针对一个系统，调度的提示词（`prompts/entry.md`）写明员工从哪个系统的工作台进入，调度默认派给这个系统，评测时加 `--no-entry` 可以去掉入口来衡量路由的损失。提示词还写明各系统的编号格式（HRC… / INC-… / CS-…）、特有对象和容易混淆的词，调度能据此直接判断就直接分派，判断不了时在对话里先问员工，评测中没有人回答就派给最可能的系统。业务 Agent 发现子任务不属于自己系统时会报 blocked 并说明该归哪个系统，调度随后改派一次。
- **委派内容**：调度写子任务时保留员工请求的每个部分，包括条件和每个分支、通知关联标记等后续动作以及"所有""每个"这样的复数，检查和动作在同一个系统时整体派给它，跨系统时才拆开。调度只转达员工要什么，类型、状态、优先级和关联方式都交给业务 Agent 决定，员工没有要求的删除和替换也不会加进去。
- **业务 Agent 的输入**：业务 Agent 收到调度写的子任务、上游传来的值和员工对话记录（只含员工和助手的话），名字、引号里的文本和数值以员工原话为准，子任务漏掉的本系统部分也会补做，policy 只给自己系统的那一份。
- **按需加载工具**（`agents/toolbox.ts`）：业务 Agent 的 system prompt 里是本系统每个工具一行的目录（约 1.7k token），一开始只能调用 `report`、`load_tools` 和找人找组等常用查询，`load_tools` 点名的工具和 skill 的「## Tools」一节列出的工具从下一步起可用。pi 手里有全部工具定义，发给模型的只有已加载的那部分，调用未加载的工具时不会执行，系统返回它的完整定义并顺便加载，参数名不在定义里的调用也不会执行。一次分派实际只用到 8～9 个工具，不需要每步都发送 90 个工具约 2 万 token 的定义。
- **按需加载 skill**（`agents/skills.ts`）：业务 Agent 的 system prompt 里列出本系统的 skill，第一步通过 `load_tools({names, skills})` 把工具和 skill 一次加载，skill 全文作为工具结果返回，所以工具列表不变，前缀缓存也不会失效。每份 skill 讲一个业务场景的对象、生命周期、默认值和枚举含义、惯例的后续动作、步骤和自查方法，内容只从各系统的 policy 和工具说明整理，不针对具体题目，和题目自带的 policy 冲突时以 policy 为准。
- **交回检查**：report 的 status 不合法或整份报告塞进了 summary 时退回一次。业务 Agent 没调用 report 就结束时，系统接着它自己的上下文提醒它重读子任务和员工原话、补做没完成的部分再交回，提醒后仍不交回就用它最后的回答兜底成 done 并记一次 `unreported`。查询工具什么都没查到时，结果后面会附一句提示让它换个查法再下结论（pi 的 afterToolCall，每次分派最多 3 次）。
- **复核**（`agents/review.ts`、`prompts/reviewer.md`）：业务 Agent 改过数据库又报告完成时，系统另起一个只读的复核 Agent 查库，检查改得是否正确完整。复核 Agent 能看到子任务、对话、业务 Agent 做过的写操作清单和本系统的 policy 与 skill，看不到业务 Agent 的 summary，发现问题就把查库确认过的具体问题退回给业务 Agent 修改，每次分派最多复核两次，第二次仍有问题就照收并把问题写进交给调度的 summary。只读的分派不做复核。
- **上下文压缩**（`harness/context.ts`）：每个 Agent 都会去掉工具结果里的空字段，超出预算的列表缩成摘要或截断并注明总数，更早轮次的大工具结果折叠成一句占位。

每个 Agent 都是 `piRunner` 运行的一个 pi Agent，业务 Agent 就是 `delegate` 工具的执行函数（agent as tool），所以 delegate 的工具 span 下面挂着业务 Agent 的 agent span，在 Langfuse 里呈现为一棵树。

## 一道题怎么跑（评测）

```
hqTask(task)       把题放进全公司环境：四个系统的默认库，出题员工登录四个系统，判分 SQL 不变
Episode.setup()    每个系统建一个新库 db_…（POST /api/seed-database），tools/list
teamRunner(req)    调度 agent 一步步 delegate，业务 agent 各自跑完交回 report
Episode.verify()   题目的 SQL 检查全部通过才算这题对，checks_passed/total 作参考
Episode.teardown() 删库
```

每道题的记录除了对错、调用数、token 和耗时，还包括调度和业务 Agent 的配合情况：`delegation_count` 是分派次数，`parallel` 表示有没有在同一步分派多个子任务，`unreported` 是业务 Agent 没调用 report 就结束的次数，`failed` 是交回 failed 或 blocked 的次数，批次报告按领域把这些汇总成准确率、平均分派次数、并行率和未交回率。

每一步的 `step_start / text / step_end / tool_start / tool_end / delegate_*` 事件都会经 SSE 推给前端，`usage` 里的 prompt 是全部输入 token，cache_read 是其中命中前缀缓存的部分。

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
