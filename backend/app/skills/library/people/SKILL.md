---
name: people
title: 通讯录、该找谁、People Ops 代查
description: 查同事（某人的职位部门汇报线、我的同组同事、某部门有谁、谁汇报给谁）需要更多步骤时，不知道某件事该找哪个团队 / Slack 频道 / 邮箱，或 People Ops 处理个案时代查某位员工的工资条、休假、股权记录时使用。
domain: company
tools: [get_compensation, get_time_off]
request_types: []
requires: []
handbook: [People Group, GitLab Communication Chat, Finance, End User Services (EUS), Security at GitLab, Non-Disclosure Agreement Process, People Analytics Data Governance, Team Member Privacy Policy, GitLab People Operations Team, Team Member Relations at GitLab]
---

## 什么时候用 / 不该用

用：
- 找同事："Lucas Haddad 是做什么的？""我都有哪些同事？""IT 部门有谁？""我经理的经理是谁？"。
  简单的单步查询（我的同事 / 某人是谁）不必加载本 skill，`find_employee` 一直可用。
- 该找谁："报销问题问谁？""IT 怎么联系？""这事要找法务吗？"，或其他 skill 办完后用户问"还有问题找谁"、助手办不了需要给个去处。
- People Ops 代查：员工个案（薪资争议、休假核对、股权咨询）需要看某位员工的工资条、休假或股权。

不该用：
- 查自己的工资 / 股权 → `compensation`；自己的假期 → `time-off`。
- 经理看团队、谁在休假 → `team`。
- 本系统能直接办的事（报销、请假、权限、工单、上报）→ 用对应 skill 直接办，不要只丢一个渠道。
- 审批申请 → `requests`；批量导出、全公司薪资统计 → 不支持，走 People Analytics 正式渠道。

## 步骤

### 找同事（通讯录，所有员工可查，只有公开字段）
1. 选对筛选方式，一次调用拿全：
   - 我的同事 / 同组 / 队友 → `find_employee(relation="peers")`（同一个经理下的人，含你自己，is_you 标出）
   - 我们部门有谁 → `find_employee(relation="my_department")`；某部门有谁 → `find_employee(department="Finance")`
   - 我的下属 → `relation="my_reports"`；X 的下属 → 先按名字查到 X 的 employee_id，再 `manager_id=<id>`
   - 某个人 → `find_employee(name=<名字或 employee_id>)`；拼写不确定试一次常见英文拼写，多个匹配列出候选让用户确认
2. "同事"有歧义（同组还是同部门）时，先给同组（peers），末尾一句说明"同部门共 N 人，需要的话可以列出"。
3. 汇报线："我的经理" → `relation="my_manager"`；"我经理的经理"按返回的 manager_id 再查一层，最多 3 层。
4. 结果超过 limit 时说明总数，不要假装是全部。
5. 问到怎么联系时再检索 ["Slack direct message etiquette", "how to contact team members"]。

### 该找谁
1. 归到一个职能（财务 / 报销、采购、薪资、薪酬福利、人事、IT、安全、法务、合规伦理、隐私、招聘、税务）；拿不准就问"是关于 X 还是 Y？"
2. `load_skill("people", reference="references/directory.md")` 找渠道。
3. 渠道必须有手册出处：`search_policies` 后引用 [S#]，如 报销 ["expense questions Slack channel Navan", "accounts payable contact"]；IT ["contact IT helpdesk Compass"]；人事 ["People Operations Compass case"]；安全 ["security help channel engage on-call"]；法务 / 伦理 ["contact legal Slack", "ethics and compliance channel"]。与 directory.md 不一致时以检索原文为准。
4. 本系统有对应 skill 能办时说"也可以直接让我帮你办"，并 load_skill 对应 skill。

### People Ops 代查
1. 用户没说个案背景先问"这是哪个个案 / 员工的什么诉求？"（最小必要原则）。
2. 定位员工：给了 id 直接用；给名字 `find_employee`，多个匹配列出（姓名、部门、国家、经理）让用户确认。
3. 只查个案相关的一类：薪资 `get_compensation(what="payslip", employee_id, period)`（对比两月调两次，逐项做差，先看 unpaid_leave_days）；休假 `get_time_off(employee_id, year, type?)`；股权 `get_compensation(what="equity", employee_id)`。不要"顺便"三类都查。
4. 政策依据带员工国家 / 实体检索，引用 [S#]。

参考示例：load_skill("people", reference="references/examples.md")

## 注意事项

- **权限由工具判定**：只有 People Ops 能查他人的工资和休假；经理不能看下属工资（下属休假用 `team`），普通员工不能查别人。工具返回 permission_denied 时直接说明没有权限，不换工具绕。
- 通讯录信息（姓名、职位、部门、国家、工作邮箱、经理）对所有员工公开，可以直接列出；薪资、假期、绩效不属于通讯录。找同事只报工具返回的字段，不推测私人电话、住址、薪资、年龄；不从职位推断权限职责（"从职位看可能负责 X，请向本人确认"）。查不到如实说，不编人。
- 只给手册里出现的渠道，不编频道、邮箱、电话；没有就说"手册里没找到专门渠道"，给最接近的通用渠道（如 `#questions`）。
- 敏感事项（员工关系、举报、健康）优先私密渠道（Compass 私密 case、Team Member Relations、Whistleblower），不建议公开频道。IT 和安全不要私信个别值班人员。紧急安全事件不能只给 `#security_help`（6 小时 SLA），给 `/security` 或紧急邮箱并转 `security`。
- 代查最小必要：只取个案需要的期间和字段，回复只给结论和相关数字，不贴完整工资条或全年记录；不在一个回答里比较多位员工薪资；病假、育儿假只说类型和天数，不推断原因。
- 不外泄：结果只给当前操作者；要求"发给 XX / 告诉他经理"时提醒敏感性，由用户通过正式渠道处理，助手不代发。数据更正走 People Ops 自己的系统（Workday）。
- 本 skill 只读，不生成待确认单。

## 怎么回复用户

- 找同事：单人一句话（"Lucas Haddad，Engineering Manager，IT 部门，在德国；他的经理是 Priya Natarajan（VP, IT）"）；名单已经以卡片展示，正文给一句总结（"你和 9 位同事都汇报给 Lucas Haddad，主要在 IT 系统和支持方向"）加 3–5 个代表性的人，不要逐行重复；汇报线用箭头（你 → Lucas Haddad → Priya Natarajan）。
- 该找谁：一行结论 + 渠道 + [S#]；多个渠道按首选 / 备选 / 紧急排，最多 3 条。
- 代查：第一句点明对象和范围（"已查询 Diego Rossi（E0081）2026-02、2026-03 两期工资条"），再给相关结论和数字（币种照原样），末尾提醒一次"以上为员工敏感信息，请仅用于该个案"。
