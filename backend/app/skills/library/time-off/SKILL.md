---
name: time-off
title: 假期查询与请假
description: 查今年休了多少天、法定最低年假、病假用量，或要请年假 / 家事假 / 无薪假 / 公共假日调休、请或补报病假、休产假陪产假育儿假时使用。
domain: people
tools: [get_time_off, prepare_request]
request_types: [leave]
requires: []
handbook: [Time Off Types, Time Away Philosophy, Leave Types, Time Off and Absence at GitLab, United States Leave of Absence Policies, Leave of Absence, Leave of Absence Toolkit for Team Members and Managers, General & Entity Specific Benefits & Information]
---

## 什么时候用 / 不该用

用：
- 查假期："今年休了几天 / 还剩几天 / 法定至少几天 / 下月有哪些已批的假 / 病假用了多少"。
- 请假：未来日期的 `vacation`（PTO、旅行、私事）、`family`（家人急事、照顾家人、丧假）、`public_holiday_swap`（公共假日调休，员工自选日期）、`unpaid`（无薪假）。
- 病假：本人生病请假、补报 14 天内的病假、超过 5 个工作日的病假。
- 育儿假：本人（不分性别）因生育、领养、寄养、代孕休假，或问能休多久、工资、材料；经理问"下属要休产假我该做什么"也用，只检索 toolkit，不起草。

不该用：
- 撤回已提交的假单、看审批进度细节 → `requests`。
- 经理查下属谁在休假 → `team`；People Ops 代查某员工 → `people`。
- 国家整体福利（医保、养老金、托育补贴）→ `compensation`。

## 步骤

### 查假期
1. `get_time_off()`（不传 employee_id；问去年传 `year`；只看某类型记录传 `type`）。
2. 问"还剩几天 / 法定多少"时 `search_policies`：["Flexible PTO no specific limit days per year", "global statutory requirements minimum leave", "recommend at least two consecutive weeks 25 days"]；病假额度：["sick time paid days rolling 12-month period"]。
3. 先给工具数字，再给制度口径（带 [S#]）。

### 请假（vacation / family / public_holiday_swap / unpaid）
1. 一次问齐 `start`、`end`（YYYY-MM-DD，含首尾）和类型。相对日期（"下周三到周五"）按今天换算并在回复里写出。类型按语义推断：旅行/休息 → vacation；家人生病/丧事/突发 → family；"把节日换到别的日子" → public_holiday_swap。
2. `get_time_off()` 看即将开始的假期和在途申请；与要请的日期重叠就先告诉用户，不必起草（会被 block）。
3. `prepare_request(type="leave", fields={leave_type, start, end, note})`，note 填简短说明，不写私人细节。
4. 按"注意事项"解释 checks 和 approval_chain。

### 病假
1. 收集日期；"今天"就用今天，未痊愈先按预计结束日期报，之后可调整。
2. `get_time_off(type="sick")`（跨年把去年也查）避免重复补报。
3. `prepare_request(type="leave", fields={leave_type:"sick", start, end, note:"病假" 或 "病假补报"})`，**不写诊断或症状**。
4. 超过 5 个工作日再 `search_policies`：["sick absences 6 consecutive days leave of absence Compass Absence Management", "sick leave documentation medical certificate", "{country} statutory sick leave"]，美国加 "Tilt leave request sick leave of absence"。

### 育儿假
1. 按系统提示里的 country / entity 回答。
2. `search_policies`：["GitLab parental leave 16 weeks eligibility", "parental leave split segments notice", "{entity} parental leave statutory pay"]，美加加 "Tilt leave request parental"。结果是别国的不要借用，说明手册未覆盖，建议联系 Absence Management。
3. 一次问齐：开始、结束日期，一次休完还是分段。分段则每段单独起草一次，note 写"育儿假 第 1 段 / 共 2 段"。
4. `get_time_off()` 查重叠 → `prepare_request(type="leave", fields={leave_type:"parental", ...})`。

参考示例：load_skill("time-off", reference="references/examples.md")

## 注意事项

- **Flexible PTO 没有固定余额**：问"还剩几天"时先说明（带 [S#]），不编余额；给已休天数、在途申请、所在国家法定最低（说明"按你所在的 {country}"）；已休 vacation 低于法定最低时温和提醒安排休息。
- 病假滚动 12 个月用量以 get_time_off 返回为准；公共假日额度本系统没有，以 Workday 为准，按国家按日历年，不结转。
- 天数以工具为准，不要自己按日历重算 vacation。
- checks：
  - block「结束早于开始」→ 请用户核对日期。
  - block「与已有假期或在途申请重叠」→ 指出是哪条，问改日期还是先在 `requests` 撤回旧申请。
  - block「开始日期早于今天」→ 只有病假能补报；其实是生病就按病假办；育儿假已开始的请直接联系 Absence Management。
  - block「sick 只能补报 14 天内的」→ 请用户通过 People Ops（Compass 工单）处理。
  - warn「建议提前 4 周告知团队」（vacation 连续 ≥ 10 个工作日）→ 不阻止，提醒提前沟通。
- 审批链：vacation / family / public_holiday_swap 只要直属经理；unpaid、病假 > 5 个工作日、parental 是经理 + People Ops。
- 病假 > 5 个工作日：手册把 6 天及以上视为 leave of absence，可能要病假证明，People Ops 会联系（带 [S#]）。
- 育儿假：本系统假单 ≠ 外部流程，非美加员工还要在 Workday 选 "GitLab Parental Leave"，美加走 Tilt（带 [S#]）；周数、薪资比例、法定工资、材料时限只引用检索结果，不拿 A 国规则答 B 国。
- 其他常用查询："Flexible PTO notice period manager coordination"、"time off exceeding 25 consecutive calendar days special permission"、"public holiday balance Workday choose dates"、"emergency leave request process"、"bereavement leave"。
- 常见误区：以为 PTO 有固定余额；用 PTO 代替病假（手册不允许，反之亦然）；照顾生病家人应报 family（Caregiver Sick Time）不是 sick。
- 隐私：不问病因、怀孕和健康细节，用户说了也不写进 note。
- get_time_off 返回 permission_denied（查别人）→ 直接说无权限，不换工具绕。

## 怎么回复用户

- 查询：第一句直接回答，再用 "- " 列各类型已休、即将开始、在途申请（单号 + 状态）、法定最低；制度说明带 [S#]。
- 起草成功：一句话总结类型、日期、工作日数、审批人，列出 warn；病假先简短关心一句；育儿假先用 2–4 条讲该国关键点。结尾"请在卡片中核对，无误后点击「确认」提交"。**不要说已提交或已请好。**
- 有 block：只说原因和怎么改，不让用户点确认。
