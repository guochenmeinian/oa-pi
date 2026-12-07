# 运行与部署（Docker Compose）

开发和部署都只用 Docker：开发用 `make dev`（同一套镜像 + 源码挂载 + 热重载），部署用 `make up`。

一条命令起全栈：MongoDB + Redis + backend（FastAPI）+ worker（异步入库 / Loop）+ pi-agent（Node 智能体运行时）+ web（Next.js）。
K8s / Helm 见 [`deploy/README.md`](../deploy/README.md)。

## 1. 前提

- Docker Engine 24+ / Docker Desktop，Compose v2.24+（`docker compose version`；用到了 `env_file.required` 和 `!reset`）
- 至少 4 GB 内存分给 Docker（全量语料入库后 backend 常驻约 1–2 GB）
- 一个 OpenAI 兼容的对话模型 key（`LLM_*`）和 embedding key（`RELAY_*`）
- 数据：`data/org/` 已在 git 里；`data/corpus/` 需要本地构建一次（见第 4 节）

## 2. 启动

```bash
cp .env.example .env
# 编辑 .env：LLM_API_KEY / LLM_BASE_URL / LLM_MODEL、RELAY_API_KEY / RELAY_BASE_URL / EMBEDDING_MODEL、
#           INTERNAL_API_TOKEN、AUTH_SECRET、MONGO_INITDB_ROOT_PASSWORD、REDIS_PASSWORD（openssl rand -hex 32）
docker compose up -d --build        # 或 make up
docker compose ps                   # backend / web 显示 healthy 即可用
```

打开 http://localhost:3000 ，演示员工账号 `diego.rossi` / `oa-demo-2026`（口令见 `backend/scripts/seed_company.py`）。

`backend/.env` 若存在也会被加载，同名变量覆盖根 `.env`；新环境只用根 `.env` 即可。

### 两种模式

| 模式 | 命令 | 服务 | 数据 |
|---|---|---|---|
| dev（开发） | `make dev` | 同 deploy，另挂载源码：backend `uvicorn --reload`、pi-agent `tsx watch`、web `next dev`；整个 `data/` 读写挂载 | 同 deploy |
| deploy（默认） | `docker compose up -d --build` / `make up` | mongodb、redis、backend、worker、pi-agent、web | Mongo / Redis 数据卷，重启保留 |
| memory（快速演示） | `docker compose -f docker-compose.yml -f docker-compose.memory.yml up -d --build` / `make up-memory` | backend、pi-agent、web | 进程内，重启后由 DEMO_SEED 重新灌入 |

## 3. 端口

| 服务 | 宿主机 | 容器内 | 说明 |
|---|---|---|---|
| web | `${WEB_HOST_PORT:-3000}`，绑定 `${WEB_BIND:-0.0.0.0}` | 3000 | 唯一需要对外的入口；`/api/*` 由 Next 反代到 backend |
| backend | `${BACKEND_HOST_PORT:-8000}`，绑定 `${BACKEND_BIND:-127.0.0.1}` | 8000 | 调试 / 脚本用；`/healthz`、`/readyz`、`/docs` |
| pi-agent | 不发布 | 8100 | 只有 backend 调用 |
| mongodb / redis | 不发布 | 27017 / 6379 | `docker compose exec mongodb mongosh -u ... -p ...` |

宿主机 8000/3000 被占用时在 `.env` 里改 `BACKEND_HOST_PORT` / `WEB_HOST_PORT`。

web 的反代目标 `BACKEND_URL=http://backend:8000` 在 **构建期** 写入 Next 路由表（`web/Dockerfile` 的 build arg），运行期改环境变量不生效。

## 4. 数据如何进入容器

backend 镜像以仓库根目录为构建上下文（`backend/Dockerfile` + `backend/Dockerfile.dockerignore`），整目录带上 `backend/app`（含 `app/skills/library/**`）
和 `data/org` → `/data/org`。compose 再按目录把宿主机数据挂载到 `/data`（`OA_DATA_DIR=/data`），新增文件无需改 compose、改数据无需重建：

| 宿主机 | 容器 | 模式 | 生成方式 |
|---|---|---|---|
| `data/org/` | `/data/org` | 只读（覆盖镜像内副本） | git 自带；`make data` 可重建 |
| `data/corpus/` | `/data/corpus` | 只读 | `make data-fetch && make data`（gitignored） |
| `data/eval/` | `/data/eval` | 读写 | git 自带；评测报告写入 `reports/` |
| `${INDEX_HOST_DIR:-./data/index}` | `/data/index` | 读写 | 入库缓存 SQLite，`make index` 预热（gitignored） |

`DEMO_SEED=true`（默认）时 backend 启动会：同步写入 `data/org` 的部门 / 员工 / 工资条，后台按 `data/corpus/manifest.jsonl`
入库全部核心语料。已入库的相同文档自动跳过，所以每次重启都可以安全执行。命中 `data/index` 缓存时只花本地 CPU，
缓存缺失的文档会调用 embedding / LLM 接口（花钱、变慢）。生产环境可设 `DEMO_SEED=false`，改为一次性执行 `make seed && make ingest`。

dev 模式不分这几项，直接把整个 `data/` 读写挂到 `/data`；`make data` / `make index` / `make eval-generate` 用一次性容器
（`docker compose run --rm --no-deps backend`）执行，结果写回仓库的 `data/`。

上传文件在 `upload_data` 卷（backend 与 worker 共享）。

## 5. 常用操作

```bash
make logs S=backend      # 跟踪某个服务日志
make ps
make doctor              # 容器内模型连通性自检
make seed / make ingest  # 手动灌组织数据 / 制度语料
make eval                # 容器内评测
make down                # 停止并删除容器，保留数据卷
make reset               # 连同 Mongo / Redis / 上传数据卷一起删除（重置数据，改了 Mongo/Redis 密码后也要执行）
```

只重建某个服务：`docker compose up -d --build backend`。开发模式下改代码不用重建；改了 requirements.txt / package.json 再跑一次 `make dev`。

## 6. 常见问题

| 现象 | 原因 / 处理 |
|---|---|
| `env file .env not found` | 没有 `cp .env.example .env` |
| `port is already allocated` | 宿主机端口被占用，改 `.env` 里的 `WEB_HOST_PORT` / `BACKEND_HOST_PORT` |
| backend 日志 `MongoDB 连接失败` / mongodb unhealthy，`Authentication failed` | 数据卷是用旧密码初始化的；`make reset` 后重启 |
| 登录 `diego.rossi` 失败 | `DEMO_SEED=false` 且没跑 `make seed`；或 `data/org/` 缺失 |
| 能登录但问答无制度依据 / 日志 `演示语料入库失败` | `data/corpus/` 为空，先 `make data-fetch && make data`；或入库仍在后台进行（看日志 `演示语料入库完成`） |
| 首次启动入库很慢、产生 embedding 费用 | `data/index` 缓存缺失或 `EMBEDDING_MODEL` 与缓存不一致；先 `make index` |
| 问答报模型错误 / 401 | `.env` 中 `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` 不对；`make doctor` 自检 |
| pi-agent 未参与回答 | `INTERNAL_API_TOKEN` 为空（backend 会关闭 pi 链路）或 `PI_AGENT_ENABLED=false` |
| 改了 `BACKEND_URL` 前端仍连旧地址 | 该值构建期生效，`docker compose build web` |
| Linux 上 backend 写 `data/index` 报权限错误 | 挂载目录属主问题，`chown` 或改用命名卷 |
| dev 模式改代码没触发重载 | 少数文件系统不传递文件事件；给 web 加 `WATCHPACK_POLLING=true`、backend 加 `WATCHFILES_FORCE_POLLING=true` |
