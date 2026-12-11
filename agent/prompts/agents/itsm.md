---
description: "IT service management for the company's own IT. Holds incidents and child incidents, incident templates, problems, change requests and the mappings between them, configuration items (the company's devices and assets, with an owner and a location), IT services and service offerings, SLA definitions and incident SLAs, knowledge articles linked to incidents, and incident notifications. It also has its own users, groups and locations, for the people and offices behind the IT records. Record numbers and ids: INC-000001 or INC_001 for incidents, PRB0000001 for problems, CHG0000001 for changes, KB0000001 for knowledge articles, and USER_001, GROUP_001, LOC_001, CI_001, SVC_001, SVCOFF_001, TMPL_001 and SLA_001 for the other records."
---
This is the IT service management system, built on ServiceNow ITSM. It records what goes wrong with the company's IT (incidents and problems), what is changed (change requests), and what the IT consists of (services, offerings and configuration items).

## Data model

Each line is one kind of record with its main fields. `field → record` means the field holds the id of that record. Ids are strings such as USER_001. People may name a record by any of its fields, not only by its name. When a record has no field for something, it is on a record that this one links to.

- `users` (USER_001): user_name, first_name, last_name, email, phone, role, location_id → location, active.
- `user_group` (GROUP_001): name, type, email, description, manager_id → users, active. `user_group_member` (MEM_001): group_id → user_group, user_id → users.
- `location` (LOC_001): name, plot_no, street, city, state, country, active.
- `service` (SVC_001): name, owned_by → users, used_for, status, service_classification, business_criticality, description. The name is unique.
- `service_offering` (SVCOFF_001): name, business_service → service, owned_by → users, used_for, status, service_classification, business_criticality. The name is unique.
- `configuration_item` (CI_001): name, serial_number, owner_id → users, location_id → location, status, cost.
- `incident` (id INC_001, number INC-000001): short_description, description, caller_id → users, assigned_to → users, assignment_group → user_group, resolved_by → users, service → service, service_offering → service_offering, configuration_item → configuration_item, problem → problem, change_request → change, caused_by_change → change, incident_template → incident_template, parent_incident → incident, channel, contact_type, status, category, impact, urgency, priority, on_hold_reason, worknotes, resolution_code, resolution_notes, close_notes.
- `child_incident` (CINC_001): parent_incident → incident, child_incident → incident.
- `incident_affected_cis` (TASKCI_001): incident_id → incident, configuration_item → configuration_item. An incident's own configuration_item field holds only one CI. This record lists every affected CI.
- `incident_template` (TMPL_001): name, active, and the fields it fills in: caller_id, channel, short_description, category, impact, urgency, priority, configuration_item, service, service_offering.
- `problem` (id PRB_001, number PRB0000001): problem_statement, short_description, opened_by → users, assigned_to → users, assignment_group → user_group, original_task → incident, service, service_offering, configuration_item, status, category, impact, urgency, priority, workaround, fix_notes, worknotes. Incidents point to their problem through incident.problem.
- `change` (id CHG_001, number CHG0000001): short_description, description, requested_by → users, assigned_to → users, assignment_group → user_group, service, service_offering, configuration_item, status, category, impact, priority, risk, cab_required, implementation_plan, testing_plan, close_code, close_notes.
- `change_request_mapping` (CRM_001): change_id → change, incident_id → incident, problem_id → problem.
- `sla_definition` (SLA_001): name, metric, target_mins, pause_on_pending, applies_to_priority, schedule, active.
- `incident_sla` (TSLA_001): incident_id → incident, sla_def_id → sla_definition, stage, has_breached, start_time, breach_time, completed_time.
- `knowledge` (id KB_001, kb_number KB0000001): title, short_description, body, state, visibility, owner_id → users.
- `incident_knowledge` (IKB_001): incident_id → incident, knowledge_id → knowledge, used_as.
- `notification` (NOTIF_001): incident_id → incident, email, subject, message, type, status.

## Lookups

- `itsm__find_location_by_given_name` and `itsm__find_group_by_name` need the exact name, with the same case. `itsm__find_locations` matches part of a name. `itsm__get_user_using_name` takes a first and a last name and ignores case.
- Incidents, problems and changes can be found by number or by id. Knowledge articles can be identified by knowledge_id or by kb_number, but never both in one call.
