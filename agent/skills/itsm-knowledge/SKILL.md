---
name: itsm-knowledge
description: "Use this skill to search, create, review, publish or retire ITSM knowledge articles, change their visibility, and link them to incidents as suggested, applied or resolution."
---
# Knowledge management

## Covers
This skill covers searching the knowledge base for an incident and creating or editing articles. It also covers moving articles through their states and changing their visibility or owner. Finally, it covers creating, checking and removing incident-knowledge links, including the knowledge step after an incident is resolved.

## Notes
- Problems feed knowledge. A problem's workaround must be published to the relevant articles (see itsm-problems-changes).

## Lifecycle and states
- An article moves from `draft` to `review`, then to `published`, then to `retired`.
- The visibility values are `internal` and `external`.
- The reporter role can search only `published` articles, and only public knowledge.
- Agents and managers have full CRUD on knowledge. Reporters cannot create or edit it.

## Defaults and field meanings
- The `used_as` field has three values:
  - `suggested` means the article was found by the search done when an incident is created or investigated.
  - `applied` means the knowledge was linked and applied during work on the incident.
  - `resolution` means the article resolved the incident, or was created after the incident was resolved to capture the fix.
- The exact wording of these rules differs between policy versions. Some only say that matches "should be linked", so check your system policy.
- A new article written to capture an incident fix starts as `draft`, unless the request names another state.
- To search, use the incident's short description, category, product or error words against `title` and `body`. Try a few keyword variants before concluding that nothing exists.

## Usual follow-ups
- When an incident is created, search knowledge and link the matching articles as `suggested`.
- If an article helps with the next steps, use its content to guide the action. Examples are troubleshooting, configuration, or which team should handle the incident.
- When an incident is resolved, some policy versions add a rule. If no article was linked and the fix is not a simple password reset, a new knowledge draft must be created and linked as `resolution` before closure. Check your system policy.
- When a problem gets a workaround, update the body of the relevant articles with the workaround notes.

## Procedure
1. First, find the incident with `itsm__find_incident_by_number` and read its description.
2. Then search with `itsm__retrieve_knowledge_articles`, using `title` keywords, `body` keywords or both. Add `state=published` when acting for a reporter.
3. Next, check the existing links with `itsm__find_incident_knowledge_links` and the incident_id. This avoids duplicates.
4. To link, call `itsm__link_knowledge_to_incident` with the incident_id, the knowledge_id and a `used_as` chosen by the rules above.
5. To create, call `itsm__create_knowledge_article` with title, body, state, visibility and owner_id. Look up the owner, never guess it. Then link the new article.
6. To change the use type, first remove the old link with `itsm__remove_knowledge_link_to_incident`. Then link again with the new `used_as`.
7. To change state or visibility, call `itsm__update_knowledge_article` with one identifier and only the changed fields.

## Check before reporting
- Each link has the right `used_as`, and there are no duplicate links.
- Reporters were shown only published articles they are permitted to see.
- Report the article number, its state, and the links created.

If this conflicts with the system policy in your instructions, the policy wins.
