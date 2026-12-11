---
name: calendar-events
description: "Use this skill to create, copy, move, update, cancel or delete calendar events, including recurring instances, attendees, reminders, timezones, event types and free/busy scheduling."
---
# Calendar events

## Covers
This skill covers scheduling, copying, moving, rescheduling and deleting events. It also covers attendees, reminders, color, visibility, event type, single occurrences of a recurring series and finding free time.

## Lifecycle and states
- An event's status is `confirmed`, `tentative` or `cancelled`. `confirmed` is the default and blocks time. Only confirmed, opaque events count as busy in free/busy.
- Setting status to `cancelled` keeps the record. By contrast, `calendar__delete_event` is permanent and irreversible.
- `calendar__move_event` transfers the event to `destination` and removes it from the source. The id may change, so use the id in the response afterwards.
- `calendar__update_event` is a full replacement, so omitted optional fields are reset to null or defaults. Prefer `calendar__patch_event` for changing a few fields. If you must use update, first get the event, then resend every field you want to keep.

## Defaults and field meanings
- Timed events take `{dateTime, timeZone}` for start and end, with RFC3339 dateTime including an offset and an IANA zone like "America/New_York". All-day events take `{date: "YYYY-MM-DD"}`, and the end date is exclusive.
- When the request names a timezone, put it in both start and end. When it does not, use the calendar's timeZone from `calendar__get_calendar`, or the user's `timezone` setting from `calendar__get_settings`.
- eventType is `default`, `outOfOffice`, `focusTime`, `workingLocation` or `birthday`. Set the matching properties object (focusTimeProperties, outOfOfficeProperties, workingLocationProperties, birthdayProperties) only for its own type.
- visibility is `default` (the calendar's setting), `public`, `private` or `confidential`. transparency is `opaque` (busy) or `transparent` (free).
- For reminders, `{useDefault: true}` uses the defaultReminders of the calendar list entry. For custom reminders, set `useDefault: false` and add `overrides`, each with a method and minutes.
- source is `{title, url}` of where the event came from.
- sendUpdates is `all`, `externalOnly` or `none`. Use what the request implies. If it says to notify guests, use `all`.
- `calendar__import_event` makes a private copy and keeps a given iCalUID. Non-default event types may be converted to `default`.

## Usual follow-ups
- To copy an event, get the source event, then create a new one in the target calendar. Carry over summary, description, location, start and end with timeZone, recurrence, attendees, reminders, colorId, visibility, transparency, status, eventType with its properties, source, extendedProperties, conferenceData, attachments and the guestsCan* flags. Apply any change the request asks for. Do not copy id, etag or system timestamps. The original stays unless the request says to move it.
- To change one occurrence, find it with `calendar__get_event_instances` (timeMin and timeMax need an offset) and patch that instance id. To change all, patch the parent. To cancel one occurrence, patch that instance with status `cancelled`.
- When scheduling with others, query free/busy for all participants' calendars before choosing a slot.

## Procedure
1. Resolve each identifier once. Get the calendar from `calendar__get_calendar_list` or use `primary`. Find the event with `calendar__list_events` using q and a time window. Resolve people with `calendar__get_user_by_email`. Reuse returned ids and never guess.
2. For new meetings with guests, check `calendar__query_freebusy` over the wanted window.
3. Create with `calendar__create_event` (calendarId, start, end and requested fields). Copy as above, and move with `calendar__move_event`.
4. Modify with `calendar__patch_event`. For attendees, send the full new list: existing ones, plus added, minus removed.
5. Delete with `calendar__delete_event` only when the request asks to delete or remove.
6. Finally, re-read with `calendar__get_event` or a list call to confirm the result.

## Check before reporting
- The calendar and event id are correct, including the new id after a move.
- The times and timezone match the request, and the end is after the start.
- The attendee list is complete, and no fields were lost by a full update.
- The eventType and its properties are consistent, and colorId is between 1 and 11.

If this conflicts with the system policy in your instructions, the policy wins.
