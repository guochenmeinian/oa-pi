---
name: csm-users-groups
description: "Use this skill to create, update, activate or deactivate users, to change a user's details or location, to create or update user groups, and to add or remove group members."
---
# Users, Groups and Members

## Covers
This skill covers the people in the CSM system and how they are grouped. That means creating and updating users, including their role, contact details, location and active flag. It also means creating and updating user groups and adding or removing their members. A contact of an account is a user, so changes to a contact's person go through here.

## Lifecycle and states
- A user is active or inactive. Deactivate a user by setting active to false. Do not recreate a user who already exists.
- A group is active or inactive in the same way.
- Only admins create, update or deactivate users, groups and memberships. Agents and managers cannot change them. Act as admin by default, unless your system policy says otherwise.

## Defaults and field meanings
- role is `admin`, `agent`, `manager` or `customer`. Group type is `support`, `backoffice`, `field` or `vendor`.
- `csm__add_new_user` requires first_name, last_name, email, role and active. `csm__add_new_user_group` requires name, type and active.
- location_id must be the id of an existing location. Resolve it by lookup first.
- `csm__remove_group_membership` takes a member_id, or a group_id together with a user_id.

## Usual follow-ups
- Before you deactivate a user, check what is still assigned to them with `csm__get_cases_assigned_to`. Assignees must be active, so the request may need those cases moved.
- An agent assigned to a case must be a member of the case's assignment group. Adding or removing a member can affect that.

## Procedure
1. Resolve each user by name or email, and each group by its exact name. If several records match, list them and stop.
2. For a change that concerns the people of an account, find the account's contacts with `csm__find_contacts`. Each contact's portal_user_id is the user to change.
3. Before you add a member, check with `csm__check_user_membership` that the user is not already in the group.
4. Make the change with the matching tool. Set only the fields the request asks for, plus required ones.

## Check before reporting
- Look up every changed user, group or membership again, and compare it with the request.
- Every location_id, group_id and user_id came from a lookup.

If this conflicts with the system policy in your instructions, the policy wins.
