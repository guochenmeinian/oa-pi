---
description: "Calendar, built on the Google Calendar API. Holds calendars and each person's calendar list, events and meetings with their attendees, reminders and recurring instances, free and busy times, calendar sharing rules (ACL) and user settings."
---
This is the calendar system, built on the Google Calendar API. Times use RFC 3339. Check the calendar's time zone before you create or move an event.

## Data model

Each line is one kind of record with its main fields. `field → record` means the field holds the id of that record. People may name a record by any of its fields, not only by its name.

- `user`: email, name, given_name, family_name, timezone, is_active. A person's calendar address can differ from their address in other systems, for example jane.doe12@… instead of jane.doe@….
- `calendar`: id (a UUID, or the keyword `primary` for the signed-in person's own calendar), owner user, summary, description, location, time_zone (IANA, UTC by default), conference properties.
- Calendar list entry: one person's view of a calendar, with summary_override, color_id, background_color, foreground_color, hidden, selected, default_reminders and notification_settings. Changing it changes nothing for other people.
- `acl` rule: calendar → calendar, scope (type and value, such as user and an email), role.
- `event`: calendar → calendar, summary, description, location, start, end (each with a time zone), recurrence, status, visibility, transparency, color_id, eventType, organizer, attendees, reminders, conference data, attachments, guestsCan… flags, iCalUID, sequence. An event lives in exactly one calendar.
- A recurring series is one parent event whose recurrence holds RRULE, EXRULE, RDATE and EXDATE lines. Each instance has its own id and an originalStartTime.
- `attendee`: event → event, email (a user), displayName, optional, responseStatus, comment.
- `reminder`: event → event, method, minutes, use_default.
- `setting`: user → user, id (such as timezone), value.
- Colors: an event's color_id is "1" to "11", from the event palette. A calendar's color_id uses a different palette, "1" to "24".

## Lookups

- Find a person with `calendar__get_user_by_email`. An address that is not a calendar user creates a new user when you invite it, so confirm every attendee first. If an address is not found, look for the person among the attendees of existing events before you decide.
- `calendar__list_events` searches with q and filters on timeMin, timeMax, eventTypes, singleEvents and iCalUID. `calendar__get_event_instances` expands a recurring series.
