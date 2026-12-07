# 企业 OA 数据

一家模拟公司的全套数据：制度语料取自 **GitLab Handbook**（真实公司的公开员工手册，CC BY-SA 4.0），
员工、薪酬、工资条、休假和业务数据（报销、申请单、设备、系统权限、预算等）为**合成数据**（固定随机种子，可复现，不代表 GitLab 真实情况）。

## 目录

| 路径 | 内容 | 生成方式 |
|---|---|---|
| `raw/handbook/` | Handbook 仓库（浅克隆，只含最新快照） | `make data-fetch` |
| `corpus/<dept_id>/*.md` | 清洗后的制度文档（每页一份，只保留当前内容） | `build_corpus` |
| `corpus/manifest.jsonl` | 每个文件一行：`source_id`、部门、`acl`、生效日期、来源 URL、数字事实句 | `build_corpus` |
| `org/employees.json` | 员工、汇报关系、职级、国家、角色、能力 | `build_org` |
| `org/compensation.json` `payslips.jsonl` `time_off.jsonl` | 薪酬、月度工资条、休假记录 | `build_org` |
| `org/departments.json` `glossary.json` `calendar.json` | 部门、同义词、财年日历 | `build_org` |
| `org/policy_limits.json` | 额度表（酒店、餐费、成长基金等），每项注明手册出处；手册没有的值标 `synthetic` | `build_business` |
| `org/requests.jsonl` `expense_claims.jsonl` | 历史和审批中的申请单（16 类）、报销记录 | `build_business` |
| `org/assets.jsonl` `systems.json` `access_grants.jsonl` `it_tickets.jsonl` | 设备、系统目录、系统权限、IT 工单 | `build_business` |
| `org/budgets.json` `vendors.json` `equity_grants.jsonl` `onboarding_tasks.jsonl` | 部门季度预算、供应商、股权、新人入职任务 | `build_business` |
| `eval/candidates.jsonl` | 评测证据（不含问题） | `build_eval candidates` |
| `eval/tool_cases.jsonl` | 工资条 / 休假权限题（答案由组织数据决定） | `build_eval candidates` |
| `eval/cases.jsonl` | 最终评测集（LLM 把证据改写为问题，校验后保留） | `build_eval generate` |

`raw/` 和 `corpus/` 可由脚本重建，不纳入版本管理；`org/` 和 `eval/` 纳入。

## 构建

```bash
make data-fetch                          # 约 160MB，只检出 handbook 正文和岗位库
make data                                # 语料 + 组织数据 + 评测候选，约 1 分钟
make eval-generate                       # 需要 .env 里的 LLM_API_KEY
```

入库和评测（Docker 全栈启动后）：

```bash
make seed && make ingest && make eval
```

memory 模式（`DEMO_SEED=true`）每次启动都会在后台重新入库全量核心语料。先预热一次入库缓存，之后重启不再付费：

```bash
make index   # 约 1,081 篇 / 2 万 chunk，写入 data/index/
```

`data/index/`（SQLite：text-embedding-3-large 向量 float16 + 每文档 LLM 元数据）已加入 .gitignore，可随时删除重建。

工具题（工资条 / 休假权限）不需要 LLM 和语料，memory 模式即可：

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml run --rm --no-deps -e STORAGE_MODE=memory backend \
  python -m scripts.evaluate_rag --tools   # 当前 135/135
```

memory 模式快速验证（不需要任何 key，hash 向量，只算检索指标）：

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml run --rm --no-deps \
  -e STORAGE_MODE=memory -e VECTOR_BACKEND=memory -e PI_AGENT_ENABLED=false -e RERANKER_ENABLED=false backend \
  python -m scripts.evaluate_rag --dataset /data/eval/candidates.jsonl --smoke --ingest-corpus --retrieval-only
```

## 设计要点

**部门**：Handbook 顶层目录映射为部门（`scripts/data/config.py` 的 `DEPARTMENTS`）。`--scope core` 入库 7 个职能部门
（People、Total Rewards、Finance、Legal、Security、IT、Company），`standard` 加上 Engineering（体量大，用于检索规模测试），
`full` 为全部目录。

**单一版本**：每个页面只保留快照时的内容，不保留历史版本。再次入库同部门同标题的文件时，Indexer 删除旧文件及其切片、索引，
并让绑定它的组织记忆失效。

**工资条**：每名员工最近 12 个月（2025-12 至 2026-11）的月度工资条，按国家的税率、社保比例、币种计算；
无薪假天数从当月工资里扣除。

**权限**：`ACL_RULES` 按路径前缀限制少量内部操作资料（模拟规则，GitLab 原文是公开的）：取值可以是部门（`dept_finance`）
或角色（`role:manager`）。改完规则后 `docker compose -f docker-compose.yml -f docker-compose.dev.yml run --rm --no-deps backend python -m scripts.data.build_corpus --acl-only` 只重算 manifest 的 acl，
重新跑入库会把新 ACL 同步到已入库的文档。
员工角色由属性推导：有下属为 `manager`，People / Total Rewards 为 `people_ops`，Finance 为 `finance_ops` 等，
能力见 `ROLE_CAPABILITIES`。

**评测集**：先确定性地抽"证据"，再让 LLM 出题，保证每道题的标准答案可追溯到原文。

| 类型 | 证据来源 | 判对方式 |
|---|---|---|
| `fact` / `precise` | 含数字的句子（`precise` 为金额、百分比） | 召回来源文档和证据；答案含 `expected_terms` |
| `location` | 各法律实体的福利页面 + 该国员工作为提问人 | 同上，需结合用户所在地 |
| `permission` | 受限文档；同一证据给无权限 / 有权限员工各出一题 | 无权限：检索不能返回该文档（`acl_leak_rate`=0）；有权限应回答 |
| `unanswerable` | 未入库部门（Marketing、Sales、Support）的页面 | 应拒答；`needs_review=true`，需人工确认语料里确实没有答案 |
| `multi_turn` | 由 `fact` 证据派生两轮对话 | 检索 / 回答同上，另有 `rewrite_gold` 评改写 |
| `tool_*` | 组织数据 | 本人 / HR 可查工资条；经理可查下属休假但不能查工资 |

每道题按 id 哈希分到 `dev`（Loop 挖掘 bad case 用）或 `test`（只用于报告指标），两者不交叉。

## 当前规模（`--scope core`，2026-12-04 构建）

- 制度：1,081 份文档，约 152 万词；85 份受限文档（分布在 5 个部门）
- 组织：399 名员工，16 个国家，4,788 张工资条（12 个月），1,581 条休假记录
- 评测候选：1,277 条证据 + 135 道工具权限题；fact/precise/multi_turn 按部门权重抽样（People 3 : Total Rewards 2 : Finance 2 : 其余 1）
