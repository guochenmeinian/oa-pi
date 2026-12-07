"""导出一次 agent 运行的完整输入：orchestrator 组装的系统提示、消息、初始工具，以及加载一个 skill 后新增的内容。

和线上走同一个函数（Orchestrator.assemble_context），不调模型、不执行业务工具，只读数据。

    docker exec oa-pi-backend-1 python -m scripts.dump_agent_context --emp E0081 --query "我都有哪些同事" --skill people
输出：data/samples/agent_context_<emp>.md
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
import uuid
from pathlib import Path

from app.config import get_settings
from app.deps import build_container
from app.harness import toolkit
from app.oa.context import context_for_employee
from scripts.data.config import ORG_DIR

OUT_DIR = ORG_DIR.parent / "samples"


def _block(lang: str, text: str) -> str:
    return f"```{lang}\n{text}\n```"


# system prompt 各段的复用范围（cache 布局下从上到下越来越"私有"）
SCOPES = (
    ("You are", "全员"), ("## How to work", "全员"), ("## Answer rules", "全员"), ("## Mandatory rules", "全员"),
    ("## Skill catalog", "同一权限的人"), ("## Current user", "同一个人"), ("## Organisation", "同一个人"),
    ("## Fiscal calendar", "同一天"), ("## Playbook", "同类问题"), ("## Routing hint", "这一题"),
    ("## Background", "这个会话"),
)


def _tok(text: str) -> int:
    return round(len(text.encode("utf-8")) / 4)


def _layers(tools: list[dict], system: str, messages: list[dict]) -> str:
    """按模型看到的顺序列出每一段的大小（字节 / 4 估算 token）和能复用它的范围。"""
    rows = [("tools（12 个工具定义）".replace("12", str(len(tools))), _tok(json.dumps(tools, ensure_ascii=False)), "同一权限的人")]
    for part in re.split(r"(?m)^(?=## )", system):
        if not part.strip():
            continue
        head = part.strip().splitlines()[0]
        scope = next((sc for prefix, sc in SCOPES if head.startswith(prefix)), "?")
        rows.append((head[:48], _tok(part), scope))
    rows.append(("messages（本次提问）", _tok(json.dumps(messages, ensure_ascii=False)), "这一题"))
    total = sum(r[1] for r in rows)
    acc, lines = 0, ["| 顺序 | 段落 | ≈token | 累计 | 谁能复用 |", "|---|---|---|---|---|"]
    for i, (name, n, scope) in enumerate(rows, 1):
        acc += n
        lines.append(f"| {i} | {name} | {n} | {acc} | {scope} |")
    shared = 0
    for name, n, scope in rows:
        if scope not in ("全员", "同一权限的人"):
            break
        shared += n
    lines.append(f"\n不同员工之间可共享的前缀 ≈ {shared} / {total} token（{shared * 100 // max(total, 1)}%）。")
    return "\n".join(lines)


async def main(args: argparse.Namespace) -> Path:
    container = build_container(get_settings())
    if container.mongo is not None:
        await container.mongo.connect()
    if hasattr(container.session_store, "connect"):
        await container.session_store.connect()
    try:
        ctx = await context_for_employee(container.store, args.emp)
        orch = container.orchestrator
        sid = f"sample-{uuid.uuid4().hex[:8]}"
        ac = await orch.assemble_context(args.query, sid, ctx.user_id, None, "", ctx, previous=[])
        tools = toolkit.agent_tool_schemas(ac.run)
        gated = sum(1 for t in tools if t["description"].startswith("[Call load_skill first"))

        parts = [
            f"# Agent 上下文样例：{ctx.name}（{ctx.emp_id}）问「{args.query}」",
            "由 `scripts/dump_agent_context.py` 生成，调用的是线上同一个 `Orchestrator.assemble_context`。"
            f"当前配置：tool_mode=`{ac.run.variant.get('tool_mode')}`，prompt_layout=`{ac.run.variant.get('prompt_layout')}`。",
            "模型实际收到的顺序是 **tools → system → messages**（OpenAI 兼容接口把工具定义渲染在最前面），"
            "之后每次工具调用的结果按轮追加到 messages 末尾。前缀缓存只认「从头开始逐字节相同」的部分。",
            "## 0. 前缀分层（哪些部分能被谁复用）",
            _layers(tools, ac.system, ac.messages),
            "## 1. plan 事件（前端「理解问题」那一行就是它）",
            _block("json", json.dumps(ac.plan, ensure_ascii=False, indent=1)),
            f"## 2. tools（{len(tools)} 个，其中 {gated} 个要先 load_skill 才能执行；列表整个运行过程中不变）",
            _block("json", json.dumps(tools, ensure_ascii=False, indent=1)),
            "## 3. system prompt",
            _block("markdown", ac.system),
            "## 4. messages",
            _block("json", json.dumps(ac.messages, ensure_ascii=False, indent=1)),
        ]
        if args.skill:
            loaded = await toolkit.execute(ac.run, "load_skill", {"name": args.skill})
            shown = {k: v for k, v in loaded.items() if not k.startswith("_")}
            after = toolkit.agent_tool_schemas(ac.run)
            same = json.dumps(after, ensure_ascii=False) == json.dumps(tools, ensure_ascii=False)
            parts += [
                f"## 5. 模型调用 load_skill(name=\"{args.skill}\") 后",
                "工具结果作为 tool message 追加到 messages 末尾（前面的 tools / system / messages 一个字节都不变，"
                "所以下一次调用能命中前面整段缓存）。`_tool_schemas` 是给 progressive 模式用的，模型看不到：",
                _block("json", json.dumps(shown, ensure_ascii=False, indent=1)),
                f"下一轮工具列表{'与之前完全相同' if same else '发生了变化'}；"
                f"已解锁、可以执行的工具：`{'`, `'.join(sorted(ac.run.unlocked)) or '—'}`",
            ]
        OUT_DIR.mkdir(parents=True, exist_ok=True)
        out = OUT_DIR / f"agent_context_{args.emp}.md"
        out.write_text("\n\n".join(parts) + "\n", encoding="utf-8")
        return out
    finally:
        if hasattr(container.session_store, "close"):
            await container.session_store.close()
        if container.mongo is not None:
            await container.mongo.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--emp", default="E0081", help="以哪位员工的身份（默认 Diego Rossi）")
    p.add_argument("--query", default="我都有哪些同事")
    p.add_argument("--skill", default="", help="可选：顺带演示加载某个 skill 后多出来的内容")
    print(asyncio.run(main(p.parse_args())))
