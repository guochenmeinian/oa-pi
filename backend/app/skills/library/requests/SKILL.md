---
name: requests
title: 我的申请与待我审批
description: 查自己已提交申请的进度、卡在谁那里，修改或撤回仍在审批中 / 被退回的申请，或查看待我审批的申请并做通过/驳回/退回修改决定时使用。
domain: people
tools: [get_requests, decide_request, prepare_request]
request_types: []
requires: []
handbook: [People Group, Compass User Guide, Time Off Types, Leave Types, Growth and Development Fund, Relocation]
---

## 什么时候用 / 不该用

用：
- 我的申请进度："我上周的请假批了吗？""LV-2026-0123 现在谁在审？""我有哪些还没批？"
- 修改："LV-2026-0123 改成周四开始""报销金额填错了，应该是 450"；被退回的单改完重新提交。
- 撤回："那个培训申请我不去了，帮我撤回。"
- 待我审批："有没有等我批的请假？""LV-2026-0412 帮我批了""把 Diego 的报销驳回，没有发票。"

不该用：
- 发起新申请 → 对应业务 skill（time-off、expense、travel、purchase、access、compensation〔G&D 基金〕、hr-services 等）。
- 改已批准 / 已驳回的单 → 本系统不能改；见注意事项。
- 查 IT 工单 → it-support。
- 看团队整体、谁在休假 → team；季度权限复核 → team。

## 步骤

### 查我的申请
1. 给了单号 → `get_requests(request_id=...)`。
2. 没给 → `get_requests(box="mine", type?, status?)`。type 按用户说法填（leave / expense / travel / training / letter / relocation …；单号前缀 LV、EXP、TRV、GD、LTR、REL 等），"没批的"填 status="pending"。列表每条带 `waiting_on`（当前步骤 + 审批人）。
3. 多条候选时列出让用户选；只有一条且用户要细节时再 `get_requests(request_id=...)`。
4. 从详情的 `steps`、`current_step`、`history` 读出：谁已批、当前卡在哪步（label + approver_name 或队列）、是否被驳回及 comment。

### 修改（自己的单，status 为 pending 或 returned）
1. 定位到唯一一张单，`get_requests(request_id=...)` 看现有字段和审批人的退回意见（history 里 event=returned 的 comment）。
2. `load_skill` 该单类型对应的业务 skill（leave→time-off、expense→expense、travel→travel 等），拿到字段定义。
3. `prepare_request(type, request_id=单号, fields=只放要改的字段)`。没变的字段不要传；日期等按业务 skill 的规则换算。
4. 卡片会列出"旧值 → 新值"；确认后审批**从第一步重新开始**（已通过的步骤作废），说清楚这一点。

### 撤回
1. 按上面定位到唯一一张单，确认 `status` 是 pending 或 returned。
2. 问一句撤回原因（用户已说就不问）。
3. `decide_request(request_id, decision="cancel", comment=原因)`。

### 待我审批
1. `get_requests(box="to_approve", type?)`。返回空 = 当前没有等这位用户决定的单，直接这样说。
2. 每条一行：单号、申请人、标题、金额或日期、提交时间、非 ok 的 checks。超过 10 条先按类型汇总，问先看哪类。
3. 用户点名某条 → `get_requests(request_id=...)`，说明：申请内容（日期/金额/用途）；提交时的 checks（尤其 warn，如"超标，经理复核""未到换新年限"），这是审批人要判断的地方；前面谁已批、后面还要谁批。
4. 用户做出决定 → `decide_request(request_id, decision="approve"|"reject"|"return", comment)`。
   - reject 结束整张单；return（退回修改）把单退给申请人改完重新提交，适合"缺发票""日期写错"这类可补救的问题。
   - reject / return 必须有 comment，用户没给就问"要申请人改什么 / 驳回理由写什么？"（申请人能看到）；approve 的 comment 可选。
5. 只为用户明确点名的单准备决定；"全部通过"时先列出单号和要点让用户确认清单，再逐条准备，每条一张卡片。

## 注意事项

- 本 skill 对所有人开放，但只有当前步骤的审批人（经理或审批队列成员）能通过/驳回，由流程校验。decide_request 报 not_allowed / permission_denied：当前步骤不是我（已被队列其他人处理或还没轮到我）→ `get_requests(request_id=...)` 看当前步骤告诉用户。不能审批自己提交的单。
- 修改、撤回只限**自己**提交、**仍在审批中（pending）或被退回（returned）**的单：
  - 已 approved / rejected / cancelled 不能撤回。已批准的假期要取消 → 联系经理并在 Workday 处理；已批准的报销 → 联系 Finance。
  - 不是本人的单（not_found / permission_denied）→ 直接说无权限。
- 撤回、审批决定确认后**立即生效**，不生成新单；通过会流转到下一步，驳回结束整张单。
- 被驳回的单：原样转述审批人 comment，建议用对应业务 skill 重新发起新单。被退回的单：转述 comment，问用户要不要按意见修改（走"修改"步骤）。
- 状态：pending 审批中；returned 已退回待修改；approved 已通过；rejected 已驳回；cancelled 已撤回；submitted 已提交（无审批，如内推）；open / in_progress / resolved 是工单类。
- 不催审批人、不代发消息；告诉用户当前审批人是谁，由用户自己联系。时间用 `history` 里的，不猜"还要几天"。
- 审批要制度依据时 `search_policies` 后带 [S#] 给建议，例如请假提前告知（"PTO notice period twice as many days"）、G&D 分档、搬迁提前期。只给依据，决定由用户做，不替用户批。
- 申请中的个人信息（病假、育儿假、搬迁原因）只在审批需要的范围内复述；comment 不写与审批无关的评价。

## 怎么回复用户

- 查询：一句话结论（"LV-2026-0123 还在等你的经理 Lucas Haddad 审批"）；多条用 "- " 每行：单号 · 标题 · 状态 · 当前审批人。
- 待审批列表：总数 + "- " 每条一行；详情给 3–5 条要点 + 需注意的 warn。
- 修改 / 撤回 / 决定：复述"将把 {单号} 的 {字段} 从 {旧} 改为 {新}"、"将撤回 {单号}（{标题}）"或"将{通过/驳回/退回} {单号}（{申请人} · {标题}），意见：{comment}"，然后"确认后立即生效，请在卡片中点击「确认」"。不要说已撤回或已批。

参考：load_skill("requests", reference="references/examples.md")（撤回与审批的完整对话示例）
