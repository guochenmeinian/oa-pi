.PHONY: help up down logs build doctor ingest seed data-fetch data eval-generate eval backend-run backend-test pi-run pi-doctor web-dev

help:
	@echo "OA 助手 · 常用命令"
	@echo "  make up             docker compose 启动全栈"
	@echo "  make down           docker compose 停止"
	@echo "  make logs           跟踪日志"
	@echo "  make doctor         模型连通性自检（Python）"
	@echo "  make seed           种子数据（部门/员工/工资条/同义词/规则，容器内）"
	@echo "  make ingest         按 manifest 入库制度语料（容器内）"
	@echo "  make data-fetch     克隆 GitLab Handbook 最新快照到 data/raw"
	@echo "  make data           构建语料、组织数据、评测候选（本地）"
	@echo "  make eval-generate  用 LLM 把评测证据生成问题（本地，需 API Key）"
	@echo "  make eval           在 test 集上评测（容器内）"
	@echo "  make backend-run    本地运行后端"
	@echo "  make backend-test   运行后端单元测试"
	@echo "  make pi-run         本地运行 pi 智能体服务"
	@echo "  make pi-doctor      pi 框架自检"
	@echo "  make web-dev        本地运行前端 dev server"

up:
	docker compose up --build

down:
	docker compose down

logs:
	docker compose logs -f

doctor:
	docker compose exec backend python -m scripts.doctor


backend-install:
	cd backend && python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt

backend-run:
	cd backend && . .venv/bin/activate && uvicorn app.main:app --reload --port 8000

backend-test:
	cd backend && . .venv/bin/activate && pytest

pi-install:
	cd services/pi-agent && npm install

pi-run:
	cd services/pi-agent && npm run dev

# pi doctor 依赖 devDependencies，容器内不可用，仅在本地 npm install 后运行
pi-doctor:
	cd services/pi-agent && npm run doctor

web-install:
	cd web && npm install

web-dev:
	cd web && BACKEND_URL=http://localhost:8000 npm run dev

# ---------- 企业 OA 数据（详见 data/README.md） ----------
data-fetch:
	mkdir -p data/raw && cd data/raw && git clone --depth 1 --filter=blob:none --no-checkout https://gitlab.com/gitlab-com/content-sites/handbook.git \
	  && cd handbook && git sparse-checkout set content/handbook content/job-description-library data/misused_terms.yml && git checkout

data:
	cd backend && . .venv/bin/activate && python -m scripts.data.build_corpus --scope core \
	  && python -m scripts.data.build_org --headcount 400 && python -m scripts.data.build_eval candidates

eval-generate:
	cd backend && . .venv/bin/activate && python -m scripts.data.build_eval generate

seed:
	docker compose exec -e OA_DATA_DIR=/app/oa-data backend python -m scripts.seed_company

ingest:
	docker compose exec -e OA_DATA_DIR=/app/oa-data backend python -m scripts.ingest_corpus

eval:
	docker compose exec -e OA_DATA_DIR=/app/oa-data backend python -m scripts.evaluate_rag --split test
