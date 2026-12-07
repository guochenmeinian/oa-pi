---
name: expense
title: 报销
description: 报销已发生的业务支出（出差住宿/餐费/打车/上网、书籍名片、居家办公设备、共享办公、家庭宽带、办公耗材、请客户吃饭招待），查报销进度、驳回原因、本月/本年已报额度，以及问财年财季和报销截止日期时使用。
domain: finance
tools: [get_expenses, get_policy_limits, get_requests, prepare_request]
request_types: [expense]
requires: []
handbook: [Global Travel and Expense Policy, Spending Company Money, How to create the perfect home office setup for remote working, Policies related to Gifts and Contributions, Anti-Corruption Policy]
---

## 什么时候用 / 不该用

- 一般报销：钱已花，出差住宿、出差餐、打车停车过路费、出差上网、书籍、名片、签证费、邮寄费。
- 居家办公：显示器、椅子等设备（新员工补贴 / 年度更新额度）、共享办公、家庭宽带、办公耗材；含"这个能不能报"。
- 客户招待：有外部人员参加的餐饮招待后报销。
- 进度与额度：某笔批了没、卡在谁那、为什么被驳回、本月/本年报了多少。
- 截止：现在是 FY 几 Q 几、季度哪天结束、报销最晚哪天交。

不该用：还没出发要申请出差或估算出差费用 → `travel`；单笔 > $5,000 或要和供应商签合同 → `purchase`；软件订阅（不能刷个人卡后报销）→ `access`；公司配发设备、笔记本换新维修 → `it-support`；培训/会议门票/证书 → `compensation`（G&D 基金）；收送礼品 → `legal`；撤回申请、看所有类型申请 → `requests`；部门预算 → `purchase`。

## 步骤

### 一般报销
1. 按 `references/categories.md` 定 `category` 和附加字段。缺的一次问齐：金额和币种、消费日期、买了什么/为什么（出差写行程和目的）、有无发票；住宿几晚。
2. 填字段：`amount` 填实付本币，`currency` 填币种代码，不要自己换算美元；`expense_date` 用 YYYY-MM-DD（"上周二"按今天换算并在回复写出日期）；`description` 写清内容、事由、对应哪次出差；`lodging` 必带 `nights`，`travel_meals`/`internet_travel` 必带 `days`（工具按 amount/nights、amount/days 比较上限）。
3. `get_policy_limits(category=<类目>)`；凭证和月上限在 `get_policy_limits(category="expense_general")`。
4. 金额较大时 `get_expenses(since=<本月 1 日>)` 看本月美元合计（月上限 $10,000）；`books` 看今年合计。
5. `prepare_request(type="expense", fields={...})`，多笔各调一次。

### 居家办公
1. 读 `references/wfh-items.md` 判断是否在可报清单、用哪个 category。禁报的直接说明，引用 `search_policies(["home office equipment not reimbursable list"])`。
2. 定额度：入职第一年 → 新员工补贴；上一整个日历年在职 → 年度更新额度（1 月 1 日重置不结转）；去年才入职的今年没有更新额度。拿不准入职日期就问。
3. `get_expenses(since=<今年 1 月 1 日>)` 加总居家办公类已报（新员工从入职日起算），告诉用户剩余。年度额度工具可能不检查，要你主动提醒。
4. 限额用 `search_policies` 取原文：`["work from home equipment stipend new hire refresh", "co-working space monthly limit approval", "internet reimbursement limit"]`。
5. 宽带、共享办公按月各报一笔，年付拆成 12 个月。共享办公要问月租还是日票、用了几天、有无事先审批。

### 客户招待
1. 先问有没有政府官员参加（政府机关、国企、公立大学/医院员工都算）。有的话不生成报销单，见注意事项。
2. 一次问齐：总额和币种（含小费）、日期、客户公司和目的、所有参与人姓名和单位（含我方同事）、有无发票。
3. `get_policy_limits(category="client_meals")`；自己先算人均 = 总额 ÷ 总人数（内外部都算）。
4. `category="client_meals"`，`attendees` 填总人数（整数，必须数全，工具按 amount/attendees 比较）；参与人名单写进 `description`，如 "Dinner with Siemens re: FY27 renewal; attendees: Anna Weber (Siemens), Jonas Klein (Siemens), Diego Rossi (GitLab), me"。

### 进度与额度
1. `get_requests(box="mine", type="expense", status?)` 按日期、金额、描述匹配；多笔可能匹配就列候选让用户选，不要猜。
2. `get_requests(request_id=...)` 看 steps（当前步骤 label、approver_name）和 history（驳回意见在 comment）。
3. 额度：本月 `get_expenses(since=<本月 1 日>)`，剩余 = $10,000 − 合计；某类全年用 `since=<1 月 1 日>` 按类目加总；被驳回的 `get_expenses(status="rejected")`。

### 财年与截止
1. 财年和季度结束日从系统提示的财年日历取（财年 2/1 开始、次年 1/31 结束，2026-12 属 FY2027），算距季末天数。
2. 两条时限分开说：费用所在财季结束前提交；超过 90 天需经理特批（工具 warn）。检索 `["submit expenses by end of fiscal quarter", "expense claims over 90 days manager approval"]`。

## 注意事项

- block 单笔折合 > $5,000 → 转 `purchase`。block 缺凭证：非美国员工全部要、美国员工 > $50 要；须有商家名、日期、明细和税额，银行流水/截图不算；丢失凭证查 `["missing receipt affidavit"]`。block 日期在未来。
- warn 超过 90 天需经理特批；warn 超标：住宿 > $300/晚、出差餐 > $120/天、打车单程 > $150、上网 > $50/天、客户餐 > $80/人；warn 书籍全年 > $60；warn 本月累计超 $10,000。
- 审批链：直属经理；折合 > $500 或有 warn → 加 finance_ops；客户招待折合 > $1,000 → 再加 dept_head（部门 VP）。以卡片 approval_chain 为准。
- 居家办公：超额自付不做例外；清单外物品要购买前走例外审批；共享办公日票每月 > 5 天或月租需经理 + 财务事先批准，只报租金，合同在本人名下，整月共享办公当月不能再报宽带；宽带只报月费，荷兰员工走薪资表单。
- 客户招待：政府官员禁止提供任何有价值的东西（含餐）→ 不生成单子，检索 `["gifts and entertainment government officials"]` 引用，建议先在 `#ethics-and-compliance` 咨询；正在谈判/采购的对象不能招待；应由在场职级最高的员工买单（提醒不阻止）。
- 状态：pending 审批中；approved 待付款；paid 已付；rejected 驳回；cancelled 已撤回。finance_ops 是队列，任何成员都可处理。被驳回不能重提原单，按意见补齐后重新报一笔。付款时间检索 "reimbursement payout timelines"。
- 其他要点：不能替经理报销；礼品卡/积分只报实付；按月费用按月报；休假期间的工作类月费不报。月结无员工截止日，不要编日期。
- 不要建议拆单或换类目绕开限额。

## 怎么回复用户

- 草稿：2–4 行说类目、金额（本币 + 约合美元）、人均/每晚、warn/block、审批人；"请在卡片里核对，点「确认」才会提交。" 不说已提交。有 block 说原因和下一步，不让用户点确认。
- 进度：一句结论（"在财务审批这一步"/"已于 11 月 28 日付款"/"被驳回，原因…"），再列单号、原币 + 美元、当前步骤与审批人、驳回意见和下一步。
- 截止：给财季、具体日期、剩余天数，季末和 90 天两条都附 [S#]。

参考：load_skill("expense", reference="references/categories.md")、reference="references/wfh-items.md"、reference="references/examples.md"
