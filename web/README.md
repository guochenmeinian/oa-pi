# oa-gym-pi 前端

Next.js，两个页面：

- **对话** `/`（`components/Chat.tsx`）：左边会话列表。新对话先选领域和环境（种子库 + 用户身份），之后多轮对话，
  每条回答上方是这一轮调过的工具（参数、结果可展开）。可以重置环境、删除；从题目开的会话还能“检查”。
- **评测** `/eval`（`components/Workbench.tsx`）：题目列表（按领域筛选、隐藏质检标记的题、最近一次是否通过），
  题目指令、领域规则、可用工具、检查项（期望 / 实际），“运行”实时显示工具调用，右边是历史运行；
  “在对话里打开”用这道题的规则、库和工具开一个会话。

接口：

- `/api/*` 经 `next.config.mjs` 反向代理到后端（`BACKEND_URL` 在构建期写入）。
- 两个 SSE 接口（`/api/v1/runs/stream`、`/api/v1/chats/{id}/messages`）走 `src/app/api/v1` 下自己的代理（`lib/sse-proxy.ts`）。
  后端中途断开时，代理补一条 error 事件再结束。代理在运行期读 `BACKEND_URL`。

`make dev` 时 `next dev` 热重载；`make typecheck` 做类型检查。
