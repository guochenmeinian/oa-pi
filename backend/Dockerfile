# OA 助手后端镜像（FastAPI + 后台 worker 共用）
# 构建上下文为仓库根目录：docker build -f backend/Dockerfile .（忽略规则见 backend/Dockerfile.dockerignore）
# data/org（git 自带的组织数据）打进镜像 /data/org；data/corpus、data/index 体积大或为本地缓存，由 compose 挂载
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    OA_DATA_DIR=/data \
    INDEX_CACHE_DIR=/data/index \
    UPLOAD_STORAGE_DIR=/data/uploads \
    PORT=8000

WORKDIR /app

# 依赖层：所有依赖均有预编译 wheel，无需 build-essential。
# chromadb（可选向量后端，体积约 1GB）默认不装：--build-arg INSTALL_CHROMA=true
# 测试依赖（pytest）只在开发镜像里装：--build-arg INSTALL_DEV=true（docker-compose.dev.yml 已设置）
ARG INSTALL_CHROMA=false
ARG INSTALL_DEV=false
COPY backend/requirements.txt ./requirements.txt
RUN set -eux; \
    skip=''; \
    [ "$INSTALL_CHROMA" = "true" ] || skip='chromadb'; \
    [ "$INSTALL_DEV" = "true" ] || skip="${skip:+$skip|}pytest"; \
    if [ -n "$skip" ]; then grep -viE "^\s*($skip)" requirements.txt > /tmp/req.txt; else cp requirements.txt /tmp/req.txt; fi; \
    pip install -r /tmp/req.txt; rm /tmp/req.txt

# 代码层：整目录复制，app/ 下新增模块、app/skills/library/**（SKILL.md、references/）自动进入镜像
COPY backend/app ./app
COPY backend/scripts ./scripts
# 组织数据（整目录，新增 *.json / *.jsonl 自动包含）；compose 会再把 ./data/org 挂载覆盖，改数据无需重建
COPY data/org /data/org

RUN mkdir -p /data/index /data/uploads

EXPOSE 8000

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=6 \
  CMD python -c "import os,urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/healthz', timeout=4)" || exit 1

# 等待 Mongo / Redis（memory 模式直接跳过）后启动；exec 让 uvicorn 接收 SIGTERM 优雅退出
CMD ["sh", "-c", "python -m scripts.wait_for_deps && exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
