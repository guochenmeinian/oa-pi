---
name: itsm-problems-changes
description: "ITSM problem records for recurring or major incidents, with root cause, workaround and closure, and change requests with creation, states, approval, closure and mapping to incidents or problems."
---
# Problems and change requests

## Covers
Opening a problem for a recurring incident pattern or a major incident, linking its incidents, and recording root cause, workaround and fix. Also creating and progressing change requests, and mapping changes to the incidents or problems they affect or fix.

## Notes
- Map a change with `itsm__map_change_request`, giving the change_id plus an incident_id, a problem_id or both.
- `itsm__delete_change_request_mappings` needs at least one filter, and all filters must match.
- List a problem's incidents with the `problem` filter of `itsm__list_incidents`.

## Lifecycle and states
- Problem states are `new`, `assess`, `root_cause`, `fix_in_progress`, `resolved` and `closed`. New problems start as `new`.
- When a workaround is found, fill `workaround` and set `fix_in_progress`.
- A problem may be `closed` only after the permanent fix was implemented through a linked `normal` or `emergency` change.
- Change states are `new`, `assess`, `authorize`, `scheduled`, `implement`, `review`, `closed` and `canceled`. New changes start as `new`.
- There are three change types. A `standard` change is pre-approved and low risk. A `normal` change needs planning and approval. An `emergency` change gets an immediate CAB approval override.
- The change tools have no type field. `cab_required` is the related flag.
- Some policy versions add a full transition map with gates. Approval comes before `scheduled`, except for standard changes. Implementation and rollback plans are documented, and risk and impact set. Closing needs close_code and close_notes. Rework goes from `review` back to `implement`. Check your system policy.
- Managers approve or reject changes. Agents and managers have CRUD on problems and changes, but agents cannot bypass approvals.

## Defaults and field meanings
- Problem priority is Impact times Urgency, with the incident matrix. For high, medium and low urgency, high impact gives critical, high and moderate. Medium impact gives high, moderate and low. Low impact gives moderate, low and planning.
- One policy version gives low and low a priority of low, and defaults impact and urgency to medium and category to network. Check your system policy.
- `itsm__create_problem` requires problem_statement, status, impact, urgency and priority. Categories are network, software, hardware and database.
- `itsm__create_change` requires short_description, status, impact, risk and priority. Priority is critical, high, moderate or low. Text fields are limited to 120 characters.
- Change categories are network, software, hardware, documentation, system_software, application_software, service, telecom and other.
- The `close_code` values are successful, successful_with_issues and unsuccessful.
- Change priority from Impact times Risk, and other defaults, appear only in some versions. Check your system policy.
- Pass status `new` on create, unless the request or policy says otherwise.

## Usual follow-ups
- Link every affected incident to the problem by setting each incident's `problem`.
- Publish the `workaround` notes to all linked incidents, for example as worknotes, and to relevant knowledge articles (see itsm-knowledge).
- Map the fixing change to the problem with `itsm__map_change_request`. Map impacted incidents too, for traceability.
- An incident cannot be closed while a related change request is not closed. Check the mappings to confirm.

## Procedure
1. First, confirm the signed-in user's role. Look up incidents, groups, assignees, services and CIs by name or number.
2. To open a problem, compute priority from the matrix. Call `itsm__create_problem` with status new, plus original_task if one incident triggered it. Then find each affected incident with `itsm__list_incidents` filters and set its `problem` with `itsm__update_incident`.
3. For a workaround, call `itsm__update_problem` with `workaround` and status `fix_in_progress`. Then copy the notes to incidents and articles.
4. For a change, call `itsm__create_change` with the required fields. Then progress it with `itsm__update_change` one state at a time, following the allowed transitions.
5. To link, call `itsm__map_change_request`. Verify with `itsm__find_change_request_mappings_for_problem` or `itsm__find_change_request_mappings_for_incident`.
6. To close a problem, first confirm a linked normal or emergency change is implemented or closed. Then call `itsm__update_problem` with status `closed`.

## Check before reporting
- Priority matches the matrix, required fields are present, and text is within length limits.
- All affected incidents are linked, and mappings exist for the fixing changes.
- No state was skipped that the policy forbids.
- Report problem and change numbers and final states.

If this conflicts with the system policy in your instructions, the policy wins.
