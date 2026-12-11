---
name: hr-case-lifecycle
description: "Load this skill for any request that creates or changes an HR case or case task, including assignment, status and priority changes, approvals, closure, checklists, surveys and case notifications."
---
# HR Case and Task Lifecycle

## Covers
Registering, assigning and moving HR cases through statuses, with approvals and priority changes. It also covers fulfillment tasks (checklist, survey, url and others), checklist items, survey instances and case notifications. For routing setup see hr-routing. For services and knowledge see hr-service-catalog.

## Notes
- `hr__find_my_cases_to_approve` returns the cases where the signed-in user is the approver and request_status is requested.
- `hr__update_hr_case` updates one case by id or number, or a batch of cases by filters.
- The account fields of a case are sensitive.

## Lifecycle and states
Statuses: draft, ready, awaiting_approval, work_in_progress, closed_complete, closed_incomplete, awaiting_acceptance, suspended, cancelled.

All policy versions share these transitions:
- draft or ready can move to work_in_progress, awaiting_approval or cancelled.
- work_in_progress can move to awaiting_acceptance or closed_complete.
- awaiting_approval moves to work_in_progress if rejected, or to closed_complete if approved.
- cancelled is final.

Other rules vary, so check your system policy. Versions differ on whether draft must pass through ready first, and on the moves for suspended, closed_incomplete and pending. They differ on whether closed_complete and closed_incomplete are final or lead to awaiting_acceptance and then closed. They also differ on whether work_in_progress requires `assigned_to`.

Status changes have effects:
- Moving to work_in_progress generates tasks from the service template.
- A case cannot close until every mandatory task is inactive (`active=false`) or closed.
- Approval `request_status` goes from requested to approved or rejected. Some versions also allow canceled. Only a manager or admin may approve or reject.
- A case needing authorization, such as time off or a promotion, goes to awaiting_approval.

An agent creates and updates cases, tasks, work notes, assignment and status. A manager can also reassign across groups, escalate, override priority and approve. An employee acts only on their own cases. Whether an admin may do routine case work varies, so check your system policy.

## Defaults and field meanings
- Priority defaults to moderate. Values are critical, high, moderate, low and planning.
- A new case starts in draft. One version also allows ready.
- Source values are self-service, phone, email, chat, walk-in and virtual-agent. The default when unstated varies, so check your system policy. One version says chat.
- short_description is 30–120 chars in the format "Service: <service>, Subject: <subject>, Detail: <detail>." Worknotes are 30–120 chars and internal only.
- Task types are checklist, survey, hr service, mark when complete and url. Task statuses are draft, ready, work_in_progress, closed_complete, closed_incomplete and cancelled.
- Notification types are report, update, alert, reminder, solution_proposal and other, and the tool default is other. The notification `status` holds the case status it reports.
- Resolution notes have a summary under 120 chars and a body under 2000.
- If the SLA resolution time is exceeded, set the escalation flag. Where defined, the escalation reason format is "SLA breach risk due to <reason>, Manager notified."
- Never echo account numbers or other PII in replies.

## Usual follow-ups
- The assignee must be active and a member of the assignment group. Some versions say to add them to the group first (see hr-routing).
- Some versions require an alert notification to the assignee on assignment and an update notification on a new case. Check your system policy.
- Before closing, verify the tasks. Some versions require a resolution knowledge link before final close.

## Procedure
1. First, resolve ids by lookup: the service with `hr__get_hr_service_by_name`, the subject profile, users with `hr__get_user_using_email` or `hr__get_user_using_name`, and the group with `hr__find_group_by_name`. Never guess ids.
2. To create, call `hr__create_new_hr_case` with service, opened_for, priority, the formatted short_description, status and any other given fields.
3. To assign or transition, read the case and check that the transition and the caller's role allow it. Then call `hr__update_hr_case` with only the changed fields.
4. For tasks, call `hr__create_hr_case_task` with parent_case, task_type and short_description. Then add checklist items or a survey instance linked by case_task_id.
5. To close, call `hr__list_hr_case_tasks` with parent_case=<id>. Close or deactivate the mandatory tasks, and then update the case status.
6. When the request or policy calls for it, notify with `hr__send_notification` using hr_case_id, email, type and status.

## Check before reporting
- The transition is valid, and mandatory tasks were done before closure.
- Text lengths and formats are respected, and enums are exact.
- The assignee is active and in the group, and required notifications were sent.
- Re-read to confirm. Report numbers, not PII.

If this conflicts with the system policy in your instructions, the policy wins.
