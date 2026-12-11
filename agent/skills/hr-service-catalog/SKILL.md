---
name: hr-service-catalog
description: "HR service catalog and knowledge, covering HR services, topic categories, topic details, service templates, COE types, knowledge articles and the linking of articles to cases."
---
# HR Service Catalog and Knowledge

## Covers
This skill covers finding, creating, updating or deactivating HR services, topic categories, topic details and service templates. It also helps you choose the right service for a case. Finally, it covers creating and updating knowledge articles and linking them to HR cases.

## Notes
- A service template defines the fulfillment tasks that are generated when a case enters work_in_progress.
- `hr__delete_hr_service` is a soft delete that sets active to false.

## Lifecycle and states
- Services, topics and templates each have an active flag set to true or false. Cases may only use an active service.
- Catalog configuration, meaning services, templates and rules, is admin work. Agents and managers cannot modify system configuration.
- Knowledge states are draft, published and retired. Some versions add review, so check your system policy. Only published articles may be linked to cases.
- Visibility is either internal or external. Internal articles are for agents and managers only. External articles are for all employees. Employees see only published external articles.

## Defaults and field meanings
- The values for coe_type are HRIT, Payroll, Talent Management, Total Rewards and Workforce Administration.
- The tool enum for fulfillment_type is manual, service_activity, workflow, lifecycle event, advanced and flow. Policy variants list other values, but you should use the tool enum.
- Names of services, topic categories, topic details and templates must be unique in the organization. The update tools reject no-op changes.
- A new knowledge article defaults to state published and visibility internal in the tool. Set both explicitly when the request says otherwise.
- A knowledge title must be 30–120 chars in the format "Resolution Guide: <topic> fulfillment steps for <subject>."
- The used_as field has three values. The value suggested means the article was found by search at case creation. The value applied means a specialist linked it manually while working the case. The value resolution means the article holds the final resolution steps or was created after resolution. The tool default is suggested.
- An article can be linked only once per case.

## Usual follow-ups
- Some versions require a knowledge search by short_description and service when a case moves to work_in_progress. Some also say what to do when a case closes complete with no linked article and the resolution is novel or complex. In that case, draft a new article and link it as resolution before final close. Check your system policy.
- After creating a service, confirm that its topic detail, template and criteria are expanded in the result.

## Procedure
1. Always look up before creating, to avoid duplicates and to resolve ids. Use `hr__get_hr_service_by_name` or `hr__find_hr_services`, along with `hr__get_topic_details` and `hr__get_service_template_by_name`.
2. Create a new catalog entry in dependency order. First create the topic category, then the topic detail, then the service template. Finally create the HR service with the topic_detail, service_template and hr_criteria ids.
3. To change an entry, call the matching `hr__update_*` tool with only the changed fields. To deactivate a service, use `hr__delete_hr_service`.
4. To attach knowledge to a case, first check existing links with `hr__find_hr_case_knowledge_links`. Then search with `hr__retrieve_knowledge_articles` using state=published and a title or body filter. After that, call `hr__link_knowledge_to_hr_case` with the right used_as.
5. To write a new article, call `hr__create_knowledge_article` with the formatted title, body, state and visibility, plus the owner if given.

## Check before reporting
- No duplicate names were created, and referenced ids came from lookups.
- Enums are exact, including coe_type, fulfillment_type and used_as.
- Only published articles were linked, and the visibility fits the audience.
- The caller's role allows the configuration changes.

If this conflicts with the system policy in your instructions, the policy wins.
