# oa-gym 后端镜像。构建上下文为仓库根目录：docker build -f backend/Dockerfile .
# 题目（data/gym/tasks）与种子库（data/gym/dbs）不进镜像，由 compose 挂载 ./data → /data
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    OA_DATA_DIR=/data \
    PORT=8000

WORKDIR /app

ARG INSTALL_DEV=false
COPY backend/requirements.txt ./requirements.txt
RUN set -eux; \
    if [ "$INSTALL_DEV" = "true" ]; then cp requirements.txt /tmp/req.txt; \
    else grep -viE '^\s*pytest' requirements.txt > /tmp/req.txt; fi; \
    pip install -r /tmp/req.txt; rm /tmp/req.txt

COPY backend/app ./app
COPY backend/scripts ./scripts

EXPOSE 8000

HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=6 \
  CMD python -c "import os,urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/health', timeout=4)" || exit 1

CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
