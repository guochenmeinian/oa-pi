"""Agent Skills：渐进式披露的业务操作手册。

每个 skill 是 library/<name>/SKILL.md（YAML frontmatter + 正文），可选 references/*.md。
  第 1 层  系统提示里只列 name + description（按用户能力过滤）
  第 2 层  模型调用 load_skill(name) 读正文，同时解锁 frontmatter 里声明的工具
  第 3 层  load_skill(name, reference=path) 按需读参考资料
frontmatter 的 request_types 声明该 skill 能起草的申请类型；load_skill 时连同字段 schema 一起下发给模型。
格式见 docs/business-spec.md §7。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

import yaml

from app.utils.logging import get_logger

logger = get_logger(__name__)

LIBRARY = Path(__file__).resolve().parent / "library"
DOMAIN_ORDER = ["people", "compensation", "manager", "finance", "it", "security", "legal", "company"]
DOMAIN_LABELS = {"people": "人事", "compensation": "薪酬福利", "manager": "经理", "finance": "财务",
                 "it": "IT", "security": "安全", "legal": "法务", "company": "公司"}


@dataclass(frozen=True)
class Skill:
    name: str
    title: str
    description: str
    domain: str
    tools: tuple[str, ...]
    requires: tuple[str, ...]
    handbook: tuple[str, ...]
    body: str
    path: Path
    references: tuple[str, ...] = field(default=())
    request_types: tuple[str, ...] = field(default=())

    def visible_to(self, ctx: Any) -> bool:
        """requires 为空：所有有员工记录的人可见；否则满足任一能力即可。"""
        if ctx is None or not (getattr(ctx, "emp_id", "") or getattr(ctx, "is_admin", False)):
            return False
        return not self.requires or any(ctx.can(c) for c in self.requires)

    def summary(self) -> dict[str, Any]:
        return {"name": self.name, "title": self.title, "description": self.description,
                "domain": self.domain, "tools": list(self.tools), "requires": list(self.requires),
                "request_types": list(self.request_types)}

    def read_reference(self, rel: str) -> Optional[str]:
        rel = rel.strip().lstrip("/")
        if rel not in self.references:  # 只允许读声明过的文件，防止路径穿越
            return None
        return (self.path / rel).read_text(encoding="utf-8")


def _parse(path: Path) -> Optional[Skill]:
    text = path.read_text(encoding="utf-8")
    if not text.startswith("---"):
        logger.warning("skill without frontmatter: %s", path)
        return None
    try:
        _, front, body = text.split("---", 2)
        meta = yaml.safe_load(front) or {}
    except (ValueError, yaml.YAMLError) as exc:
        logger.warning("bad skill frontmatter %s: %s", path, exc)
        return None
    root = path.parent
    refs = tuple(sorted(str(p.relative_to(root)) for p in (root / "references").glob("**/*.md"))) \
        if (root / "references").is_dir() else ()
    as_tuple = lambda v: tuple(str(x) for x in (v or []))  # noqa: E731
    return Skill(name=str(meta.get("name") or root.name), title=str(meta.get("title") or root.name),
                 description=str(meta.get("description") or "").strip(), domain=str(meta.get("domain") or "company"),
                 tools=as_tuple(meta.get("tools")), requires=as_tuple(meta.get("requires")),
                 handbook=as_tuple(meta.get("handbook")), body=body.strip(), path=root, references=refs,
                 request_types=as_tuple(meta.get("request_types")))


@lru_cache(maxsize=1)
def load_library(root: Path = LIBRARY) -> dict[str, Skill]:
    skills: dict[str, Skill] = {}
    for path in sorted(root.glob("*/SKILL.md")):
        skill = _parse(path)
        if skill:
            skills[skill.name] = skill
    return skills


def reload_library() -> dict[str, Skill]:
    load_library.cache_clear()
    return load_library()


def get_skill(name: str) -> Optional[Skill]:
    return load_library().get((name or "").strip())


def visible_skills(ctx: Any) -> list[Skill]:
    order = {d: i for i, d in enumerate(DOMAIN_ORDER)}
    return sorted((s for s in load_library().values() if s.visible_to(ctx)),
                  key=lambda s: (order.get(s.domain, 99), s.name))


def catalog_text(ctx: Any) -> str:
    """第 1 层：系统提示里的 skill 目录。"""
    skills = visible_skills(ctx)
    if not skills:
        return ""
    lines: list[str] = []
    current = None
    for s in skills:
        if s.domain != current:
            current = s.domain
            lines.append(f"[{DOMAIN_LABELS.get(current, current)}]")
        lines.append(f"- {s.name} — {s.description}")
    return "\n".join(lines)


def skills_for_tool(tool: str, ctx: Any) -> list[str]:
    """哪些（对该用户可见的）skill 声明了这个工具。"""
    return [s.name for s in visible_skills(ctx) if tool in s.tools]


def tools_unlocked_by(names: set[str]) -> set[str]:
    out: set[str] = set()
    for n in names:
        s = get_skill(n)
        if s:
            out.update(s.tools)
    return out
