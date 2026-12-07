"""System prompt for the employee-assistant agent, plus helpers to post-process its answer."""
from __future__ import annotations

import re
from typing import Any, Optional

from app.prompts import load_prompt
from app.harness.base import Citation
from app.harness.toolkit import ToolRun
from app.oa.context import UserContext

AGENT_SYSTEM_PROMPT = load_prompt("agent/system")
# 缓存友好版本：去掉开头的"当前用户"段，由 build_agent_prompt 放到不变内容之后
CACHE_TEMPLATE = AGENT_SYSTEM_PROMPT.replace("## Current user\n{profile}\n\n", "", 1)


def build_agent_prompt(
    query: str, ctx: Optional[UserContext], rules: list[dict[str, Any]], skills: list[dict[str, Any]],
    skill_instructions: list[str], memory: str, suggested_depts: list[str],
    calendar: Optional[dict[str, Any]] = None, org: str = "", layout: str = "default",
) -> str:
    """layout=default：用户画像在最前。layout=cache：按变化频率从低到高排列，前缀尽量长期不变：
    通用说明（全员相同）→ 规则 → 技能目录（按角色）→ 当前用户与组织（按用户）→ 日历（按天）→ 本题提示与记忆（按请求）。"""
    if ctx and ctx.emp_id:
        profile = (f"{ctx.name} ({ctx.emp_id}), {ctx.title}, level {ctx.level}, department {ctx.dept_id}, "
                   f"based in {ctx.country}, employed by {ctx.entity}. Roles: {', '.join(ctx.roles) or 'employee'}.")
        profile += (f" Manages {len(ctx.direct_reports)} direct report(s)." if ctx.direct_reports
                    else " Has no direct reports.")
        if ctx.manager_id and not org:
            profile += f" Reports to manager employee_id {ctx.manager_id}."
        if org:
            profile += "\n\n## Organisation (from the HR directory)\n" + org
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
    if ctx is not None and (ctx.emp_id or ctx.is_admin):
        from app.skills.registry import catalog_text  # noqa: PLC0415
        catalog = catalog_text(ctx)
        if catalog:
            extras.append("## Skill catalog (load with load_skill(name))\n" + catalog)
    if calendar:
        extras.append("## Fiscal calendar\n" + ", ".join(f"{k}: {v}" for k, v in calendar.items() if k != "note"))
    if suggested_depts:
        extras.append("## Routing hint\nLikely relevant handbook sections: " + ", ".join(suggested_depts)
                      + ". You may pass them as `departments`, but search wider if results are thin.")
    if memory:
        extras.append("## Background (conversation memory — context only, never a source to cite)\n" + memory[:2400])
    language = "Chinese" if re.search(r"[一-鿿]", query) else "the language of the user's message"
    if layout == "cache":
        order = ["## Mandatory rules", "## Skill catalog", "## Fiscal calendar", "## Playbook", "## Routing hint", "## Background"]
        ranked = sorted(extras, key=lambda e: next((i for i, t in enumerate(order) if e.startswith(t)), 99))
        # 当前用户插在技能目录之后、日历之前
        at = next((i for i, e in enumerate(ranked) if e.startswith(("## Fiscal calendar", "## Playbook", "## Routing hint",
                                                                     "## Background"))), len(ranked))
        ranked.insert(at, "## Current user\n" + profile)
        return CACHE_TEMPLATE.format(language=language, extras="\n" + "\n\n".join(ranked))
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
    personal = bool(used - {"search_policies", "load_skill"})
    if used & {"prepare_request", "decide_request"}:
        return "action"
    if policy and personal:
        return "mixed"
    if personal:
        return "personal_data"
    return "policy" if used else "other"
