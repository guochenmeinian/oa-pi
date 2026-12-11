---
name: hr-routing
description: "HR routing setup and workload, covering user groups and members, skills and user skills, visibility and approval criteria, assignment rules, escalation rules, and case or task counts per group or priority."
---
# HR Routing, Groups and Escalation

## Covers
This skill covers creating or changing user groups and their memberships. It also covers skills and skill assignments, HR criteria, assignment rules and escalation rules. Use it to find who a case should go to or escalate to. Use it as well to count cases or tasks per group or priority.

## Notes
- `hr__remove_user_skills` is a hard delete by user_skill_id.
- For workload, `hr__count_case_for_assignment_group` filters by statuses, priority_list and source, and `hr__count_case_task_for_assignment_group` filters by statuses.

## Lifecycle and states
- Groups, skills, criteria and rules each have an active flag set to true or false.
- When a case is created, the system runs the service's assignment rule.
- Creating or changing groups, rules, criteria and users is admin configuration. Managers reassign cases and tasks across groups and escalate them. Agents manage assignment within their own work. Neither managers nor agents change configuration.
- An SLA breach sets the case escalation flag. The escalation rules then give the target group for each source group.

## Defaults and field meanings
- The tool enum for group type is IT Support, Service Desk, Field Support Technicians and Infrastructure Problem Team.
- The criteria type is either case_visibility, which controls who can see cases, or approval, which controls who approves.
- The values for based_on_country are US, GB, CA, IN, DE, FR, JP, CN, AU and BR.
- The values for based_on_priority are critical, high, moderate, low and planning.
- Names of groups, skills, criteria and rules must be unique in the organization. A user can be a member of a group only once.
- Count filters use lowercase, case-sensitive enum values. Task statuses are draft, ready, work_in_progress, closed_complete, closed_incomplete and cancelled.
- Where an escalation reason text is defined, it is "SLA breach risk due to <reason>, Manager notified."

## Usual follow-ups
- A case or task assignee must be active and a member of the assignment group. If the assignee is not a member, some versions say to add them to the group first. Others say the assignment is invalid. Check your system policy.
- To find where a case escalates, look up the rule whose escalate_from is the case's current group. The target is its escalate_to. Escalating is a manager action.

## Procedure
1. First, resolve groups with `hr__find_group_by_name` and users by email or name lookup. Never guess ids.
2. For membership, check with `hr__list_group_members` using group_id=<id> and user_id=<id>. Then add or remove the membership.
3. For skills, find the skill with `hr__list_skills` name=<name>, or create it. Then call `hr__add_new_skill_to_user`. To remove a skill, get the user_skill_id from `hr__list_user_skills`.
4. For rules and criteria, list first to avoid duplicates. Then create or update them with only the changed fields and with ids from lookups.
5. For an escalation request, call `hr__list_escalation_rules` with escalate_from=<group_id>. Then use `hr__update_hr_case` to set the case's assignment_group to the escalate_to group. Set assigned_to only if it is valid for that group.
6. For workload questions, use the count tools with exact filters and report the numbers they return.

## Check before reporting
- All ids came from lookups, and no duplicate names or memberships were created.
- The assignee is active and in the group.
- Enum values are exact.
- The caller's role allows the change. Otherwise, halt and cite the rule.

If this conflicts with the system policy in your instructions, the policy wins.
