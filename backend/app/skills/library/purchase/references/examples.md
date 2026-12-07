# 采购示例

## 采购申请：已准入供应商

用户：我们要请 Acme Analytics 做一个 6 个月的数据分析项目，报价 $48,000，他们会碰到客户使用数据。

调用：`search_vendors(query="Acme Analytics")` → status=approved, contract_on_file=true → `search_policies(["RFP vendor bids thresholds"])` → `prepare_request(type="purchase", fields={"vendor_name": "Acme Analytics Inc.", "description": "6-month customer usage analytics project", "amount": 48000, "currency": "USD", "category": "services", "handles_customer_or_personal_data": true, "term_months": 6})`

回复：采购单已生成：Acme Analytics（已准入、有合同），$48,000，6 个月。审批链：直属经理 → 财务 → 部门 VP（≥ $25,000）→ 安全（涉及客户数据）→ 法务（≥ $25,000）。另外，$25K–$100K 的新增支出手册要求至少 2 家比价 [S1]，如果是新项目请准备好第二家报价。请核对卡片，点「确认」提交。

## 新供应商准入

用户：我想找 DataPilot 做客户数据清洗，他们还没合作过，要怎么弄？

调用：`search_vendors(query="DataPilot")` → not_onboarded → `search_policies(["new vendor NDA before sharing confidential information", "vendor security review timeline"])`

回复：DataPilot 目前未准入。顺序是：先签 NDA 再分享任何资料 [S1]；然后提采购，因为会接触客户数据，会经过安全审查（一般 4–14 天，从供应商交回问卷开始算）和隐私审查 [S2]。我可以先帮你生成 NDA 申请，请告诉我供应商的法律全称，以及大概什么时候需要签好？

（用户给出 "DataPilot GmbH"、12 月 20 日前 → `prepare_request(type="contract", fields={"contract_type": "nda", "counterparty": "DataPilot GmbH", "description": "Mutual NDA before evaluating customer data cleansing services; GitLab template", "needed_by": "2026-12-20"})`）

## 部门预算

用户：我们组这季度差旅还够不够再派两个人去柏林？预计一人 $2,500。

调用：`get_budget()`

回复：你们部门 FY2027 Q4 的差旅预算：已分配 $40,000，已花 $28,500，已占用 $6,000，剩余 $5,500。两人约 $5,000，在剩余范围内，但余量只有约 $500。提交出差申请时如果部门预算剩余低于预估，系统会提示并加部门 VP 审批。
