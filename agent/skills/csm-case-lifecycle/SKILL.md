---
name: csm-case-lifecycle
description: "Use this skill to create, update, assign, transfer, resolve, close or cancel customer cases, and to handle case contacts, interactions and notifications."
---
# Customer Case Lifecycle

## Covers
This skill covers registering a case for a contact and setting its channel, priority and product. It also covers moving the case through states, assigning or reassigning it to a group or agent, logging interactions and sending case notifications.

For SLA and escalation, see csm-sla-escalation. For knowledge linking, see csm-knowledge. For entitlement and installed-product checks, see csm-products-entitlements.

## Notes
- The reporting person is a portal user. Find their contact with `csm__find_contact_by_portal_user` to get the account.

## Lifecycle and states
A case moves between states along fixed paths:
- From `new`, it can move to `in_progress`, `pending` or `resolved`.
- From `in_progress`, it can move to `pending` or `resolved`.
- From `pending`, it can move to `in_progress` or `resolved`.
- From `resolved`, it can move to `closed`. Whether a resolved case may go back to `new` as a reopen differs, so check your system policy.
- `canceled` is used for an invalid case.

A case is never closed directly. First move it to `resolved`, then to `closed` in a separate update. Set closed_on when closing.

Act as admin by default. Agents create and update cases, interactions, assignment, state and resolution. Managers can also reassign across groups, escalate and override priority. Users may only view or update cases they own, cases assigned to them, or cases whose assigned group they belong to.

## Defaults and field meanings
- If no priority is given, use `moderate`. The allowed values are `critical`, `high`, `moderate` and `low`. A new case starts in state `new`.
- The channel applies to both cases and interactions. Its values are `web`, `email`, `phone`, `chat`, `social`, `alert` and `community`. Use the channel the customer contacted you through.
- The short_description must be 30 to 120 characters. A good pattern is "Product: <product name>, Issue: <...> is not working as expected."
- The assigned_to user must have role agent or manager and must be active. If assignment_group_id is set, the user must also be a member of that group.
- Any value outside the enums is rejected with INVALID_ENUM_VALUE.

## Usual follow-ups
- On creation, verify that the contact and the product or installed product belong to the account. Then verify the entitlement (csm-products-entitlements). If asked to investigate, also search knowledge (csm-knowledge).
- When a case moves to `in_progress`, align the matching SLA (csm-sla-escalation). When it moves to `pending`, pause the SLAs whose definition has pause_on_pending.
- If you close a case and no relevant knowledge exists, create a knowledge article and link it to the case (csm-knowledge).
- Send notifications to the contact's portal user email, from `csm__list_users` with user_id set to contact.portal_user_id.

## Procedure
To create a case:
1. Find the reporting user. Then find the contact with `csm__find_contact_by_portal_user`, and confirm contact.account_id.
2. Find the product with `csm__find_product`, which must have lifecycle_state `active`. If an installed product is involved, find it with `csm__find_installed_product_by_serial`. Confirm that the account and product match.
3. Check the entitlement for that account and product.
4. Call `csm__create_new_case` with account_id, contact_id, product_id, installed_product_id, channel, priority (default `moderate`), state `new` and short_description.

To assign or transfer a case:
1. Find the group with `csm__find_user_group`. Then find the user and run `csm__check_user_membership`.
2. If the user is inactive or not a member, policies differ on whether to activate or add them (`csm__update_user_details`, `csm__add_new_group_member`) or to stop and explain. Check your system policy.
3. Call `csm__set_case_assignment_group`, and then call `csm__assign_case_to_user`.

To close a case, first call `csm__update_case` with state `resolved`. Then call `csm__update_case` again with state `closed` and closed_on.

## Check before reporting
- The transition is allowed from the current state, and the case was not closed directly.
- The contact, account, product and installed product are consistent with each other.
- The assignee has role agent or manager, is active and is in the group.
- Every enum value is valid, and free text is 30 to 120 characters.
- The required follow-ups for SLA, knowledge and notification are done.

If this conflicts with the system policy in your instructions, the policy wins.
