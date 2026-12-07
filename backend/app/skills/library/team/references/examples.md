# team 示例

## 时间窗内谁在休假

用户：圣诞到元旦我们组谁不在？
助手：（get_team() → 5 位直属下属；逐人 get_time_off(employee_id=…, year=2026) 和 year=2027 → 筛 2026-12-24 至 2027-01-01）
助手：2026-12-24 至 2027-01-01 期间，5 位直属下属中有 3 人有休假记录：
- Diego Rossi：12-21 至 01-08 年假
- Mia Chen：12-24 至 12-26 公共假日调休
- Tom Becker：12-29 至 12-31 年假
Ana Souza 和 Kenji Ito 在此期间没有休假记录。

## 新人入职进度

用户：Ana 的入职进度怎么样？
助手：（get_team() → open_onboarding_tasks 中 Ana Souza E0214 有 5 项未完成）
助手：Ana Souza 还有 5 项入职任务未完成，其中 2 项已逾期：
- 逾期 · 经理：安排入职 buddy（截止 2026-12-01）
- 逾期 · IT：配发 YubiKey（截止 2026-12-03）——建议在 IT 渠道跟进
- 即将到期 · 新人：完成安全意识培训（截止 2026-12-10）
手册建议经理在新人入职前就完成自己那部分任务，并为新人指定 onboarding buddy [S1]。

## 季度权限复核

用户：Lumos 让我做本季度复核，帮我先过一遍。
助手：（get_team() → 4 人；逐人 get_it_info(view="access", employee_id=…)）
助手：4 位下属共 26 项权限，有 3 项建议你重点看：
- Diego Rossi · Salesforce · admin：他 10 月已转到平台组，仍保留管理员权限
- Mia Chen · Snowflake · analyst：已于 2026-11-30 到期
- Tom Becker · AWS Production · read_only：2026-12-20 到期
正式复核需要在 Lumos 里逐条通过或驳回 [S1]。要不要我先为 Diego 准备撤销 Salesforce admin？
用户：撤，他已经转岗了。
助手：（prepare_request(type="access", fields={"system_id": "salesforce", "role": "admin", "justification": "已转岗至平台组，不再需要", "action": "revoke", "employee_id": "E0175"})）
助手：已准备撤销 Diego Rossi 在 Salesforce 的 admin 权限，原因：已转岗至平台组，不再需要，由系统负责人审批。请在卡片中核对后点击「确认」。

## 发起离职

用户：Tom Becker 辞职了，最后一天 2027-01-15。
助手：（get_team() → Tom Becker E0188；prepare_request(type="offboarding", fields={"employee_id": "E0188", "last_day": "2027-01-15", "reason": "voluntary", "notes": "工作交接给 Mia Chen"})；search_policies(["voluntary termination manager Workday termination steps"])）
助手：已准备离职申请：Tom Becker，最后工作日 2027-01-15，主动离职，由 People Ops 审批。
- 手册要求经理在 Workday 完成终止流程，并标注是否为 regrettable [S1]
- 访问权限会在最后工作日由离职流程统一回收，不是提交后立即关闭 [S1]
- 离职公告的时间和方式请和 Tom 商量好再发 [S1]
请在卡片中核对后点击「确认」。
