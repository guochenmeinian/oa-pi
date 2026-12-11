# 种子库数据样例

评测题池 204 道原题（HR 90 / CSM 64 / ITSM 49 / Calendar 1）放进全公司环境后，**全部用同一组 4 个种子库**；
每道题（以及每个对话会话）开始时按这 4 个种子各建一份新库，跑完删掉。区别只在登录的员工（21 名出题员工之一，Karen Watkins 出了 92 道）。

| 系统 | gym 服务 | 种子文件 | 表 | 行数 | 原题里属于这个系统的题 |
|---|---|---|---|---|---|
| HR | `sn-hr-internal` | `data/gym/dbs/hr/dbs/db_1765227945688_occ0a7ed3.sql` | 26 | 1316 | 90 |
| ITSM | `gym-itsm-mcp` | `data/gym/dbs/itsm/dbs/db_1765893060767_9rwtfbbp7.sql` | 24 | 862 | 49 |
| CSM | `sn-csm-server` | `data/gym/dbs/csm/dbs/db_1762254390925_u5icw4thh.sql` | 17 | 10616 | 64 |
| Calendar | `gym-calendar` | `data/gym/dbs/calendar/dbs/db_1764361046464_47vxzhsli.sql` | 17 | 2220 | 1 |

行数按种子文件统计。网页“库”面板里 CSM 每张表最多显示 100 行：CSM 的 gym 服务给不带 LIMIT 的查询自动加了 `LIMIT 100`。

## 同一个员工在四个系统里（Karen Watkins）

```
HR       user      user_id=39          role=admin  active=TRUE  org_id=1
ITSM     users     user_id=USER_039    role=admin  active=TRUE  org_id=ORG_001  location_id=LOC_001
CSM      user      user_id=39          role=admin  active=1     location_id=39
Calendar users     user_id=karen_watkins           timezone=America/Toronto
```

登录方式：HR / ITSM 用 static_token（`x-hr-user-token` / `x-itsm-user-token`），CSM 用邮箱（`x-user-email`），Calendar 用 static_token（`x-access-token`）。下面的 token 都截断了。

## HR（`sn-hr-internal`，26 张表，1316 行）

### user_skill — 335 行
列：`user_skill_id`, `skill`, `user`, `org_id`, `created_at`, `updated_at`
```
{"user_skill_id": 1, "skill": 1, "user": 32, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"user_skill_id": 2, "skill": 2, "user": 32, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### hr_case_task — 149 行
列：`hr_case_task_id`, `number`, `status`, `assigned_to`, `assignment_group`, `short_description`, `task_type`, `hr_service`, `external_url`, `worknotes`, `active`, `parent_case`, `org_id`, `created_at`, `updated_at`
```
{"hr_case_task_id": 1, "number": "HRT0001000", "status": "draft", "assigned_to": null, "assignment_group": 4, "short_description": "Verify Home Address", "task_type": "mark when complete", "hr_service": null, "external_url": null, "worknotes": "Generated task", "active": 0, "parent_case": 1, "org_id": 1, "created_at": "2023-01-15 10:05:00", "updated_at": "2023-01-15 10:05:00"}
{"hr_case_task_id": 2, "number": "HRT0001001", "status": "draft", "assigned_to": null, "assignment_group": 4, "short_description": "Update Emergency Contacts", "task_type": "checklist", "hr_service": null, "external_url": null, "worknotes": "Generated task", "active": 0, "parent_case": 1, "org_id": 1, "created_at": "2023-01-15 10:05:00", "updated_at": "2023-01-15 10:05:00"}
```

### hr_profile — 100 行
列：`hr_profile_id`, `number`, `gender`, `user_id`, `personal_email`, `marital_status`, `type`, `dob`, `nationality`, `employment_start_date`, `employment_end_date`, `manager`, `location_type`, `national_tax_id`, `position`, `created_at`, `updated_at`, `org_id`
```
{"hr_profile_id": 1, "number": "HRP00001", "gender": "Male", "user_id": 1, "personal_email": "thomas.green.1@personal.example.com", "marital_status": "Married", "type": "full-time", "dob": "1981-02-11 00:00:00", "nationality": "GB", "employment_start_date": "2021-01-15 09:00:00", "employment_end_date": null, "manager": 31, "location_type": "Office Based", "national_tax_id": "TAX-1-0001", "position": "IT Support", "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00", "org_id": 1}
{"hr_profile_id": 2, "number": "HRP00002", "gender": "Female", "user_id": 2, "personal_email": "christina.oliver.2@personal.example.com", "marital_status": "Divorced", "type": "contractor", "dob": "1982-03-12 00:00:00", "nationality": "CA", "employment_start_date": "2022-01-15 09:00:00", "employment_end_date": null, "manager": null, "location_type": "Remote", "national_tax_id": "TAX-2-0002", "position": "Sales", "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00", "org_id": 2}
```

### user — 100 行
列：`user_id`, `first_name`, `last_name`, `email`, `phone`, `role`, `active`, `org_id`, `static_token`, `created_at`, `updated_at`
```
{"user_id": 1, "first_name": "Thomas", "last_name": "Green", "email": "thomas.green@servicenow.com", "phone": "+44206753369", "role": "agent", "active": 0, "org_id": 1, "static_token": "eyJhbGci…", "created_at": "2025-08-27 15:31:48", "updated_at": "2025-12-04 00:51:58"}
{"user_id": 2, "first_name": "Christina", "last_name": "Oliver", "email": "christina.oliver@carsonllc.com", "phone": "+919079913295", "role": "employee", "active": 1, "org_id": 2, "static_token": "eyJhbGci…", "created_at": "2025-08-27 15:43:46", "updated_at": "2026-06-02 22:51:28"}
```

### user_role — 100 行
列：`user_id`, `role_id`, `org_id`, `created_at`, `updated_at`
```
{"user_id": 1, "role_id": 3, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"user_id": 2, "role_id": 4, "org_id": 2, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### checklist — 90 行
列：`checklist_id`, `checklist_item_description`, `checked`, `case_task_id`, `org_id`, `created_at`, `updated_at`
```
{"checklist_id": 1, "checklist_item_description": "Navigate to profile settings", "checked": 0, "case_task_id": 2, "org_id": 1, "created_at": "2026-12-10 05:40:19", "updated_at": "2026-12-10 05:40:19"}
{"checklist_id": 2, "checklist_item_description": "Add Primary Contact Name and Phone", "checked": 0, "case_task_id": 2, "org_id": 1, "created_at": "2026-12-10 05:40:19", "updated_at": "2026-12-10 05:40:19"}
```

### hr_case — 60 行
列：`hr_case_id`, `number`, `status`, `hr_service`, `opened_for`, `opened_by`, `priority`, `source`, `assigned_to`, `assignment_group`, `short_description`, `worknotes`, `skills`, `approval_criteria`, `coe_type`, `approver`, `request_status`, `account_number`, `account_type`, `created_at`, `updated_at`, `org_id`
```
{"hr_case_id": 1, "number": "HRC0000711", "status": "draft", "hr_service": 1, "opened_for": 2, "opened_by": 2, "priority": "critical", "source": "self-service", "assigned_to": 11, "assignment_group": 4, "short_description": "General inquiry regarding HR policies", "worknotes": "Case created via self-service", "skills": null, "approval_criteria": null, "coe_type": "Workforce Administration", "approver": null, "request_status": null, "account_number": "ACC-2-0", "account_type": "checking", "created_at": "2023-01-15 10:00:00", "updated_at": "2023-01-15 10:00:00", "org_id": 1}
{"hr_case_id": 2, "number": "HRC0000712", "status": "ready", "hr_service": 2, "opened_for": 7, "opened_by": 7, "priority": "high", "source": "phone", "assigned_to": 12, "assignment_group": 5, "short_description": "Request for employment history verification letter", "worknotes": "Case created via phone", "skills": null, "approval_criteria": null, "coe_type": "Workforce Administration", "approver": null, "request_status": null, "account_number": "ACC-7-1", "account_type": "savings", "created_at": "2023-02-15 10:00:00", "updated_at": "2023-02-15 10:00:00", "org_id": 2}
```

### notification — 60 行
列：`notification_id`, `hr_case_id`, `email`, `type`, `status`, `created_at`, `org_id`, `updated_at`
```
{"notification_id": 1, "hr_case_id": 1, "email": "christina.oliver.2@personal.example.com", "type": "report", "status": "draft", "created_at": "2023-01-15 10:10:00", "org_id": 1, "updated_at": "2023-01-15 10:10:00"}
{"notification_id": 2, "hr_case_id": 2, "email": "denise.hawkins.7@personal.example.com", "type": "report", "status": "ready", "created_at": "2023-02-15 10:10:00", "org_id": 2, "updated_at": "2023-02-15 10:10:00"}
```

### hr_service — 54 行
列：`hr_service_id`, `service_name`, `fulfillment_type`, `topic_detail`, `service_template`, `hr_criteria`, `active`, `org_id`, `created_at`, `updated_at`
```
{"hr_service_id": 1, "service_name": "General Inquiry", "fulfillment_type": "manual", "topic_detail": 13, "service_template": null, "hr_criteria": null, "active": 1, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"hr_service_id": 2, "service_name": "Generate Employment History", "fulfillment_type": "manual", "topic_detail": 13, "service_template": null, "hr_criteria": null, "active": 1, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### user_group_member — 43 行
列：`member_id`, `group_id`, `user_id`, `org_id`, `created_at`, `updated_at`
```
{"member_id": 1, "group_id": 1, "user_id": 1, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"member_id": 2, "group_id": 1, "user_id": 3, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### permission — 38 行
列：`perm_id`, `resource`, `action`, `created_at`, `updated_at`
```
{"perm_id": 1, "resource": "users", "action": "read", "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"perm_id": 2, "resource": "users", "action": "crud", "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### topic_detail — 35 行
列：`topic_detail_id`, `active`, `name`, `topic_category`, `org_id`, `created_at`, `updated_at`
```
{"topic_detail_id": 1, "active": 1, "name": "Account Access", "topic_category": 2, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"topic_detail_id": 2, "active": 1, "name": "Account Notification", "topic_category": 1, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### survey_instance — 25 行
列：`survey_instance_id`, `survey_id`, `case_task_id`, `assigned_to`, `org_id`, `answer_1`, `answer_2`, `answer_3`, `answer_4`, `answer_5`, `created_at`, `updated_at`
```
{"survey_instance_id": 1, "survey_id": 4, "case_task_id": 9, "assigned_to": 10, "org_id": 4, "answer_1": "Yes", "answer_2": "Knowledgeable", "answer_3": "Fast", "answer_4": "Clear", "answer_5": "Great job", "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"survey_instance_id": 2, "survey_id": 4, "case_task_id": 11, "assigned_to": 14, "org_id": 5, "answer_1": "Yes", "answer_2": "Knowledgeable", "answer_3": "Fast", "answer_4": "Clear", "answer_5": "Great job", "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### organization — 20 行
列：`org_id`, `name`, `active`, `created_at`, `updated_at`
```
{"org_id": 1, "name": "ServiceNow", "active": 1, "created_at": "2023-01-01 09:00:00", "updated_at": "2023-01-01 09:00:00"}
{"org_id": 2, "name": "Globex Corporation", "active": 1, "created_at": "2023-01-02 10:15:00", "updated_at": "2023-01-02 10:15:00"}
```

### skill — 19 行
列：`skill_id`, `name`, `active`, `org_id`, `created_at`, `updated_at`
```
{"skill_id": 1, "name": "Employee Career", "active": 1, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"skill_id": 2, "name": "Employee Onboarding", "active": 1, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### user_group — 18 行
列：`group_id`, `name`, `type`, `active`, `org_id`, `created_at`, `updated_at`
```
{"group_id": 1, "name": "IT Support L1", "type": "IT Support", "active": 1, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"group_id": 2, "name": "IT Support L2", "type": "IT Support", "active": 1, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### hr_case_knowledge — 12 行
列：`hr_case_kb_id`, `hr_case_id`, `knowledge_id`, `used_as`, `org_id`, `created_at`, `updated_at`
```
{"hr_case_kb_id": 1, "hr_case_id": 7, "knowledge_id": 1, "used_as": "applied", "org_id": 7, "created_at": "2023-07-15 10:05:00", "updated_at": "2023-07-15 10:05:00"}
{"hr_case_kb_id": 2, "hr_case_id": 30, "knowledge_id": 1, "used_as": "applied", "org_id": 10, "created_at": "2023-03-15 10:05:00", "updated_at": "2023-03-15 10:05:00"}
```

### topic_category — 12 行
列：`topic_category_id`, `active`, `name`, `coe_type`, `org_id`, `created_at`, `updated_at`
```
{"topic_category_id": 1, "active": 1, "name": "Accounts / Access Control", "coe_type": "HRIT", "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"topic_category_id": 2, "active": 1, "name": "Accounts / Account Access Control", "coe_type": "HRIT", "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### assignment_rules — 8 行
列：`assignment_rule_id`, `name`, `based_on_skills`, `based_on_country`, `based_on_priority`, `active`, `user_group`, `users`, `org_id`, `created_at`, `updated_at`
```
{"assignment_rule_id": 1, "name": "HR Total Rewards Case", "based_on_skills": "[\"Benefits\", \"401k\"]", "based_on_country": "US", "based_on_priority": "moderate", "active": 1, "user_group": 4, "users": null, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"assignment_rule_id": 2, "name": "HR Workforce Administration Case", "based_on_skills": "[\"Onboarding\", \"Data Privacy\"]", "based_on_country": null, "based_on_priority": "high", "active": 1, "user_group": 5, "users": null, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### hr_criteria — 7 行
列：`hr_criteria_id`, `name`, `type`, `active`, `user_group`, `users`, `created_at`, `updated_at`, `org_id`
```
{"hr_criteria_id": 1, "name": "Employees Only", "type": "case_visibility", "active": 1, "user_group": 13, "users": null, "created_at": "2017-09-11 22:55:37", "updated_at": "2017-09-11 22:55:37", "org_id": 1}
{"hr_criteria_id": 2, "name": "Needs Corporate Credit Card", "type": "approval", "active": 1, "user_group": 17, "users": null, "created_at": "2017-01-10 10:05:11", "updated_at": "2017-01-10 10:05:11", "org_id": 1}
```

### knowledge — 6 行
列：`knowledge_id`, `kb_number`, `title`, `body`, `state`, `visibility`, `owner_id`, `created_at`, `updated_at`, `org_id`
```
{"knowledge_id": 1, "kb_number": "KB0040002", "title": "Benefits Overview", "body": "Comprehensive guide to health, dental, and vision plans available for 2024.", "state": "published", "visibility": "internal", "owner_id": 32, "created_at": "2023-01-01 00:00:00", "updated_at": "2024-06-14 03:01:17", "org_id": 1}
{"knowledge_id": 2, "kb_number": "KB0040001", "title": "New Hire Orientation", "body": "Welcome to the team! This article covers your first week schedule, badging, a…", "state": "published", "visibility": "internal", "owner_id": 32, "created_at": "2023-01-01 00:00:00", "updated_at": "2024-06-14 03:01:17", "org_id": 1}
```

### service_template — 6 行
列：`service_template_id`, `name`, `change_request_values`, `active`, `coe_type`, `org_id`, `created_at`, `updated_at`
```
{"service_template_id": 1, "name": "Standard HRIT Access Change", "change_request_values": "{\"risk\": \"low\", \"impact\": \"low\", \"urgency\": \"low\", \"approval_required\": false…", "active": 1, "coe_type": "HRIT", "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"service_template_id": 2, "name": "Emergency HRIT System Patch", "change_request_values": "{\"risk\": \"high\", \"type\": \"emergency\", \"cab_approval\": true, \"downtime_require…", "active": 1, "coe_type": "HRIT", "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### survey — 6 行
列：`survey_id`, `question_1`, `question_2`, `question_3`, `question_4`, `question_5`, `org_id`, `created_at`, `updated_at`
```
{"survey_id": 1, "question_1": "How easy was it to create your HR request?", "question_2": "Was your request completed within the expected time?", "question_3": "How satisfied are you with the way your agent handled the case?", "question_4": "Any other comments you would like us to know?", "question_5": null, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"survey_id": 2, "question_1": "How would you rate your onboarding experience so far?", "question_2": "Did you receive your equipment on time?", "question_3": "How clear was the cultural orientation video?", "question_4": "Do you feel welcomed by your team?", "question_5": "What could we improve for future new hires?", "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### escalation_rule — 5 行
列：`escalation_rule_id`, `escalate_from`, `escalate_to`, `org_id`, `created_at`, `updated_at`
```
{"escalation_rule_id": 1, "escalate_from": 1, "escalate_to": 2, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"escalation_rule_id": 2, "escalate_from": 3, "escalate_to": 4, "org_id": 1, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### role — 4 行
列：`role_id`, `name`, `created_at`, `updated_at`
```
{"role_id": 1, "name": "admin", "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"role_id": 2, "name": "manager", "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

### role_permission — 4 行
列：`role_id`, `perm_id`, `created_at`, `updated_at`
```
{"role_id": 1, "perm_id": 2, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
{"role_id": 1, "perm_id": 4, "created_at": "2023-01-01 00:00:00", "updated_at": "2023-01-01 00:00:00"}
```

## ITSM（`gym-itsm-mcp`，24 张表，862 行）

### configuration_item — 100 行
列：`configuration_item_id`, `name`, `serial_number`, `owner_id`, `location_id`, `org_id`, `status`, `cost`, `created_on`, `updated_on`
```
{"configuration_item_id": "CI_001", "name": "SAP-DB-01 (Oracle Database)", "serial_number": "SRV-ORC-9981", "owner_id": "USER_001", "location_id": "LOC_003", "org_id": "ORG_001", "status": "in_use", "cost": 15000, "created_on": "2023-01-10 08:00:00", "updated_on": "2023-01-10 08:00:00"}
{"configuration_item_id": "CI_002", "name": "SAP-APP-01 (Application Server)", "serial_number": "SRV-LNX-4421", "owner_id": "USER_001", "location_id": "LOC_003", "org_id": "ORG_001", "status": "in_use", "cost": 12000, "created_on": "2023-01-10 09:00:00", "updated_on": "2023-01-10 09:00:00"}
```

### incident — 100 行
列：`incident_id`, `number`, `short_description`, `caller_id`, `service`, `service_offering`, `configuration_item`, `assigned_to`, `assignment_group`, `resolved_by`, `problem`, `change_request`, `caused_by_change`, `incident_template`, `parent_incident`, `org_id`, `channel`, `contact_type`, `status`, `category`, `description`, `worknotes`, `resolution_notes`, `close_notes`, `impact`, `urgency`, `priority`, `resolution_code`, `on_hold_reason`, `resolved`, `created_at`, `updated_at`, `service_display`, `service_offering_display`, `configuration_item_display`, `assigned_to_display`, `assignment_group_display`, `parent_incident_display`, `problem_display`, `change_request_display`, `incident_template_display`
```
{"incident_id": "INC_001", "number": "INC-000001", "short_description": "MAJOR:SAP Database Unreachable", "caller_id": "USER_001", "service": "SVC_017", "service_offering": "SVCOFF_021", "configuration_item": "CI_001", "assigned_to": "USER_059", "assignment_group": "GROUP_008", "resolved_by": null, "problem": null, "change_request": null, "caused_by_change": null, "incident_template": null, "parent_incident": null, "org_id": "ORG_001", "channel": "web", "contact_type": "api", "status": "in_progress", "category": "database", "description": "Oracle DB not responding. Major outage declared.", "worknotes": "DBA investigating.", "resolution_notes": null, "close_notes": null, "impact": "high", "urgency": "high", "priority": "critical", "resolution_code": null, "on_hold_reason": null, "resolved": null, "created_at": "2025-12-03 08:00:00", "updated_at": "2025-12-03 08:15:00", "service_display": null, "service_offering_display": null, "configuration_item_display": null, "assigned_to_display": null, "assignment_group_display": null, "parent_incident_display": null, "problem_display": null, "change_request_display": null, "incident_template_display": null}
{"incident_id": "INC_044", "number": "INC-000044", "short_description": "SAP Transaction Lagging", "caller_id": "USER_086", "service": "SVC_017", "service_offering": "SVCOFF_021", "configuration_item": null, "assigned_to": "USER_059", "assignment_group": "GROUP_008", "resolved_by": null, "problem": null, "change_request": null, "caused_by_change": null, "incident_template": null, "parent_incident": "INC_001", "org_id": "ORG_007", "channel": "email", "contact_type": "email", "status": "on_hold", "category": "software", "description": "SAP is very slow.", "worknotes": "Linked to Major Inc.", "resolution_notes": null, "close_notes": null, "impact": "medium", "urgency": "high", "priority": "high", "resolution_code": null, "on_hold_reason": "Awaiting Problem", "resolved": null, "created_at": "2025-12-03 08:15:00", "updated_at": "2025-12-03 08:30:00", "service_display": null, "service_offering_display": null, "configuration_item_display": null, "assigned_to_display": null, "assignment_group_display": null, "parent_incident_display": null, "problem_display": null, "change_request_display": null, "incident_template_display": null}
```

### user_role — 100 行
列：`user_id`, `role_id`, `org_id`
```
{"user_id": "USER_001", "role_id": "ROLE_002", "org_id": "ORG_001"}
{"user_id": "USER_002", "role_id": "ROLE_004", "org_id": "ORG_002"}
```

### users — 100 行
列：`user_id`, `user_name`, `first_name`, `last_name`, `email`, `phone`, `role`, `active`, `static_token`, `org_id`, `location_id`, `created_on`, `updated_on`
```
{"user_id": "USER_001", "user_name": "thomas.green", "first_name": "Thomas", "last_name": "Green", "email": "thomas.green@servicenow.com", "phone": "+44206753369", "role": "agent", "active": 0, "static_token": "eyJhbGci…", "org_id": "ORG_001", "location_id": "LOC_001", "created_on": "2025-08-27 15:31:48", "updated_on": "2025-12-04 00:51:58"}
{"user_id": "USER_002", "user_name": "christina.oliver", "first_name": "Christina", "last_name": "Oliver", "email": "christina.oliver@carsonllc.com", "phone": "+919079913295", "role": "reporter", "active": 1, "static_token": "eyJhbGci…", "org_id": "ORG_002", "location_id": null, "created_on": "2025-08-27 15:43:46", "updated_on": "2026-06-02 22:51:28"}
```

### service_offering — 60 行
列：`service_offering_id`, `name`, `short_description`, `owned_by`, `business_service`, `org_id`, `used_for`, `status`, `service_classification`, `business_criticality`, `description`, `created_on`, `updated_on`
```
{"service_offering_id": "SVCOFF_001", "name": "Enterprise Email - Gold", "short_description": "24/7 Priority Support", "owned_by": "USER_004", "business_service": "SVC_001", "org_id": "ORG_001", "used_for": "production", "status": "operational", "service_classification": "business", "business_criticality": "critical", "description": "High availability email for executives", "created_on": "2023-01-01 00:00:00", "updated_on": "2023-01-01 00:00:00"}
{"service_offering_id": "SVCOFF_002", "name": "Global Payroll - Standard", "short_description": "Monthly processing", "owned_by": "USER_004", "business_service": "SVC_002", "org_id": "ORG_001", "used_for": "production", "status": "operational", "service_classification": "business", "business_criticality": "critical", "description": "Standard payroll run", "created_on": "2023-01-01 00:00:00", "updated_on": "2023-01-01 00:00:00"}
```

### service — 48 行
列：`service_id`, `name`, `owned_by`, `org_id`, `used_for`, `status`, `service_classification`, `business_criticality`, `description`, `created_on`, `updated_on`
```
{"service_id": "SVC_001", "name": "Enterprise Email", "owned_by": "USER_004", "org_id": "ORG_001", "used_for": "production", "status": "operational", "service_classification": "business", "business_criticality": "critical", "description": "Core Exchange and Outlook Services", "created_on": "2023-01-01 00:00:00", "updated_on": "2023-01-01 00:00:00"}
{"service_id": "SVC_002", "name": "Global Payroll", "owned_by": "USER_004", "org_id": "ORG_001", "used_for": "production", "status": "operational", "service_classification": "business", "business_criticality": "critical", "description": "Salary and Compensation Processing", "created_on": "2023-01-01 00:00:00", "updated_on": "2023-01-01 00:00:00"}
```

### incident_knowledge — 45 行
列：`incident_kb_id`, `incident_id`, `knowledge_id`, `org_id`, `used_as`, `created_on`, `updated_on`
```
{"incident_kb_id": "IKB_001", "incident_id": "INC_001", "knowledge_id": "KB_004", "org_id": "ORG_001", "used_as": "resolution", "created_on": "2025-12-01 10:05:00", "updated_on": null}
{"incident_kb_id": "IKB_002", "incident_id": "INC_007", "knowledge_id": "KB_004", "org_id": "ORG_008", "used_as": "resolution", "created_on": "2025-12-03 08:20:00", "updated_on": null}
```

### permission — 36 行
列：`perm_id`, `resource`, `action`
```
{"perm_id": "PERM_001", "resource": "users", "action": "read"}
{"perm_id": "PERM_002", "resource": "users", "action": "crud"}
```

### notification — 30 行
列：`notification_id`, `incident_id`, `org_id`, `email`, `subject`, `message`, `type`, `status`, `created_on`, `updated_on`
```
{"notification_id": "NOTIF_001", "incident_id": "INC_001", "org_id": "ORG_001", "email": "gregory.richards36@servicenow.com", "subject": "MAJOR INCIDENT ALERT:INC0000001 - SAP DB Unreachable", "message": "A P1 Critical Incident has been assigned to your group. Please investigate im…", "type": "alert", "status": "opened", "created_on": "2025-12-03 08:05:00", "updated_on": "2025-12-03 08:10:00"}
{"notification_id": "NOTIF_002", "incident_id": "INC_001", "org_id": "ORG_001", "email": "thomas.green@servicenow.com", "subject": "Incident INC0000001 Created", "message": "Your incident regarding SAP Database has been created with Priority 1 - Criti…", "type": "update", "status": "delivered", "created_on": "2025-12-03 08:01:00", "updated_on": "2025-12-03 08:01:05"}
```

### user_group_member — 28 行
列：`member_id`, `group_id`, `user_id`, `org_id`, `created_on`, `updated_on`
```
{"member_id": "MEM_001", "group_id": "GROUP_001", "user_id": "USER_001", "org_id": "ORG_001", "created_on": "2025-01-10 09:00:00", "updated_on": "2025-01-10 09:00:00"}
{"member_id": "MEM_002", "group_id": "GROUP_001", "user_id": "USER_005", "org_id": "ORG_001", "created_on": "2025-01-10 09:00:00", "updated_on": "2025-01-10 09:00:00"}
```

### incident_sla — 26 行
列：`incident_sla_id`, `incident_id`, `sla_def_id`, `org_id`, `stage`, `has_breached`, `start_time`, `breach_time`, `completed_time`, `created_on`, `updated_on`
```
{"incident_sla_id": "TSLA_001", "incident_id": "INC_001", "sla_def_id": "SLA_001", "org_id": "ORG_001", "stage": "completed", "has_breached": 0, "start_time": "2025-12-03 08:00:00", "breach_time": "2025-12-03 08:15:00", "completed_time": "2025-12-03 08:05:00", "created_on": "2025-12-03 08:00:00", "updated_on": "2025-12-03 08:05:00"}
{"incident_sla_id": "TSLA_002", "incident_id": "INC_001", "sla_def_id": "SLA_002", "org_id": "ORG_001", "stage": "in_progress", "has_breached": 0, "start_time": "2025-12-03 08:00:00", "breach_time": "2025-12-03 12:00:00", "completed_time": null, "created_on": "2025-12-03 08:00:00", "updated_on": "2025-12-03 08:00:00"}
```

### change — 25 行
列：`change_id`, `number`, `short_description`, `requested_by`, `service`, `service_offering`, `configuration_item`, `assigned_to`, `assignment_group`, `org_id`, `status`, `category`, `description`, `implementation_plan`, `testing_plan`, `close_notes`, `cab_required`, `impact`, `priority`, `risk`, `close_code`, `created_on`, `updated_on`
```
{"change_id": "CHG_001", "number": "CHG0000001", "short_description": "Apply Oracle Patch 19.4.2 to SAP DB", "requested_by": "USER_059", "service": "SVC_017", "service_offering": "SVCOFF_021", "configuration_item": "CI_001", "assigned_to": "USER_059", "assignment_group": "GROUP_008", "org_id": "ORG_001", "status": "scheduled", "category": "software", "description": "Applying critical vendor patch to fix memory leak ORA-04030.", "implementation_plan": "1. Stop SAP Services. 2. Apply DB Patch. 3. Restart DB. 4. Start SAP.", "testing_plan": "Verify user login and transaction creation in QA first.", "close_notes": null, "cab_required": 1, "impact": "high", "priority": "high", "risk": "high", "close_code": null, "created_on": "2025-12-03 10:30:00", "updated_on": "2025-12-03 11:00:00"}
{"change_id": "CHG_002", "number": "CHG0000002", "short_description": "Replace Line Card on Core Switch", "requested_by": "USER_039", "service": "SVC_043", "service_offering": "SVCOFF_052", "configuration_item": "CI_004", "assigned_to": "USER_045", "assignment_group": "GROUP_007", "org_id": "ORG_001", "status": "authorize", "category": "hardware", "description": "Replacing faulty ASIC line card in slot 1.", "implementation_plan": "Hot swap card during maintenance window.", "testing_plan": "Check interface status and error counters.", "close_notes": null, "cab_required": 1, "impact": "high", "priority": "high", "risk": "medium", "close_code": null, "created_on": "2025-12-03 09:00:00", "updated_on": "2025-12-03 09:30:00"}
```

### knowledge — 25 行
列：`knowledge_id`, `kb_number`, `title`, `short_description`, `body`, `state`, `visibility`, `owner_id`, `org_id`, `created_on`, `updated_on`
```
{"knowledge_id": "KB_001", "kb_number": "KB0000001", "title": "Self-Service Password Reset", "short_description": "Reset Guide", "body": "Go to the portal and click Forgot Password. You will need your MFA token.", "state": "published", "visibility": "external", "owner_id": "USER_001", "org_id": "ORG_001", "created_on": "2023-01-01 09:00:00", "updated_on": "2023-01-01 09:00:00"}
{"knowledge_id": "KB_002", "kb_number": "KB0000002", "title": "Setting up MFA on iOS", "short_description": "Authenticator Setup", "body": "Install the App. Scan QR Code. Enter 6 digit pin.", "state": "published", "visibility": "external", "owner_id": "USER_049", "org_id": "ORG_001", "created_on": "2023-01-02 09:00:00", "updated_on": "2023-01-02 09:00:00"}
```

### location — 23 行
列：`location_id`, `name`, `org_id`, `plot_no`, `street`, `city`, `state`, `country`, `active`, `created_on`, `updated_on`
```
{"location_id": "LOC_001", "name": "ACME HQ", "org_id": "ORG_001", "plot_no": "3250", "street": "Jay St", "city": "Santa Clara", "state": "CA", "country": "USA", "active": 1, "created_on": "2023-01-02 09:00:00", "updated_on": "2023-01-02 09:00:00"}
{"location_id": "LOC_002", "name": "NYC Sales Office", "org_id": "ORG_001", "plot_no": "101", "street": "Broadway", "city": "New York", "state": "NY", "country": "USA", "active": 1, "created_on": "2023-01-05 09:00:00", "updated_on": "2023-01-05 09:00:00"}
```

### organization — 20 行
列：`org_id`, `name`, `active`, `created_at`, `updated_at`
```
{"org_id": "ORG_001", "name": "ServiceNow", "active": 1, "created_at": "2023-01-01 09:00:00", "updated_at": "2023-01-01 09:00:00"}
{"org_id": "ORG_002", "name": "Globex Corporation", "active": 1, "created_at": "2023-01-02 10:15:00", "updated_at": "2023-01-02 10:15:00"}
```

### role_permission — 20 行
列：`role_id`, `perm_id`
```
{"role_id": "ROLE_001", "perm_id": "PERM_002"}
{"role_id": "ROLE_001", "perm_id": "PERM_004"}
```

### change_request_mapping — 16 行
列：`change_request_mapping_id`, `change_id`, `incident_id`, `problem_id`, `org_id`, `created_at`, `updated_at`
```
{"change_request_mapping_id": "CRM_001", "change_id": "CHG_007", "incident_id": "INC_052", "problem_id": null, "org_id": "ORG_001", "created_at": "2025-11-20 10:00:00", "updated_at": "2025-11-20 10:00:00"}
{"change_request_mapping_id": "CRM_002", "change_id": "CHG_009", "incident_id": "INC_028", "problem_id": null, "org_id": "ORG_001", "created_at": "2025-11-15 09:00:00", "updated_at": "2025-11-15 09:00:00"}
```

### incident_affected_cis — 14 行
列：`incident_affected_cis_id`, `configuration_item`, `incident_id`, `org_id`, `created_on`, `updated_on`
```
{"incident_affected_cis_id": "TASKCI_001", "configuration_item": "CI_002", "incident_id": "INC_001", "org_id": "ORG_001", "created_on": "2025-12-03 08:05:00", "updated_on": "2025-12-03 08:05:00"}
{"incident_affected_cis_id": "TASKCI_002", "configuration_item": "CI_017", "incident_id": "INC_001", "org_id": "ORG_001", "created_on": "2025-12-03 08:10:00", "updated_on": "2025-12-03 08:10:00"}
```

### incident_template — 10 行
列：`incident_template_id`, `name`, `active`, `caller_id`, `channel`, `short_description`, `category`, `impact`, `urgency`, `priority`, `configuration_item`, `service`, `service_offering`, `org_id`, `created_at`, `updated_at`
```
{"incident_template_id": "TMPL_001", "name": "Password Reset Request", "active": 1, "caller_id": "USER_002", "channel": "self-service", "short_description": "Unable to login - Password Reset needed", "category": "password-reset", "impact": "low", "urgency": "medium", "priority": "low", "configuration_item": null, "service": "SVC_042", "service_offering": "SVCOFF_051", "org_id": "ORG_001", "created_at": "2023-01-01 09:00:00", "updated_at": "2023-01-01 09:00:00"}
{"incident_template_id": "TMPL_002", "name": "VPN Connection Failure", "active": 1, "caller_id": "USER_007", "channel": "self-service", "short_description": "VPN connection drops or fails to connect", "category": "network", "impact": "medium", "urgency": "medium", "priority": "moderate", "configuration_item": null, "service": "SVC_033", "service_offering": "SVCOFF_041", "org_id": "ORG_001", "created_at": "2023-01-01 09:00:00", "updated_at": "2023-01-01 09:00:00"}
```

### problem — 10 行
列：`problem_id`, `number`, `problem_statement`, `short_description`, `opened_by`, `service`, `service_offering`, `configuration_item`, `assigned_to`, `assignment_group`, `original_task`, `org_id`, `status`, `category`, `worknotes`, `workaround`, `fix_notes`, `impact`, `urgency`, `priority`, `created_on`, `updated_on`
```
{"problem_id": "PRB_001", "number": "PRB0000001", "problem_statement": "Recurring instability in SAP Oracle Database", "short_description": "SAP DB Crash Analysis", "opened_by": "USER_001", "service": "SVC_017", "service_offering": "SVCOFF_021", "configuration_item": "CI_001", "assigned_to": "USER_059", "assignment_group": "GROUP_008", "original_task": "INC_001", "org_id": "ORG_001", "status": "fix_in_progress", "category": "database", "worknotes": "Logs indicate ORA-04030 out of process memory error.", "workaround": "Restart the Oracle Service every 24 hours until patch applied.", "fix_notes": "Vendor patch 19.4.2 required. Change Request CHG001 created.", "impact": "high", "urgency": "high", "priority": "critical", "created_on": "2025-12-03 09:00:00", "updated_on": "2025-12-03 10:00:00"}
{"problem_id": "PRB_002", "number": "PRB0000002", "problem_statement": "Core Switch Port 24 Flapping impacting HQ", "short_description": "Core Switch Hardware Failure", "opened_by": "USER_039", "service": "SVC_043", "service_offering": "SVCOFF_052", "configuration_item": "CI_004", "assigned_to": "USER_045", "assignment_group": "GROUP_007", "original_task": "INC_003", "org_id": "ORG_001", "status": "resolved", "category": "network", "worknotes": "Diagnostics failed on ASIC.", "workaround": "Move uplink to Port 48.", "fix_notes": "RMA processed. Line card replaced.", "impact": "high", "urgency": "medium", "priority": "high", "created_on": "2025-12-02 16:00:00", "updated_on": "2025-12-03 08:00:00"}
```

### sla_definition — 8 行
列：`sla_def_id`, `name`, `metric`, `target_mins`, `pause_on_pending`, `applies_to_priority`, `active`, `schedule`, `org_id`, `created_on`, `updated_on`
```
{"sla_def_id": "SLA_001", "name": "Priority 1 - Response", "metric": "response", "target_mins": 15, "pause_on_pending": 0, "applies_to_priority": "critical", "active": 1, "schedule": "24x7", "org_id": "ORG_001", "created_on": "2023-01-01 00:00:00", "updated_on": "2023-01-01 00:00:00"}
{"sla_def_id": "SLA_002", "name": "Priority 1 - Resolution", "metric": "resolution", "target_mins": 240, "pause_on_pending": 1, "applies_to_priority": "critical", "active": 1, "schedule": "24x7", "org_id": "ORG_001", "created_on": "2023-01-01 00:00:00", "updated_on": "2023-01-01 00:00:00"}
```

### user_group — 8 行
列：`group_id`, `name`, `type`, `active`, `email`, `description`, `manager_id`, `org_id`, `created_on`, `updated_on`
```
{"group_id": "GROUP_001", "name": "L1 IT Support", "type": "IT Support", "active": 1, "email": "l1.support@acme.com", "description": "Level 1 General IT Support", "manager_id": "USER_002", "org_id": "ORG_001", "created_on": "2023-01-05 10:00:00", "updated_on": "2023-01-05 10:00:00"}
{"group_id": "GROUP_002", "name": "L2 IT Support", "type": "IT Support", "active": 1, "email": "l2.support@acme.com", "description": "Level 2 General IT Support and Escalations", "manager_id": "USER_002", "org_id": "ORG_001", "created_on": "2023-01-05 10:00:00", "updated_on": "2023-01-05 10:00:00"}
```

### child_incident — 6 行
列：`child_incident_mapping_id`, `parent_incident`, `child_incident`, `created_at`, `updated_at`
```
{"child_incident_mapping_id": "CINC_001", "parent_incident": "INC_001", "child_incident": "INC_044", "created_at": "2025-12-03 08:30:00", "updated_at": "2025-12-03 08:30:00"}
{"child_incident_mapping_id": "CINC_002", "parent_incident": "INC_001", "child_incident": "INC_069", "created_at": "2025-12-03 08:30:00", "updated_at": "2025-12-03 08:30:00"}
```

### role — 4 行
列：`role_id`, `name`
```
{"role_id": "ROLE_001", "name": "admin"}
{"role_id": "ROLE_002", "name": "agent"}
```

## CSM（`sn-csm-server`，17 张表，10616 行）

### case_sla — 2464 行
列：`case_sla_id`, `case_id`, `sla_def_id`, `stage`, `start_time`, `breach_time`, `has_breached`, `completed_time`
```
{"case_sla_id": 1, "case_id": 1, "sla_def_id": 1, "stage": "paused", "start_time": "2025-08-27 15:47:44", "breach_time": "2025-08-27 16:02:44", "has_breached": 0, "completed_time": null}
{"case_sla_id": 2, "case_id": 1, "sla_def_id": 6, "stage": "paused", "start_time": "2025-08-27 15:47:44", "breach_time": "2025-08-27 19:47:44", "has_breached": 0, "completed_time": null}
```

### customer_case — 1232 行
列：`case_id`, `number`, `account_id`, `contact_id`, `product_id`, `installed_product_id`, `channel`, `priority`, `state`, `short_description`, `assignment_group_id`, `assigned_to`, `escalation`, `escalation_reason`, `reopen_count`, `sys_created_on`, `sys_updated_on`, `closed_on`
```
{"case_id": 1, "number": "CS-0000001", "account_id": 1, "contact_id": 123, "product_id": 128, "installed_product_id": 3, "channel": "web", "priority": "critical", "state": "new", "short_description": "Product: Palo Alto Networks PA-3220, Issue: is not working as expected.", "assignment_group_id": 4, "assigned_to": 403, "escalation": 1, "escalation_reason": "urgency", "reopen_count": 0, "sys_created_on": "2025-08-27 15:34:44", "sys_updated_on": "2026-04-22 02:02:57", "closed_on": null}
{"case_id": 2, "number": "CS-0000002", "account_id": 1, "contact_id": 123, "product_id": 130, "installed_product_id": 2, "channel": "email", "priority": "critical", "state": "new", "short_description": "Product: NetApp FAS2750, Issue: is not working as expected.", "assignment_group_id": null, "assigned_to": null, "escalation": 0, "escalation_reason": null, "reopen_count": 0, "sys_created_on": "2025-08-27 15:44:59", "sys_updated_on": "2026-03-15 09:37:37", "closed_on": null}
```

### interaction — 1232 行
列：`interaction_id`, `channel`, `account_id`, `contact_id`, `case_id`, `interacted_user`, `status`, `started_at`, `ended_at`, `sys_created_on`
```
{"interaction_id": 1, "channel": "web", "account_id": 1, "contact_id": 123, "case_id": 1, "interacted_user": 202, "status": "open", "started_at": "2025-08-27 15:34:44", "ended_at": null, "sys_created_on": "2025-08-27 15:50:11"}
{"interaction_id": 2, "channel": "email", "account_id": 1, "contact_id": 123, "case_id": 2, "interacted_user": 148, "status": "open", "started_at": "2025-08-27 16:01:59", "ended_at": null, "sys_created_on": "2025-08-27 15:45:15"}
```

### user_group_member — 959 行
列：`member_id`, `group_id`, `user_id`, `sys_created_on`
```
{"member_id": 1, "group_id": 1, "user_id": 4, "sys_created_on": "2025-08-27 15:50:26"}
{"member_id": 2, "group_id": 2, "user_id": 31, "sys_created_on": "2025-08-27 15:41:39"}
```

### location — 906 行
列：`location_id`, `name`, `plot_no`, `street`, `city`, `country`, `active`, `sys_created_on`, `sys_updated_on`
```
{"location_id": 1, "name": "User 1 - New York", "plot_no": null, "street": null, "city": "new_york", "country": "usa", "active": 1, "sys_created_on": "2025-08-27 15:45:01", "sys_updated_on": "2026-02-28 17:50:23"}
{"location_id": 2, "name": "User 2 - London", "plot_no": null, "street": null, "city": "london", "country": "uk", "active": 1, "sys_created_on": "2025-08-27 15:38:01", "sys_updated_on": "2025-10-11 04:31:57"}
```

### user — 802 行
列：`user_id`, `first_name`, `last_name`, `email`, `phone`, `role`, `location_id`, `active`, `sys_created_on`, `sys_updated_on`
```
{"user_id": 1, "first_name": "Thomas", "last_name": "Green", "email": "thomas.green@servicenow.com", "phone": "+44206753369", "role": "agent", "location_id": 1, "active": 0, "sys_created_on": "2025-08-27 15:31:48", "sys_updated_on": "2025-12-04 00:51:58"}
{"user_id": 2, "first_name": "Christina", "last_name": "Oliver", "email": "christina.oliver@carsonllc.com", "phone": "+919079913295", "role": "customer", "location_id": 2, "active": 1, "sys_created_on": "2025-08-27 15:43:46", "sys_updated_on": "2026-06-02 22:51:28"}
```

### notification — 733 行
列：`notification_id`, `case_id`, `knowledge_id`, `email`, `type`, `status`, `sys_created_on`
```
{"notification_id": 1, "case_id": 4, "knowledge_id": null, "email": "elizabeth.chase32@servicenow.com", "type": "report", "status": "success", "sys_created_on": "2025-08-27 15:43:49"}
{"notification_id": 2, "case_id": 5, "knowledge_id": null, "email": "elizabeth.chase32@servicenow.com", "type": "reminder", "status": "success", "sys_created_on": "2025-08-27 15:40:38"}
```

### case_knowledge — 527 行
列：`case_kb_id`, `case_id`, `knowledge_id`, `used_as`
```
{"case_kb_id": 1, "case_id": 5, "knowledge_id": 195, "used_as": "applied"}
{"case_kb_id": 2, "case_id": 6, "knowledge_id": 197, "used_as": "applied"}
```

### entitlement — 431 行
列：`entitlement_id`, `account_id`, `product_id`, `contract_id`, `support_level`, `coverage_hours`, `max_cases_per_month`, `active`, `sys_created_on`, `sys_updated_on`
```
{"entitlement_id": 1, "account_id": 1, "product_id": null, "contract_id": 1, "support_level": "standard", "coverage_hours": "h8x5", "max_cases_per_month": 50, "active": 1, "sys_created_on": "2025-08-27 15:32:34", "sys_updated_on": "2026-01-18 10:54:49"}
{"entitlement_id": 2, "account_id": 1, "product_id": 130, "contract_id": 1, "support_level": "premium", "coverage_hours": "h12x6", "max_cases_per_month": 50, "active": 1, "sys_created_on": "2025-08-27 15:34:56", "sys_updated_on": "2025-10-24 14:12:10"}
```

### knowledge — 369 行
列：`knowledge_id`, `kb_number`, `title`, `body`, `state`, `visibility`, `product_id`, `owner_id`, `sys_created_on`, `sys_updated_on`
```
{"knowledge_id": 1, "kb_number": "KB-0000001", "title": "Issue Resolution related to Windows Server 2022 Datacenter, step-by-step guide", "body": "Product: Windows Server 2022 Datacenter Summary: Windows Server 2022 Datacent…", "state": "published", "visibility": "external", "product_id": 1, "owner_id": 370, "sys_created_on": "2025-08-27 15:40:12", "sys_updated_on": "2026-05-15 19:37:12"}
{"knowledge_id": 2, "kb_number": "KB-0000002", "title": "Issue Resolution related to Windows Server 2022 Datacenter, step-by-step guid…", "body": "Product: Windows Server 2022 Datacenter Summary: Instability following recent…", "state": "draft", "visibility": "external", "product_id": 1, "owner_id": 362, "sys_created_on": "2025-08-27 15:33:36", "sys_updated_on": "2026-05-09 11:11:21"}
```

### installed_product — 300 行
列：`installed_product_id`, `account_id`, `product_id`, `location_id`, `serial_number`, `status`, `warranty_end`, `sys_created_on`, `sys_updated_on`
```
{"installed_product_id": 1, "account_id": 1, "product_id": 55, "location_id": 803, "serial_number": "P55-940931-6065", "status": "repair", "warranty_end": "2026-11-20", "sys_created_on": "2025-08-27 15:48:19", "sys_updated_on": "2026-01-31 18:29:21"}
{"installed_product_id": 2, "account_id": 1, "product_id": 130, "location_id": 804, "serial_number": "P130-588531-9296", "status": "in_use", "warranty_end": "2028-01-14", "sys_created_on": "2025-08-27 15:37:49", "sys_updated_on": "2026-03-15 05:06:04"}
```

### product — 240 行
列：`product_id`, `name`, `category`, `product_price`, `lifecycle_state`, `sys_created_on`, `sys_updated_on`
```
{"product_id": 1, "name": "Windows Server 2022 Datacenter", "category": "software", "product_price": 698, "lifecycle_state": "active", "sys_created_on": "2025-08-27 15:44:14", "sys_updated_on": "2026-04-22 01:42:54"}
{"product_id": 2, "name": "Windows Server 2019 Standard", "category": "software", "product_price": 2981, "lifecycle_state": "active", "sys_created_on": "2025-08-27 15:36:50", "sys_updated_on": "2026-04-02 01:51:00"}
```

### contract — 153 行
列：`contract_id`, `account_id`, `contract_type`, `status`, `contract_price`, `start_date`, `end_date`, `sys_created_on`, `sys_updated_on`
```
{"contract_id": 1, "account_id": 1, "contract_type": "warranty", "status": "active", "contract_price": 2037, "start_date": "2025-08-28", "end_date": "2026-09-05", "sys_created_on": "2025-08-27 15:44:35", "sys_updated_on": "2025-10-18 05:36:35"}
{"contract_id": 2, "account_id": 1, "contract_type": "subscription", "status": "active", "contract_price": 28618, "start_date": "2025-09-22", "end_date": "2027-02-25", "sys_created_on": "2025-08-27 15:30:46", "sys_updated_on": "2025-11-06 08:51:38"}
```

### contact — 124 行
列：`contact_id`, `account_id`, `portal_user_id`, `active`, `is_primary`, `sys_created_on`, `sys_updated_on`
```
{"contact_id": 1, "account_id": 3, "portal_user_id": 47, "active": 1, "is_primary": 1, "sys_created_on": "2025-08-27 15:36:35", "sys_updated_on": "2026-06-14 10:56:35"}
{"contact_id": 2, "account_id": 4, "portal_user_id": 347, "active": 1, "is_primary": 1, "sys_created_on": "2025-08-27 15:30:55", "sys_updated_on": "2026-04-06 22:58:01"}
```

### user_group — 80 行
列：`group_id`, `name`, `type`, `active`, `sys_created_on`, `sys_updated_on`
```
{"group_id": 1, "name": "CSM Tier 1 Support", "type": "support", "active": 1, "sys_created_on": "2025-08-27 15:38:32", "sys_updated_on": "2026-04-04 19:13:41"}
{"group_id": 2, "name": "CSM Tier 2 Support", "type": "backoffice", "active": 1, "sys_created_on": "2025-08-27 15:41:12", "sys_updated_on": "2025-10-28 00:28:16"}
```

### account — 52 行
列：`account_id`, `name`, `account_type`, `email_domain`, `active`, `sys_created_on`, `sys_updated_on`
```
{"account_id": 1, "name": "ServiceNow", "account_type": "internal", "email_domain": "servicenow.com", "active": 1, "sys_created_on": "2025-08-27 15:38:05", "sys_updated_on": "2025-12-21 22:54:43"}
{"account_id": 2, "name": "Zebra Partners", "account_type": "partner", "email_domain": "partnerconnect.com", "active": 1, "sys_created_on": "2025-08-27 15:49:29", "sys_updated_on": "2026-03-03 11:41:31"}
```

### sla_definition — 12 行
列：`sla_def_id`, `name`, `metric`, `target_mins`, `pause_on_pending`, `applies_to_priority`, `active`, `sys_created_on`, `sys_updated_on`
```
{"sla_def_id": 1, "name": "SLA Response - Critical", "metric": "response", "target_mins": 15, "pause_on_pending": 1, "applies_to_priority": "critical", "active": 1, "sys_created_on": "2025-08-27 15:35:03", "sys_updated_on": "2025-12-18 01:38:24"}
{"sla_def_id": 2, "name": "SLA Response - High", "metric": "response", "target_mins": 30, "pause_on_pending": 1, "applies_to_priority": "high", "active": 1, "sys_created_on": "2025-08-27 15:35:42", "sys_updated_on": "2026-01-06 06:06:32"}
```

## Calendar（`gym-calendar`，17 张表，2220 行）

### users — 806 行
列：`user_id`, `email`, `name`, `given_name`, `family_name`, `picture`, `locale`, `timezone`, `is_active`, `is_verified`, `provider`, `provider_id`, `static_token`, `access_token_hash`, `refresh_token_hash`, `created_at`, `updated_at`, `last_login_at`
```
{"user_id": "alice_manager", "email": "alice.manager@techcorp.com", "name": "Alice Johnson", "given_name": "Alice", "family_name": "Johnson", "picture": null, "locale": null, "timezone": "America/New_York", "is_active": 1, "is_verified": 1, "provider": null, "provider_id": null, "static_token": "ya29.A0A…", "access_token_hash": null, "refresh_token_hash": null, "created_at": "2026-12-10 05:40:19", "updated_at": "2026-12-10 05:40:19", "last_login_at": null}
{"user_id": "bob_developer", "email": "bob.smith@techcorp.com", "name": "Bob Smith", "given_name": "Bob", "family_name": "Smith", "picture": null, "locale": null, "timezone": "America/Los_Angeles", "is_active": 1, "is_verified": 1, "provider": null, "provider_id": null, "static_token": "ya29.A0A…", "access_token_hash": null, "refresh_token_hash": null, "created_at": "2026-12-10 05:40:19", "updated_at": "2026-12-10 05:40:19", "last_login_at": null}
```

### acls — 612 行
列：`id`, `calendar_id`, `user_id`, `scope_id`, `role`, `etag`, `created_at`, `updated_at`
```
{"id": "acl-alice-primary", "calendar_id": "alice-primary", "user_id": "alice_manager", "scope_id": "scope-alice", "role": "owner", "etag": "etag-alice-primary", "created_at": null, "updated_at": null}
{"id": "acl-alice-projects", "calendar_id": "alice-projects", "user_id": "alice_manager", "scope_id": "scope-alice", "role": "owner", "etag": "etag-alice-projects", "created_at": null, "updated_at": null}
```

### calendars — 210 行
列：`calendar_id`, `user_id`, `summary`, `description`, `location`, `time_zone`, `conference_properties`, `is_primary`, `summary_override`, `color_id`, `background_color`, `foreground_color`, `hidden`, `selected`, `default_reminders`, `notification_settings`, `deleted`, `created_at`, `updated_at`
```
{"calendar_id": "alice-primary", "user_id": "alice_manager", "summary": "Alice Johnson", "description": "Primary calendar for Alice Johnson - Project Manager", "location": null, "time_zone": "America/New_York", "conference_properties": null, "is_primary": 1, "summary_override": null, "color_id": "1", "background_color": null, "foreground_color": null, "hidden": 0, "selected": 1, "default_reminders": null, "notification_settings": null, "deleted": 0, "created_at": "2026-12-10 05:40:19", "updated_at": "2026-12-10 05:40:19"}
{"calendar_id": "alice-projects", "user_id": "alice_manager", "summary": "Project Management", "description": "Project meetings, deadlines, and milestones", "location": null, "time_zone": "America/New_York", "conference_properties": null, "is_primary": 0, "summary_override": null, "color_id": "7", "background_color": null, "foreground_color": null, "hidden": 0, "selected": 1, "default_reminders": null, "notification_settings": null, "deleted": 0, "created_at": "2026-12-10 05:40:19", "updated_at": "2026-12-10 05:40:19"}
```

### scopes — 147 行
列：`id`, `type`, `value`
```
{"id": "scope-alice", "type": "user", "value": "alice.manager@techcorp.com"}
{"id": "scope-bob", "type": "user", "value": "bob.smith@techcorp.com"}
```

### events — 146 行
列：`event_id`, `calendar_id`, `user_id`, `organizer_id`, `organizer_email`, `organizer_display_name`, `organizer_self`, `recurring_event_id`, `summary`, `description`, `location`, `start_datetime`, `end_datetime`, `start_timezone`, `end_timezone`, `recurrence`, `status`, `visibility`, `color_id`, `eventType`, `focusTimeProperties`, `guestsCanInviteOthers`, `guestsCanModify`, `guestsCanSeeOtherGuests`, `outOfOfficeProperties`, `sequence`, `source`, `transparency`, `iCalUID`, `privateCopy`, `locked`, `hangoutLink`, `originalStartTime_date`, `originalStartTime_dateTime`, `originalStartTime_timeZone`, `created_at`, `updated_at`
```
{"event_id": "event-corrected-001", "calendar_id": "alice-projects", "user_id": "alice_manager", "organizer_id": null, "organizer_email": null, "organizer_display_name": null, "organizer_self": null, "recurring_event_id": null, "summary": "Sprint Planning & Architecture Review", "description": "Detailed sprint planning session with architecture discussion for Q4 features…", "location": "Conference Room A, Building 1", "start_datetime": "2025-10-06T09:00:00+00:00", "end_datetime": "2025-10-06T11:00:00+00:00", "start_timezone": "America/New_York", "end_timezone": "America/New_York", "recurrence": null, "status": "confirmed", "visibility": "default", "color_id": "7", "eventType": "default", "focusTimeProperties": null, "guestsCanInviteOthers": 1, "guestsCanModify": 0, "guestsCanSeeOtherGuests": 1, "outOfOfficeProperties": null, "sequence": 1, "source": "{\"title\": \"Sprint Planning Board\", \"url\": \"https://jira.techcorp.com/sprint-p…", "transparency": null, "iCalUID": null, "privateCopy": null, "locked": null, "hangoutLink": null, "originalStartTime_date": null, "originalStartTime_dateTime": null, "originalStartTime_timeZone": null, "created_at": "2026-12-10 05:40:19", "updated_at": "2026-12-10 05:40:19"}
{"event_id": "event-corrected-002", "calendar_id": "bob-development", "user_id": "bob_developer", "organizer_id": null, "organizer_email": null, "organizer_display_name": null, "organizer_self": null, "recurring_event_id": null, "summary": "Deep Work: Core Algorithm Implementation", "description": "Focused development time for implementing the new search algorithm. No interr…", "location": "Developer Workspace, Building 2", "start_datetime": "2025-10-07T10:00:00+00:00", "end_datetime": "2025-10-07T13:00:00+00:00", "start_timezone": "America/Los_Angeles", "end_timezone": "America/Los_Angeles", "recurrence": null, "status": "confirmed", "visibility": "private", "color_id": "9", "eventType": "focusTime", "focusTimeProperties": "{\"autoDeclineMode\": \"declineOnlyNewConflictingInvitations\", \"declineMessage\":…", "guestsCanInviteOthers": 0, "guestsCanModify": 0, "guestsCanSeeOtherGuests": 0, "outOfOfficeProperties": null, "sequence": 0, "source": null, "transparency": null, "iCalUID": null, "privateCopy": null, "locked": null, "hangoutLink": null, "originalStartTime_date": null, "originalStartTime_dateTime": null, "originalStartTime_timeZone": null, "created_at": "2026-12-10 05:40:19", "updated_at": "2026-12-10 05:40:19"}
```

### settings — 104 行
列：`id`, `value`, `etag`, `user_id`
```
{"id": "alice_timezone", "value": "America/New_York", "etag": null, "user_id": "alice_manager"}
{"id": "bob_timezone", "value": "America/Los_Angeles", "etag": null, "user_id": "bob_developer"}
```

### attendees — 42 行
列：`attendees_id`, `comment`, `displayName`, `additionalGuests`, `optional`, `resource`, `responseStatus`, `event_id`, `user_id`
```
{"attendees_id": "att-corrected-001", "comment": "Looking forward to planning Q4!", "displayName": "Alice Johnson", "additionalGuests": 0, "optional": 0, "resource": 0, "responseStatus": "accepted", "event_id": "event-corrected-001", "user_id": "alice_manager"}
{"attendees_id": "att-corrected-002", "comment": null, "displayName": "Bob Smith", "additionalGuests": 0, "optional": 0, "resource": 0, "responseStatus": "accepted", "event_id": "event-corrected-001", "user_id": "bob_developer"}
```

### colors — 35 行
列：`id`, `color_id`, `color_type`, `background`, `foreground`, `created_at`, `updated_at`
```
{"id": 1, "color_id": "1", "color_type": "CALENDAR", "background": "#ac725e", "foreground": "#1d1d1d", "created_at": "2026-12-10 05:40:19", "updated_at": "2026-12-10 05:40:19"}
{"id": 2, "color_id": "2", "color_type": "CALENDAR", "background": "#d06b64", "foreground": "#1d1d1d", "created_at": "2026-12-10 05:40:19", "updated_at": "2026-12-10 05:40:19"}
```

### reminders — 25 行
列：`id`, `event_id`, `method`, `minutes`, `use_default`
```
{"id": "rem-corrected-001", "event_id": "event-corrected-001", "method": "email", "minutes": 1440, "use_default": 0}
{"id": "rem-corrected-002", "event_id": "event-corrected-001", "method": "popup", "minutes": 30, "use_default": 0}
```

### office_locations — 22 行
列：`id`, `buildingId`, `deskId`, `floorId`, `floorSectionId`, `label`
```
{"id": "office-building-1", "buildingId": "building-1", "deskId": null, "floorId": null, "floorSectionId": null, "label": "TechCorp Main Campus - Building 1"}
{"id": "office-building-2-floor-3", "buildingId": "building-2", "deskId": "desk-W3-45", "floorId": "floor-3", "floorSectionId": "west-wing", "label": "TechCorp Main Campus - Building 2, Floor 3, West Wing, Desk W3-45"}
```

### attachments — 20 行
列：`attachment_id`, `event_id`, `file_url`
```
{"attachment_id": "attach-corrected-001", "event_id": "event-corrected-001", "file_url": "https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/…"}
{"attachment_id": "attach-corrected-002", "event_id": "event-corrected-001", "file_url": "https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74Ogv…"}
```

### extended_properties — 17 行
列：`id`, `event_id`, `scope`, `properties`
```
{"id": "ext-corrected-001", "event_id": "event-corrected-001", "scope": "private", "properties": "{\"departmentBudget\": \"engineering\", \"projectCode\": \"PROJ-2024-Q4\"}"}
{"id": "ext-corrected-002", "event_id": "event-corrected-001", "scope": "shared", "properties": "{\"meetingType\": \"sprint_planning\", \"priority\": \"high\"}"}
```

### working_location_properties — 17 行
列：`working_location_id`, `event_id`, `type`, `homeOffice`, `customLocationLabel`, `officeLocationId`
```
{"working_location_id": "wl-corrected-001", "event_id": "event-corrected-004", "type": "officeLocation", "homeOffice": 0, "customLocationLabel": null, "officeLocationId": "office-building-2-floor-3"}
{"working_location_id": "wl-corrected-002", "event_id": "event-corrected-005", "type": "officeLocation", "homeOffice": 0, "customLocationLabel": null, "officeLocationId": "office-building-1-floor-5"}
```

### conference_data — 11 行
列：`id`, `event_id`, `solution_type`, `solution_name`, `solution_icon_uri`, `request_id`, `create_solution_type`, `status_code`, `entry_points`, `notes`, `signature`, `meeting_uri`, `label`
```
{"id": "conf-corrected-001", "event_id": "event-corrected-001", "solution_type": "hangoutsMeet", "solution_name": null, "solution_icon_uri": null, "request_id": "req-sprint-planning-001", "create_solution_type": null, "status_code": "success", "entry_points": null, "notes": null, "signature": null, "meeting_uri": "https://meet.google.com/abc-defg-hij", "label": "Sprint Planning Meet"}
{"id": "conf-corrected-002", "event_id": "event-corrected-006", "solution_type": "hangoutsMeet", "solution_name": null, "solution_icon_uri": null, "request_id": "req-client-demo-001", "create_solution_type": null, "status_code": "success", "entry_points": null, "notes": null, "signature": null, "meeting_uri": "https://meet.google.com/enterprise-demo-xyz", "label": "Client Demo Backup"}
```

### birthday_properties — 6 行
列：`id`, `event_id`, `type`
```
{"id": "birthday-corrected-001", "event_id": "event-corrected-005", "type": "birthday"}
{"id": "birthday-corrected-002", "event_id": "amanda_carroll-evt-1106-1-birthday", "type": "birthday"}
```

### recurring_events — 0 行
（空表）

### watch_channels — 0 行
（空表）
