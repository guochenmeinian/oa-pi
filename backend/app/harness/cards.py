"""工具结果 → 前端结果卡片。

前端只认几种通用块，每个业务工具在这里把自己的返回值整理成块，新增工具不需要改前端：
  stats  {"kind": "stats", "items": [{"label", "value", "tone"?, "hint"?}]}
  bars   {"kind": "bars", "items": [{"label", "value", "segments": [{"value", "tone", "label"}], "max",
                                     "marker"?: {"value", "label"}, "tone"?}], "legend"?: [{"label", "tone"}]}
  table  {"kind": "table", "columns": [...], "rows": [[...]], "more"?: n, "tones"?: [[...]]}
  steps  {"kind": "steps", "items": [{"label", "who", "status", "note"?}]}
  note   {"kind": "note", "text", "tone"?}
tone 取值 ok / warn / bad / info / quiet / accent。卡片随 tool_end 事件推送（字段 card），并汇总到回答的 cards 里。
"""
from __future__ import annotations

from typing import Any, Callable, Optional

SYMBOL = {"USD": "$", "GBP": "£", "EUR": "€", "INR": "₹", "JPY": "¥", "CAD": "C$", "AUD": "A$", "NZD": "NZ$",
          "SGD": "S$", "KRW": "₩", "BRL": "R$"}
LEAVE = {"vacation": "年假", "sick": "病假", "family": "家事假", "parental": "育儿假", "unpaid": "无薪假",
         "public_holiday_swap": "调休"}
LEAVE_TONE = {"vacation": "accent", "sick": "warn", "family": "info", "parental": "ok", "unpaid": "quiet",
              "public_holiday_swap": "quiet"}
EARNINGS = {"base": "基本工资", "annual_bonus": "年度奖金", "on_call": "值班补贴", "spot_bonus": "即时奖励"}
DEDUCTIONS = {"income_tax": "个税", "social_security": "社保", "health_insurance": "医疗保险", "pension": "养老金",
              "national_insurance": "国民保险", "unpaid_leave": "无薪假扣款", "other": "其他"}
BUDGET = {"travel": "差旅", "training": "培训", "events": "活动", "software": "软件", "hardware": "硬件",
          "marketing": "市场", "contractors": "外包"}
STATUS = {"pending": ("审批中", "info"), "returned": ("待修改", "warn"), "approved": ("已通过", "ok"),
          "rejected": ("已驳回", "bad"), "cancelled": ("已撤回", "quiet"), "submitted": ("已提交", "info"),
          "open": ("待处理", "info"), "in_progress": ("处理中", "info"), "resolved": ("已解决", "ok"),
          "paid": ("已付款", "ok"), "in_use": ("使用中", "ok"), "returned_asset": ("已归还", "quiet"),
          "done": ("已完成", "ok"), "waiting": ("未开始", "quiet"), "skipped": ("已跳过", "quiet")}
MAX_ROWS = 8


def money(v: Any, cur: str = "USD") -> str:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return "—"
    sym = SYMBOL.get(cur or "USD", f"{cur} ")
    return f"{sym}{x:,.2f}"


def _status(s: Any) -> str:
    return STATUS.get(str(s), (str(s or "—"), "quiet"))[0]


def _status_tone(s: Any) -> str:
    return STATUS.get(str(s), ("", "quiet"))[1]


def _table(columns: list[str], rows: list[list[Any]], tones: Optional[list[list[str]]] = None,
           max_rows: int = MAX_ROWS) -> dict[str, Any]:
    out: dict[str, Any] = {"kind": "table", "columns": columns,
                           "rows": [["" if c is None else c for c in r] for r in rows[:max_rows]]}
    if len(rows) > max_rows:
        out["more"] = len(rows) - max_rows
    if tones:
        out["tones"] = tones[:max_rows]
    return out


# ---------------------------------------------------------------------------
def _compensation(args: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    if "grants" in r:
        total, vested = r.get("total_shares") or 0, r.get("total_vested") or 0
        return {"title": "股权", "icon": "award", "subtitle": r.get("name"), "blocks": [
            {"kind": "stats", "items": [
                {"label": "授予总数", "value": f"{total:,}"},
                {"label": "已归属", "value": f"{vested:,}", "tone": "ok"},
                {"label": "归属进度", "value": f"{(vested / total * 100 if total else 0):.0f}%"}]},
            {"kind": "bars", "items": [
                {"label": f"{g.get('type')} · {g.get('grant_date')}", "value": f"{g.get('vested_shares', 0):,} / {g.get('shares', 0):,}",
                 "max": g.get("shares") or 1, "segments": [{"value": g.get("vested_shares") or 0, "tone": "ok", "label": "已归属"}]}
                for g in r.get("grants") or []]},
            {"kind": "note", "text": ((r.get("grants") or [{}])[0].get("vesting_schedule") or {}).get("description", "")}]}
    cur = r.get("currency", "USD")
    ded = r.get("deductions") or {}
    total_ded = sum(float(v or 0) for v in ded.values())
    tones = ["warn", "info", "quiet", "bad", "accent"]
    segs = [{"value": float(r.get("net") or 0), "tone": "ok", "label": "实发"}] + [
        {"value": float(v or 0), "tone": tones[i % len(tones)], "label": DEDUCTIONS.get(k, k)}
        for i, (k, v) in enumerate(ded.items())]
    return {"title": f"工资条 · {r.get('period', '')}", "icon": "wallet", "subtitle": r.get("employee"), "blocks": [
        {"kind": "stats", "items": [
            {"label": "税前", "value": money(r.get("gross"), cur)},
            {"label": "扣除", "value": money(total_ded, cur), "tone": "warn"},
            {"label": "实发", "value": money(r.get("net"), cur), "tone": "ok"}]},
        {"kind": "bars", "items": [{"label": "构成", "value": money(r.get("gross"), cur),
                                     "max": float(r.get("gross") or 1), "segments": segs}],
         "legend": [{"label": f"{s['label']} {money(s['value'], cur)}", "tone": s["tone"]} for s in segs]},
        *([{"kind": "note", "text": "税前含 " + "、".join(
            f"{EARNINGS.get(k, k)} {money(v, cur)}" for k, v in (r.get("earnings") or {}).items() if k != "base")}]
          if len(r.get("earnings") or {}) > 1 else []),
        *([{"kind": "note", "text": f"含无薪假 {r['unpaid_leave_days']} 天", "tone": "warn"}]
          if r.get("unpaid_leave_days") else [])]}


def _time_off(args: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    by = r.get("days_taken_by_type") or {}
    total = float(r.get("total_days") or 0)
    statutory = float(r.get("statutory_min_leave_days") or 0)
    vacation = float(r.get("vacation_days") or 0)
    bar: dict[str, Any] = {"label": "已休", "value": f"{total:g} 天", "max": max(total, statutory, 1),
                           "segments": [{"value": float(v), "tone": LEAVE_TONE.get(k, "quiet"), "label": LEAVE.get(k, k)}
                                        for k, v in by.items() if v]}
    blocks: list[dict[str, Any]] = [
        {"kind": "stats", "items": [
            {"label": "今年已休", "value": f"{total:g} 天"},
            {"label": "年假", "value": f"{vacation:g} 天", "tone": "accent"},
            {"label": "法定最低年假", "value": f"{statutory:g} 天" if statutory else "—",
             "hint": r.get("country")},
            {"label": "病假（近 12 个月）", "value": f"{float(r.get('sick_days_rolling_12m') or 0):g} 天"}]},
        {"kind": "bars", "items": [bar], "legend": [{"label": f"{s['label']} {s['value']:g}", "tone": s["tone"]}
                                                     for s in bar["segments"]]}]
    if statutory:
        bar["marker"] = {"value": statutory, "label": f"法定 {statutory:g}"}
    upcoming = r.get("upcoming") or []
    pending = r.get("pending_requests") or []
    if upcoming or pending:
        rows = [[x.get("start"), x.get("end"), LEAVE.get(x.get("type") or x.get("leave_type"), x.get("type")),
                 "即将休假"] for x in upcoming] + \
               [[x.get("start"), x.get("end"), LEAVE.get(x.get("leave_type"), x.get("leave_type")), "审批中"]
                for x in pending]
        blocks.append(_table(["开始", "结束", "类型", "状态"], rows))
    recs = sorted(r.get("records") or [], key=lambda x: x.get("start", ""), reverse=True)
    if recs:
        blocks.append(_table(["开始", "结束", "类型", "天数"],
                             [[x.get("start"), x.get("end"), LEAVE.get(x.get("type"), x.get("type")), x.get("days")]
                              for x in recs]))
    return {"title": f"休假 · {r.get('year', '')}", "icon": "calendar", "subtitle": r.get("name"), "blocks": blocks}


def _team(args: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    members = r.get("members") or []
    away = r.get("away_next_days") or []
    away_ids = {a.get("emp_id") for a in away}
    blocks: list[dict[str, Any]] = [
        {"kind": "stats", "items": [
            {"label": "直属下属", "value": str(r.get("headcount", len(members)))},
            {"label": f"未来 {r.get('window_days', 14)} 天休假", "value": str(len(away_ids)),
             "tone": "warn" if away_ids else None},
            {"label": "待我审批", "value": str(r.get("pending_my_approval", 0)),
             "tone": "accent" if r.get("pending_my_approval") else None}]},
        _table(["成员", "职位", "国家", "在审申请"],
               [[m.get("name"), m.get("title"), m.get("country"), m.get("pending_requests") or ""] for m in members],
               [["", "", "", "info" if m.get("pending_requests") else ""] for m in members])]
    if away:
        blocks.append(_table(["休假", "类型", "开始", "结束"],
                             [[a.get("name"), LEAVE.get(a.get("type"), a.get("type")), a.get("start"), a.get("end")]
                              for a in away]))
    tasks = r.get("open_onboarding_tasks") or []
    if tasks:
        blocks.append(_table(["新人", "入职任务", "负责方", "截止"],
                             [[t.get("employee_name"), t.get("task"), t.get("owner"), t.get("due")] for t in tasks],
                             [["", "", "", "bad" if t.get("overdue") else ""] for t in tasks]))
    return {"title": "我的团队", "icon": "users", "subtitle": r.get("manager"), "blocks": blocks}


def _budget(args: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    lines = r.get("lines") or []
    alloc = sum(float(x.get("allocated_usd") or 0) for x in lines)
    remain = sum(float(x.get("remaining_usd") or 0) for x in lines)
    items = []
    for x in lines:
        pct = float(x.get("used_pct") or 0)
        items.append({"label": BUDGET.get(x.get("category"), x.get("category")),
                      "value": f"剩 {money(x.get('remaining_usd'))} · {pct:.0f}%",
                      "tone": "bad" if pct >= 90 else "warn" if pct >= 75 else None,
                      "max": float(x.get("allocated_usd") or 1),
                      "segments": [{"value": float(x.get("spent_usd") or 0), "tone": "info", "label": "已花"},
                                   {"value": float(x.get("committed_usd") or 0), "tone": "warn", "label": "已占用"}]})
    hot = [i["label"] for i in items if i.get("tone") == "bad"]
    return {"title": f"部门预算 · {r.get('fiscal_quarter', '')}", "icon": "chart",
            "subtitle": r.get("dept_id"), "blocks": [
                {"kind": "stats", "items": [
                    {"label": "分配", "value": money(alloc)},
                    {"label": "剩余", "value": money(remain), "tone": "ok"},
                    {"label": "使用率", "value": f"{((alloc - remain) / alloc * 100 if alloc else 0):.0f}%",
                     "tone": "bad" if alloc and (alloc - remain) / alloc >= 0.9 else None}]},
                {"kind": "bars", "items": items, "legend": [{"label": "已花", "tone": "info"},
                                                            {"label": "已占用（未付款）", "tone": "warn"},
                                                            {"label": "剩余", "tone": "quiet"}]},
                *([{"kind": "note", "text": f"{'、'.join(hot)} 已用 90% 以上", "tone": "bad"}] if hot else [])]}


def _requests(args: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    if "request_id" in r and "steps" in r:  # 单张详情
        steps = [{"label": s.get("label"), "who": s.get("approver_name") or "队列", "status": s.get("status"),
                  "note": s.get("comment")} for s in r.get("steps") or []]
        blocks: list[dict[str, Any]] = [
            {"kind": "stats", "items": [
                {"label": "状态", "value": _status(r.get("status")), "tone": _status_tone(r.get("status"))},
                {"label": "申请人", "value": r.get("requester_name") or "—"},
                *([{"label": "折合美元", "value": money(r.get("amount_usd"))}] if r.get("amount_usd") else [])]}]
        if steps:
            blocks.append({"kind": "steps", "items": steps})
        for c in r.get("checks") or []:
            if c.get("level") in {"warn", "block"}:
                blocks.append({"kind": "note", "text": c.get("text"), "tone": "warn" if c["level"] == "warn" else "bad"})
        return {"title": r.get("title") or r.get("request_id"), "icon": "file", "subtitle": r.get("request_id"),
                "blocks": blocks}
    rows = r.get("requests") or []
    inbox = r.get("box") == "to_approve"
    return {"title": "待我审批" if inbox else "我的申请", "icon": "inbox" if inbox else "file",
            "subtitle": f"{r.get('count', len(rows))} 条", "blocks": [
                _table(["单号", "申请", "申请人" if inbox else "状态", "等待"],
                       [[x.get("request_id"), x.get("title"),
                         x.get("requester_name") if inbox else _status(x.get("status")),
                         (x.get("waiting_on") or {}).get("approver_name") or (x.get("waiting_on") or {}).get("label") or ""]
                        for x in rows],
                       [["", "", "" if inbox else _status_tone(x.get("status")), ""] for x in rows])
                if rows else {"kind": "note", "text": "没有记录"}]}


def _expenses(args: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    by = r.get("this_year_by_category_usd") or {}
    claims = r.get("claims") or []
    return {"title": "报销记录", "icon": "receipt", "blocks": [
        {"kind": "stats", "items": [
            {"label": "本月已报", "value": money(r.get("this_month_usd"))},
            {"label": "今年合计", "value": money(sum(float(v or 0) for v in by.values()))},
            {"label": "成长基金已用", "value": money(r.get("growth_fund_used_this_year_usd"))}]},
        _table(["日期", "说明", "金额", "状态"],
               [[c.get("expense_date"), c.get("description"), money(c.get("amount"), c.get("currency")),
                 _status(c.get("status"))] for c in claims],
               [["", "", "", _status_tone(c.get("status"))] for c in claims])]}


def _it_info(args: dict[str, Any], r: dict[str, Any]) -> Optional[dict[str, Any]]:
    view = r.get("view")
    if view == "assets":
        rows = r.get("assets") or []
        return {"title": "我的设备", "icon": "laptop", "blocks": [_table(
            ["设备", "型号", "领用", "年限"],
            [[a.get("type"), a.get("model"), a.get("issued"), f"{a.get('age_years', '')} 年"] for a in rows])]}
    if view == "access":
        rows = r.get("grants") or []
        return {"title": "系统权限", "icon": "key", "subtitle": r.get("name"), "blocks": [_table(
            ["系统", "角色", "敏感度", "到期"],
            [[g.get("system_name"), g.get("role"), g.get("sensitivity"), g.get("expires_at") or "长期"] for g in rows],
            [["", "bad" if g.get("role") in {"admin", "owner"} else "", "warn" if g.get("sensitivity") == "restricted" else "",
              "bad" if g.get("expired") else ""] for g in rows])]}
    if view == "tickets":
        rows = r.get("tickets") or []
        return {"title": "IT 工单", "icon": "ticket", "blocks": [_table(
            ["单号", "标题", "紧急度", "状态"],
            [[t.get("id"), t.get("title"), t.get("urgency"), _status(t.get("status"))] for t in rows],
            [["", "", "", _status_tone(t.get("status"))] for t in rows])]}
    rows = r.get("systems") or []
    return {"title": "系统目录", "icon": "grid", "blocks": [_table(
        ["系统", "负责人", "敏感度", "可申请角色"],
        [[s.get("name"), s.get("owner_name"), s.get("sensitivity"), " / ".join(s.get("roles") or [])] for s in rows])]}


def _limits(args: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    cats = r.get("categories") or ({r.get("category"): r} if r.get("category") else {})
    rows = [[k, money(v.get("limit_usd")) if v.get("limit_usd") is not None else "—", v.get("unit") or ""]
            for k, v in cats.items() if isinstance(v, dict)]
    return {"title": "费用标准", "icon": "receipt", "blocks": [_table(["类别", "上限", "口径"], rows)]}


def _vendors(args: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    rows = r.get("vendors") or []
    return {"title": "供应商", "icon": "cart", "blocks": [_table(
        ["供应商", "类别", "准入", "合同"],
        [[v.get("name"), v.get("category"), v.get("status"), "有" if v.get("contract_on_file") else "无"] for v in rows],
        [["", "", "ok" if v.get("status") == "approved" else "warn", ""] for v in rows])]}


REL_TITLE = {"peers": "同组同事", "my_department": "本部门成员", "my_reports": "我的直属下属", "my_manager": "我的经理"}


def _people(args: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    rows = r.get("matches") or []
    total = r.get("total") or len(rows)
    flt = r.get("filter") or {}
    title = REL_TITLE.get(flt.get("relation", "")) or ("部门成员" if flt.get("department") and not flt.get("name")
                                                       else "下属名单" if flt.get("manager_id") else "员工")
    sub = flt.get("department") if flt.get("department") and flt.get("relation") != "peers" else None
    if flt.get("relation") == "peers" or flt.get("manager_id"):
        sub = f"汇报给 {rows[0].get('manager_name')}" if rows and rows[0].get("manager_name") else sub
    table = _table(["姓名", "职位", "部门", "国家", "经理"],
                   [[(m.get("name") or "") + ("（你）" if m.get("is_you") else ""), m.get("title"),
                     m.get("dept_id"), m.get("country"), m.get("manager_name")] for m in rows], max_rows=20)
    if total > len(rows):
        table["more"] = (table.get("more") or 0) + total - len(rows)
    blocks: list[dict[str, Any]] = []
    if total > 1:
        blocks.append({"kind": "stats", "items": [{"label": "人数", "value": str(total)}]})
    blocks.append(table)
    out = {"title": title, "icon": "users" if total > 1 else "user", "blocks": blocks}
    if sub:
        out["subtitle"] = sub
    return out


BUILDERS: dict[str, Callable[[dict[str, Any], dict[str, Any]], Optional[dict[str, Any]]]] = {
    "get_compensation": _compensation, "get_time_off": _time_off, "get_team": _team, "get_budget": _budget,
    "get_requests": _requests, "get_expenses": _expenses, "get_it_info": _it_info,
    "get_policy_limits": _limits, "search_vendors": _vendors, "find_employee": _people,
}


def card_for(name: str, args: dict[str, Any], result: Any) -> Optional[dict[str, Any]]:
    """成功的数据工具结果 → 卡片；报错、无对应构造器或构造失败时返回 None（卡片只是展示，不影响回答）。"""
    builder = BUILDERS.get(name)
    if builder is None or not isinstance(result, dict) or result.get("error"):
        return None
    try:
        card = builder(args, result)
    except Exception:  # noqa: BLE001
        return None
    if card:
        card["tool"] = name
    return card
