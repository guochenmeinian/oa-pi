"""元问题直答：问候、"你能做什么"、"你是谁"、致谢。

这类问题没有制度依据可查，进 RAG 只会召回无关条款。用确定性规则识别（短句 + 无业务关键词），
按当前用户的工具白名单生成能力说明。
"""
from __future__ import annotations

import re
from typing import Optional

from app.oa.context import UserContext
from app.oa.departments import match_departments

PATTERNS: dict[str, re.Pattern[str]] = {
    "capability": re.compile(
        r"你(?:能|会|可以)(?:做|干|帮)|能(?:做|干)(?:点)?(?:啥|什么|嘛)|有(?:啥|什么)(?:用|功能)|怎么用|使用说明|帮助|"
        r"what can you do|what do you do|how (?:can|do) (?:you|i) (?:help|use)|^help\b|capabilit", re.I),
    "identity": re.compile(r"你是谁|你叫什么|你是什么|who are you|what are you", re.I),
    "greeting": re.compile(r"^(?:你好|您好|嗨|哈喽|在吗|在不在|早上好|晚上好|hi|hello|hey|good (?:morning|afternoon|evening))\b",
                           re.I),
    "thanks": re.compile(r"^(?:谢谢|多谢|感谢|thanks|thank you|thx)\b", re.I),
}
MAX_LEN = 40  # 元问题都很短；长句即使含"帮助"也多半是业务问题

TOOL_EXAMPLES = {
    "get_payslip": ("查工资条", "payslips", "上个月工资到手多少？", "What was my net pay last month?"),
    "list_time_off": ("查休假记录", "time off", "我今年休了几天年假？", "How many vacation days have I taken in 2026?"),
    "list_direct_reports": ("看直属下属及其休假", "your direct reports", "我的团队有谁？", "Who reports to me?"),
    "find_employee": ("查同事的部门、职位、经理", "colleagues' team and manager", "Samuel Clarke 是哪个部门的？",
                     "Who is Samuel Clarke?"),
}


def classify(query: str) -> Optional[str]:
    if not re.search(r"[A-Za-z0-9\u4e00-\u9fff]", query):  # 只有标点 / 表情："??"、"。。。"
        return "unclear"
    q = query.strip().strip("?？!！。.~ ")
    if not q or len(q) > MAX_LEN or match_departments(q)[0]:
        return None
    for kind, pattern in PATTERNS.items():
        if pattern.search(q):
            return kind
    return None


def answer(kind: str, query: str, ctx: Optional[UserContext], tools: list[str]) -> str:
    zh = bool(re.search(r"[一-鿿]", query))
    name = ctx.name if ctx and ctx.name else ""
    if kind == "thanks":
        return "不客气，还有问题随时问。" if zh else "You're welcome — ask any time."
    if kind == "unclear":
        return ("没太明白你的意思，可以说具体一点吗？比如：出差酒店每晚上限是多少？或者：我上个月工资到手多少？"
                if zh or not re.search(r"[A-Za-z]", query) else
                "Could you say a bit more? e.g. What is the hotel limit for business travel?")
    if kind == "identity":
        return ((f"我是公司内部的 OA 员工助手{('，正在为 ' + name + ' 服务') if name else ''}。"
                 "我能按员工手册回答制度问题（附原文引用），也能按你的权限查工资条、休假等个人数据。问「你能做什么」看具体示例。")
                if zh else
                "I'm the company's internal OA assistant: handbook answers with citations, plus your "
                "own HR data within your permissions. Ask \"what can you do\" for examples.")
    head = {
        "greeting": f"你好{('，' + name) if name else ''}！" if zh else f"Hi{(' ' + name) if name else ''}!",
        "identity": "我是公司内部的 OA 员工助手。" if zh else "I'm the company's internal OA assistant.",
        "capability": "我能帮你做两类事：" if zh else "I can help with two kinds of things:",
    }[kind]
    where = f"（你在 {ctx.country}，福利、假期类问题我会按 {ctx.entity} 的规定回答）" if zh and ctx and ctx.country else ""
    lines = [head]
    if zh:
        lines.append(f"1. 制度问答：报销与差旅、假期与福利、薪酬、入职离职、信息安全、IT、合规等，答案引用员工手册原文{where}。"
                     "例如：出差酒店每晚上限是多少？")
    else:
        lines.append("1. Policy questions — expenses and travel, leave and benefits, compensation, onboarding, security, IT, "
                     "compliance — answered from the employee handbook with citations. e.g. What is the hotel limit for business travel?")
    usable = [t for t in tools if t in TOOL_EXAMPLES]
    if usable:
        lines.append("2. 查你的个人数据（按你的权限）：" if zh else "2. Your own HR data (within your permissions):")
        for t in usable:
            label_zh, label_en, ex_zh, ex_en = TOOL_EXAMPLES[t]
            lines.append(f"   - {label_zh}，例如：{ex_zh}" if zh else f"   - {label_en}: e.g. {ex_en}")
        if ctx and not ctx.can("payslip:any"):
            lines.append("   别人的工资条（包括下属）只有 People Ops 能查。" if zh else
                         "   Other people's payslips (including your reports') are visible only to People Ops.")
    return "\n".join(lines)
