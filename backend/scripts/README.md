# 脚本

| 脚本 | 用途 |
|---|---|
| `data/` | 数据构建：`build_corpus`（Handbook 语料）、`build_org`（合成员工与工资条）、`build_eval`（评测集），见 `data/README.md` |
| `seed_company.py` | 幂等种子数据：部门 / 员工账号与人事数据 / 同义词 / 财年日历 / 默认 Rules&Hooks&Skills |
| `doctor.py` | 检查 DeepSeek、中转站、Embedding/Reranker 等模型连接 |
| `ingest_corpus.py` | 按 `data/corpus/manifest.jsonl` 入库制度语料（先旧版后新版） |
| `loop_worker.py` | 旧版定时 Worker（兼容保留；生产使用 `async_worker.py`） |
| `async_worker.py` | Redis Stream Worker：文档入库、反馈唤醒、Loop |
| `evaluate_rag.py` | 按题型评测：Recall@5 / MRR / 引用正确率 / 答案一致性 / 拒答率 / 旧版误引率 |
| `migrate_memory.py` | 旧四层大文档记忆迁移到事实平面 + 五个记忆平面 |
| `wait_for_deps.py` | 启动前等待 MongoDB/Redis 就绪（Docker） |

在后端容器里执行：`make sh` 进入容器后运行下面的命令，或在仓库根目录用 `docker compose exec backend <命令>`。
常用的已有 make 封装：`make seed`、`make ingest`、`make eval`、`make doctor`、`make data`、`make index`。

```bash
python -m scripts.seed_company
python -m scripts.ingest_corpus
python -m scripts.migrate_memory
python -m scripts.async_worker
python -m scripts.evaluate_rag --split test --output evaluation-report.json
STORAGE_MODE=memory VECTOR_BACKEND=memory python -m scripts.evaluate_rag --ingest-corpus --split test
```
