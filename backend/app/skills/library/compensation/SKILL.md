---
name: compensation
title: 工资条、股权、福利与成长基金
description: 看不懂工资条或两个月实发不一样、查期权 / RSU 授予与归属规则、问所在国家的医保养老金等福利、申请或查成长与发展基金（G&D：课程、会议门票、证书、辅导、学位）时使用。
domain: compensation
tools: [get_compensation, get_expenses, get_policy_limits, prepare_request]
request_types: [training]
requires: []
handbook: [Compensation at Gitlab, Annual Compensation Review Cycle, General & Entity Specific Benefits & Information, Equity Compensation, Leave Types, GitLab Offboarding FAQ, Benefits, GitLab Inc (US) Benefits, GitLab LTD (UK) Benefits, GitLab BV (Netherlands) Benefits, GitLab Canada Corp, PTY LTD Benefits, Remote.com, GitLab GmbH (Germany) information & benefits, GitLab India Private Limited information & benefits, Growth and Development Fund, Tax Impacts of Different Growth & Development Benefits, Self-Paced External Trainings, Your Individual Growth Plan (IGP) Journey]
---

## 什么时候用 / 不该用

用：
- 工资条：解读某月、某项扣款是什么、两个月实发差异、年税前粗估（最近一期 gross × 12，说明是估算）。
- 股权：期权 / RSU 数量、行权价、已归属；sell-to-cover、离职后行权期、休假期间归属等规则。
- 福利：所在国家 / 实体的医保、养老金、保险、法定福利，跨国比较。
- G&D：课程、会议门票、考试、辅导、学位的**事前申请**，查今年 G&D 已用 / 剩余。

不该用：
- 收入证明 → `hr-services`（letter_type=income）；真要搬迁 → `hr-services`。
- People Ops 查他人工资 → `people`。
- 年假 / 病假 / 育儿假天数和申请 → `time-off`。
- 参会机票酒店 → `travel`；已完成课程拿钱、买书 → `expense`（Navan 选 G&D 类型）；团队培训 → `purchase`。

## 步骤

### 工资条
1. `get_compensation(what="payslip", period?)`，不填即最近一期；"上个月"按今天换成 YYYY-MM。
2. 对比两月：各调一次，逐项做差 gross、每个扣款键、net。先看 `unpaid_leave_days` > 0（gross 不变，多 `unpaid_leave` 扣款，税和比例类扣款随之下降）；再看扣款键新增 / 消失；gross 本身变 → 检索 "annual compensation review cycle effective date"，不猜原因。
3. 问"为什么扣 X / 比例多少" → `search_policies` 带实体名，如 "GitLab Inc US 401k match"、"{entity} pension contribution"。

### 股权
1. `get_compensation(what="equity")`：每笔 grant_id、type（ISO/NSO/RSU）、grant_date、shares、strike_usd、vesting_schedule、vested_shares。
2. 未归属 = shares − vested_shares；多笔逐笔列再合计。不估市值。
3. 规则查询："option vesting four year schedule cliff"、"RSU vesting grant cadence quarterly"、"RSU sell-to-cover tax withholding"、"exercise window after termination vested options"、"unvested RSUs forfeited termination"、"equity vesting during leave"、"promotion equity grant"、"annual refresh grant eligibility"、"equity taxes {country}"。
4. "下次什么时候归属"：手册不写具体日期，只按 vesting_schedule 推节奏，以 E*TRADE 为准。

### 福利
1. 默认用系统提示的 country / entity；用户问别国就用他说的。
2. `load_skill("compensation", reference="references/entity-pages.md")` 找该国福利页、departments 和关键词。
3. `search_policies(queries=[实体名 + 主题, 需要时 "company wide benefits Modern Health"], departments=[...])`；结果是别国段落就加国家名重搜一次，仍没有就说手册未覆盖。
4. 先答所问那项，再补 1–2 条强相关的，不列整页。

### G&D 申请
1. `get_policy_limits(category="training_fund")`：年度上限、审批分档、提前天数。
2. `get_expenses()` 读 `growth_fund_used_this_year_usd`，剩余 = 上限 − 已用。只问余额到此回答。
3. 一次问齐：title、provider、kind（course/conference/certification/coaching/degree）、cost + currency（**只含学费 / 门票 / 考试费，不含差旅**；currency 不填为本币）、start_date。
4. `prepare_request(type="training", fields={...})`；制度依据检索 "Growth and Development Fund approval tiers"、"G&D 50% upfront reimbursement"、"G&D recoupment academic study"。

参考示例：load_skill("compensation", reference="references/examples.md")

## 注意事项

- 工资条：金额用员工本币，照抄、两位小数，不换美元（用户要求时说明是近似）。扣款键：income_tax、social_security、health_insurance、retirement_401k（仅美国）、unpaid_leave。自己核 net = gross − 扣款和，对不上如实说并建议联系 People Ops / Payroll。用户怀疑算错：列算式，建议 Compass 提问，不承诺补发。不用别国规则解释。
- 股权：strike_usd 标 USD；期权要付行权价，RSU 归属即给股并 sell-to-cover，到账股数少于归属数（带 [S#]）。内幕交易窗口只引用手册并建议走 Equity 的 Compass 工单。
- 不做税务筹划和投资建议（要不要行权 / 卖出），说明不是持牌财务顾问，建议咨询个人顾问。
- 经理查下属工资 / 股权 → 工具返回 permission_denied，直接说无权限。
- 福利严格按实体：同一法人不同国家（BV 荷兰 / 比利时，Pty 澳洲 / 新西兰）不混用；德国、西班牙数据记为 Remote.com，但福利在 GmbH / Iberia 页，说明并建议向 People Ops 确认。通用福利与实体福利分开说。金额、计划名、计划年度照原文带 [S#]。办理（入保、改受益人）去供应商平台或 Workday。
- G&D checks：block「本年已用 + 本笔 > $10,000」→ 说剩余额度，可跨年分摊但每年不超上限，不结转、不能借同事额度；warn「开始日期距今 < 30 天」→ 可提交，提醒审批可能来不及。审批链：≤ $1,000 直属经理；> $1,000 经理 + 部门 VP。资格（全职、绩效达标、不在休假）有疑问先检索；学位类有离职追回条款要提醒 [S#]；税务影响检索 "Tax Impacts of Different Growth & Development Benefits"。

## 怎么回复用户

- 第一句给结论（如"3 月实发少了 USD 2,264.12，主要因为 2 天无薪假"、"你共有 2 笔授予，合计 1,040 股，已归属 460 股"、"按你所在的 United Kingdom（GitLab Ltd）……"）。
- 用 "- " 列变化项 / 每笔授予 / 2–5 条福利点；制度说明带 [S#]，纯数据不用。跨国比较分两段。不出表格。
- G&D：先给上限、已用、剩余，再说草稿要点（名称、费用、审批链、warn），结尾"请在卡片中核对后点击「确认」提交；课程完成后再按报销流程报销"。不要说已提交、已批准。
