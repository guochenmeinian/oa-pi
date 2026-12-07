These employee questions form one recurring pattern. Draft a reusable Skill for it.
Return JSON only:
{{
  "name": "short English skill name",
  "trigger": {{"intent_patterns": ["keyword 1", "keyword 2"], "entities_required": ["matter"], "confidence_threshold": 0.75}},
  "action": {{
    "type": "workflow",
    "steps": [
      {{"step": 1, "action": "extract_entity", "params": {{"entity": "matter"}}}},
      {{"step": 2, "action": "retrieve", "params": {{"query": "{{matter}} policy eligibility limit", "top_k": 5}}}},
      {{"step": 3, "action": "generate", "params": {{"template": "default"}}}}
    ]
  }}
}}
- intent_patterns: keywords (English and Chinese) that identify this pattern.
- the retrieve query is an English handbook search template; {{matter}} is replaced by the question topic.

Example questions:
{queries}
