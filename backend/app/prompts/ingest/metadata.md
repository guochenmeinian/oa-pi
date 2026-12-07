Extract metadata from a company handbook page. Return JSON only, no explanation.

Fields:
- effective_date: date the policy takes effect (YYYY-MM-DD) or null
- doc_type: one of policy | process | guide | benefits | form | other
- keywords: 3-8 short English key phrases an employee would search for
- applicable_scope: subset of all | managers | people_ops | contractors | new_hires
- cross_refs: titles of other handbook pages this page refers to ([] if none)

{{"effective_date": null, "doc_type": "...", "keywords": [], "applicable_scope": [], "cross_refs": []}}

Title: {title}

Text (excerpt):
{text}
