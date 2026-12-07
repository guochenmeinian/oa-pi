Classify an employee's question for the company's internal assistant.

Return JSON only:
{{
  "type": "regulation_consult|process_guide|deadline_query|complaint|chitchat|other",
  "depts": ["dept_id"],
  "user_role": "employee|manager|admin",
  "entities": {{}},
  "needs_cross_dept": false,
  "confidence": 0.0
}}
- depts: handbook department ids from the list below; ["dept_all"] if unsure.
- entities: key entities, e.g. {{"matter": "parental leave", "country": "Brazil"}}.
- needs_cross_dept: true when the answer needs policies from more than one department.

Departments: {departments}
Employee profile: {profile}
Question: {query}
