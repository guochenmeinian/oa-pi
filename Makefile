.PHONY: help gym-data gym-pull dev up build ps down logs sh test typecheck preflight eval pi-doctor

help:
	@echo "oa-gym-pi · 常用命令"
	@echo ""
	@echo "准备"
	@echo "  make gym-data      下载 EnterpriseOps-Gym 题目 + 种子库，导入 data/gym（宿主机跑，需要 python3）"
	@echo "  make gym-pull      拉取 7 个 gym MCP 镜像（amd64，约 10GB）"
	@echo ""
	@echo "开发 / 运行"
	@echo "  make dev           全栈 + 源码挂载 + 热重载"
	@echo "  make up            生产镜像起全栈"
	@echo "  make logs / sh     日志（S=服务名）/ 进容器"
	@echo "  make test          后端单元测试（容器内 pytest）"
	@echo "  make typecheck     web 与 pi-agent 类型检查"
	@echo "  make down          停止并删除容器"
	@echo ""
	@echo "评测（在 backend 容器里跑，结果写 data/runs 与 data/reports）"
	@echo "  make preflight D=hr        空库质检：不做任何操作就跑检查，标记坏题 → data/gym/task_flags.json"
	@echo "  make eval D=hr N=20 M=     跑题 + SQL 判分（D 领域，N 题数，M 模型 id，C 并发）"

COMPOSE ?= docker compose
COMPOSE_DEV = $(COMPOSE) -f docker-compose.yml -f docker-compose.dev.yml
S ?=
T ?=
D ?= hr
N ?= 0
M ?=
C ?= 2
GYM_VENV = data/external/.venv

# ---------- 准备 ----------
$(GYM_VENV)/bin/python:
	python3 -m venv $(GYM_VENV) && $(GYM_VENV)/bin/pip install -q pandas pyarrow huggingface_hub

gym-data: $(GYM_VENV)/bin/python
	PYTHONPATH=backend $(GYM_VENV)/bin/python backend/scripts/gym_import.py --download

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
	$(COMPOSE) exec $(or $(S),backend) sh

test:
	$(COMPOSE_DEV) run --rm --no-deps backend python -m pytest -q $(T)

typecheck:
	$(COMPOSE_DEV) run --rm --no-deps web npx tsc --noEmit
	$(COMPOSE_DEV) run --rm --no-deps pi-agent npm run typecheck

pi-doctor:
	$(COMPOSE_DEV) run --rm --no-deps pi-agent npm run doctor

# ---------- 评测 ----------
preflight:
	$(COMPOSE) exec backend python -m scripts.gym_preflight --domain $(D) --concurrency $(C)

eval:
	$(COMPOSE) exec backend python -m scripts.gym_eval --domain $(D) --limit $(N) --concurrency $(C) $(if $(M),--model $(M),)
