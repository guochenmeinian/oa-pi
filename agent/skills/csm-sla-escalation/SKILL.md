---
name: csm-sla-escalation
description: "Use this skill for SLA definitions and case SLAs, including aligning, pausing, completing and checking breaches, and for escalating cases with the escalation flag, reason and priority."
---
# Case SLAs and Escalation

## Covers
This skill covers service level agreements and escalation. You use it to create or update SLA definitions and to attach the right SLA to a case. You also use it to pause, resume or complete case SLAs and to answer breach questions. Finally, it covers raising or clearing an escalation on a case.

## Notes
- Escalate by writing escalation and escalation_reason with `csm__update_case`. Search escalated cases with `csm__search_cases`.

## Lifecycle and states
- A case SLA's stage is `in_progress`, `paused`, `completed` or `canceled`.
- When a case moves to pending, pause its applicable case SLAs by setting stage `paused`. This applies to SLAs whose definition has pause_on_pending set to true. When the case goes back to in_progress, resume them by setting stage `in_progress`.
- Managers may escalate cases and override priority. Admins manage escalations. Act as admin by default.

## Defaults and field meanings
- metric is `response` or `resolution`. target_mins is the target time in minutes. applies_to_priority is `critical`, `high`, `moderate` or `low`.
- The applicable SLA matches the case priority and is active. It may also vary with the support level and coverage hours of the entitlement.
- If there is no entitlement or SLA for the account and product, no service level commitments are in scope. Internal admin work, such as managing users and groups, has no customer-facing SLA. Knowledge publishing has none either.
- escalation_reason is one of these values:
  - `urgency`.
  - `vip`.
  - `impact`.
  - `breach_risk`, which means SLA breach risk.
  - `customer_request`, which means the customer explicitly asked.
- A free-text escalation justification must be 30 to 120 characters. For example, it can say that the case could not be completed on time or that it exceeds the time limit.

## Usual follow-ups
- When a new case moves to in_progress, align the appropriate SLA to it.
- Escalate when there is SLA breach risk, an explicit customer request, or high business risk or impact.
- When you escalate, set escalation to true and set escalation_reason. Then log the justification in the case notes. No notes tool exists in this tool list, so report it if the justification cannot be recorded.
- Policies differ on two points. One is whether escalation also raises priority, for example by two levels. The other is whether it requires a specific response SLA with no pause on pending. Check your system policy.

## Procedure
To align an SLA when a case starts work:
1. Call `csm__search_cases` to get the priority and state. If the request asks for it, move the case to in_progress with `csm__update_case`.
2. Confirm that an entitlement exists (csm-products-entitlements). If none exists, no SLA is in scope.
3. Call `csm__find_sla_definitions` with applies_to_priority equal to the case priority and active set to true. Add the metric if one is specified.
4. Call `csm__find_case_slas` with the case_id so you do not create duplicates.
5. Call `csm__link_new_case_sla` with case_id, sla_def_id, stage `in_progress` and the given start_time.

To pause SLAs when a case goes pending:
1. Call `csm__find_case_slas` for the case. For each one, check its definition's pause_on_pending.
2. For those that pause, call `csm__update_case_sla_details` with stage `paused`.

To escalate a case:
1. Find the case. Confirm that there is a valid trigger, and pick the escalation_reason.
2. Call `csm__update_case` with escalation set to true and the escalation_reason. Change the priority or SLA only if your policy requires it.

To answer breach questions, call `csm__find_case_slas` with has_breached, stage and case_id. For counts, use `csm__find_stage_wise_breached_case_sla_counts`.

## Check before reporting
- The SLA definition's priority matches the case priority, and the definition is active.
- There are no duplicate case_sla rows.
- For pending cases, the pausable SLAs are paused.
- The escalation flag and reason are both set, and the reason is a valid enum value.

If this conflicts with the system policy in your instructions, the policy wins.
