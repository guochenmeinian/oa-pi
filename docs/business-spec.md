# oa-pi 业务规格：Skills、工具、审批与数据

这份文档是业务扩展的唯一依据。后端（工具与审批引擎）、合成数据、SKILL.md 和前端都按这里的名字和结构实现。

## 1. 总体思路

- **问答 → 办事。** 员工不只是问制度、查工资，还要请假、报销、出差、申请权限、开证明、报事件；经理要审批、看团队。
- **渐进式披露（三层）。**
  1. **系统提示**里只放当前用户可用的 Skill 目录：每行 `name — 一句话 description`，约 40 行。
  2. 模型判断相关后调用 `load_skill(name)`，拿到 SKILL.md 正文。同时**解锁**这个 Skill 声明的工具，下一轮起模型才看得到它们。
  3. 正文里引用的资料（`references/*.md`）由 `read_skill_reference(skill, path)` 按需读取。
- **工具分两类。**
  - **基础工具**：始终可见。
  - **业务工具**：必须先 `load_skill` 才会开放，并且仍然受用户能力（capability）约束。
- **写操作两段式。** `prepare_request` / `decide_request` 只做两件事：校验数据，生成一张**待确认单**（pending action）。真正提交必须由**用户在界面上点击确认**（`POST /api/v1/actions/{id}/confirm`），模型没有提交的能力。
- **审批流。** 确认后生成申请单（request），按审批矩阵逐级流转。审批人在「审批」面板里通过或驳回；也可以在对话里先让模型准备一张审批决定，再由审批人确认。
- **审计。** 申请单的 `history` 记录每一步，包括谁在什么时间做了什么。

## 2. 能力（capability）

员工记录里已有的能力：

| 能力 | 来源角色 |
|---|---|
| `payslip:self` `time_off:self` `docs:public` | employee |
| `time_off:reports` `org:reports` | manager |
| `comp_summary:dept` | dept_head |
| `payslip:any` `time_off:any` `comp:any` `docs:dept_people` | people_ops |
| `expense:any` `docs:dept_finance` | finance_ops |
| `docs:dept_security` | security |
| `docs:dept_legal` | legal |

运行时按角色补充以下能力（在 `UserContext` 构建时推导，不改数据文件）：

| 能力 | 谁有 | 用途 |
|---|---|---|
| `requests:self` | 所有有员工记录的人 | 自己发起和查看申请 |
| `approvals:inbox` | manager、dept_head、people_ops、finance_ops、legal、security | 待我审批 |
| `budget:read` | manager（本部门）、dept_head（本部门）、finance_ops（任意部门） | 查预算 |
| `access:review` | manager（直属下属）、security（任意人） | 看别人的系统权限 |
| `people:offboard` | manager（直属下属）、people_ops（任意人） | 发起离职 |

## 3. 工具清单

所有工具参数都是 JSON Schema。`employee_id` 省略表示当前用户。返回值是 dict，出错时返回 `{"error", "code"}`，code 取值：`permission_denied` / `not_found` / `bad_arguments` / `not_allowed`（未加载对应 skill 或无能力）。

工具按"业务对象"划分，共 14 个（员工侧）：基础 3 个 + 只读 9 个 + 写操作 2 个。术语表和财年日历不再是工具：
术语同义词由 `search_policies` 内部补全，今天日期和财年日历直接写进系统提示。

### 3.1 基础工具（始终可见）

| 工具 | 能力 | 说明 |
|---|---|---|
| `search_policies(queries[], departments?)` | docs:public | 检索员工手册；query 里出现术语同义词（PTO、maternity leave…）时自动补上手册标准说法 |
| `find_employee(name)` | docs:public | 找同事 |
| `load_skill(name, reference?)` | docs:public | 读 SKILL.md 正文，解锁其工具，返回该 skill 能起草的申请类型及字段 schema：`{name, title, instructions, references[], unlocked_tools[], request_types[]}`；带 `reference` 时读参考资料 |

### 3.2 只读业务工具（加载 skill 后可见）

| 工具 | 能力 | 返回要点 |
|---|---|---|
| `get_time_off(employee_id?, year?, type?)` | time_off:self | 汇总（各类型已休天数、即将开始的假期、在途请假申请、病假滚动 12 个月、法定最低年假）+ 全部记录 |
| `get_compensation(what=payslip\|equity, period?, employee_id?)` | payslip:self | 工资条（本人；people_ops 可查任何人；经理不能看下属）或期权/RSU |
| `get_team(days_ahead?)` | org:reports | 直属下属、未来 N 天谁休假、每人在途申请、待我审批数、新人未完成的入职任务 |
| `get_requests(request_id? \| box=mine\|to_approve, type?, status?)` | requests:self | 单个申请详情 / 我的申请 / 待我审批 |
| `get_policy_limits(category?)` | docs:public | 结构化额度表（见 §6），每项带手册出处标题 |
| `get_expenses(status?, category?, since?)` | requests:self | 历史报销、本月已报销美元合计、本年 G&D 已用 |
| `get_budget(dept_id?, quarter?)` | budget:read | 部门季度预算：按类目列已分配/已花/已占用/剩余（美元） |
| `search_vendors(query, category?)` | docs:public | 供应商目录：是否已准入、是否有合同、数据访问级别 |
| `get_it_info(view=assets\|access\|tickets\|systems, …)` | requests:self | 我的设备 / 系统权限（经理可查下属）/ IT 工单 / 系统目录 |

### 3.3 写操作工具（只生成待确认单）

只有两个工具，都需要 `requests:self`：

- `prepare_request(type, fields)`：起草任意类型的新申请。`type` 必须是已加载 skill 声明过的申请类型（frontmatter `request_types`），
  `fields` 按 load_skill 返回的 schema 填写；服务端先按同一份 schema 校验（必填、枚举、类型、未知字段），再交给 Workflow 做业务检查。
- `decide_request(request_id, decision=cancel|approve|reject, comment?)`：撤回自己仍在审批中的申请，或对等我审批的申请做决定（当前审批步骤必须是我）。

两者都返回下面这个结构：

```json
{"action_id": "act_…", "status": "awaiting_user_confirmation",
 "title": "报销 · 客户招待 £230.00", "summary": [{"label": "金额", "value": "£230.00（约 $291）"}],
 "checks": [{"level": "ok|warn|block", "text": "…"}],
 "approval_chain": [{"label": "直属经理", "approver_name": "Lucas Haddad"}],
 "note": "Ask the user to review and click Confirm in the card. Do not say it has been submitted."}
```

如果有 `block` 级检查，就不能确认，模型应向用户说明原因。

各申请类型的字段（定义在 `backend/app/harness/business_tools.py` 的 `REQUEST_SCHEMAS`）：

| 申请类型 `type` | 所属 skill | 字段 |
|---|---|---|
| leave | time-off | leave_type(vacation/sick/family/parental/unpaid/public_holiday_swap), start, end, note? |
| expense | expense | category, amount, currency?, expense_date, description, has_receipt, nights?, days?, attendees? |
| travel | travel | destination_city, destination_country, start, end, purpose(customer/conference/team/other), est_flight, est_lodging_per_night, est_other, currency? |
| purchase | purchase / access | vendor_name, description, amount, currency?, category(software/services/hardware/events/other), handles_customer_or_personal_data, term_months? |
| access | access / team | system_id, role, justification, duration_days?, action(grant/revoke), employee_id?（经理替下属撤销） |
| equipment | it-support | item(laptop_refresh/monitor/headset/keyboard/other), reason, asset_id? |
| it_ticket | it-support | category(hardware/software/access/network/account/other), title, description, urgency(low/normal/high) |
| security_report | security | kind(phishing/lost_device/suspicious_activity/data_exposure/other), description, occurred_at?, asset_id? |
| letter | hr-services | letter_type(employment_verification/income/visa_support), addressee, purpose, include_salary |
| contract | legal / purchase | contract_type(nda/vendor_agreement/customer_contract_review/other), counterparty, description, value_usd?, needed_by? |
| disclosure | legal | kind(conflict_of_interest/outside_employment/gift_received/gift_given), counterparty, description, value_usd? |
| training | compensation | title, provider, kind(course/conference/certification/coaching/degree), cost, currency?, start_date |
| referral | hr-services | candidate_name, candidate_email, role, relationship, note? |
| profile_change | hr-services | field(address/legal_name/emergency_contact/preferred_name), new_value |
| relocation | hr-services | to_country, to_city, effective_date, reason |
| offboarding | team | employee_id, last_day, reason(voluntary/involuntary), notes?。需要 `people:offboard` |

## 4. 审批矩阵

审批人解析规则：

| 审批人 | 解析方式 |
|---|---|
| `manager` | 申请人的直属经理 |
| `dept_head` | 申请人所在部门的 VP；没有就找 CEO |
| `finance_ops` / `people_ops` / `legal` / `security` | 角色队列，队列中任何人都可以审批（申请人本人除外）。展示名取队列里职级最高的人 |
| `system_owner` | 系统目录里的 `owner_emp_id` |
| `it_ops` | 部门 dept_it 里职级最高的 manager |

| 类型 | 审批链 | 校验（block = 不能提交，warn = 提示并可能加审批） |
|---|---|---|
| leave | vacation/sick/family/public_holiday_swap → manager；parental/unpaid → manager + people_ops；sick 超过 5 个工作日 → 加 people_ops | 结束早于开始 → block；与已有假期或在途申请重叠 → block；除 sick 外开始日期早于今天 → block；sick 只能补报 14 天内的；vacation 连续 ≥ 10 个工作日 → warn「建议提前 4 周告知团队」 |
| expense | manager；折合 > $500 或有 warn → 加 finance_ops；client_meals 折合 > $1,000 → 加 dept_head | 单笔 > $5,000 → block「需走采购流程」；超过 90 天 → warn「需经理特批」；无凭证且（非美国员工或 > $50）→ block；lodging 每晚 > $300、travel_meals 每天 > $120、client_meals 每人 > $80、ground_transport 单程 > $150、internet_travel 每天 > $50 → warn「超标，经理复核」；books 全年 > $60 → warn；本月累计 + 本笔 > $10,000 → warn 并加 finance_ops |
| travel | manager；国际出行或预估 > $3,000 → 加 dept_head | 国内提前 < 14 天、国际 < 21 天 → warn；住宿每晚 > $300 → warn；部门本季度 travel 预算剩余 < 预估 → warn 并加 dept_head |
| purchase | manager + finance_ops；≥ $25,000 → 加 dept_head；涉及客户或个人数据 → 加 security；供应商未准入或 ≥ $25,000 → 加 legal | ≤ $5,000 且是个人使用软件 → warn「可直接报销，不必采购」；供应商未准入 → warn「需先做供应商准入」 |
| access | grant：manager + system_owner；restricted 系统 → 加 security；revoke：只要 system_owner | 已有同一角色 → block；restricted 系统 duration_days 为空或 > 90 → block；系统不存在 → block |
| equipment | manager；laptop_refresh 未满 3 年 → 加 it_ops，并 warn「未到换新年限，需 IT 例外批准」 | asset_id 不属于本人 → block |
| it_ticket | 无审批，状态 open，分到 IT 队列 | — |
| security_report | 无审批，状态 open，分到 security 队列；lost_device → 同时提醒 IT 远程锁定 | — |
| letter | people_ops | include_salary → warn「含薪资信息，People Ops 会核对」 |
| contract | legal | value_usd ≥ $25,000 → 加 finance_ops |
| disclosure | manager + legal；gift 折合 < $100 → 只要 manager | gift 折合 > $250 → warn「通常需要退回或上交」 |
| training | manager；> $1,000 → 加 dept_head | 本年 G&D 已用 + 本笔 > $10,000 → block；开始日期距今 < 30 天 → warn |
| referral | 无审批，状态 submitted，分到 people_ops（招聘）队列 | 同一候选人邮箱已被推荐过 → block |
| profile_change | people_ops | — |
| relocation | manager + people_ops + dept_head | 目标国家没有法律实体 → block；生效日期距今 < 60 天 → warn |
| offboarding | people_ops | 必须是本人直属下属，或操作者是 people_ops；last_day 早于今天 → block |

`prepare_cancellation` 和 `prepare_approval_decision` 确认后立即生效，不生成新的申请单。

金额换算：`policy_limits.json` 的 `fx_per_usd` 给出 1 美元等于多少当地货币。`amount_usd = amount / fx_per_usd[currency]`。currency 省略时取员工本币。

## 5. 数据结构

### 5.1 待确认单 `pending_actions`

```json
{"_id": "act_9f2c…", "kind": "create|cancel|decision", "type": "expense", "tool": "prepare_expense_claim",
 "status": "pending|confirmed|cancelled|expired", "user_id": "diego.rossi", "emp_id": "E0081",
 "session_id": "…", "title": "…", "summary": [{"label": "…", "value": "…"}], "payload": {},
 "checks": [{"level": "warn", "text": "…"}], "blocking": false,
 "approval_chain": [{"role": "manager", "label": "直属经理", "approver_id": "E0077", "approver_name": "Lucas Haddad"}],
 "target_request_id": null, "result_request_id": null, "created_at": "…", "expires_at": "…（30 分钟）"}
```

### 5.2 申请单 `requests`

```json
{"_id": "EXP-2026-0412", "type": "expense", "title": "…", "requester": "E0081", "requester_name": "Diego Rossi",
 "dept_id": "dept_it", "payload": {}, "amount_usd": 291.4,
 "status": "pending|approved|rejected|cancelled|open|in_progress|resolved|submitted",
 "steps": [{"role": "manager", "label": "直属经理", "approver_id": "E0077", "approver_name": "Lucas Haddad",
            "queue": null, "status": "pending|approved|rejected|waiting|skipped",
            "decided_by": null, "decided_at": null, "comment": null}],
 "current_step": 0, "checks": [],
 "history": [{"at": "…", "by": "E0081", "event": "submitted|approved|rejected|cancelled|commented", "comment": null}],
 "created_at": "…", "updated_at": "…", "source": "assistant|seed"}
```

申请单号前缀：

| 类型 | 前缀 | 类型 | 前缀 |
|---|---|---|---|
| leave | LV | letter | LTR |
| expense | EXP | contract | CTR |
| travel | TRV | disclosure | DSC |
| purchase | PO | training | GD |
| access | AR | referral | REF |
| equipment | EQ | profile_change | PRF |
| it_ticket | IT | relocation | REL |
| security_report | SEC | offboarding | OFF |

单号格式是 `{前缀}-2026-{4 位序号}`。

### 5.3 新增合成数据（`data/org/`，由 `backend/scripts/data/build_business.py` 生成，固定随机种子）

| 文件 | 内容 |
|---|---|
| `policy_limits.json` | 结构化额度表（§6）+ `fx_per_usd` + `statutory_min_leave_days`（按国家） |
| `expense_claims.jsonl` | 近 12 个月的历史报销：`id, emp_id, category, amount, currency, amount_usd, expense_date, description, status(paid/approved/rejected), request_id` |
| `requests.jsonl` | 种子申请单，结构同 §5.2。包含历史的（已通过/驳回）和在途的（pending），保证几位演示经理和队列都有待审批 |
| `assets.jsonl` | `asset_id, emp_id, type(laptop/monitor/headset/yubikey), model, serial, issued, status` |
| `systems.json` | 约 20 个系统：`system_id, name, category, owner_dept, owner_emp_id, sensitivity(standard/confidential/restricted), roles[], description` |
| `access_grants.jsonl` | `emp_id, system_id, role, granted_at, expires_at?, granted_by` |
| `it_tickets.jsonl` | `id, emp_id, category, title, status(open/in_progress/resolved), urgency, created_at, resolved_at?` |
| `budgets.json` | `dept_id, fiscal_quarter, category(travel/training/events/software), allocated_usd, spent_usd, committed_usd` |
| `equity_grants.jsonl` | `grant_id, emp_id, type(ISO/NSO/RSU), grant_date, shares, strike_usd, vesting_schedule, vested_shares` |
| `vendors.json` | `vendor_id, name, category, status(approved/pending_review/not_onboarded), contract_on_file, data_access(none/business/customer)` |
| `onboarding_tasks.jsonl` | 最近 60 天入职的新人：`id, emp_id, task, owner(manager/employee/it/people_ops), due, status(done/open)` |

## 6. 额度表 `policy_limits.json`

数值取自 GitLab 手册原文。手册里没有的项标 `"synthetic": true`，属于合成的公司配置。

| category | 内容 | 出处 |
|---|---|---|
| `expense_general` | 单笔 ≤ $5,000（超出走采购）；超过 90 天需经理批准；月上限 $10,000；非美国员工所有支出需凭证，美国员工 > $50 需凭证 | Expenses |
| `lodging` | $300/晚（含税，标准间） | Expenses |
| `travel_meals` | $120/天 | Expenses |
| `client_meals` | $80/人/餐，小费 ≤ 20% | Expenses |
| `ground_transport` | 单程 $150，往返 $300 | Expenses |
| `internet_travel` | $50/天 | Expenses |
| `books` | $60/年 | Expenses |
| `business_cards` | $150/季度 | Expenses |
| `flight_booking` | 国内提前 14 天，国际提前 21 天；> 5 小时可升一级（低于商务舱） | Expenses |
| `training_fund` | $10,000/年；≤ $1,000 经理审批，> $1,000 经理 + VP；提前 30 天申请 | Growth and Development |
| `laptop` | 3 年换新（synthetic） | Laptop management |
| `gifts` | < $100 只需经理知悉，> $250 通常需退回（synthetic） | Code of Business Conduct |
| `relocation` | 生效前至少 60 天申请（synthetic） | Relocation |
| `statutory_min_leave_days` | 按国家的法定最低年假（synthetic，量级合理） | — |

## 7. Skill 文件格式

位置：`backend/app/skills/library/<name>/SKILL.md`，可选 `references/*.md`。

```markdown
---
name: expense
title: 报销
description: 报销已发生的业务支出、查报销进度与额度、居家办公和客户招待报销、报销截止日时使用。
domain: finance          # people | manager | compensation | finance | it | security | legal | company
tools: [get_expenses, get_policy_limits, get_requests, prepare_request]
request_types: [expense] # 该 skill 能起草的申请类型；load_skill 时连同字段 schema 下发
requires: []             # 任一满足即可见（capability）；空 = 所有有员工记录的人
handbook: [Expenses, Spending Company Money]
---

## 什么时候用 / 不该用
## 步骤            # 按子场景分 ### 小节
## 注意事项
## 怎么回复用户
```

写作要求：
- 正文用中文，工具名和字段名用英文原样。
- 一个 skill 覆盖一个业务对象的多个场景（共 13 个），正文不超过 5000 字符；对话示例放 `references/examples.md`。
- 步骤要具体到调用哪个工具、传什么参数、缺参数时问什么。
- 不要复制手册大段原文；需要制度原文时让模型调用 `search_policies` 并引用 [S#]。
- `references/` 只放结构化的、模型需要逐条对照的东西，比如类目对照表、系统选择指南。

## 8. HTTP 接口（前端用）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/actions/{id}/confirm` | 确认待确认单 → `{action, request?}`。block 或已过期时返回 409 |
| POST | `/api/v1/actions/{id}/cancel` | 放弃 → `{action}` |
| GET | `/api/v1/requests?type=&status=` | 我的申请 → `{items: Request[]}` |
| GET | `/api/v1/requests/{id}` | 详情（权限同 `get_request`） |
| GET | `/api/v1/approvals` | 待我审批 → `{items: Request[]}` |
| POST | `/api/v1/approvals/{request_id}` | body `{decision: "approve"\|"reject", comment?}` → `{request}` |
| GET | `/api/v1/skills` | 当前用户可见的 skill 目录 → `{items: [{name, title, description, domain, tools}]}` |

聊天结果（`/chat` 和 `/chat/stream` 的 result）新增 `actions: PendingAction[]`，列出本轮生成的待确认单（结构同 §5.1，去掉 payload 以外的内部字段）。

SSE 新增事件：
- `tool_end` 在工具为 `load_skill` 时附带 `skill: {name, title}`；
- 生成待确认单时推送 `{"type": "action", "action": PendingAction}`。
