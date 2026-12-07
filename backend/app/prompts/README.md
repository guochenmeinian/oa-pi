# Prompts

发给模型的所有 prompt 都放在这个目录：每个 prompt 一个 Markdown 文件，按角色分目录，文件内容就是发给模型的原文。

- 代码里用 `load_prompt("agent/system")` 读取。
- `{xxx}` 是 `str.format` 占位符，字面花括号写成 `{{ }}`。
- 修改 prompt 只改这里的文件，不要改代码。改完跑 `make test` 和 `make eval-agent`，评测集是 `data/eval/agent_cases.jsonl`。

业务流程（skill）不在这里，每个 skill 在 `app/skills/library/<name>/SKILL.md`，本页最后有一张表。

## 线上路径（员工提一个问题）

```
用户问题
  └─ agent/system.md            主 Agent 系统提示：用户画像、工作规则、作答规则
        + skill 目录            根据每个 SKILL.md 的 name / description 自动生成
        + 财年日历 / 路由提示 / 会话记忆（由 build_agent_prompt 拼到末尾）
     模型调用工具 ↔ load_skill 返回 SKILL.md 正文 + 各申请类型的字段 schema
  └─ verifier/system.md + verifier/prompt.md   对照证据（手册 S# + 工具结果 T#）校验回答
        不通过 → 主 Agent 按审查意见重写一次 → 仍不通过 → 不展示回答，给出兜底文案
```

| 文件 | 调用方 | 何时 | 占位符 |
|---|---|---|---|
| `agent/system.md` | `harness/agent_prompt.py` → pi-agent / Python 循环 | 每个问题 | `profile` `language` `extras` |
| `verifier/system.md` | `harness/agents/verifier_agent.py` | 每次作答后 | — |
| `verifier/prompt.md` | 同上 | 同上 | `chunks` `answer` `query` |

## 旧 RAG 路径（Agent 不可用 / 单部门部署时）

| 文件 | 调用方 | 作用 |
|---|---|---|
| `intent/system.md` `intent/prompt.md` | `intent_agent.py` | 判断问题类型 |
| `rewriter/system.md` `rewriter/prompt.md` | `query_rewriter.py` | 把问题改写成 1–3 条英文检索 query |
| `router/prompt.md` | `dept_router.py` | 选手册部门（Agent 路径只用关键词规则，不用这个 prompt） |
| `answer/system.md` `answer/prompt.md` | `answer_agent.py` | 根据检索片段作答 |

## 离线 / 后台

| 文件 | 调用方 | 何时 |
|---|---|---|
| `ingest/metadata.md` | `pipeline/metadata_extractor.py` | 文档入库时抽取元数据 |
| `ingest/conflict.md` | `pipeline/conflict_detector.py` | 入库时检测不同部门的规定是否冲突 |
| `review/questions.md` | `review/review_engine.py` | 为文档生成回归测试问题 |
| `loop/reflect.md` | `loop/loop_engine.py` | Loop：反思和归因 bad case |
| `loop/skill_draft.md` | `loop/skill_miner.py` | Loop：从反复出现的问题里起草 skill |

## Skill（按需加载的流程，不在系统提示里）

| skill | 用途 | 能起草的申请类型 |
|---|---|---|
| `time-off` | 查假期、请假 | leave |
| `compensation` | 工资条、股权、成长基金 | training |
| `hr-services` | 证明信、信息变更、内推、搬迁 | letter, profile_change, referral, relocation |
| `people` | 找同事、组织架构 | — |
| `expense` | 报销 | expense |
| `travel` | 出差 | travel |
| `purchase` | 采购、供应商、部门预算 | purchase, contract |
| `legal` | 合同、利益冲突申报 | contract, disclosure |
| `access` | 系统权限申请 | access, purchase |
| `it-support` | 设备、IT 工单 | equipment, it_ticket |
| `security` | 安全事件上报 | security_report |
| `requests` | 我的申请 / 待我审批：查询、修改、撤回、审批、退回修改 | 修改时用申请类型对应的业务 skill |
| `team` | 经理：团队概况、部门预算、入职跟进、权限复核、离职 | offboarding, access |

每种申请类型的字段 schema 在 `harness/business_tools.py` 的 `REQUEST_SCHEMAS` 里，`load_skill` 会和 skill 正文一起返回。
