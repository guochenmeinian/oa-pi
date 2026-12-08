"""合成组织数据：员工、汇报关系、薪酬、工资条、休假记录、角色权限。

部门结构和岗位名称取自 GitLab Handbook（部门目录 + job-description-library），
人名、薪酬、工资条全部为合成数据（固定随机种子，可复现），不代表 GitLab 真实薪酬。

输出（data/org/）：
  departments.json  employees.json  compensation.json  payslips.jsonl  time_off.jsonl
  glossary.json     calendar.json

用法（在 backend/ 下）：python -m scripts.data.build_org --headcount 400
"""
from __future__ import annotations

import argparse
import json
import math
import random
import re
from datetime import date, timedelta

from scripts.data.config import (
    DEPARTMENTS, ENTITIES, IC_LEVELS, JOB_LIBRARY, MGMT_LEVELS, ORG_DIR, RAW_HANDBOOK, ROLE_CAPABILITIES,
)

FIRST = ["Maya", "Liam", "Sofia", "Noah", "Aisha", "Lucas", "Mei", "Mateo", "Priya", "Ethan", "Yuki", "Omar",
         "Elena", "Kofi", "Hana", "Diego", "Chloe", "Arjun", "Ingrid", "Tomás", "Leila", "Jonas", "Amara", "Ravi",
         "Clara", "Min-jun", "Fatima", "Oliver", "Zara", "Pedro", "Nina", "Kenji", "Grace", "Hugo", "Anika", "Felix",
         "Isabel", "Samuel", "Laila", "Marco", "Eva", "Daniel", "Sara", "Wei", "Julia", "Adam", "Lina", "Victor"]
LAST = ["Chen", "Smith", "Garcia", "Müller", "Okafor", "Kim", "Patel", "Rossi", "Johansson", "Silva", "Nguyen",
        "Brown", "Tanaka", "Dubois", "Kowalski", "Haddad", "Murphy", "Singh", "Lopez", "Van Dijk", "Ahmed", "Wilson",
        "Schmidt", "Costa", "Ivanova", "Park", "Nakamura", "Clarke", "Moreau", "Hughes", "Fernández", "Novak"]
SENIORITY = re.compile(r"^(senior|staff|principal|distinguished|associate|intermediate|junior|lead)\s+", re.I)
# 滚动 12 个月（截至 2026-12-04，12 月工资尚未发放）
MONTHS = ["2025-12"] + [f"2026-{m:02d}" for m in range(1, 12)]


def job_titles(job_dir: str) -> list[str]:
    titles = set()
    root = JOB_LIBRARY / job_dir
    for path in ([root] if root.is_file() else root.rglob("*.md")):
        m = re.search(r'^title:\s*"?(.+?)"?\s*$', path.read_text(encoding="utf-8", errors="ignore"), re.M)
        if not m:
            continue
        t = SENIORITY.sub("", m.group(1).strip())
        if not re.search(r"manager|director|vp|vice president|chief|head of|officer|board|roles|leadership|famil|intern|:", t, re.I):
            titles.add(t)
    return sorted(titles) or ["Specialist"]


def allocate(headcount: int) -> dict[str, int]:
    total = sum(d["headcount_weight"] for d in DEPARTMENTS)
    sizes = {d["_id"]: max(3, round(headcount * d["headcount_weight"] / total)) for d in DEPARTMENTS}
    return sizes


def derive_roles(emp: dict, has_reports: bool) -> list[str]:
    roles = ["employee"]
    if has_reports:
        roles.append("manager")
    if emp["level"] in ("VP", "CEO"):
        roles.append("dept_head")
    roles += {"dept_people": ["people_ops"], "dept_total_rewards": ["people_ops"], "dept_finance": ["finance_ops"],
              "dept_security": ["security"], "dept_legal": ["legal"]}.get(emp["dept_id"], [])
    return roles


def build(headcount: int, seed: int) -> None:
    rng = random.Random(seed)
    ORG_DIR.mkdir(parents=True, exist_ok=True)
    weights = [e["weight"] for e in ENTITIES]
    used_names: set[str] = set()
    employees: list[dict] = []

    def new_emp(dept: dict, title: str, level: str, track: str, manager_id: str | None,
                r: random.Random | None = None) -> dict:
        r = r or rng
        while True:
            name = f"{r.choice(FIRST)} {r.choice(LAST)}"
            if name not in used_names:
                used_names.add(name)
                break
        ent = r.choices(ENTITIES, weights)[0]
        hire = date(2016, 1, 1) + timedelta(days=r.randint(0, 3650))
        emp = {
            "emp_id": f"E{len(employees) + 1:04d}", "name": name,
            "username": re.sub(r"[^a-z.]", "", name.lower().replace(" ", ".").replace("ü", "u").replace("á", "a")),
            "email": f"{name.lower().replace(' ', '.')}@example.com",
            "dept_id": dept["_id"], "title": title, "level": level, "track": track, "manager_id": manager_id,
            "country": ent["country"], "entity": ent["entity"], "currency": ent["currency"],
            "hire_date": hire.isoformat(),
        }
        employees.append(emp)
        return emp

    sizes = allocate(headcount)
    company = next(d for d in DEPARTMENTS if d["_id"] == "dept_company")
    ceo = new_emp(company, "Chief Executive Officer", "CEO", "mgmt", None)
    dept_heads: dict[str, str] = {}
    for dept in DEPARTMENTS:
        n = sizes[dept["_id"]] - (1 if dept is company else 0)
        if n <= 0:
            continue
        titles = sorted({t for j in dept["jobs"] for t in job_titles(j)})
        if dept is company:
            head = ceo
        else:
            head = new_emp(dept, f"VP, {dept['name']}", "VP", "mgmt", ceo["emp_id"])
            n -= 1
        dept_heads[dept["_id"]] = head["emp_id"]
        n_dir = n // 40
        directors = [new_emp(dept, f"Director, {dept['name']}", rng.choice(["Director", "Senior Director"]), "mgmt",
                             head["emp_id"]) for _ in range(n_dir)]
        n_mgr = max(1, math.ceil((n - n_dir) / 8)) if n - n_dir > 3 else 0
        managers = [new_emp(dept, f"Manager, {dept['name']}", rng.choice(["Manager", "Senior Manager"]), "mgmt",
                            rng.choice(directors)["emp_id"] if directors else head["emp_id"]) for _ in range(n_mgr)]
        for _ in range(n - n_dir - n_mgr):
            level = rng.choices([l for l, _ in IC_LEVELS], [2, 5, 5, 2, 1])[0]
            boss = rng.choice(managers or directors or [head])
            new_emp(dept, f"{level} {rng.choice(titles)}" if level != "Intermediate" else rng.choice(titles),
                    level, "ic", boss["emp_id"])

    # 近两个月入职的新人（独立随机数，不影响前面已生成的员工）：给"新人入职跟进"类功能提供数据。
    # 两位固定挂在演示账号的团队下（Lucas Haddad / IT，Grace Patel / Finance），其余随机挂到某位经理下。
    hire_rng = random.Random(seed + 1)
    by_name = {e["name"]: e for e in employees}
    mgr_pool = [e for e in employees if e["level"] in {"Manager", "Senior Manager"}]
    for name, hired in [("Lucas Haddad", date(2026, 11, 16)), ("Grace Patel", date(2026, 10, 19)),
                        (None, date(2026, 11, 2)), (None, date(2026, 11, 30))]:
        boss = by_name.get(name) if name else hire_rng.choice(mgr_pool)
        if boss is None:
            continue
        dept = next(d for d in DEPARTMENTS if d["_id"] == boss["dept_id"])
        titles = sorted({t for j in dept["jobs"] for t in job_titles(j)})
        level = hire_rng.choice(["Associate", "Intermediate", "Senior"])
        emp = new_emp(dept, f"{level} {hire_rng.choice(titles)}" if level != "Intermediate" else hire_rng.choice(titles),
                      level, "ic", boss["emp_id"], hire_rng)
        emp["hire_date"] = hired.isoformat()

    reports: dict[str, list[str]] = {}
    for e in employees:
        if e["manager_id"]:
            reports.setdefault(e["manager_id"], []).append(e["emp_id"])
    for e in employees:
        e["direct_reports"] = reports.get(e["emp_id"], [])
        e["roles"] = derive_roles(e, bool(e["direct_reports"]))
        e["capabilities"] = sorted({c for r in e["roles"] for c in ROLE_CAPABILITIES[r]})

    # ---------- 薪酬与工资条 ----------
    ic_base = dict(IC_LEVELS)
    ent_by_country = {x["country"]: x for x in ENTITIES}
    comp, payslips, time_off = [], [], []
    # 让每月工资条有真实的起伏：4 月调薪、3 月发上一财年奖金（财年 1 月 31 日结束）、技术岗值班补贴、偶尔的即时奖励、
    # 美国 1 月起医保换新年度费率。用独立的随机数，不影响其它数据（员工、休假）的生成结果。
    pay_rng = random.Random(seed + 2)
    for e in employees:
        ent = ent_by_country[e["country"]]
        base_usd = {"CEO": 450_000}.get(e["level"]) or ic_base.get(e["level"]) or MGMT_LEVELS[e["level"]]
        base_local = round(base_usd * ent["loc_factor"] * rng.uniform(0.9, 1.1) * ent["fx"], -2)
        k401 = e["country"] == "United States" and rng.random() < 0.7
        tenured = e["hire_date"] < "2026-01-01"
        raise_pct = round(pay_rng.uniform(0.02, 0.08), 3) if tenured and pay_rng.random() < 0.85 else 0.0
        old_base = round(base_local / (1 + raise_pct), -2) if raise_pct else base_local
        bonus_pct = pay_rng.uniform(0.04, 0.15) if e["hire_date"] < "2025-08-01" and pay_rng.random() < 0.75 else 0.0
        # 工程 / IT / 安全 / 支持的个人贡献者轮值 on-call，按当月值班次数发补贴
        on_call = (e["dept_id"] in {"dept_engineering", "dept_it", "dept_security", "dept_support"}
                   and e["track"] == "ic" and pay_rng.random() < 0.6)
        comp.append({"emp_id": e["emp_id"], "currency": ent["currency"], "base_salary": base_local,
                     "pay_frequency": "monthly", "retirement_401k_rate": 0.04 if k401 else 0.0,
                     "effective_date": "2026-04-01" if raise_pct else max(e["hire_date"], "2026-01-01"),
                     **({"previous_base_salary": old_base, "raise_pct": raise_pct} if raise_pct else {})})
        for month in MONTHS:
            if month < e["hire_date"][:7]:
                continue
            annual = base_local if month >= "2026-04" else old_base
            earnings = {"base": round(annual / 12, 2)}
            if month == "2026-03" and bonus_pct:
                earnings["annual_bonus"] = round(old_base * bonus_pct, -1)
            if on_call:
                shifts = pay_rng.choice([0, 0, 1, 2, 2, 3, 4])
                if shifts:
                    earnings["on_call"] = round(shifts * 150 * ent["fx"], 2)
            spot = pay_rng.random() < 0.04
            if spot:
                earnings["spot_bonus"] = round(pay_rng.choice([250, 500, 750, 1000]) * ent["fx"], -1)
            gross = round(sum(earnings.values()), 2)
            unpaid_days = rng.choice([1, 2, 3]) if rng.random() < 0.05 else 0
            unpaid = round(annual / 260 * unpaid_days, 2)
            bonus = earnings.get("annual_bonus", 0) + earnings.get("spot_bonus", 0)
            taxable = gross - unpaid
            # 奖金按更高的边际税率扣税，所以发奖金的月份到手比例更低
            deductions = {"income_tax": round((taxable - bonus) * ent["tax"] + bonus * (ent["tax"] + 0.1), 2),
                          "social_security": round(taxable * ent["social"], 2)}
            if e["country"] == "United States":
                deductions["health_insurance"] = 250.0 if month < "2026-01" else 268.0
                if k401:
                    deductions["retirement_401k"] = round(taxable * 0.04, 2)
            if unpaid:
                deductions["unpaid_leave"] = unpaid
            payslips.append({"emp_id": e["emp_id"], "period": month, "currency": ent["currency"],
                             "earnings": earnings, "gross": gross, "unpaid_leave_days": unpaid_days,
                             "deductions": deductions, "net": round(gross - sum(deductions.values()), 2)})
        for i in range(rng.randint(2, 6)):
            start = date(2026, 1, 5) + timedelta(days=rng.randint(0, 320))
            days = rng.choice([1, 1, 2, 3, 5, 10])
            kind = rng.choices(["vacation", "sick", "family", "public_holiday_swap"], [6, 3, 1, 1])[0]
            if start < date.fromisoformat(e["hire_date"]) + timedelta(days=30):  # 新人入职首月没有假期记录（先抽完随机数，保证其他人数据不变）
                continue
            time_off.append({"id": f"TO-{e['emp_id']}-{i}", "emp_id": e["emp_id"],
                             "type": kind,
                             "start": start.isoformat(), "end": (start + timedelta(days=days - 1)).isoformat(),
                             "days": days, "status": "approved" if start < date(2026, 12, 4) else "planned"})

    departments = [{"_id": d["_id"], "name": d["name"], "category": d["category"], "scope": d["scope"],
                    "handbook_sections": d["sections"], "head_emp_id": dept_heads.get(d["_id"]),
                    "headcount": sum(1 for e in employees if e["dept_id"] == d["_id"])} for d in DEPARTMENTS]

    def dump(name: str, obj) -> None:
        (ORG_DIR / name).write_text(json.dumps(obj, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    def dump_lines(name: str, rows: list[dict]) -> None:
        with (ORG_DIR / name).open("w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")

    dump("departments.json", departments)
    dump("employees.json", employees)
    dump("compensation.json", comp)
    dump_lines("payslips.jsonl", payslips)
    dump_lines("time_off.jsonl", time_off)
    dump("glossary.json", build_glossary())
    dump("calendar.json", {
        "fiscal_year": "FY2027", "fiscal_year_start": "2026-02-01", "fiscal_year_end": "2027-01-31",
        "fiscal_quarter_ends": ["2026-04-30", "2026-07-31", "2026-10-31", "2027-01-31"],
        "note": "GitLab 财年于 1 月 31 日结束（见 handbook finance/expenses）",
    })

    print(f"employees: {len(employees)}  payslips: {len(payslips)}  time_off: {len(time_off)}")
    role_count: dict[str, int] = {}
    for e in employees:
        for r in e["roles"]:
            role_count[r] = role_count.get(r, 0) + 1
    print("roles:", role_count)
    print("countries:", {c: sum(1 for e in employees if e["country"] == c) for c in sorted({e["country"] for e in employees})})


def build_glossary() -> list[dict]:
    """同义词表：handbook 的 misused_terms（避免用语 → 推荐用语）+ OA 常用说法。"""
    entries = [
        {"canonical": "paid time off", "synonyms": ["PTO", "vacation", "annual leave", "holiday", "day off"]},
        {"canonical": "expense reimbursement", "synonyms": ["expense report", "reimburse", "claim expenses", "Navan expense"]},
        {"canonical": "team member", "synonyms": ["employee", "staff", "colleague"]},
        {"canonical": "parental leave", "synonyms": ["maternity leave", "paternity leave", "baby leave"]},
        {"canonical": "laptop", "synonyms": ["computer", "notebook", "work machine"]},
        {"canonical": "payslip", "synonyms": ["pay stub", "salary slip", "paycheck"]},
    ]
    path = RAW_HANDBOOK / "data" / "misused_terms.yml"
    try:
        import yaml  # noqa: PLC0415
        for item in yaml.safe_load(path.read_text(encoding="utf-8")) or []:
            avoid, use = item.get("avoid") or [], item.get("use_instead") or []
            avoid = [avoid] if isinstance(avoid, str) else avoid
            if use and avoid and not item.get("exclude_from_exports"):
                entries.append({"canonical": str(use[0]), "synonyms": [str(a) for a in avoid]})
    except Exception as exc:  # noqa: BLE001
        print(f"跳过 misused_terms.yml: {exc}")
    return entries


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--headcount", type=int, default=400)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    build(args.headcount, args.seed)


if __name__ == "__main__":
    main()
