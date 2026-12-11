---
name: itsm-users-groups
description: "ITSM users, user groups and their members, and locations: creating, updating, activating or deactivating them, changing a user's details or location, and adding or removing group members."
---
# Users, Groups, Members and Locations

## Covers
This skill covers the people and places in the ITSM system. That means creating and updating users, including their role, contact details, location and active flag. It also covers creating and updating user groups, adding or removing their members, and creating or updating locations.

## Lifecycle and states
- Users, groups and locations each have an active flag. Deactivate by setting it to false. Do not recreate a record that already exists.
- An admin has full access to users, groups and locations. Other roles cannot change them unless your system policy says so.

## Defaults and field meanings
- `itsm__add_new_user` requires first_name, last_name, email, phone, role and active. Email and phone are unique, and phone uses the format +1-415-555-0101. Role is `admin`, `manager`, `agent` or `reporter`. user_id and user_name are generated.
- Group types are IT Support, Service Desk, Field Support Technicians and Infrastructure Problem Team. `itsm__add_new_group_member` fails if the user is already a member.
- `itsm__add_location` requires a unique name, a city and a country. active defaults to true.
- All update tools reject a call where nothing changes, so read the record first.

## Usual follow-ups
- Before you deactivate a user, check their open assignments with `itsm__get_incidents_assigned_to`, `itsm__get_changes_assigned_to` and `itsm__get_problems_assigned_to`. Assignees must be active users, so the request may need those records moved.
- Configuration items also point to an owner and a location. When people or a site move, the request may cover their CIs too. Those are changed with the itsm-services-and-cis tools.

## Procedure
1. Confirm that the signed-in user's role allows the write.
2. Resolve each user, group and location by lookup. If several records match, list them and stop.
3. Before you create a user, a group or a location, check that it does not exist yet, and that its unique fields are free.
4. Make the change with the matching tool. Set only the fields the request asks for, plus required ones.

## Check before reporting
- Look up every changed record again, and compare it with the request.
- No duplicate users, groups, members or locations were created, and every id came from a lookup.

If this conflicts with the system policy in your instructions, the policy wins.
