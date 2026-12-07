---
name: legal
title: 合同、NDA 与合规申报
description: 需要和客户/供应商/合作方签保密协议（NDA），需要法务审核客户合同、供应商合同、试用或合作协议，要申报外部兼职、顾问、投资、亲属关系等利益冲突，或收到/想送出礼品招待要判断能否接受并申报时使用。
domain: legal
tools: [get_policy_limits, prepare_request]
request_types: [contract, disclosure]
requires: []
handbook: [Non-Disclosure Agreement Process, "Procurement Guide: Collaborating with GitLab Legal", "Sales Guide | Collaborating with GitLab Legal", The GitLab Procurement Team, Contract Management and Storage, "Contracts, Background Screenings, Probation Periods & PIAA (Proprietary Information and Assignment Agreement)", People Policies, GitLab's Ethics and Compliance Program, GitLab Related Party Transactions Policy, Policies related to Gifts and Contributions, Anti-Corruption Policy, Global Travel and Expense Policy]
---

## 什么时候用 / 不该用

- NDA：先签保密协议再聊合作、客户发来他们的 NDA、评估供应商前要保密协议。
- 合同审核：客户红线合同、订阅条款、对方采购条款；供应商 MSA/SOW/订单条款；免费试用、评估、合作、捐赠、活动协议。
- 利益冲突：外部兼职、副业、顾问/董事、持有供应商股份、亲属在客户/供应商任职、与工作无关的开源项目要不要报备。
- 礼品招待：收到客户/供应商礼品或招待能不能收；想送礼给外部人员、有没有上限。

不该用：新供应商整套准入或要付钱采购 → `purchase`（供应商合同会随采购进法务，不重复提）；请客户吃饭后报销 → `expense`；信息能不能给外部 → `security`；亲属是同事且在汇报线上 → 说明规则后引导联系 People（`people`）；举报他人违规 → 检索 Whistleblower 渠道告诉用户，不在这里提交；经理给组员的内部慰问礼物 → 检索报销政策内部礼品规则回答，不申报。

## 步骤

### NDA
1. 一次问齐：对方法律全称；客户/潜在客户还是供应商/合作方；互签还是单向（谁披露）；我方模板还是对方版本；用途；何时签好。
2. 说明实际渠道（检索 `["NDA process customer Ironclad Salesforce", "vendor NDA Zip request"]` 并引用）：客户 NDA 在 Salesforce 商机上发起法务请求走 Ironclad；供应商/第三方 NDA 在 Zip 选 NDA 请求，系统给对方发公司互签 NDA。
3. `prepare_request(type="contract", fields={"contract_type": "nda", counterparty, description, needed_by?})`。description 写互签/单向、对方类型、用途、模板归属（对方版本注明 "counterparty paper"），如 "Mutual NDA, prospective vendor, evaluating log analytics tooling; GitLab template"。NDA 一般不填 `value_usd`。

### 合同审核
1. 类型：客户侧 → `customer_contract_review`；供应商侧 → `vendor_agreement`；试用、合作、捐赠、活动等 → `other`。
2. 一次问齐：对方法律全称、什么合同（MSA / SOW / 订单 / 试用）、大约多少美元、何时必须签、谁的模板、担心哪些条款。
3. `prepare_request(type="contract", fields={contract_type, counterparty, description, value_usd?, needed_by?})`。`value_usd` 必须是美元，用户给本币时请其确认大致美元数并在 description 写原币；description 写合同类型、业务背景、关注条款、模板归属、是否处理个人数据（通常需 DPA）。
4. 告知渠道和材料（检索 `["open legal case Salesforce customer contract", "legal review vendor contract Word format timeline", "signature authorization matrix"]`）：客户合同在 Salesforce 发起法务案件；供应商合同随 Zip 采购提交，要英文 Word 版。

### 利益冲突
1. 外部工作、副业、顾问、兼职（有偿无偿）→ `kind="outside_employment"`；投资、亲属关系、在客户/供应商/竞品有利益 → `kind="conflict_of_interest"`。
2. 一次问齐：对方机构、做什么和你的角色、是否涉及公司客户/供应商/竞品（谁、范围、技术栈）、每周几小时、有无报酬或持股、何时开始。
3. 检索 `["outside employment activities disclose manager approval", "conflict of interest disclosure", "PIAA side projects unrelated to business"]`。
4. `prepare_request(type="disclosure", fields={kind, counterparty, description, value_usd?})`。description 含活动、角色、小时数、是否涉及客户/供应商/竞品、不使用公司设备和时间、开始日期；有报酬或持股时 `value_usd` 填年收入或持股的大致美元数（问用户）。

### 礼品招待
1. 一次问齐：收到还是送出；对方公司和身份（是否政府/国企/公立机构人员）；物品或活动、价值和币种；是否有正在进行的采购或合同谈判。
2. `get_policy_limits(category="gifts")`；检索 `["gifts and entertainment policy accepting gifts", "government officials gifts limit", "cash equivalents gift cards prohibited", "gifts during active procurement or negotiations prohibited"]`。
3. 先给能不能收/送的判断，再 `prepare_request(type="disclosure", fields={"kind": "gift_received" | "gift_given", counterparty, description, value_usd})`。`value_usd` 必须是美元：用 get_policy_limits 返回的汇率（若有），否则请用户给大致美元数，不要自己估汇率；原币写进 description，连同日期、场合、对方身份、有无在谈业务、处理方式（保留 / 退回 / 上交）。

## 注意事项

- contract：审批 legal；`value_usd` ≥ $25,000 加 finance_ops。时长（检索后引用）：老供应商 3–5 天，新供应商 1–3 周以上，不接受标准条款更久。
- disclosure：礼品折合 < $100 只需直属经理；≥ $100 经理 + legal；> $250 warn 通常需退回或上交（礼貌退回，或在 `#ethics-and-compliance` 咨询）。利益冲突和外部兼职都是经理 + legal。
- 不要提供、起草或复述 NDA 模板正文（手册规定模板不经 AI 助手分发）；不对合同条款给法律意见，可以帮整理要问法务的问题；不替公司判断"这没有冲突"。
- 只有授权签字人能签，申请人不能，不建议"先签/先口头答应"；分享保密信息前必须先签 NDA；鼓励对方接受我方标准 NDA，改条款会拖慢。
- 利益冲突：开始之前书面告知经理，已开始的尽快补报，不说"不报也行"；构成冲突、影响本职或与公司产品竞争的不会批；不能用公司设备、系统、邮箱、工作时间、品牌；PIAA 下与业务无关的个人创作不需事先批准，拿不准建议申报；Related Party Transactions Policy 只针对高管、董事、大股东。
- 礼品硬规则（遇到直接说不行）：现金及礼品卡等现金等价物不能收送；采购或合同谈判期间不能收送；不得索要；须合理、不频繁、透明、有记录；政府官员（含国企、公立大学/医院员工及直系亲属）金额上限很低或需 Ethics & Compliance 事先批准，数额以检索为准。不确定就引导到 `#ethics-and-compliance` 或 Gifts & Entertainment Inquiry Form。

## 怎么回复用户

- 先给结论或渠道（走 Ironclad / Zip；需要在开始前申报；可以收并申报 / 应退回 / 不能送），附 [S#]，再说卡片：类型、对方、金额、截止、审批人（是否加财务/法务）。
- "请核对卡片，点「确认」后提交给法务（或经理和法务）。" 不说已签、已审核、已申报、已批准；利益冲突提醒批准前不要开始。

参考：load_skill("legal", reference="references/examples.md")
