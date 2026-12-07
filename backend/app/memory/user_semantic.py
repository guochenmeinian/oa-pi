"""用户语义记忆：回复偏好（用户自己写的自定义指令）+ 细粒度的长期记忆条目。

记忆条目有两个来源：
- explicit_user：用户在面板或 /remember 里让助手记住的
- conversation：每轮对话结束后在后台自动抽取，流程参照 mem0：
    1. 抽取：LLM 从本轮对话里抽出关于用户本人的候选事实（多数轮次为空）
    2. 召回：每条候选按向量相似度找出最相近的已有记忆
    3. 合并：LLM 对照已有记忆决定 ADD / UPDATE / DELETE，重复的直接丢弃
  已有记忆用临时编号交给模型，避免模型编造 id；敏感内容在写入前再过一遍规则。
"""
from __future__ import annotations

import json
import math
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from app.memory.policy import MemoryPolicy
from app.prompts import load_prompt
from app.storage.store import DataStore
from app.utils.logging import get_logger

logger = get_logger(__name__)

INSTRUCTIONS_MAX = 1500
NOTE_MAX = 300
NEIGHBORS = 5


def _cosine(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def public_item(row: dict[str, Any]) -> dict[str, Any]:
    """返回给前端的记忆：去掉向量。"""
    return {k: v for k, v in row.items() if k != "embedding"}


class UserSemanticMemory:
    def __init__(self, store: DataStore, retention_days: int = 180, llm: Any = None, embeddings: Any = None,
                 auto_extract: bool = False) -> None:
        self.store = store
        self.retention_days = retention_days
        self.llm = llm
        self.embeddings = embeddings
        self.auto_extract = auto_extract and llm is not None

    # ---------- 回复偏好（自定义指令）与开关 ----------

    async def get_settings(self, user_id: str) -> dict[str, Any]:
        row = await self.store.get("user_instructions", user_id) or {}
        return {"instructions": row.get("instructions", ""), "auto_memory": row.get("auto_memory", True),
                "updated_at": row.get("updated_at")}

    async def set_settings(self, user_id: str, instructions: Optional[str] = None,
                           auto_memory: Optional[bool] = None) -> dict[str, Any]:
        row = await self.store.get("user_instructions", user_id) or {"_id": user_id, "user_id": user_id}
        if instructions is not None:
            text = instructions.strip()
            if len(text) > INSTRUCTIONS_MAX:
                raise ValueError(f"回复偏好最多 {INSTRUCTIONS_MAX} 字")
            if MemoryPolicy.is_sensitive("", text):
                raise ValueError("回复偏好里不能包含证件、密码、健康等敏感信息")
            row["instructions"] = text
        if auto_memory is not None:
            row["auto_memory"] = bool(auto_memory)
        row["updated_at"] = datetime.now(timezone.utc)
        await self.store.upsert("user_instructions", row)
        return await self.get_settings(user_id)

    # ---------- 记忆条目 ----------

    async def remember(
        self, user_id: str, key: str, value: Any, category: str = "preference",
        source_type: str = "explicit_user", source_event_id: str = "",
        confidence: float = 1.0, consent: bool = True, actor_id: str = "system",
        embedding: Optional[list[float]] = None, kind: str = "",
    ) -> dict[str, Any]:
        if MemoryPolicy.is_sensitive(key, value):
            raise ValueError("敏感信息禁止写入长期用户记忆")
        if source_type == "inferred" and not consent:
            candidate = {
                "_id": "mcand_" + uuid.uuid4().hex, "user_id": user_id, "key": key,
                "value": value, "category": category, "source_type": source_type,
                "source_event_id": source_event_id, "confidence": confidence,
                "status": "pending", "created_at": datetime.now(timezone.utc),
            }
            await self.store.upsert("memory_candidates", candidate)
            return candidate
        existing = [
            row for row in await self.store.find("user_memory_items", {"user_id": user_id, "key": key, "status": "active"})
        ]
        revision = max((int(row.get("revision", 0)) for row in existing), default=0) + 1
        for row in existing:
            row["status"] = "superseded"
            await self.store.upsert("user_memory_items", row)
        current = datetime.now(timezone.utc)
        item = {
            "_id": "umem_" + uuid.uuid4().hex, "user_id": user_id, "key": key,
            "value": value, "category": category, "source_type": source_type,
            "source_event_id": source_event_id, "authority": source_type,
            "confidence": confidence, "sensitivity": "low", "consent": consent,
            "status": "active", "revision": revision, "last_confirmed_at": current,
            "created_at": current, "expires_at": current + timedelta(days=self.retention_days),
        }
        if kind:
            item["kind"] = kind
        if embedding:
            item["embedding"] = embedding
        await self.store.upsert("user_memory_items", item)
        await self._audit(actor_id, "remember", item["_id"], user_id)
        return item

    async def remember_text(self, user_id: str, text: str, source_type: str = "explicit_user",
                            actor_id: str = "system", key: str = "", source_event_id: str = "") -> dict[str, Any]:
        """写一条自然语言记忆。key 相同的旧条目会被标为 superseded（用于 UPDATE）。"""
        text = text.strip()[:NOTE_MAX]
        if not text:
            raise ValueError("记忆内容不能为空")
        vec = await self._embed(text)
        return await self.remember(
            user_id, key or "note_" + uuid.uuid4().hex[:10], text, category="note", source_type=source_type,
            confidence=1.0 if source_type == "explicit_user" else 0.85, consent=True, actor_id=actor_id,
            embedding=vec, kind="note", source_event_id=source_event_id,
        )

    async def recall(self, user_id: str, query: str = "", limit: int = 8) -> list[dict[str, Any]]:
        rows = [
            row for row in await self.store.find("user_memory_items", {"user_id": user_id, "status": "active"})
            if MemoryPolicy.user_item_readable(row, user_id)
        ]
        query_lower = query.lower()
        qvec = await self._embed(query) if query and any(r.get("embedding") for r in rows) else None

        def score(row: dict[str, Any]) -> tuple:
            sim = _cosine(qvec, row.get("embedding") or []) if qvec else 0.0
            keyed = 1 if row.get("kind") != "note" and row.get("key", "").lower() in query_lower else 0
            return (keyed, round(sim + 0.3 * MemoryPolicy.authority(row), 4), row.get("last_confirmed_at"))

        rows.sort(key=score, reverse=True)
        return rows[:limit]

    async def list_items(self, user_id: str) -> list[dict[str, Any]]:
        rows = [
            row for row in await self.store.find("user_memory_items", {"user_id": user_id, "status": "active"})
            if MemoryPolicy.user_item_readable(row, user_id)
        ]
        rows.sort(key=lambda r: str(r.get("last_confirmed_at") or r.get("created_at") or ""), reverse=True)
        return rows

    async def forget(self, user_id: str, memory_id: str, actor_id: str) -> bool:
        item = await self.store.get("user_memory_items", memory_id)
        if not item or item.get("user_id") != user_id:
            return False
        item["status"] = "deleted"
        item["deleted_at"] = datetime.now(timezone.utc)
        await self.store.upsert("user_memory_items", item)
        await self._audit(actor_id, "forget", memory_id, user_id)
        return True

    # ---------- 自动记忆（mem0 式抽取 + 合并） ----------

    async def observe_turn(self, user_id: str, query: str, answer: str, session_id: str = "") -> list[dict[str, Any]]:
        """一轮对话结束后调用（后台）。返回实际执行的操作，便于测试与审计。"""
        if not self.auto_extract or not user_id or user_id == "anonymous" or not query.strip():
            return []
        if not (await self.get_settings(user_id))["auto_memory"]:
            return []
        try:
            facts = await self._extract(query, answer)
            facts = [f.strip()[:NOTE_MAX] for f in facts if isinstance(f, str) and f.strip()]
            facts = [f for f in facts if not MemoryPolicy.is_sensitive("", f)][:5]
            if not facts:
                return []
            return await self._reconcile(user_id, facts, session_id)
        except Exception:  # noqa: BLE001 — 后台任务，失败不影响回答
            logger.exception("自动记忆抽取失败 user=%s", user_id)
            return []

    async def _extract(self, query: str, answer: str) -> list[str]:
        data = await self.llm.complete_json([
            {"role": "system", "content": load_prompt("memory/extract")},
            {"role": "user", "content": f"用户：{query[:1500]}\n\n助手：{answer[:1500]}"},
        ], temperature=0, max_tokens=400)
        return list((data or {}).get("facts") or []) if isinstance(data, dict) else []

    async def _reconcile(self, user_id: str, facts: list[str], session_id: str) -> list[dict[str, Any]]:
        existing = await self.list_items(user_id)
        fact_vecs = [await self._embed(f) for f in facts]
        # 每条候选取最相近的若干条已有记忆；记忆总数少时全给
        if len(existing) <= NEIGHBORS * 2:
            related = existing
        else:
            picked: dict[str, dict[str, Any]] = {}
            for vec in fact_vecs:
                ranked = sorted(existing, key=lambda r: _cosine(vec, r.get("embedding") or []), reverse=True)
                for row in ranked[:NEIGHBORS]:
                    picked[row["_id"]] = row
            related = list(picked.values())
        if related:
            temp = {str(i): row for i, row in enumerate(related)}
            existing_text = "\n".join(f"[{i}] {self._text(row)}" for i, row in temp.items())
            prompt = load_prompt("memory/update").replace("{existing}", existing_text).replace(
                "{facts}", "\n".join(f"- {f}" for f in facts))
            data = await self.llm.complete_json([{"role": "user", "content": prompt}], temperature=0, max_tokens=600)
            ops = list((data or {}).get("ops") or []) if isinstance(data, dict) else []
        else:
            temp, ops = {}, [{"op": "ADD", "text": f} for f in facts]

        applied: list[dict[str, Any]] = []
        for op in ops:
            kind = str(op.get("op", "")).upper()
            text = str(op.get("text") or "").strip()
            target = temp.get(str(op.get("id", "")))
            if text and MemoryPolicy.is_sensitive("", text):
                continue
            if kind == "ADD" and text:
                item = await self.remember_text(user_id, text, "conversation", source_event_id=session_id)
                applied.append({"op": "ADD", "id": item["_id"], "text": text})
            elif kind == "UPDATE" and text and target:
                item = await self.remember_text(user_id, text, "conversation", key=target["key"],
                                                source_event_id=session_id)
                applied.append({"op": "UPDATE", "id": item["_id"], "old": self._text(target), "text": text})
            elif kind == "DELETE" and target:
                await self.forget(user_id, target["_id"], "memory_extractor")
                applied.append({"op": "DELETE", "id": target["_id"], "old": self._text(target)})
        if applied:
            logger.info("自动记忆 user=%s ops=%s", user_id, json.dumps(applied, ensure_ascii=False)[:500])
        return applied

    # ---------- 内部 ----------

    @staticmethod
    def _text(row: dict[str, Any]) -> str:
        return str(row.get("value")) if row.get("kind") == "note" else f"{row.get('key')}: {row.get('value')}"

    async def _embed(self, text: str) -> Optional[list[float]]:
        if self.embeddings is None or not text:
            return None
        try:
            return (await self.embeddings.embed([text]))[0]
        except Exception:  # noqa: BLE001
            logger.warning("记忆向量化失败，退回无向量排序")
            return None

    async def _audit(self, actor_id: str, action: str, memory_id: str, owner_id: str) -> None:
        await self.store.upsert("memory_audit", {
            "_id": "maudit_" + uuid.uuid4().hex, "actor_id": actor_id, "action": action,
            "memory_id": memory_id, "owner_id": owner_id, "created_at": datetime.now(timezone.utc),
        })
