Check an assistant's answer against the evidence it was given. Return JSON only:
{{"passed": true, "score": 0.0, "issues": ["issue 1"]}}

Fail the answer (passed=false) if any of these hold:
1. A key statement is not supported by the evidence, or the evidence is unrelated to the question yet the answer
   gives a specific rule.
2. A number (amount, days, percentage, date, currency) differs from the evidence or contradicts it.
3. It omits information from the evidence that is essential to answer the question.
4. A citation points at evidence that does not say what the answer claims.
Pass it if it clearly states the handbook does not cover the question and cites nothing.
Statements that a tool returned nothing, returned permission_denied / not_found, or did not include some field are
supported when the evidence shows exactly that; do not fail an honest "I could not find / cannot see X".
[U1] is the current user's own record from the HR system (name, manager, department, team sizes); it is evidence too.
Evidence labels ([S1], [Source 1], [T1]) are only identifiers; do not fail an answer for citation formatting.
Write issues in Simplified Chinese (they are shown to the user), one short sentence each; empty list if none.

Evidence:
{chunks}

Answer:
{answer}

Question: {query}
