"""部门路由关键词（中英文），供 DeptRouter 与 IntentAgent 的无 LLM 回退共用。

部门 id 与 data/org/departments.json 一致（来自 GitLab Handbook 的顶层目录）。
"""
from __future__ import annotations

import re

DEPT_KEYWORDS: dict[str, list[str]] = {
    "dept_people": [
        "onboarding", "offboarding", "promotion", "performance review", "probation", "relocation", "visa",
        "time off", "pto", "vacation", "sick leave", "leave of absence", "harassment", "hiring", "recruit",
        "入职", "离职", "晋升", "绩效", "试用期", "休假", "年假", "病假", "请假", "招聘", "签证",
    ],
    "dept_total_rewards": [
        "benefit", "compensation", "salary", "bonus", "equity", "stock option", "parental leave", "maternity",
        "paternity", "pension", "401k", "health insurance", "allowance", "stipend",
        "福利", "薪酬", "工资", "奖金", "期权", "股票", "产假", "陪产假", "育儿假", "养老金", "医保", "补贴",
    ],
    "dept_finance": [
        "expense", "reimburse", "travel", "hotel", "per diem", "invoice", "procurement", "purchase order",
        "corporate card", "fiscal", "budget", "payroll", "accounts payable",
        "报销", "差旅", "出差", "酒店", "发票", "采购", "预算", "财年", "公司卡",
    ],
    "dept_legal": [
        "contract", "legal", "privacy", "gdpr", "anti-corruption", "bribery", "gift", "conflict of interest",
        "code of conduct", "insider trading", "compliance",
        "合同", "法务", "隐私", "反腐", "贿赂", "礼品", "利益冲突", "行为准则", "合规",
    ],
    "dept_security": [
        "security", "password", "phishing", "incident", "vulnerability", "mfa", "2fa", "encryption",
        "data classification", "access review",
        "安全", "密码", "钓鱼", "漏洞", "加密", "数据分级", "安全事件",
    ],
    "dept_it": [
        "laptop", "okta", "slack", "zoom", "google workspace", "access request", "it help", "service desk",
        "hardware", "software license", "vpn",
        "电脑", "笔记本", "账号", "权限申请", "软件", "硬件", "IT",
    ],
    "dept_company": [
        "values", "mission", "okr", "communication", "meeting", "all-remote", "remote work", "leadership",
        "价值观", "使命", "沟通", "会议", "远程办公", "领导力",
    ],
}


def _hit(keyword: str, text: str) -> bool:
    """英文关键词按词边界匹配（避免 "it" 命中 "limit"，允许 "benefit" 命中 "benefits"）；中文直接子串匹配。"""
    k = keyword.lower()
    if k.isascii():
        return re.search(rf"\b{re.escape(k)}", text) is not None
    return k in text


def match_departments(query: str, valid: set[str] | None = None) -> tuple[list[str], dict[str, list[str]]]:
    """关键词匹配部门，返回 (部门列表, 每个部门命中的关键词)。大小写不敏感。"""
    text = query.lower()
    matched: list[str] = []
    reasons: dict[str, list[str]] = {}
    for dept_id, keywords in DEPT_KEYWORDS.items():
        if valid is not None and dept_id not in valid:
            continue
        hits = [k for k in keywords if _hit(k, text)]
        if hits:
            matched.append(dept_id)
            reasons[dept_id] = hits
    return matched, reasons
