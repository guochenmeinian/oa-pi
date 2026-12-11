---
name: itsm-incident-lifecycle
description: "Creating, assigning, updating, holding, resolving or closing ITSM incidents, with the priority matrix, parent and child incidents, templates, incident SLAs, escalation and notifications."
---
# Incident lifecycle

## Covers
Logging, prioritizing and assigning incidents and moving them through states. Also parent and child grouping, templates, incident SLAs, escalation, notifications and incident counts.

## Notes
- A template's fields are passed inside `change_request_values`, where `caller_id` and `short_description` are required.
- Use `itsm__add_child_incidents` to add several children in one call.

## Lifecycle and states
States are `new`, `in_progress`, `on_hold`, `resolved` and `closed`. New incidents start as `new`. Allowed moves:
- `new` goes to `in_progress`, `on_hold` or `resolved`.
- `in_progress` goes to `on_hold` or `resolved`.
- `on_hold` goes back to `in_progress`.
- `resolved` goes to `closed`. Reopening to `in_progress` is allowed only in some policy versions, so check your system policy.

Going to `on_hold` needs an `on_hold_reason` of `Awaiting Change`, `Awaiting Caller` or `Awaiting Problem`. Going to `resolved` needs a `resolution_code` and `resolution_notes` of at most 2000 characters.

Resolved incidents auto-close after 72 hours. Whether manual closure is allowed differs, for example only for a Manager, so check your system policy.

Agents and managers have full CRUD on incidents, and a manager can reassign. A reporter may only view and update incidents they submitted.

## Defaults and field meanings
- Priority is Impact times Urgency. For high, medium and low urgency, high impact gives critical, high and moderate. Medium impact gives high, moderate and low. Low impact gives moderate, low and planning.
- Always pass the matrix value, because the tool defaults priority to `planning` whatever the impact and urgency.
- Omitted fields default to status new, category inquiry-help, impact low and urgency low. Mandatory inputs and defaults such as `channel` (default chat), `category` and `opened_by` differ between policy versions. Check your system policy.
- `resolution_code` must be one of: Duplicate, Known Error, No resolution provided, Resolved By Caller, Resolved By Problem, Resolved By Change, Solution Provided, Workaround Provided, User error.
- The assignee must be an active agent or manager and a member of the given `assignment_group`.
- Some policy versions map work to teams: hardware to field support, software and infrastructure to the infra team, setups and configuration to IT support, and general or unclear work to the service desk. Check your system policy.
- Notification types are report, update, alert, reminder, solution_proposal and other.

## Usual follow-ups
- After creation, search knowledge and link matches as `suggested` (see itsm-knowledge). Link affected CIs only if `in_use` or `maintenance` (see itsm-services-and-cis).
- The SLA follows priority. Some versions require an incident SLA record for every prioritized incident, reset or swapped when priority changes. Check your system policy.
- On hold with one of the three reasons, set the incident SLA `stage` to `paused`. Resume it on return to in_progress.
- If an SLA is breached, set escalation on the incident and notify the Manager. The incident tools have no escalation field, and some versions record it as worknotes "Escalated". Check your system policy.
- Before closing, linked dependencies must be satisfied, for example a related change request closed.

## Procedure
1. First, identify the signed-in user and role with `itsm__get_user` or `itsm__list_users`. Resolve caller, group and assignee by lookup, never by guessing IDs.
2. To create, compute priority from the matrix. Then call `itsm__create_incident` with caller, short_description, impact, urgency, priority and any given service, offering, CI, category or channel.
3. To assign, call `itsm__find_group_by_name`, then `itsm__list_group_members`, then `itsm__get_user` to check active and role. After that, call `itsm__update_incident` with `assigned_to` and `assignment_group`.
4. To hold or resolve, call `itsm__update_incident` with status and required fields. Then update the incident SLA with `itsm__find_incident_slas` and `itsm__update_incident_sla_details`.
5. For parent and child, verify both incidents exist. Then call `itsm__add_child_incident` or `itsm__add_child_incidents`.
6. To notify, call `itsm__send_notification` with incident_id, recipient email, type, subject and message.

## Check before reporting
- Priority matches the matrix, and the target state's required fields are set.
- The assignee is active, an agent or manager, and in the group.
- Every update call changed something, because update tools error on identical values.
- Return the incident number and final state.

If this conflicts with the system policy in your instructions, the policy wins.
