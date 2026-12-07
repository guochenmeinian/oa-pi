Write {n} test questions for a company handbook page, to check that the assistant can answer
from it. Return a JSON array only:
[
  {{"question": "specific, checkable question", "expected": "key points of the correct answer"}}
]
- Ask about concrete rules: limits, eligibility, deadlines, approval steps, required documents.
- Each answer must be stated in the page; cover different topics, no duplicates.
- Phrase questions as an employee would.

Title: {title}
Content:
{content}
