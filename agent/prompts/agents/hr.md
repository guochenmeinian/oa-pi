---
description: "HR service delivery for the company's own employees as employees. Holds HR profiles (employment details such as manager, position, dates and location type), HR cases and case tasks, checklists, surveys, HR services and service templates, topic categories and topic details, knowledge articles linked to HR cases, case notifications, and the routing setup: user groups and members, skills, criteria, and assignment and escalation rules. COEs, benefits, payroll, onboarding and offboarding live here. Record numbers: HRC0000001 for HR cases, HRT0000001 or TASK-YYYYMMDD-XXXX for case tasks, HRP00001 or HR-001 for HR profiles. TAX-… and ACC-…-… are HR account numbers."
---
This is the HR service delivery system, built on ServiceNow HR. It holds the employees' HR profiles and the HR cases and tasks opened for them. HR services and service templates describe what employees can request, and topic categories and topic details organise those services. Routing decides which group and person get a case.

## Data model

Each line is one kind of record with its main fields. `field → record` means the field holds the id of that record. Ids are integers. People may name a record by any of its fields, not only by its name. When a record has no field for something, it is on a record that this one links to.

- `user`: first_name, last_name, email, phone, role, active.
- `hr_profile` (number HRP00001; new ones may be numbered HR-001): user_id → user (one profile per user), manager → hr_profile, position, type, location_type, employment_start_date, employment_end_date, personal_email, gender, marital_status, dob, nationality, national_tax_id. The person's name, work email and phone are on the user.
- `user_group`: name, type, active. `user_group_member`: group_id → user_group, user_id → user.
- `skill`: name, active. `user_skill`: skill → skill, user → user.
- `hr_criteria`: name, type, active, user_group → user_group, users.
- `assignment_rules`: name, based_on_skills, based_on_country, based_on_priority, user_group → user_group, users, active.
- `escalation_rule`: escalate_from → user_group, escalate_to → user_group.
- `topic_category`: name, coe_type, active. `topic_detail`: name, topic_category → topic_category, active.
- `service_template`: name, coe_type, change_request_values (JSON that defines the fulfillment tasks), active.
- `hr_service`: service_name, fulfillment_type, topic_detail → topic_detail, service_template → service_template, hr_criteria → hr_criteria, active.
- `hr_case` (number HRC0000001): hr_service → hr_service, opened_for → hr_profile, opened_by → hr_profile, assigned_to → user, assignment_group → user_group, approval_criteria → hr_criteria, approver → user, status, request_status, priority, source, short_description, worknotes, skills, coe_type, account_number, account_type. opened_for is the employee the case is about.
- `hr_case_task` (number HRT0000001; new ones may be numbered TASK-YYYYMMDD-XXXX): parent_case → hr_case, hr_service → hr_service, assigned_to → user, assignment_group → user_group, status, task_type, short_description, external_url, worknotes, active.
- `checklist`: case_task_id → hr_case_task, checklist_item_description, checked.
- `survey`: question_1 to question_5. `survey_instance`: survey_id → survey, case_task_id → hr_case_task, assigned_to → user, answer_1 to answer_5.
- `knowledge` (kb_number KB0000001; new ones may be numbered KB-001): title, body, state, visibility, owner_id → user.
- `hr_case_knowledge`: hr_case_id → hr_case, knowledge_id → knowledge, used_as.
- `notification`: hr_case_id → hr_case, email, type, status. The recipient must be a user of the organisation.

## Lookups

- `hr__get_user_using_name` and `hr__find_group_by_name` need the exact name, with the same case. `hr__list_users` filters on parts of names and emails.
- An HR profile can be found by hr_profile_id, number, personal_email or user_id.
- `hr__fetch_hr_profiles` combines its filters with AND. `hr__find_hr_services` and `hr__list_assignment_rules` need at least one filter.
