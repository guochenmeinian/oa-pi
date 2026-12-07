"""UserContext：当前提问员工的身份、所在地和权限，贯穿检索过滤、工具调用和回答生成。"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

from app.storage.store import DataStore


@dataclass
class UserContext:
    user_id: str
    emp_id: str = ""
    name: str = ""
    dept_id: str = ""
    title: str = ""
    level: str = ""
    country: str = ""
    entity: str = ""
    manager_id: Optional[str] = None
    direct_reports: list[str] = field(default_factory=list)
    roles: list[str] = field(default_factory=list)
    capabilities: list[str] = field(default_factory=list)
    is_admin: bool = False

    def can(self, capability: str) -> bool:
        return self.is_admin or capability in self.capabilities

    def can_read_doc(self, acl: Optional[list[str]]) -> bool:
        """文档 ACL：["all"] 或缺省为全员可见；否则属于列出的部门之一，或具有列出的角色（role:manager）。
        系统管理员可见全部。"""
        if not acl or "all" in acl or self.is_admin:
            return True
        return self.dept_id in acl or any(f"role:{r}" in acl for r in self.roles)

    def prompt_text(self) -> str:
        """注入 Rewrite / Answer 的用户画像：回答福利、假期等按地区不同的问题时使用。"""
        if not self.emp_id:
            return ""
        return (f"Employee: {self.name} ({self.emp_id}), {self.title}, level {self.level}, "
                f"department {self.dept_id}, works in {self.country} via legal entity {self.entity}.")

    def to_dict(self) -> dict[str, Any]:
        return {
            "user_id": self.user_id, "emp_id": self.emp_id, "name": self.name, "dept_id": self.dept_id,
            "title": self.title, "level": self.level, "country": self.country, "entity": self.entity,
            "manager_id": self.manager_id, "direct_reports": self.direct_reports, "roles": self.roles,
            "capabilities": self.capabilities, "is_admin": self.is_admin,
        }


async def build_user_context(store: DataStore, user: dict[str, Any]) -> UserContext:
    """由登录用户构建上下文；员工账号关联 employees 集合，系统管理员没有员工记录。"""
    ctx = UserContext(user_id=user.get("id") or user.get("_id", ""), name=user.get("name", ""),
                      dept_id=user.get("dept_id", ""), is_admin=user.get("role") == "admin")
    emp_id = user.get("emp_id")
    if not emp_id:
        return ctx
    emp = await store.get("employees", emp_id)
    if emp is None:
        return ctx
    ctx.emp_id = emp_id
    for key in ("name", "dept_id", "title", "level", "country", "entity", "manager_id"):
        setattr(ctx, key, emp.get(key) or getattr(ctx, key))
    ctx.direct_reports = list(emp.get("direct_reports") or [])
    ctx.roles = list(emp.get("roles") or [])
    ctx.capabilities = derive_capabilities(ctx.roles, list(emp.get("capabilities") or []))
    if "approvals:inbox" not in ctx.capabilities and await store.find("systems", {"owner_emp_id": emp_id}, limit=1):
        ctx.capabilities.append("approvals:inbox")  # 系统负责人要审批权限申请
    return ctx


# 业务流程相关的能力按角色在运行时推导（见 docs/business-spec.md §2），数据文件里只存基础能力。
APPROVER_ROLES = {"manager", "dept_head", "people_ops", "finance_ops", "legal", "security"}
ROLE_EXTRA_CAPABILITIES: dict[str, list[str]] = {
    "employee": ["requests:self"],
    "manager": ["approvals:inbox", "budget:read", "access:review", "people:offboard"],
    "dept_head": ["approvals:inbox", "budget:read"],
    "people_ops": ["approvals:inbox", "people:offboard"],
    "finance_ops": ["approvals:inbox", "budget:read"],
    "legal": ["approvals:inbox"],
    "security": ["approvals:inbox", "access:review"],
}


def derive_capabilities(roles: list[str], base: list[str]) -> list[str]:
    caps = list(base)
    for role in roles:
        for cap in ROLE_EXTRA_CAPABILITIES.get(role, []):
            if cap not in caps:
                caps.append(cap)
    return caps


async def context_for_employee(store: DataStore, emp_id: str) -> UserContext:
    """评测和内部调用：直接以某个员工身份构建上下文。"""
    emp = await store.get("employees", emp_id) or {}
    return await build_user_context(store, {"id": emp.get("username", emp_id), "emp_id": emp_id, "role": "employee"})
