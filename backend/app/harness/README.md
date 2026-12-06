# Harness：一次问答的编排

入口 `orchestrator.Orchestrator.answer()`，三条路径：

1. **元问题**（`app/oa/meta.py`）：问候 / "你能做什么" / 身份 / 致谢 → 按用户工具白名单直答，不调模型、不检索。
2. **Agent 路径**（配置了对话模型时）
   - 控制面准备上下文：用户画像、Rules、命中的 Skills（灰度分桶）、Hook / 关键词建议部门、记忆。
   - `agent_prompt.py`：英文 system prompt（工作方式、引用 `[S#]`、拒答规则、按国家/实体回答）。
   - `agent_runner.py`：Function-calling 循环（最多 6 步，最后一步收走工具强制作答）。
     优先交给 pi 运行时（`POST {PI_AGENT_URL}/v1/agent/loop`），pi 执行工具时回调
     `POST /api/v1/internal/tools/{name}`（带 run_id）；pi 不可用时用 Python 原生循环，工具与证据库完全相同。
   - `toolkit.py`：唯一的工具注册表。
     - assistant：`search_policies`（混合检索 + 文档 ACL + 相关性门槛，结果编号 S1..Sn）、`get_payslip`、
       `list_time_off`、`list_direct_reports`、`find_employee`、`get_fiscal_calendar`、`lookup_glossary`
     - reflect（Loop 反思 Agent）：`list_bad_cases`、`get_trace`、`search_policies`、`propose_rule/skill/hook`（只能提候选）
     - 权限两层：能力白名单决定模型能看到哪些工具；HRService / 文档 ACL 做数据级校验，拒绝以 `permission_denied` 返回给模型。
   - Verifier 用检索证据（S#）+ 工具结果（T#，含拒绝）核对答案 → 不通过带意见和已有证据重写一次 → 仍不通过拒答。
   - `[S#]` 重编号为 `[1]..[n]` 并生成 citations；route = `{"type": "agent", "runtime", "tools": [...]}`。
3. **离线路径**（未配置模型，用于测试/演示）：`app/oa/tool_agent.py` 规则规划查 HR 数据；
   制度问题走 Intent → Hook → Rewrite → Retrieve → 原文摘录（标记 extractive，不算"已验证"）。

`agents/` 下的单步 Agent（intent / rewrite / answer / verify）用于离线路径、部门 Agent 实例、回放评测与审核；
Agent 路径只复用其中的 Verifier。
