---
description: "Customer service management, organised around accounts. Holds accounts and their contacts, customer cases, interactions, products and installed products (the equipment of an account, with serial numbers, warranties and a location), contracts, entitlements, SLA definitions and case SLAs, knowledge articles and case notifications. It also has its own users, groups and locations: each contact of an account is a user here, and users and installed products each sit at a location. Record numbers: CS-0000001 for cases, KB-0000001 for knowledge articles."
---
This is the customer service management system, built on ServiceNow CSM. Most records hang off an account: its contacts, its cases, its installed products, its contracts and entitlements.

## Data model

Each line is one kind of record with its main fields. `field → record` means the field holds the id of that record. Ids are integers. People may name a record by any of its fields, not only by its name. When a record has no field for something, it is on a record that this one links to.

- `account`: name, account_type, email_domain, active.
- `contact`: account_id → account, portal_user_id → user, is_primary, active. A contact has no name, email, phone or location of its own. Those are on its user.
- `user`: first_name, last_name, email, phone, role, location_id → location, active. Customers who use the portal have role customer. Agents, managers and admins are users too.
- `user_group`: name, type, active. `user_group_member`: group_id → user_group, user_id → user.
- `location`: name, plot_no, street, city, country, active.
- `product`: name, category, product_price, lifecycle_state.
- `installed_product`: account_id → account, product_id → product, location_id → location, serial_number, status, warranty_end. An account, product and serial number together are unique.
- `contract`: account_id → account, contract_type, status, contract_price, start_date, end_date.
- `entitlement`: account_id → account, product_id → product, contract_id → contract, support_level, coverage_hours, max_cases_per_month, active. An empty product_id means the entitlement covers the whole account. A max_cases_per_month of 0 means unlimited.
- `customer_case` (number CS-0000001): account_id → account, contact_id → contact, product_id → product, installed_product_id → installed_product, assignment_group_id → user_group, assigned_to → user, channel, priority, state, short_description, escalation, escalation_reason, reopen_count, closed_on. Escalation is only these two fields. There is no separate escalation record.
- `interaction`: account_id → account, contact_id → contact, case_id → customer_case, interacted_user → user, channel, status, started_at, ended_at. Every link is optional.
- `sla_definition`: name, metric, target_mins, pause_on_pending, applies_to_priority, active.
- `case_sla`: case_id → customer_case, sla_def_id → sla_definition, stage, start_time, breach_time, has_breached, completed_time.
- `knowledge` (kb_number KB-0000001, generated on create): title, body, state, visibility, product_id → product, owner_id → user.
- `case_knowledge`: case_id → customer_case, knowledge_id → knowledge, used_as. A case and an article can be linked only once.
- `notification`: case_id → customer_case, knowledge_id → knowledge (optional), email, type, status.

## Lookups

- `csm__find_user`, `csm__find_account`, `csm__find_location`, `csm__find_product` and `csm__find_user_group` need the exact name. The list and find…s tools filter on fields and match more loosely.
- `csm__retrieve_knowledge` searches the title and body with search_text.
