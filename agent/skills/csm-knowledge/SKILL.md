---
name: csm-knowledge
description: "Use this skill to search, create, publish or retire knowledge articles, set their visibility, link them to cases as suggested, applied or resolution, and send them to contacts."
---
# Knowledge Management

## Covers
This skill covers the knowledge base. You use it to search for articles that help with a case and to create or update articles. You also use it to change an article's state or visibility. Finally, it covers linking articles to cases with the right used_as value and sending an article to a customer by notification.

## Notes
- To send an article, create a `notification` with the case_id and the knowledge_id, sent to an email through `csm__send_notification`.

## Lifecycle and states
- An article's state is `draft`, `published` or `retired`. Only published articles may be linked to cases.
- Visibility is either `internal` or `external`. Internal articles are for agents only. External articles can be viewed by customers, and customers only ever see external articles.
- Admins create and update knowledge. Managers may act as reviewers. Publishing or retiring an article has no customer-facing SLA.

## Defaults and field meanings
The used_as value on a case link depends on how the article was found or used:
- Use `suggested` when the article was found through an automated or knowledge-base search.
- Use `resolution` when the article was useful to resolve the case, or when it was created after the case was resolved.
- Use `applied` for any other link.

The title and body must each be 30 to 120 characters, and they follow fixed formats:
- Title: "Issue Resolution related to <issue>, step-by-step guide".
- Body: "This kind of issues are tackled by Assignment Group: <group>, Assigned to: <user>. Steps to resolve the issue: <steps>, Suggested Priority: <priority>."
- If the article is about the case product, set product_id to that product.

## Usual follow-ups
- When a new case is created and is to be investigated, search the knowledge base.
- If you find an article, let it guide the next actions. It may point to configuration, troubleshooting steps or best practices. It may also say which team should work on the case, for example the assignment group.
- If no relevant article exists and the case is being closed, create a new article with the findings and resolution steps. Then link it to the case with used_as `resolution`.
- Do not provide knowledge or procedures that are not in the system.

## Procedure
To search for an article and link it to a case:
1. Get the case with `csm__search_cases` by number, and note its product.
2. Call `csm__retrieve_knowledge` with search_text set to key words of the issue, product_id, or both, and with state `published`.
3. Check `csm__find_case_knowledge_linkages` with the case_id and knowledge_id so you do not create a duplicate link. If a link already exists and needs a change, update it with `csm__updated_linked_case_knowledge`.
4. Call `csm__link_case_knowledge` with the used_as value chosen by the rules above.

To create an article when a case closes:
1. Confirm with `csm__retrieve_knowledge` that no relevant published article exists.
2. Call `csm__create_knowledge` with the title and body in the formats above, the requested state and visibility, product_id and owner_id.
3. The article must be published before it can be linked. If you created it as a draft, publish it with `csm__update_knowledge`.
4. Call `csm__link_case_knowledge` with used_as `resolution`.

To send an article to a customer:
1. Find the contact's portal user email. First call `csm__find_contacts`, and then call `csm__list_users` with user_id set to the contact's portal_user_id.
2. For a customer, the article should be external and published.
3. Call `csm__send_notification` with case_id, knowledge_id, email and the type that matches the request. The type is one of `report`, `update`, `alert`, `reminder`, `solution_proposal`, `next_steps` or `other`.

## Check before reporting
- The linked article is published, and any customer-facing article is external.
- The used_as value matches how the article was found or used.
- The title and body follow the formats and are 30 to 120 characters.
- Any new article is linked to its case.

If this conflicts with the system policy in your instructions, the policy wins.
