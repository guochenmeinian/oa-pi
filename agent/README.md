# oa-gym agent

整个后端：一个基于 [pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`）的 TypeScript 服务，
在 EnterpriseOps-Gym 的企业系统沙盒里跑工具调用 Agent。

## 分层

```
api/       HTTP 路由、SSE                         ← web
store/     会话、运行记录（JSON 文件）；KV（Redis）：租约、锁、缓存
harness/   一轮 Agent：pi 的 Agent 循环            ← 只认 ToolSpec[] 和 callTool()
sandbox/   环境：建库、MCP 工具、SQL 判分          ← gym 容器
```

harness 和 sandbox 之间只有两个东西：

- `ToolSpec[]`：给模型看的工具（名字 + 描述 + JSON Schema），来自 `Episode.toolSpecs()`；
- `callTool(name, args, turn) → {ok, text}`：执行一次工具调用，来自 `Episode.callTool()`。

harness 不知道背后是哪个 gym 服务、哪个库、用户身份是谁；sandbox 不知道调用它的是哪个模型。
换 Agent 实现（比如迁到 pi 的 `AgentHarness`）只动 `harness/`，换环境只动 `sandbox/`。

## 一轮里发生什么

以 calendar 题 `…bca89e7d_3e81ece9` 为例（gpt-5.4-mini，真实一次运行）：

```
Episode.setup()    建库 db_…，initialize，tools/list → 过滤后 12 个工具
piRunner(req)      new Agent({systemPrompt: 题目规则, tools, messages: history})
  step 1  create_calendar     prompt 4725  cache_read    0  output  20
  step 2  insert_acl_rule     prompt 4889  cache_read 4608  output  68
  step 3  get_calendar_list   prompt 5075  cache_read 4608  output  30
  step 4  query_freebusy      prompt 5948  cache_read 4608  output 100
  step 5  create_event        prompt 6325  cache_read 5632  output 167
  step 6  （回答，不调工具）  prompt 7321  cache_read 6144  output 134
Episode.verify()   3 条 SQL 检查：Calendar Creation ✓  Carol Edit Access ✓  Event Scheduled ✗
```

每一步的 `step_start / text / step_end / tool_start / tool_end` 事件经 SSE 推给前端；
`usage` 里 prompt 是全部输入 token，cache_read 是其中命中前缀缓存的部分。

## 命令

```bash
npm run dev          # 本地跑服务（读 ../.env 和 ./.env），默认 :8000
npm test             # 单元测试（node --test，不需要模型和 gym）
npm run typecheck
npm run doctor       # 自检：模型连通 + 一轮工具调用
npm run eval -- --domain hr --limit 20
npm run preflight -- --domain hr
npm run gym:import -- --download
```
