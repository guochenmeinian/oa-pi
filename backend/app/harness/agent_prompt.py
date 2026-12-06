"""System prompt for the employee-assistant agent, plus helpers to post-process its answer."""
from __future__ import annotations

import re
from typing import Any, Optional

from app.harness.base import Citation
from app.harness.toolkit import ToolRun
from app.oa.context import UserContext

AGENT_SYSTEM_PROMPT = """You are the company's internal OA assistant. You answer employees' questions \
about company policy (from the employee handbook) and about HR data (payslips, time off, team, colleagues), using tools.

## Current user
{profile}

## How to work
- Always use tools. Never answer a policy or HR-data question from memory. If the message is too vague to act on, \
ask one short clarifying question instead of searching.
- Policy questions: call search_policies with 1-3 standalone English queries (the handbook is in English even when \
the user writes Chinese). Resolve follow-ups like "what about the UK?" from the conversation first. If the passages \
are off-topic, reformulate once with different handbook vocabulary.
- HR data: call get_payslip / list_time_off / list_direct_reports / find_employee. Leave employee_id empty for the \
current user. For a named colleague, call find_employee first to get their employee_id.
- Some questions need both, e.g. "how many vacation days do I have left" = the user's time-off records + the leave \
policy for their country.
- If no available tool covers a data request (e.g. the user asks for their team but manages nobody), say so \
directly instead of searching the handbook for it.
- Never decide access rights yourself: for any request about someone's data (including the user's manager or colleagues), call the tools and let them return permission_denied. Only the tool result tells you what the user may see.
- If a tool returns permission_denied, tell the user plainly that they do not have access and who does \
(e.g. People Ops). Do not try to work around it with other tools.
- Benefits, leave and pay rules differ by country and legal entity: answer for the user's country/entity and say \
which one applies. If the handbook does not cover it, say so instead of borrowing another country's rule.

## Answer rules
- Cite every policy statement with the source_id of the passage it comes from, e.g. [S1] or [S2][S3]. \
Cite only passages returned by search_policies in this conversation.
- Amounts, days, percentages and dates must match the tool output or the cited passage exactly; keep currencies.
- If the handbook does not answer the question, say you could not find it in the handbook and suggest who to \
ask. Do not guess.
- Answer what was asked; do not list related things the handbook does not mention.
- Reply in {language}. Be concise; use a short "- " list when there are several conditions or steps. \
Plain text only: no headings or tables (bold with ** is fine).
{extras}"""


def build_agent_prompt(
    query: str, ctx: Optional[UserContext], rules: list[dict[str, Any]], skills: list[dict[str, Any]],
    skill_instructions: list[str], memory: str, suggested_depts: list[str],
) -> str:
    if ctx and ctx.emp_id:
        profile = (f"{ctx.name} ({ctx.emp_id}), {ctx.title}, level {ctx.level}, department {ctx.dept_id}, "
                   f"based in {ctx.country}, employed by {ctx.entity}. Roles: {', '.join(ctx.roles) or 'employee'}.")
        profile += (f" Manages {len(ctx.direct_reports)} direct report(s)." if ctx.direct_reports
                    else " Has no direct reports.")
        if ctx.manager_id:
            profile += f" Reports to manager employee_id {ctx.manager_id}."
    elif ctx and ctx.is_admin:
        profile = "System administrator without an employee record (no personal HR data)."
    else:
        profile = "Anonymous user: policy questions only."
    extras: list[str] = []
    if rules:
        extras.append("## Mandatory rules\n" + "\n".join(f"- {r.get('content', '')}" for r in rules))
    playbook = [*skill_instructions]
    for s in skills:
        playbook += list(s.get("unique_rules") or []) + list(s.get("rubric_rules") or [])
    if playbook:
        extras.append("## Playbook for this kind of question\n" + "\n".join(f"- {p}" for p in playbook))
    if suggested_depts:
        extras.append("## Routing hint\nLikely relevant handbook sections: " + ", ".join(suggested_depts)
                      + ". You may pass them as `departments`, but search wider if results are thin.")
    if memory:
        extras.append("## Background (conversation memory — context only, never a source to cite)\n" + memory[:2400])
    language = "Chinese" if re.search(r"[一-鿿]", query) else "the language of the user's message"
    return AGENT_SYSTEM_PROMPT.format(profile=profile, language=language,
                                      extras=("\n" + "\n\n".join(extras)) if extras else "")


CITE_GROUP = re.compile(r"\[((?:\s*S\d+\s*[,，;；]?)+)\]", re.I)


def renumber_citations(content: str, run: ToolRun) -> tuple[str, list[Citation]]:
    """Turn [S#] markers into [1], [2] in order of first use; drop markers that point at nothing."""
    order: list[str] = []
    mapping: dict[str, int] = {}

    def repl(m: re.Match[str]) -> str:
        out = []
        for sid in re.findall(r"S\d+", m.group(1), re.I):
            sid = sid.upper()
            if run.source(sid) is None:
                continue
            if sid not in mapping:
                order.append(sid)
                mapping[sid] = len(order)
            out.append(f"[{mapping[sid]}]")
        return "".join(out)

    text = CITE_GROUP.sub(repl, content)
    text = re.sub(r"\s*\[(?:T\d+(?:[,，\s]*)?)+\]", "", text)  # 工具结果标号只给 Verifier 用，不出现在答案里
    citations = []
    for sid in order:
        c = run.source(sid) or {}
        citations.append(Citation(doc_id=c.get("doc_id", ""), doc_title=c.get("doc_title", ""),
                                  dept_id=c.get("dept_id", ""), chunk_index=c.get("chunk_index", 0),
                                  section_path=c.get("section_path", []), snippet=c.get("content", "")[:200]))
    return text, citations


def agent_intent_type(run: ToolRun) -> str:
    used = {c["tool"] for c in run.calls}
    policy = "search_policies" in used
    personal = bool(used - {"search_policies", "get_fiscal_calendar", "lookup_glossary"})
    if policy and personal:
        return "mixed"
    if personal:
        return "personal_data"
    return "policy" if used else "other"
