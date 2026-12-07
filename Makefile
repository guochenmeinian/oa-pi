.PHONY: help dev up up-memory build ps down reset logs sh test typecheck doctor pi-doctor seed ingest data-fetch data index eval-generate eval eval-agent

help:
	@echo "OA 助手 · 常用命令（全部在 Docker 里跑，宿主机只需要 Docker 和 make）"
	@echo ""
	@echo "开发"
	@echo "  make dev            开发模式：全栈 + 源码挂载 + 热重载（backend / pi-agent / web）"
	@echo "  make logs           跟踪日志（S=backend 只看某个服务）"
	@echo "  make sh             进入容器 shell（默认 backend，S=web 换服务）"
	@echo "  make test           后端单元测试（容器内 pytest；T=tests/test_oa.py 只跑某个文件）"
	@echo "  make typecheck      web 与 pi-agent 的 TypeScript 类型检查"
	@echo ""
	@echo "运行 / 部署"
	@echo "  make up             生产镜像起全栈（Mongo + Redis + worker），和部署时一致"
	@echo "  make up-memory      轻量演示：memory 存储，不起 Mongo / Redis / worker"
	@echo "  make build          只构建生产镜像"
	@echo "  make ps             查看容器状态"
	@echo "  make down           停止并删除容器（保留数据卷）"
	@echo "  make reset          停止并删除容器和数据卷（Mongo / Redis / 上传文件全部清空）"
	@echo ""
	@echo "数据（详见 data/README.md）"
	@echo "  make data-fetch     克隆 GitLab Handbook 快照到 data/raw（需要 git）"
	@echo "  make data           构建语料、组织数据、业务数据、评测候选"
	@echo "  make index          预热 data/index 入库缓存（需 API Key）"
	@echo "  make eval-generate  用 LLM 把评测证据生成问题（需 API Key）"
	@echo "  make eval           在 test 集上评测"
	@echo "  make eval-agent     Agent 端到端评测（data/eval/agent_cases.jsonl，REPEAT=3 跑稳定性）"
	@echo "  make seed / ingest  手动写入种子数据 / 入库语料（DEMO_SEED=true 时启动已自动执行）"
	@echo "  make doctor         模型连通性自检；make pi-doctor 检查 pi 框架"

COMPOSE ?= docker compose
COMPOSE_DEV = $(COMPOSE) -f docker-compose.yml -f docker-compose.dev.yml
COMPOSE_MEMORY = $(COMPOSE) -f docker-compose.yml -f docker-compose.memory.yml
# 数据脚本不依赖 Mongo / Redis，用一次性容器跑，开发栈没起也能用；data/ 以读写方式挂载
RUN_DATA = $(COMPOSE_DEV) run --rm --no-deps backend
S ?=
T ?=

# ---------- 开发 ----------
dev:
	$(COMPOSE_DEV) up -d --build -V

logs:
	$(COMPOSE) logs -f --tail=200 $(S)

sh:
	$(COMPOSE) exec $(or $(S),backend) sh

test:
	$(RUN_DATA) python -m pytest -q $(T)

typecheck:
	$(COMPOSE_DEV) run --rm --no-deps web npx tsc --noEmit
	$(COMPOSE_DEV) run --rm --no-deps pi-agent npm run typecheck

# ---------- 运行 / 部署 ----------
up:
	$(COMPOSE) up -d --build

up-memory:
	$(COMPOSE_MEMORY) up -d --build

build:
	$(COMPOSE) build

ps:
	$(COMPOSE) ps

down:
	$(COMPOSE_MEMORY) --profile deploy down

reset:
	$(COMPOSE_MEMORY) --profile deploy down -v

# ---------- 数据 ----------
data-fetch:
	mkdir -p data/raw && cd data/raw && git clone --depth 1 --filter=blob:none --no-checkout https://gitlab.com/gitlab-com/content-sites/handbook.git \
	  && cd handbook && git sparse-checkout set content/handbook content/job-description-library data/misused_terms.yml && git checkout

data:
	$(RUN_DATA) sh -c "python -m scripts.data.build_corpus --scope core \
	  && python -m scripts.data.build_org --headcount 400 && python -m scripts.data.build_business \
	  && python -m scripts.data.build_eval candidates"

index:
	$(RUN_DATA) python -m scripts.build_index --concurrency 8

eval-generate:
	$(RUN_DATA) python -m scripts.data.build_eval generate

eval:
	$(COMPOSE) exec backend python -m scripts.evaluate_rag --split test

REPEAT ?= 1
eval-agent:
	$(COMPOSE) exec backend python -m scripts.evaluate_agent --repeat $(REPEAT)

seed:
	$(COMPOSE) exec backend python -m scripts.seed_company

ingest:
	$(COMPOSE) exec backend python -m scripts.ingest_corpus

doctor:
	$(COMPOSE) exec backend python -m scripts.doctor

pi-doctor:
	$(COMPOSE_DEV) run --rm --no-deps pi-agent npm run doctor
