---
name: purchase
title: 采购、供应商准入与部门预算
description: 代表公司向供应商采购（服务、硬件、活动、多人用软件，单笔超 $5,000 或要签合同、续约），和一家未准入的新供应商开始合作（NDA、合同、安全隐私审查），或经理/财务查部门本季度差旅、培训、活动、软件预算时使用。
domain: finance
tools: [search_vendors, get_budget, prepare_request]
request_types: [purchase, contract]
requires: []
handbook: [The GitLab Procurement Team, Tips for Submitting a Zip Request, Spending Company Money, Coupa FAQ, Non-Disclosure Agreement Process, "Procurement Guide: Collaborating with GitLab Legal", GitLab Vendor Security Addendum, Global Travel and Expense Policy, Corporate FP&A]
---

## 什么时候用 / 不该用

- 采购申请：服务/咨询、硬件、活动场地、多人用软件；单笔 > $5,000（不能报销）、供应商要签合同/报价单、续约或变更已有 PO。
- 新供应商准入："这家供应商准入了吗""想用一家新供应商要做什么"；跟新供应商分享任何内部信息前。
- 部门预算："我们部门这季度差旅还剩多少""这次出差会不会超预算"。

不该用：个人已花的小额费用、个人报销额度 → `expense`；只给自己用的软件或系统目录已有的软件 → `access`；不涉及付钱的合同审核（试用协议、客户合同）和客户 NDA → `legal`；个人 G&D 基金余额 → `compensation`。

## 步骤

### 采购申请
1. `search_vendors(query=<供应商名>)`，记下 `status`（approved / pending_review / not_onboarded）、`contract_on_file`、`data_access`。未准入的按「新供应商准入」同时推进。
2. 一次问齐：供应商法律全称、买什么、金额和币种、类别（software / services / hardware / events / other）、合同期几个月、会不会接触客户数据或个人数据。
   - `vendor_name` 用法律全称（如 "Ernst and Young GmbH" 不是 "EY Germany"），制裁筛查按这个名字跑。
   - `handles_customer_or_personal_data`：接触客户数据、员工/客户个人信息 → true。
   - `term_months`：订阅/服务按合同期填，一次性采购可不填。金额填本币，工具换算。
3. `prepare_request(type="purchase", fields={...})`。
4. 问流程、时间线、比价时检索 `["procurement process Zip request when to start", "RFP vendor bids thresholds", "procurement review steps timeline"]`；对照表见 references/procurement-routes.md。

### 新供应商准入
1. `search_vendors` 告诉用户状态：approved + 有合同 → 直接采购；pending_review → 已有人在走，建议去 `#procurement` 问进度，避免重复；not_onboarded 或查不到 → 按下面顺序。
2. 先签 NDA（分享保密信息前）：`prepare_request(type="contract", fields={"contract_type": "nda", "counterparty": <法律全称>, "description": "Mutual NDA before evaluating <用途>", "needed_by"?})`。
3. 供应商有自己的合同/MSA 要审 → `contract_type="vendor_agreement"`，带 `value_usd`、`needed_by`；没有就用公司标准条款，不单独提。
4. 确定要买时提采购（步骤同上）；未准入会 warn 并加 legal，属正常。
5. 2–4 可在同一轮生成，每张卡片由用户分别确认。缺参数一次问齐：法律全称、用途、预计金额和合同期、是否接触客户或个人数据、何时需要。
6. 审查细节检索 `["vendor security review third party risk SOC 2", "privacy review DPA vendor personal data", "new supplier onboarding Coupa banking tax"]`。

### 部门预算
1. 只有 budget:read 权限（经理、部门负责人、财务）才有 `get_budget`；工具不可用就告诉用户没有权限查看预算，可以找部门 VP 或财务。
2. `get_budget(dept_id?, quarter?)`：不说部门就省略（本部门）；说"IT 部门"等映射为 `dept_it` 之类，拿不准就省略并说明查的是本部门；不说季度省略（当前财季），"上季度"按系统提示里的财年日历换算成如 `FY2027-Q3`。
3. 逐类（travel / training / events / software）解读：已分配、已花、已占用（在途申请）、剩余；已花 + 已占用 + 剩余 = 已分配，用返回数字验一遍。评估某笔支出时和剩余比较，并说明出差申请预算不足会加部门 VP 审批。

## 注意事项

- 采购审批链：直属经理 + finance_ops；≥ $25,000 → 加 dept_head 和 legal；涉及客户或个人数据 → 加 security 并 warn 需供应商安全评估；供应商未准入 → 加 legal 并 warn 先做准入。
- warn software 且 ≤ $5,000：个人用软件不能报销也不必采购，走 Individual Use Software（虚拟卡）→ `access`，如实告诉用户。
- contract：审批 legal；`value_usd` 必须是美元，≥ $25,000 加 finance_ops；用户给本币时在 description 写原币并请用户确认大致美元数。
- 手册要点（检索后引用）：在跟供应商确认任何商业/法律/价格条款之前启动采购；合同签好、PO 下达前不能开工；只有授权签字人能签，申请人不能；比价：< $25K 不需要，$25K–$100K 至少 2 家，$100K–$250K 2–3 家，> $250K 采购主导 RFP；周期 5 天到 3 周以上，新供应商法务 1–3 周以上，合同要英文 Word 版；加急要在 `#procurement` 给量化业务影响，"供应商要求今天签"不算。
- 准入：安全审查覆盖处理 Orange/Red 数据的、所有软件供应商、外包人员，供应商交回问卷才计时，提前备好 SOC 2 / ISO 27001 可加快；所有 SaaS 和接触个人数据的要隐私审查，通常需 DPA；Coupa 银行税务信息只能由供应商自己填（SOX）；所有供应商须接受 Partner Code of Ethics。
- 预算：经理和部门负责人只能看本部门，finance_ops 能看全部；`permission_denied` 就直说没权限，不要换参数重试。金额是美元，原样报。预算数字没有手册出处，不要编 [S#]。追加/调整预算本系统不能做，联系部门 Finance Business Partner / FP&A。

## 怎么回复用户

- 采购/准入：先说供应商状态和需要哪几步（NDA → 合同 → 采购，附时长 [S#]），再说卡片：金额（本币 + 约合美元）、warn、审批链里各角色为何出现。"请分别核对每张卡片并点「确认」；审批和合同签署完成前不要让供应商开工。" 不说已提交、已下单、已准入。
- 预算：每类一行，如 "差旅：已分配 $40,000，已花 $28,500，已占用 $6,000，剩余 $5,500"；只问一类就只答那一类，最后一句给结论（够 / 不够 / 还差多少）。

参考：load_skill("purchase", reference="references/procurement-routes.md")、reference="references/examples.md"
