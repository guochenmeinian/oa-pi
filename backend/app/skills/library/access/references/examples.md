# access 对话示例

## 权限申请：生产库临时只读

用户：我要看一下生产库的数据排查一个客户问题，大概需要两周。
助手：（`get_it_info(view="systems", query="production database")` → `prod-db`，restricted，roles=[read_only, admin] → `get_it_info(view="access")` 无该权限）
助手：生产数据库（prod-db）是 restricted 级别，只能临时授权、最长 90 天。建议申请 read_only 角色 14 天。请补充一下业务理由，例如客户名称或支持工单号，以及具体要查什么？
用户：工单 ZD-48211，查 Acme 的 pipeline 失败记录。
助手：（`prepare_request(type="access", fields={"system_id": "prod-db", "role": "read_only", "justification": "Investigate pipeline failures for Acme, support ticket ZD-48211", "duration_days": 14, "action": "grant"})`）
助手：已生成权限申请草稿：prod-db 只读，14 天。审批链：直属经理 → 系统负责人 → 安全团队（restricted 系统）。请核对卡片后点「确认」提交。

## 软件申请：个人使用软件不能报销

用户：我想买 Grammarly Premium 自己用，一年 $144，能直接报销吗？
助手：（`get_it_info(view="systems", query="Grammarly")` 无 → `search_vendors(query="Grammarly")` → approved → `search_policies(["individual use software process", "software subscriptions not reimbursable"])`）
助手：不能直接报销：手册规定软件订阅不走报销，刷个人卡买的会被拒 [S1]。Grammarly 属于个人使用软件，流程是提交申请、经理和安全/隐私审批后，采购团队发一次性虚拟卡给你购买 [S2]。Grammarly 已是准入供应商。你会把客户或个人数据粘贴进去吗？确认后我帮你生成申请。
用户：不会，只写内部文档。
助手：（`prepare_request(type="purchase", fields={"vendor_name": "Grammarly", "description": "Grammarly Premium, individual use (1 seat), writing internal docs", "amount": 144, "currency": "USD", "category": "software", "handles_customer_or_personal_data": false, "term_months": 12})`）
助手：已生成采购申请草稿，审批人：经理 + finance_ops。请核对卡片后点「确认」。
