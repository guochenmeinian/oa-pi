---
name: itsm-services-and-cis
description: "ITSM services, service offerings and configuration items such as devices and assets, with their owners and locations, and linking CIs to incidents and retiring or replacing them. Users, groups and locations themselves are in itsm-users-groups."
---
# Services and configuration items

## Covers
Registering, updating, retiring and replacing services, service offerings and configuration items (CIs). Also changing a CI's owner, location or status, and linking affected CIs to incidents. Users, groups and locations themselves belong to itsm-users-groups.

## Notes
- Incidents, problems and changes all carry `service`, `service_offering` and `configuration_item`, so `itsm__list_incidents`, `itsm__list_problems` and `itsm__list_changes` can filter by them.

## Lifecycle and states
- CI statuses are `in_stock`, `in_use`, `maintenance`, `retired` and `disposed`. Typically a CI moves back and forth between in_stock, maintenance and in_use, then goes to retired, then disposed.
- Only CIs that are `in_use` or `maintenance` may be linked to active incidents. Never link `retired` or `disposed` CIs.
- Service and offering statuses are `operational`, `non-operational`, `repair_in_progress`, `ready` and `retired`.
- An agent has full CRUD on the CMDB. A manager has CRUD on incidents, problems, changes and knowledge, and read access elsewhere. An admin has full CRUD on all tables. A reporter cannot view or modify the CMDB.

## Defaults and field meanings
- `itsm__register_configuration_item` requires name, owner_id, location_id, serial_number, status and cost. The cost must be zero or more.
- Name and serial number are each unique, and so is the combination of owner, serial and location. Every CI must have an owner.
- The default status when the request gives none differs between policy versions, either in_use or in_stock. Check your system policy.
- For services, `used_for` is production, QA, test or development. `service_classification` is business, technology-management or application. `business_criticality` is critical, somewhat-critical, less-critical or not-critical.
- All update tools reject a call where nothing changes, so read the record first.

## Usual follow-ups
- To retire a CI, service or offering, set its status to `retired`. Then find open incidents referencing it with `itsm__list_incidents` by `configuration_item`, `service` or `service_offering`. Handle them as the request says.
- To replace a CI, first register or locate the replacement (in_use). If the request asks, move incident references to it with `itsm__update_incident`, the affected-CI link, or both. Then set the old CI to the status the request names.

## Procedure
1. First, confirm that the signed-in user's role allows the write.
2. Then resolve every referenced record by lookup: owner, location, parent service and group. If several records match, list them and state the ambiguity.
3. Before creating, check that name, serial number, email and phone are unique.
4. Create or update with the exact tool. Set only fields the request asks for, plus required ones.
5. For incident links, confirm the CI is in_use or maintenance. Then call `itsm__link_affected_ci_to_incident`.

## Check before reporting
- The CI has an owner and a location, and its status allows any incident link.
- No duplicate names or serials were created, and all IDs came from lookups.
- Report the new or changed record ID and key fields.

If this conflicts with the system policy in your instructions, the policy wins.
