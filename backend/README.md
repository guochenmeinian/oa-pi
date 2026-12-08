# oa-gym-pi 后端

FastAPI 控制平面：在 EnterpriseOps-Gym 环境里建库、发现工具、把一轮交给 pi 跑（Agent 循环只在 pi 里）、执行 pi 回调的工具、SQL 判分、保存记录。
两种用法共用这一套：**对话**（一个会话一个库，多轮）和**评测**（一道题一个库，一轮，跑完判分删库）。
不依赖数据库或向量库：

- 运行记录是 `data/runs/<run_id>.json`，摘要追加在 `data/runs/index.jsonl`（列表、最近结果、`--resume` 只读它）。
- 会话是 `data/chats/<id>.json`。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 探活（模型是否配置、pi 是否启用、题目数） |
| GET | `/api/v1/models` | 可选模型 |
| GET | `/api/v1/gym/status` | 各 gym 服务是否在线 |
| GET | `/api/v1/tasks?domain=&clean=1&q=` | 题目列表（带最近一次运行结果） |
| GET | `/api/v1/tasks/{task_id}` | 题目详情：领域规则、指令、工具、检查 SQL |
| POST | `/api/v1/runs/stream` | `{task_id, model?, tag?}` → SSE：`status` / `turn` / `tool_start` / `tool_end` / `verify` / `result` |
| GET | `/api/v1/runs?task_id=&tag=` · `/api/v1/runs/{run_id}` | 运行记录摘要 / 完整轨迹 |
| GET | `/api/v1/envs?domain=` | 对话可选的环境：某领域一套种子库 + 用户身份（214 套，取自题目里出现过的配置） |
| GET · POST | `/api/v1/chats` | 会话列表 / 开会话 `{env_id \| task_id, model?}`：建库、发现工具 |
| GET · DELETE | `/api/v1/chats/{id}` | 会话详情（消息、每轮的工具调用） / 删库删会话 |
| POST | `/api/v1/chats/{id}/messages` | `{content, model?}` → SSE：`turn` / `tool_start` / `tool_end` / `message` / `error` |
| POST | `/api/v1/chats/{id}/reset` | 删库重建，清空 Agent 上下文 |
| POST | `/api/v1/chats/{id}/check` | 从题目开的会话：在当前库上跑这道题的检查 |
| POST | `/api/v1/internal/tools/{name}` | pi-agent 回调（`X-Internal-Token`），按 `run_id`（会话里就是会话 id）找回 Episode 转发到 MCP |

pi 回调要靠进程内的 `ACTIVE[run_id]` 找回 Episode，所以题目必须在后端服务进程里跑，`scripts/gym_eval.py` 因此是经 `/runs/stream` 跑的客户端。

会话的库只活在后端进程里：后端重启后旧会话只能看，要继续得先“重置环境”。关闭后端时会删掉还活着的会话的库。

## 一次运行记录（`data/runs/<run_id>.json`，节选）

```jsonc
{
  "task_id": "task_20251212_194942_087_761f6b82_451ef3b7", "domain": "hr", "model": "turing/gpt-5.4-mini",
  "passed": false, "checks_passed": 6, "checks_total": 7, "tool_calls": 8, "tool_errors": 0,
  "checks": [{"name": "Verify User Deactivation", "passed": false, "expected": 1, "actual": 0, "how": "equals",
              "lenient_passed": false, "error": ""}, "…"],
  "calls": [{"seq": 1, "turn": 1, "tool": "get_user_using_name", "args": {"first_name": "Maria", "last_name": "Garcia"},
             "ok": true, "ms": 28, "result": "{\"success\": true, \"user\": {\"user_id\": 7, …}}"}, "…"],
  "answer": "Completed the verified actions …", "ms": 18800,
  "tokens": {"prompt": 80164, "cache_read": 67584, "output": 1283},   // 每次模型调用的明细在 "usage"
  "cost": null                                                         // MODEL_PRICES 里配了单价才有
}
```

## 配置

见 `app/config.py`。本地直接跑时依次读仓库根目录 `.env` 和 `backend/.env`（后者覆盖前者），compose 同样如此。gym 服务地址默认用题目里写的 `localhost:<port>`；容器里用 `GYM_URL_<服务名>`（compose 已设置），
或 `GYM_HOST` 整体换主机。
