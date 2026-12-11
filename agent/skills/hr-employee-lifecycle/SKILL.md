---
name: hr-employee-lifecycle
description: "Employee users and HR profiles, covering onboarding, single or bulk offboarding, transfers of manager, position or location, leave and other approval-based changes, and PII-sensitive profile updates."
---
# HR Employee Lifecycle

## Covers
This skill covers creating or updating system users and onboarding an HR profile. It also covers changing employment attributes such as type, manager, position, location type and dates. Offboarding one or many employees belongs here, as do leave and other changes that need approval. Finally, it explains how to handle PII fields safely.

## Notes
- Changes that need authorization go through an HR case with an approval, as described in hr-case-lifecycle.

## Lifecycle and states
- To onboard, the user must exist and have no profile. The personal_email and national_tax_id must be unique.
- An employee is active while employment_end_date is empty.
- Offboarding sets employment_end_date to today. It is idempotent. Bulk offboarding skips profiles that are already offboarded, and it never offboards the caller.
- Leave and time off are handled as a case that needs approval. The case goes to awaiting_approval, and then a manager or admin approves or rejects it.
- Some versions have an employment status of on_leave or terminated. Check your system policy, but use only the tool's enum values.

Roles decide who may change what:
- An admin manages users and roles.
- An agent views and updates non-sensitive profile fields only. An agent cannot change core user data such as login or role.
- A manager has agent rights but cannot make config or role changes.
- An employee only sees their own profile, where hr_profile_id matches their own user.
- Employee self-updates are limited to fields such as address and phone. Everything else goes through an HR case or an approved request. Check your system policy.

## Defaults and field meanings
- The tool enum for user.role is admin, agent, manager and employee. Policy variants name the roles administrator, hr_manager, hr_specialist and employee. Map these to the tool enum.
- The values for profile.type are full-time, part-time and contractor.
- The values for location_type are Hotdesk, Office Based and Remote.
- The values for position are Software Engineer, QA, Manager, HR, IT Support, Administration and Sales.
- The values for gender are Male, Female and Other.
- The values for marital_status are Single, Married and Divorced.
- The values for nationality are US, GB, CA, IN, DE, FR, JP, CN, AU and BR.
- Dates use ISO format (YYYY-MM-DD).
- The `manager` field must reference an active record. The same applies to department where it is present.
- PII fields such as national_tax_id, bank account and health record ids are encrypted. Agents see them masked and read-only. An admin may modify PII only for data correction or bulk migration under audited procedures. The system audit-logs every PII read and write.
- Never output PII such as tax id, bank account or dob in chat or email, even if authorized.

## Usual follow-ups
- After a transfer, verify that the new manager is active and that the profile reflects the change.
- After offboarding, report the end date that was set. Do not change other records unless the request asks.
- If a new hire has no user yet, create the user first and then the profile.

## Procedure
1. First, identify the person with `hr__get_user_using_email` or `hr__get_user_using_name`, and then call `hr__get_users_hr_profile`. If several people or none match, stop and state why.
2. Next, check that the caller's role allows the change and that the subject is in scope. Employees may act on themselves only.
3. To onboard, call `hr__add_new_user` if needed. Then call `hr__onboard_new_hr_profile` with the user_id and only the given fields.
4. For a transfer or update, resolve the new manager's id by lookup and confirm the manager is active. Then call `hr__update_hr_profile` with only the changed fields.
5. To offboard one person, call `hr__offboard_hr_profile`. To offboard many, first check the match set with `hr__fetch_hr_profiles`. Then call `hr__offboard_hr_profiles` with the exact filters requested.
6. For role, contact or active changes on the account, use `hr__update_user_details`.

## Check before reporting
- The person is correct and verified by lookup, with no fabricated ids.
- Only the requested fields changed, and enum values are exact.
- The manager reference is active.
- The reply contains no PII.
- Role restrictions were respected. If the change was not allowed, halt and cite the policy rule.

If this conflicts with the system policy in your instructions, the policy wins.
