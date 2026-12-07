"""数据构建的共享配置：路径、部门映射、访问控制、地区实体。

语料来自 GitLab Handbook（CC BY-SA 4.0）；员工、薪酬、工资条全部为合成数据。
"""
from __future__ import annotations

from pathlib import Path

import os

PROJECT_ROOT = Path(__file__).resolve().parents[3]
# 容器内 backend 位于 /app，通过 OA_DATA_DIR 指向挂载的 data 目录
DATA_DIR = Path(os.environ.get("OA_DATA_DIR") or PROJECT_ROOT / "data")
RAW_HANDBOOK = DATA_DIR / "raw" / "handbook"
HANDBOOK_CONTENT = RAW_HANDBOOK / "content" / "handbook"
JOB_LIBRARY = RAW_HANDBOOK / "content" / "job-description-library"
CORPUS_DIR = DATA_DIR / "corpus"
ORG_DIR = DATA_DIR / "org"
EVAL_DIR = DATA_DIR / "eval"

HANDBOOK_REPO = "https://gitlab.com/gitlab-com/content-sites/handbook.git"
HANDBOOK_URL = "https://handbook.gitlab.com/handbook/"

# 部门：handbook 顶层目录 → 部门。scope 决定默认是否入库：
#   core     默认入库（制度问答主体）
#   standard core + 工程类（体量大，用于检索规模和干扰项）
#   full     全部目录
DEPARTMENTS: list[dict] = [
    {"_id": "dept_people", "name": "People Group", "category": "hr", "scope": "core",
     "sections": ["people-group", "people-policies", "hiring", "labor-and-employment-notices"],
     "jobs": ["people-group"], "headcount_weight": 4},
    {"_id": "dept_total_rewards", "name": "Total Rewards", "category": "hr", "scope": "core",
     "sections": ["total-rewards"], "jobs": ["people-group"], "headcount_weight": 1},
    {"_id": "dept_finance", "name": "Finance", "category": "finance", "scope": "core",
     "sections": ["finance"], "jobs": ["finance/finance", "finance/accounting-operations", "finance/tax", "finance/corporate-controller"], "headcount_weight": 5},
    {"_id": "dept_legal", "name": "Legal & Corporate Affairs", "category": "legal", "scope": "core",
     "sections": ["legal"], "jobs": ["legal-and-corporate-affairs"], "headcount_weight": 3},
    {"_id": "dept_security", "name": "Security", "category": "security", "scope": "core",
     "sections": ["security"], "jobs": ["security"], "headcount_weight": 5},
    {"_id": "dept_it", "name": "Enterprise Technology & IT", "category": "it", "scope": "core",
     "sections": ["business-technology", "eta", "tools-and-tips"], "jobs": ["finance/information-technology", "finance/bt-servicedesk-analyst.md", "finance/integrations-engineer.md"], "headcount_weight": 4},
    {"_id": "dept_company", "name": "Company & Leadership", "category": "general", "scope": "core",
     "sections": ["company", "communication", "leadership", "about", "ceo", "eba", "entity", "acquisitions"],
     "jobs": ["chief-executive-officer"], "headcount_weight": 1},
    {"_id": "dept_engineering", "name": "Engineering", "category": "engineering", "scope": "standard",
     "sections": ["engineering", "product-development"], "jobs": ["engineering"], "headcount_weight": 30},
    {"_id": "dept_product", "name": "Product", "category": "product", "scope": "full",
     "sections": ["product", "upstream-studios"], "jobs": ["product"], "headcount_weight": 6},
    {"_id": "dept_marketing", "name": "Marketing", "category": "marketing", "scope": "full",
     "sections": ["marketing"], "jobs": ["marketing"], "headcount_weight": 10},
    {"_id": "dept_sales", "name": "Sales", "category": "sales", "scope": "full",
     "sections": ["sales", "resellers", "solutions-architects"], "jobs": ["sales"], "headcount_weight": 18},
    {"_id": "dept_support", "name": "Customer Support & Success", "category": "support", "scope": "full",
     "sections": ["support", "customer-experience"], "jobs": ["engineering/support-engineer.md", "engineering/support-readiness-specialist.md"], "headcount_weight": 8},
    {"_id": "dept_data", "name": "Enterprise Data", "category": "data", "scope": "full",
     "sections": ["enterprise-data"], "jobs": ["marketing/enterprise-data"], "headcount_weight": 2},
]
SCOPE_ORDER = {"core": 0, "standard": 1, "full": 2}


def section_to_dept() -> dict[str, str]:
    return {s: d["_id"] for d in DEPARTMENTS for s in d["sections"]}


def depts_in_scope(scope: str) -> list[dict]:
    limit = SCOPE_ORDER[scope]
    return [d for d in DEPARTMENTS if SCOPE_ORDER[d["scope"]] <= limit]


# 访问控制（模拟规则，GitLab 原文是公开的）：路径前缀 → 可见范围，未命中的文档全员可见（acl = ["all"]）。
# 文档 ACL：手册绝大部分是全员可读的公开制度，只有真正的内部操作资料才限制。
# 取值：部门 id（dept_*）或角色（role:manager 等，见 employees.roles）；命中任意一项即可读。按顺序匹配，先写更具体的路径。
ACL_RULES: list[tuple[str, list[str]]] = [
    # 安全：员工上报事件要用的页面（找 on-call、严重级别）公开；红队、威胁情报、检测规则、内部应急手册只给安全团队
    ("security/security-operations/sirt/engaging-security-on-call", ["all"]),
    ("security/security-operations/sirt/severity-matrix", ["all"]),
    ("security/security-operations/trustandsafety/", ["all"]),
    ("security/security-operations/", ["dept_security", "role:security"]),
    # 财务：会计、财务计划（含人头预算）、应付账款内部流程只给财务；员工用的公司卡说明公开
    ("finance/accounts-payable/corp-credit-cards", ["all"]),
    ("finance/accounts-payable/", ["dept_finance", "role:finance_ops"]),
    ("finance/accounting/", ["dept_finance", "role:finance_ops"]),
    ("finance/financial-planning-and-analysis/", ["dept_finance", "role:finance_ops"]),
    # 人事：员工数据分析与数据治理只给 People Ops；离职操作流程给经理和 People Ops（离职 FAQ 公开）
    ("people-group/people-ops-tech-analytics/", ["dept_people", "role:people_ops"]),
    ("people-group/offboarding/faq", ["all"]),
    ("people-group/offboarding/", ["role:manager", "role:people_ops"]),
    # 经理用的人才评估、调薪沟通、绩效改进指南：经理、People Ops、Total Rewards 可读
    ("people-group/talent-assessment", ["role:manager", "role:people_ops", "dept_total_rewards"]),
    ("people-group/promotion-document-style-guide", ["role:manager", "role:people_ops", "dept_total_rewards"]),
    ("leadership/compensation-review-conversations", ["role:manager", "role:people_ops", "dept_total_rewards"]),
    ("leadership/underperformance", ["role:manager", "role:people_ops"]),
]

# 评测抽样的部门权重：按员工实际提问频率加权，人事、福利、财务问题占多数。
EVAL_DEPT_WEIGHTS = {"dept_people": 3, "dept_total_rewards": 2, "dept_finance": 2, "dept_legal": 1,
                     "dept_company": 1, "dept_security": 1, "dept_it": 1}


def acl_for(rel_path: str) -> list[str]:
    for prefix, depts in ACL_RULES:
        if rel_path.startswith(prefix):
            return depts
    return ["all"]


# 法律实体 / 国家：员工所在地 → 福利文档（用于"同一问题因地区不同而答案不同"）。
# weight 为合成员工的地区分布；tax/social 为合成工资条用的有效税率和社保比例（非真实税法）。
ENTITIES: list[dict] = [
    {"country": "United States", "entity": "GitLab Inc.", "currency": "USD", "fx": 1.0, "loc_factor": 1.0,
     "tax": 0.24, "social": 0.0765, "weight": 40, "benefits": "total-rewards/benefits/general-and-entity-benefits/inc-benefits-us/_index.md"},
    {"country": "United Kingdom", "entity": "GitLab Ltd", "currency": "GBP", "fx": 0.79, "loc_factor": 0.78,
     "tax": 0.26, "social": 0.12, "weight": 8, "benefits": "total-rewards/benefits/general-and-entity-benefits/ltd-benefits-uk.md"},
    {"country": "Ireland", "entity": "GitLab Ireland Ltd", "currency": "EUR", "fx": 0.92, "loc_factor": 0.75,
     "tax": 0.28, "social": 0.04, "weight": 4, "benefits": "total-rewards/benefits/general-and-entity-benefits/gitlab-ireland-ltd.md"},
    {"country": "Netherlands", "entity": "GitLab BV", "currency": "EUR", "fx": 0.92, "loc_factor": 0.74,
     "tax": 0.33, "social": 0.08, "weight": 5, "benefits": "total-rewards/benefits/general-and-entity-benefits/bv-benefits-netherlands.md"},
    {"country": "Belgium", "entity": "GitLab BV", "currency": "EUR", "fx": 0.92, "loc_factor": 0.70,
     "tax": 0.35, "social": 0.13, "weight": 1, "benefits": "total-rewards/benefits/general-and-entity-benefits/bv-benefits-belgium.md"},
    {"country": "Japan", "entity": "GitLab GK", "currency": "JPY", "fx": 150.0, "loc_factor": 0.66,
     "tax": 0.20, "social": 0.15, "weight": 2, "benefits": "total-rewards/benefits/general-and-entity-benefits/gitlab-gk.md"},
    {"country": "Germany", "entity": "Remote.com (PEO)", "currency": "EUR", "fx": 0.92, "loc_factor": 0.76,
     "tax": 0.30, "social": 0.20, "weight": 5, "benefits": "total-rewards/benefits/general-and-entity-benefits/remote-com.md"},
    {"country": "France", "entity": "GitLab France SAS", "currency": "EUR", "fx": 0.92, "loc_factor": 0.68,
     "tax": 0.22, "social": 0.22, "weight": 3, "benefits": "total-rewards/benefits/general-and-entity-benefits/france-sas.md"},
    {"country": "Canada", "entity": "GitLab Canada Corp", "currency": "CAD", "fx": 1.37, "loc_factor": 0.80,
     "tax": 0.26, "social": 0.07, "weight": 6, "benefits": "total-rewards/benefits/general-and-entity-benefits/canada-corp-benefits.md"},
    {"country": "Australia", "entity": "GitLab Pty Ltd", "currency": "AUD", "fx": 1.52, "loc_factor": 0.78,
     "tax": 0.28, "social": 0.0, "weight": 5, "benefits": "total-rewards/benefits/general-and-entity-benefits/pty-benefits-australia.md"},
    {"country": "New Zealand", "entity": "GitLab Pty Ltd", "currency": "NZD", "fx": 1.66, "loc_factor": 0.70,
     "tax": 0.27, "social": 0.03, "weight": 2, "benefits": "total-rewards/benefits/general-and-entity-benefits/pty-benefits-new-zealand.md"},
    {"country": "South Korea", "entity": "GitLab Korea Ltd", "currency": "KRW", "fx": 1380.0, "loc_factor": 0.62,
     "tax": 0.18, "social": 0.09, "weight": 2, "benefits": "total-rewards/benefits/general-and-entity-benefits/korea-ltd-benefits.md"},
    {"country": "Singapore", "entity": "GitLab Pte Ltd", "currency": "SGD", "fx": 1.34, "loc_factor": 0.80,
     "tax": 0.12, "social": 0.20, "weight": 3, "benefits": "total-rewards/benefits/general-and-entity-benefits/singapore-pte-ltd.md"},
    {"country": "India", "entity": "GitLab India Pvt Ltd", "currency": "INR", "fx": 83.0, "loc_factor": 0.40,
     "tax": 0.20, "social": 0.12, "weight": 6, "benefits": "people-policies/india-ltd/india-eop-policy.md"},
    {"country": "Brazil", "entity": "Remote.com (PEO)", "currency": "BRL", "fx": 5.0, "loc_factor": 0.45,
     "tax": 0.22, "social": 0.11, "weight": 4, "benefits": "total-rewards/benefits/general-and-entity-benefits/remote-com.md"},
    {"country": "Spain", "entity": "Remote.com (PEO)", "currency": "EUR", "fx": 0.92, "loc_factor": 0.62,
     "tax": 0.25, "social": 0.065, "weight": 3, "benefits": "total-rewards/benefits/general-and-entity-benefits/remote-com.md"},
]

# 职级：IC 和管理两条线；base_usd 为合成的美国基准年薪。
IC_LEVELS = [("Associate", 95_000), ("Intermediate", 125_000), ("Senior", 160_000),
             ("Staff", 200_000), ("Principal", 240_000)]
MGMT_LEVELS = {"Manager": 185_000, "Senior Manager": 215_000, "Director": 255_000,
               "Senior Director": 290_000, "VP": 340_000}

# 角色能力（由员工属性推导，见 build_org.derive_roles）。
ROLE_CAPABILITIES = {
    "employee": ["payslip:self", "time_off:self", "docs:public"],
    "manager": ["time_off:reports", "org:reports"],
    "dept_head": ["comp_summary:dept"],
    "people_ops": ["payslip:any", "time_off:any", "comp:any", "docs:dept_people"],
    "finance_ops": ["expense:any", "docs:dept_finance"],
    "security": ["docs:dept_security"],
    "legal": ["docs:dept_legal"],
}
