.PHONY: help gym-data gym-pull dev up build ps down logs sh test typecheck preflight eval doctor

help:
	@echo "oa-gym-pi · 常用命令"
	@echo ""
	@echo "准备"
	@echo "  make gym-data      下载 EnterpriseOps-Gym 题目 + 种子库，导入 data/gym（宿主机跑，需要 Node ≥ 22）"
	@echo "  make gym-pull      拉取 7 个 gym MCP 镜像（amd64，约 10GB）"
	@echo ""
	@echo "开发 / 运行"
	@echo "  make dev           全栈 + 源码挂载 + 热重载"
	@echo "  make up            生产镜像起全栈"
	@echo "  make logs / sh     日志（S=服务名）/ 进容器"
	@echo "  make test          agent 单元测试（容器内 node --test）"
	@echo "  make typecheck     web 与 agent 类型检查"
	@echo "  make doctor        自检：模型连通 + 一轮工具调用（M=模型 id）"
	@echo "  make down          停止并删除容器"
	@echo ""
	@echo "评测（在 agent 容器里跑，结果写 data/runs 与 data/reports）"
	@echo "  make preflight D=hr        空库质检：不做任何操作就跑检查，标记坏题 → data/gym/task_flags.json"
	@echo "  make eval D=hr N=20 M=     跑题 + SQL 判分（D 领域，N 题数，M 模型 id，C 并发）"

COMPOSE ?= docker compose
COMPOSE_DEV = $(COMPOSE) -f docker-compose.yml -f docker-compose.dev.yml
S ?=
D ?= hr
N ?= 0
M ?=
C ?= 2

# ---------- 准备 ----------
agent/node_modules:
	cd agent && npm ci

gym-data: agent/node_modules
	cd agent && npm run gym:import -- --download

gym-pull:
	$(COMPOSE) pull gym-csm gym-teams gym-calendar gym-email gym-itsm gym-hr gym-drive

# ---------- 开发 / 运行 ----------
dev:
	$(COMPOSE_DEV) up -d --build -V

up:
	$(COMPOSE) up -d --build

build:
	$(COMPOSE) build

ps:
	$(COMPOSE) ps

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs -f --tail=200 $(S)

sh:
	$(COMPOSE) exec $(or $(S),agent) sh

test:
	$(COMPOSE_DEV) run --rm --no-deps agent npm test

typecheck:
	$(COMPOSE_DEV) run --rm --no-deps web npx tsc --noEmit
	$(COMPOSE_DEV) run --rm --no-deps agent npm run typecheck

doctor:
	$(COMPOSE_DEV) run --rm --no-deps agent npm run doctor -- $(M)

# ---------- 评测 ----------
preflight:
	$(COMPOSE) exec agent node dist/cli/preflight.js --domain $(D) --concurrency $(C)

eval:
	$(COMPOSE) exec agent node dist/cli/eval.js --domain $(D) --limit $(N) --concurrency $(C) $(if $(M),--model $(M),)
