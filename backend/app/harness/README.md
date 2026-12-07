# Harness：一次问答的编排

入口 `orchestrator.Orchestrator.answer()`，两条路径（问候、"你能做什么"也交给模型，不再用正则直答）：

1. **Agent 路径**（配置了对话模型时）
   - 控制面准备上下文：用户画像、Rules、命中的 Skills（灰度分桶）、Hook / 关键词建议部门、记忆、今天日期与财年日历、skill 目录（13 个）。
   - `agent_prompt.py`：英文 system prompt（工作方式、引用 `[S#]`、拒答规则、按国家/实体回答）。
   - `agent_runner.py`：Function-calling 循环（最多 10 轮，最后一轮收走工具强制作答）。
     Query 改写不单独设 Agent：模型调用 `search_policies` 时自己写 1-3 条英文检索语句（补全指代、换成手册用语），
     检索内部再按术语表补同义词。
     优先交给 pi 运行时（`POST {PI_AGENT_URL}/v1/agent/loop`），pi 执行工具时回调
     `POST /api/v1/internal/tools/{name}`（带 run_id）；pi 不可用时用 Python 原生循环，工具与证据库完全相同。
   - `toolkit.py`：唯一的工具注册表。
     - assistant 基础工具：`search_policies`（混合检索 + 文档 ACL + 相关性门槛 + 术语补全，结果编号 S1..Sn）、
       `find_employee`、`load_skill`；业务工具（`business_tools.py`，加载 skill 后可见）：`get_time_off`、`get_compensation`、
       `get_team`、`get_requests`、`get_policy_limits`、`get_expenses`、`get_budget`、`search_vendors`、`get_it_info`、
       `prepare_request`、`decide_request`
     - reflect（Loop 反思 Agent）：`list_bad_cases`、`get_trace`、`search_policies`、`propose_rule/skill/hook`（只能提候选）
     - 权限两层：能力白名单决定模型能看到哪些工具；HRService / 文档 ACL 做数据级校验，拒绝以 `permission_denied` 返回给模型。
   - Verifier 用检索证据（S#）+ 工具结果（T#，含拒绝）核对答案 → 不通过带意见和已有证据重写一次 → 仍不通过拒答。
   - `[S#]` 重编号为 `[1]..[n]` 并生成 citations；route = `{"type": "agent", "runtime", "tools": [...]}`。
   - 进度事件（`/chat/stream`，每条带 `t` 毫秒）：`stage:plan`（注入了什么）→ `turn`（第 N 轮模型决策）→
     `tool_start` / `tool_end`（带 turn、参数、结果摘要 preview）→ `stage:verify` → `verdict` →（`stage:rewrite` → 下一轮…）。
     pi 在回调工具时带上 turn，Python 循环在调模型前发 turn，前端按轮分组展示。
2. **离线路径**（未配置模型，用于测试/演示）：`app/oa/tool_agent.py` 规则规划查 HR 数据；
   制度问题走 Intent → Hook → Rewrite → Retrieve → 原文摘录（标记 extractive，不算"已验证"）。

`agents/` 下的单步 Agent（intent / rewrite / answer / verify）用于离线路径、部门 Agent 实例、回放评测与审核；
Agent 路径只复用其中的 Verifier。
