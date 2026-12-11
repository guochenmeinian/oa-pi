---
name: calendar-calendars-and-sharing
description: "Use this skill to create, rename, clear, hide or delete calendars, to manage calendar list entries such as color, hidden, selected and reminders, and to handle ACL sharing roles, watch channels and user settings."
---
# Calendars, calendar list and sharing

## Covers
This skill covers calendars themselves rather than single events. That means creating a secondary calendar, changing its title, description or timezone, and archiving, hiding, clearing or deleting it. It also covers adding a shared calendar to a user's list and customizing it, sharing a calendar and changing or revoking access, watch channels for change notifications, and reading user settings.

## Lifecycle and states
- The primary calendar cannot be created, deleted or removed from the list, and its primary status cannot change. To empty it, use `calendar__clear_calendar`.
- Deleting works on secondary calendars only. It deletes all their events and is irreversible.
- Clearing removes all events but keeps the metadata.
- Removing from the list soft-deletes the user's entry only. The calendar and events stay, and it can be re-added.
- Setting `hidden=true` keeps the entry but hides it, and the server forces selected to false. Setting `hidden=false` forces selected to true.
- There is no separate archive tool. Choose hiding, removing from the list or deleting by what the request and policy describe, and prefer the non-destructive option when unclear.
- ACL roles go from least to most access. `freeBusyReader` sees busy times only. `reader` sees event details. `writer` edits events. `owner` can also manage sharing. When showDeleted is set, deleted rules appear with role "none".

## Defaults and field meanings
- `calendar__patch_calendar`, `calendar__update_calendar_in_list` and `calendar__patch_acl_rule` change only the fields you give. By contrast, `calendar__replace_calendar_in_list` resets every omitted field to null or its default, and `calendar__update_acl_rule` replaces the whole rule. Use patch unless a full replacement is asked for.
- colorId uses the calendar palette, 1 to 24 from `calendar__get_colors`. To set hex backgroundColor and foregroundColor, pass `colorRgbFormat=true`, and colorId is then ignored.
- summaryOverride renames the calendar for this user only. By contrast, summary on the calendar renames it for everyone.
- hidden and selected cannot be null. add_calendar_to_list defaults to hidden=false and selected=true.
- Inserting, updating or patching an ACL rule sends notifications by default (`sendNotifications` true). Set it to false only if asked.
- A watch channel needs a unique `id`, an `address` that is an HTTPS URL, and `type` "web_hook". A `token` is optional. To set a lifetime, use `params: {"ttl": "<seconds as integer string>"}`, for example "3600". Settings channels expire within 24 hours at most.
- The calendar list filter minAccessRole takes `freeBusyReader`, `reader`, `writer` or `owner`. It cannot be combined with syncToken.

## Usual follow-ups
- After creating a calendar for a user, set any requested list display, such as color or reminders, with `calendar__update_calendar_in_list`.
- To share with someone, first resolve them with `calendar__get_user_by_email`. Then check `calendar__list_acl_rules` for an existing rule. If one exists, patch that rule's role instead of inserting a duplicate.
- To revoke access, call `calendar__delete_acl_rule` with the ruleId you found.

## Procedure
1. Resolve each id once. Find the calendar via `calendar__get_calendar_list` by summary or summaryOverride, using showHidden or showDeleted if needed. Resolve people via `calendar__get_user_by_email` and rules via `calendar__list_acl_rules`.
2. For calendar metadata, use `calendar__create_calendar`, where summary is required, or `calendar__patch_calendar`.
3. For the user-side display, use `calendar__add_calendar_to_list` if the calendar is not yet in the list. Otherwise use `calendar__update_calendar_in_list`.
4. For sharing, use `calendar__insert_acl_rule` with a scope and role, `calendar__patch_acl_rule` or `calendar__delete_acl_rule`.
5. For removal, hide, or use `calendar__remove_calendar_from_list`, `calendar__clear_calendar` or `calendar__delete_calendar`, exactly as requested. Never do this on primary where forbidden.
6. For watches, call the matching watch tool with a new, unique channel id.
7. Finally, re-read the calendar, list entry or ACL rule to confirm the result.

## Check before reporting
- The calendar id is right, and the primary calendar was not deleted or removed.
- The shared and per-user fields were used correctly, meaning summary versus summaryOverride.
- The ACL role and scope are as requested, and there are no duplicate rules.
- colorRgbFormat is set when hex colors are used, and the hidden and selected coupling behaved as expected.
- The watch ttl is a string of integer seconds.

If this conflicts with the system policy in your instructions, the policy wins.
