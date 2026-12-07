---
name: travel
title: 出差申请与费用估算
description: 出发前申请一次商务出差（拜访客户、参会、团队活动），或只想估算一次出差能报多少、住宿餐费每天上限是多少时使用。
domain: finance
tools: [get_policy_limits, prepare_request]
request_types: [travel]
requires: []
handbook: [Global Travel and Expense Policy, Travel Safety and Security]
---

## 什么时候用 / 不该用

- 出差申请：还没出发，要为一次商务出行走审批（手册要求订票前经理知悉并确认在部门预算内）。
- 费用估算："去东京 4 天大概能报多少""每天餐补多少""住宿上限多少"，只计算不提交。

不该用：已经回来要报销（含客户招待）→ `expense`；外部会议/培训的门票学费 → `compensation`（G&D 基金，本 skill 只管差旅部分）；长期调动搬家 → `hr-services`；查部门差旅预算还剩多少 → `purchase`。

## 步骤

### 出差申请
1. 一次问齐：目的地城市和国家、出发和返回日期、目的、预估机票、每晚住宿、其他费用（市内交通、餐饮等）和币种。
   - `purpose`：拜访客户、有客户在场的会议 → `customer`；参会 → `conference`；内部活动、团队 offsite → `team`；其他 → `other`。
   - 用户不知道预估金额时，先按下面「费用估算」的方法按上限估一个数，并说明是估算。
   - 金额用本币填（`currency` 填币种代码），工具换算，不要自己换算。
2. `get_policy_limits(category="flight_booking")`（提前量、舱位）和 `get_policy_limits(category="lodging")`（每晚上限）。
3. `prepare_request(type="travel", fields={destination_city, destination_country, start, end, purpose, est_flight, est_lodging_per_night, est_other, currency})`。
4. 问订票渠道、舱位、保险、紧急援助、出行安全时检索：`["book flights through Navan advance purchase", "business travel insurance emergency assistance", "class of service flights over 5 hours"]`。

### 费用估算
1. 一次问齐：目的地（判断国内/国际）、出发返回日期、工作日几天、是否住酒店、怎么往返机场。
2. 一次调齐上限：`get_policy_limits` 的 `lodging`（每晚）、`travel_meals`（每天）、`ground_transport`（单程/往返）、`internet_travel`（每天）、`flight_booking`（提前量与舱位）。
3. 计算（上限估算，不是保证报销额）：住宿 = 晚数 × 每晚上限；餐费 = 天数 × 每天上限（出发和返回日也算）；上网 = 天数 × 每天上限（确实需要付费上网才计入）；机场交通 = 往返次数 × 往返上限；机票用用户或 Navan 查到的价格，工具不提供票价，不要编。
4. 引用原文：`["hotel limit per night", "meals while traveling per day limit", "travel dates days before and after"]`。
5. 不生成任何草稿；用户说"那帮我申请吧"再按「出差申请」走。

## 注意事项

- warn 提前量不足：国内 < 14 天、国际 < 21 天。只是提示，可以提交，建议尽快订票。
- warn 住宿超标：`est_lodging_per_night` 折合 > $300。Navan 在高价城市有动态政策可浮动，超出部分经理复核。
- warn 部门预算不足：部门本季度 travel 预算剩余 < 本次预估 → 加 dept_head。
- block 返回早于出发、出发日期已过。
- 审批链：直属经理；国际出行或预估总额折合 > $3,000 → 加 dept_head（部门 VP）。
- 手册没有固定每日补贴（per diem）：餐费、住宿、上网都是按实际花费报销、有每日/每晚上限。用户说"日补"时按"每日报销上限"答并说明区别。
- 估算数字只能来自 `get_policy_limits` 或引用段落；上限是美元，本币只能用工具给的汇率，没有就只给美元。前后各一天的住宿餐费要检索原文后再说。
- 手册要点（检索后引用）：机票、酒店、火车通过 Navan 预订、公司卡支付，Navan 外预订会被标 Out of Policy；超过 5 小时的连续航段可升一级（低于商务舱）；SKO、Summit 等内部大型活动按活动自己的差旅指引；出行安全、保险、签证邀请函见 Travel Safety and Security，去高风险地区先检索 trade compliance。

## 怎么回复用户

- 出差申请：概括目的地、日期、预估总额（本币 + 约合美元）、warn、审批链；"请在卡片里核对，点「确认」后才会提交给审批人。" 审批通过前不建议订不可退的票。不说已提交、已批准。
- 费用估算：纯文本，每项一行算式（如 "住宿 3 晚 × $300 = $900"），最后一行合计，注明"按政策上限估算，实际按发票报销"；末尾可问是否按这个预估提交出差申请。

参考：load_skill("travel", reference="references/examples.md")
