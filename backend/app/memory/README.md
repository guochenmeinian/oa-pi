# 记忆模块

官方制度文档不是记忆，是独立的**事实平面**，回答里的制度引用只能来自它。记忆只负责三件事：
理解多轮对话里的指代、记住用户的偏好和工作背景、给检索提供方向。

## 一览

| 层 | 文件 | 存储 | 生命周期 | 进入回答的路径 |
|---|---|---|---|---|
| 事实平面 | `facts.py` | `documents` / `chunks` | 随文档版本 | 所有路径（检索与引用） |
| 工作记忆 | `working.py` | Redis 会话键 | TTL 30 分钟 | 所有路径 |
| 情景记忆 | `episodic.py` | `conversation_events` / `conversation_summaries` | 90 / 180 天 | 所有路径（摘要）；也是自动记忆的原料 |
| 用户记忆 | `user_semantic.py` | `user_instructions` / `user_memory_items` / `memory_extraction_state` | 180 天 | 所有路径 |
| 组织记忆 | `organization.py` | `org_memory_items` | 随源文档失效 | **仅离线 RAG 路径**；Agent 路径不注入 |
| 程序性记忆 | `learning.py` + `app/loop/` | skills / hooks / rules / experiments | 灰度与回滚 | Skill 由 `skill_executor` 单独注入 |
| 全局记忆 | `global_memory.py` | 财年日历、术语表 | 手工维护 | Agent 路径的日历段 |

`context_builder.py` 是唯一读取入口，`policy.py` 管权威等级、敏感词和可见范围，`retention.py` 管过期清理和用户级删除。

## 一轮对话里记忆怎么流动

以员工 `u_1024` 在会话 `s_ab12` 问"下周去深圳出差，酒店能报多少？"为例（Agent 路径，`orchestrator.py`）：

1. **进入**：问题追加到 Redis 工作记忆（最近 10 条），并在 `conversation_events` 追加一条 `user_message`（会话内 `seq` 自增）。
2. **组装上下文**：`MemoryContextBuilder.build()` 读工作记忆、会话摘要、用户回复偏好和用户记忆，拼成一段文字放进 system prompt：
   ```text
   用户希望的回复方式（用户自己写的，只影响语气和格式，不改变权限与事实来源）：先给结论，数字用表格
   最近对话：user:… | assistant:…
   关于用户的记忆（可能过时，与人事系统或用户本轮说法冲突时以后者为准）：用户负责 EMEA 区的客户续约；用户常去深圳出差
   ```
   超过 `MEMORY_CONTEXT_MAX_CHARS`（6000）时按顺序裁剪：组织记忆 → 用户记忆（低分的先删）→ 最早的最近对话。
3. **结束**：追加 `assistant_message` 事件；把最近 4 条消息拼成会话摘要（不调用 LLM）；
   `note_turn()` 记一笔会话进度，**不调用 LLM**；`memory_usage` 记录这轮实际注入的记忆 id。

会话摘要只在 Redis 工作记忆过期（30 分钟没说话后回来）时注入，平时由「最近对话」覆盖，避免同一段内容出现两次。

## 用户记忆

### 两种数据

**回复偏好** `user_instructions`（主键 user_id）：用户在「个性化」里自己写的自定义指令，最多 1500 字，总是放在记忆上下文最前面。
同一行还存自动记忆开关 `auto_memory`。

**记忆条目** `user_memory_items`：一句话一条，带向量、时效和来源。

```json
{
  "_id": "umem_5e…", "user_id": "u_1024", "key": "note_8a1b2c3d4e", "kind": "note",
  "value": "用户负责 EMEA 区的客户续约",
  "source_type": "conversation", "authority": "conversation", "confidence": 0.85,
  "status": "active", "revision": 2,
  "valid_at": "2026-12-07T10:20:00Z", "invalid_at": null,
  "source": {"session_id": "s_ab12", "quote": "我下个月转去 EMEA 了", "said_at": "2026-12-07T10:20:00Z"},
  "replaces": {"id": "umem_3c…", "value": "用户负责 APAC 区的客户续约"},
  "expires_at": "2027-06-05T10:20:00Z"
}
```

`status` 的取值：

| status | 含义 | 面板里 |
|---|---|---|
| `active` | 当前有效 | 记忆列表 |
| `superseded` | 被同一 key 的新版本取代，写了 `invalid_at` 和 `invalidated_by` | 「已失效」 |
| `invalidated` | 对话里说明已不成立，写了 `invalid_at` 和 `invalid_source`（原话） | 「已失效」 |
| `deleted` | 用户自己删除 | 不显示 |

旧版本不物理删除，到 `expires_at` 由 TTL 清理。

### 写入

- **手动**：面板输入框或 `/remember`，`source_type=explicit_user`，立即写入，原话就是这句。
- **自动**：会话结束后批量抽取，`source_type=conversation`：

```text
每轮结束  note_turn()          memory_extraction_state: last_seq / last_turn_at / pending_turns
            │                   进程内挂一个空闲定时器（新一轮到来会重置）
            ▼
会话空闲 30 分钟，或未抽取轮数 ≥ 10，或 Worker 每 60 秒 sweep_idle() 兜底
            ▼
consolidate_session()
  1. 读 conversation_events 中 seq > extracted_seq 的对话
  2. LLM 抽取（prompts/memory/extract.md）→ [{"text": "...", "quote": "用户原话"}]
     · quote 必须真的出现在用户说过的话里，否则只留事实不留原话
     · 事实或原话命中敏感词就丢弃
  3. 没有已有记忆 → 直接 ADD；否则每条候选取向量最近的 5 条已有记忆（总数 ≤ 10 时全给），
     LLM 合并（prompts/memory/update.md）→ ADD / UPDATE / INVALIDATE
     · 已有记忆用临时编号 0、1、2，新信息用 N1、N2；编造的编号直接忽略
     · UPDATE 用同一 key 写新版本，旧版本 superseded；INVALIDATE 只标失效
  4. 推进水位线 extracted_seq；抽取期间新到的轮次留给下一次
```

一段 10 轮的会话，自动记忆最多 2 次 LLM 调用（以前是每轮 2 次）。抽取失败只记日志，不影响回答。
多副本时用 `claimed_at` 防止重复处理（非原子，最坏情况是同一段对话被抽两次，合并步骤会去重）。

### 读取

- 有效记忆不超过 `MEMORY_USER_FULL_RECALL_MAX`（30）条：**全部注入**，按权威分和最近确认时间排序，不做向量召回。
- 超过时：按 `(key 字面命中, 余弦相似度 + 0.3 × 权威分, 最近确认时间)` 取前 `MEMORY_USER_LIMIT`（8）条。

权威分 = `confidence × AUTHORITY_WEIGHT[authority]`：

```text
official_document 1.0 > admin_approved 0.9 > explicit_user 0.8 > conversation / conversation_summary 0.65（未知来源按 0.4）
```

## 组织记忆

FAQ、流程提示、冲突协调结果，必须绑定 active 文档的 `doc_id / chunk_id / document_version`。召回时重新校验来源，
源文档被删除或换版本就标为 `stale`；命中后把原始 chunk 加入证据集交给 Answer 和 Verifier。
部门管理员只能管理本部门的组织记忆。目前只在离线 RAG 路径（`_answer` 的 DAG）里使用，Agent 路径 `include_organization=False`。

## 隐私与生命周期

- 不写入长期记忆：证件、密码、健康、心理测评、处分、银行卡、财务明细（`policy.SENSITIVE_KEYS`，子串匹配，会有误伤）。
  工资、假期余额等人事数据每次实时查，不进记忆。
- Mongo 对上述集合建 TTL 索引；内存模式与 Worker 用 `retention.prune_expired()` 显式清理。
- `retention.delete_user()` 删除一个用户的全部记忆、回复偏好、会话事件和抽取状态，并写 `memory_audit`。
- 用户可在「个性化」面板查看、添加、删除记忆，查看已失效的旧版本和依据的原话，关闭自动记忆。

## 配置

| 变量 | 默认 | 说明 |
|---|---|---|
| `MEMORY_SESSION_TTL_SECONDS` | 1800 | Redis 工作记忆 TTL |
| `MEMORY_MAX_RECENT_MESSAGES` | 10 | 工作记忆保留的最近消息数 |
| `MEMORY_CONTEXT_MAX_CHARS` | 6000 | 记忆上下文字符预算 |
| `MEMORY_USER_LIMIT` | 8 | 向量召回时取几条用户记忆 |
| `MEMORY_USER_FULL_RECALL_MAX` | 30 | 用户记忆不超过这么多条时全部注入 |
| `MEMORY_EXTRACT_IDLE_SECONDS` | 1800 | 会话空闲多久后做自动抽取 |
| `MEMORY_EXTRACT_MAX_PENDING_TURNS` | 10 | 未抽取轮数达到多少时立即抽取 |
| `MEMORY_EVENT_RETENTION_DAYS` / `MEMORY_SUMMARY_RETENTION_DAYS` | 90 / 180 | 会话事件 / 摘要保留期 |
| `MEMORY_USER_RETENTION_DAYS` | 180 | 用户记忆与抽取状态保留期 |

自动记忆只在配置了对话模型、且不是部门 Agent Pod（`DEPT_ID` 为空）时开启。

## 设计取舍

参考了 mem0（抽取 + 合并）、Zep/Graphiti（事实带有效期，失效不删）、Letta sleep-time 与 LightMem（空闲时批量、局部更新），
以及独立评测 *Are We Ready For An Agent-Native Memory System?*（arXiv 2606.24775）的结论：
数据量小时长上下文最稳，合并宜保守。没有引入图数据库或 MemOS 这类平台：OA 场景里每人只有几十条记忆，
主要风险是**过时**和**隐私**，而不是召回不到。

已知限制：会话摘要是消息拼接，不是真正的摘要；敏感词是子串匹配；还没有针对真实对话的记忆评测集。

## 测试

```bash
make test T="tests/test_user_memory.py tests/test_memory_architecture.py tests/test_memory_api.py"
```

`test_user_memory.py` 用假 LLM 覆盖：会话级一次抽取、原话校验、敏感过滤、水位线、UPDATE 保留旧版本、
INVALIDATE 记录原话、空闲兜底、轮数上限、自动记忆开关、全量召回阈值。
