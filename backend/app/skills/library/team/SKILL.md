---
name: team
title: 团队管理
description: 经理或部门负责人看团队概况和谁在休假、查本部门季度预算用量、查下属休假记录、跟进新人入职任务、做季度权限复核或撤销下属权限，以及为直属下属发起离职时使用。
domain: manager
tools: [get_team, get_time_off, get_it_info, get_budget, prepare_request]
request_types: [offboarding, access]
requires: [org:reports, people:offboard, access:review, budget:read]
handbook: [Time Off Types, Time Away Philosophy, How to be a great remote manager - the complete guide, GitLab Onboarding, GitLab Onboarding Buddies, GitLab IT Onboarding 101, The complete guide to remote onboarding for new-hires, Lumos Access Reviews Guide, Access Review Procedure, Access Management Policy, Access Requests (AR), GitLab Offboarding, GitLab Offboarding Standards, GitLab Offboarding FAQ, Laptop Offboarding and Returns, Offboarding Documents & Notices]
---

## 什么时候用 / 不该用

用：
- 团队概览 / 谁在休假："下周谁不在？""圣诞期间组里还有几个人？""Diego 今年休了多少天？""有没有人一整年没休假？"
- 部门预算："我们部门这季度培训预算还剩多少？""哪类花得最快？""上季度差旅超了没？"
- 新人入职："新下属入职任务做完了吗？""有没有逾期的？""经理在入职时要做什么？"
- 权限复核 / 撤销："Lumos 让我做复核""把 Diego 的 Salesforce admin 撤掉""有没有快过期的权限？"
- 离职："Tom 辞职了，最后一天 1 月 15 号"（voluntary）；"决定和 XX 解约"（involuntary）；People Ops 为任何员工发起。

不该用：
- 审批具体申请 → requests。查自己的假期 → time-off。
- 下属工资 → 经理无权限，只有 People Ops 可查（compensation）。
- 给自己或下属**新增**权限 → access（grant 由本人发起）。
- 怀疑账号被盗、权限被滥用 → security。
- 员工自己想辞职 → 检索手册说明步骤（先和经理沟通、在 Workday 提交），不发起任何单。

## 步骤

### 团队概览 / 谁在休假
1. `get_team(days_ahead?)`：直属下属、未来 N 天（默认 14）谁休假、每人在审批中的申请、待我审批数、新人未完成的入职任务。待我审批 > 0 时提醒"可以说'看看待审批'"（requests）。
2. 更长时间窗（如圣诞到元旦）：把 days_ahead 设到覆盖目标区间；或对每位下属 `get_time_off(employee_id, year)`（跨年两年都查），筛重叠记录。下属多于 8 人时先说会逐个查询。
3. 单个下属：从 get_team 的成员里匹配 employee_id（匹配不到用 `find_employee`），`get_time_off(employee_id, year)`。
4. "谁很久没休"：每人 `get_time_off(employee_id, type="vacation")`，按已休天数排序；参照 `search_policies(["recommend at least two consecutive weeks 25 days time off"])`。

### 部门预算（仅 budget:read：经理、部门负责人、财务）
1. `get_budget(quarter?)`：不说季度省略（当前财季），"上季度"按系统提示里的财年日历换算（如 `FY2027-Q3`）。经理和部门负责人只能看本部门；财务可传 `dept_id` 看其他部门。
2. 每个类别有 allocated / spent / committed（已占用未付款）/ remaining / used_pct。剩余 = 分配 − 已花 − 已占用。
3. 回答先给用户问的那一类的剩余额，再标出 used_pct ≥ 90% 的类别；问"能不能再花 X"时与 remaining 比较，提醒 committed 已经占掉的部分。
4. 本系统没有部门 OKR / 目标数据，问到时直接说明，不要编。

### 新人入职
1. `get_team()` 的 `open_onboarding_tasks`：每条 task、owner（manager / employee / it / people_ops）、due、status。只有未完成任务，没有已完成数；只有最近入职的人有任务。
2. 按今天日期分：逾期（due < 今天）、7 天内到期。按 owner 分组：manager 是经理本人要做的，放最前；employee 可提醒新人；it / people_ops 逾期时建议经理在 Compass 或对应 Slack 渠道跟进。
3. 问"经理该做什么"：`search_policies(["managers of new team members onboarding tasks before start date", "onboarding buddy manager responsibilities"])`。

### 权限复核 / 撤销
1. 对每位下属（或点名的人）`get_it_info(view="access", employee_id=...)`：系统、角色、授予时间、到期时间、授予人。
2. 复核时汇总"人 × 系统 × 角色"，只标关注项：高权限（admin、owner）；已过期或 30 天内到期；与当前职位明显不符（如转岗后仍保留原团队系统，只是提示）。
3. 经理决定撤销 → `prepare_request(type="access", fields={system_id, role, justification, action:"revoke", employee_id})`。system_id、role 用查询返回的原值；justification 问经理一句（如"已转岗，不再需要"）。一项权限一张卡片。
4. 流程问题：`search_policies(["Lumos access review walkthrough approve reject", "user access review cadence quarterly", "access removal after review"])`。

### 发起离职（仅 people:offboard）
1. 找 employee_id（get_team 成员；People Ops 操作非直属员工用 `find_employee`）。名字有歧义列候选。
2. 一次问齐：last_day（YYYY-MM-DD）；reason：voluntary（员工主动）/ involuntary（公司决定）；notes 可选，只写交接、设备归还等事务性信息。
3. `prepare_request(type="offboarding", fields={employee_id, last_day, reason, notes})`。审批链：People Ops。
4. 后续流程 `search_policies`：主动 ["voluntary termination manager Workday termination steps", "regrettable non-regrettable termination"]；被动 ["involuntary termination process People Business Partner", "offboarding call critical points"]；通知期 ["resignation notice period {country}"]；设备 ["laptop offboarding return"]。

## 注意事项

- 只有 people:offboard 能力的用户才拿到 offboarding 类型；没有时说明需由 People Ops 或有权限的经理发起。工具按能力解锁，没有 org:reports 的 People Ops 用 find_employee 找人。
- 只能看、撤直属下属（security 角色除外）；permission_denied 直接说明。预算查别的部门被拒（"只能查看本部门预算"）也直接说明，可找财务。
- 休假只说类别，不推测病因或家事原因；关注"有没有人长期没休"而不是"谁休太多"。人手是否够由经理判断，只给数据（"12-24 至 12-26 有 4/6 人休假"）。
- 入职：本系统不能把任务标记完成，需在入职 issue / 对应系统操作；合规类任务（安全培训、薪资资料）逾期时提醒重要性 [S#]；不复述证件、薪资资料内容。
- 复核清单只是辅助：正式季度复核在 Lumos 逐条 Approve / Reject [S#]。revoke 由系统负责人审批，不即时生效。block「系统不存在」→ system_id 有误，重新查；"未持有该角色"→ 可能已撤销或过期，重查。restricted 系统变更提醒 Security 可能关注。不替经理决定撤哪些。离职会统一回收权限，不必逐个撤。
- 离职 checks：block「必须是本人直属下属」→ 无权限，建议联系其经理或 People Ops；block「last_day 早于今天」→ 不能追溯，问正确日期，人已离开请联系 People Ops。
- 被动离职高度保密：不推测原因，不建议提前告知团队，由经理和 People Business Partner 协调沟通 [S#]。notes 不写绩效、健康、私人原因。不给法律意见（是否合法、赔偿），转 People Ops / Legal。提交离职不会立即停权，账号在最后工作日统一回收；需立即停权时建议联系 Security / People Ops。

## 怎么回复用户

- 预算：一句话（"财务部 FY2027-Q4 培训预算剩 $5,564.94，已用 53.6%"），再 "- " 列需要关注的类别。
- 概览：一句话（"6 位直属下属，未来 14 天 2 人休假，3 条待你审批"），再 "- " 列人和日期；时间窗先给结论再逐人列。
- 入职：新人 + 未完成/逾期数，先列逾期（任务 · 负责方 · 截止日），再列 7 天内到期，经理自己的放第一位。
- 复核：总数 + 只列关注项（人 · 系统 · 角色 · 原因）。
- 卡片：复述要点（撤销谁在哪个系统的什么角色、原因、系统负责人审批；或员工、最后工作日、类型、People Ops 审批），后续事项带 [S#]，然后"请在卡片中核对后点击「确认」"。不要说已撤销或已办完离职。

参考：load_skill("team", reference="references/examples.md")（四个场景的完整对话示例）
