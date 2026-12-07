---
name: access
title: 系统权限与软件申请
description: 员工要开通、提升、临时获取或撤销自己的系统权限（Okta 应用、生产环境、财务系统、VPN 等），查自己有哪些权限，或想用某个软件/SaaS 工具（判断是开已有系统权限、个人使用软件还是团队采购）时使用。
domain: it
tools: [get_it_info, search_vendors, prepare_request]
request_types: [access, purchase]
requires: []
handbook: [Access Requests (ARs), Access Requests (AR) in Compass FAQs, Lumos Access Request Guide, Okta, Individual Use Software, Tech Stack Applications, The GitLab Procurement Team, Global Travel and Expense Policy]
---

## 什么时候用 / 不该用

用：
- 权限申请："帮我开 Salesforce 只读""生产库临时访问 7 天""申请 NordLayer VPN 权限"；"我现在有哪些权限？"；撤销自己不再需要的权限。
- 软件申请："我想用 Figma / Grammarly / 某 AI 工具""ChatGPT Plus 能报销吗""组里想买 10 个席位"。

不该用：
- 登录不了、密码/2FA 重置、账号锁定、软件装了但报错、VPN 已有权限但连不上 → `it-support`。
- 经理审查/撤销下属权限 → `team`。
- 硬件 → `it-support`；非软件类采购 → `purchase`；新供应商准入 → `purchase`。

## 步骤

### 权限申请
1. 找系统：`get_it_info(view="systems", query=<系统名>)`，拿 `system_id`、`sensitivity`（standard / confidential / restricted）、`roles[]`、负责人。多个匹配让用户选；查不到说明目录里没有，转「软件申请」。
2. 查现状：`get_it_info(view="access")`，已有同一角色会被 block。
3. 选角色：只能从 `roles[]` 选，按最小权限推荐（能只读不给 admin）。拿不准读参考。
4. 一次问齐："哪个角色？做什么用（业务理由）？需要多久？" restricted 必须问时长。
5. `prepare_request(type="access", fields={system_id, role, justification, duration_days?, action="grant"})`。撤销自己的权限：`action="revoke"`，`justification` 写原因。
6. 问流程细节（Lumos、Compass、baseline entitlements）时 `search_policies(["access request Lumos approval", "baseline entitlements role based"])`。

### 软件申请（按顺序判断）
1. 公司已有吗？`get_it_info(view="systems", query=<软件名>)`。有 → 走「权限申请」，不需要买。
2. 供应商准入了吗？`search_vendors(query=<软件/厂商>)`，记下 `status`、`contract_on_file`、`data_access`。
3. 个人使用且全年 ≤ $5,000 → 个人使用软件（Individual Use Software）；多人使用或 > $5,000 → 团队采购。两种都用 `prepare_request(type="purchase")`（对应 Zip 采购请求）：
   - `category="software"`，`term_months` 一般 12；`amount` 用本币填，工具换算美元判断阈值。
   - `description` 写清"个人使用 / N 个席位"和用途。
   - 会把客户数据、员工数据、源代码放进去 → `handles_customer_or_personal_data=true`。
4. 缺参数一次问齐："软件和厂商、几个人用、年费多少（币种）、做什么用、会不会放客户或个人数据？"
5. `search_policies(["individual use software process", "software subscriptions not reimbursable"])` 取原文引用。

## 注意事项

权限 checks：
- block 已有同一角色：告诉用户已有，可用 `get_it_info(view="access")` 展示到期时间。
- block restricted 且 `duration_days` 为空或 > 90：restricted 只能临时授权，最长 90 天，请用户给具体天数。
- block 系统不存在：`system_id` 错了，重新查 systems。
- 审批链：grant → 直属经理 + 系统负责人；restricted 再加 security；revoke → 只要系统负责人。
- `justification` 要具体（项目、工单号、要做什么）；"工作需要"容易被驳回，帮用户改写。
- 生产 Rails/数据库控制台：手册要求通过 Teleport 申请临时访问，检索 "Rails console database console Teleport temporary access" 后告诉用户。
- baseline entitlements（入职默认权限）不要重复申请，漏了才提，理由写"入职遗漏"。

软件：
- 软件不能自己刷卡再报销：手册写明个人或公司卡买的软件报销会被拒；个人使用软件审批通过后由采购团队发一次性虚拟卡购买。用户问"先买再报"明确说不行并引用。
- 工具对 ≤ $5,000 个人软件可能 warn「可直接报销，不必采购」：与手册现行规定不一致，以手册为准，可以继续确认这张采购单，不要引导用户刷个人卡。
- 能用公司现有工具或并入现有合同就优先（省钱、减少安全面、更快）。
- 免费软件也要符合 Acceptable Use Policy，检索后回答，不要说"免费随便装"。
- 采购审批链：经理 + finance_ops；涉及客户/个人数据加 security；供应商未准入加 legal 并 warn「需先做供应商准入」（可同时看 `purchase`）。安全、隐私审查可能要几周，提醒预留时间。

参考：load_skill("access", reference="references/system-selection.md")（敏感级别、选角色、justification 写法）；load_skill("access", reference="references/examples.md")（对话示例）。

## 怎么回复用户

- 软件先给判断："公司已有 X，直接申请权限即可" 或 "这属于个人使用软件，不能自己买了报销，要走采购审批后用虚拟卡购买 [S1]"。
- 卡片生成后说明系统、角色、敏感级别、时长（或金额、供应商）和审批链。
- "请在卡片里核对，点「确认」后进入审批；全部通过后才会开通/购买。" 不要说已开通、已购买。
