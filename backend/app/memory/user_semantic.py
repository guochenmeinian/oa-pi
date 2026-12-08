"""用户语义记忆：回复偏好（用户自己写的自定义指令）+ 一句话一条的长期记忆。

记忆条目的来源：
- explicit_user：用户在面板或 /remember 里让助手记住的，立即写入
- conversation：会话结束后在后台从整段对话里抽取（见下方「自动记忆」）

每条记忆都带时效与来源：
- valid_at / invalid_at：从什么时候成立、什么时候失效。被新说法取代或否定时不删除，
  只写 invalid_at 和 invalidated_by，旧版本仍可在面板「已失效」里看到。
- source：{session_id, quote, said_at}，quote 是用户原话片段，必须真的出现在对话里。

自动记忆不再每轮触发，而是按会话批量做：
1. 每轮结束 note_turn() 只记一笔会话状态（memory_extraction_state），并在进程内挂一个空闲定时器；
2. 会话空闲 idle_seconds（默认 30 分钟），或未抽取的轮数达到 max_pending_turns，
   consolidate_session() 读这段对话，一次 LLM 调用抽出候选事实（带原话），
   再按需一次 LLM 调用对照已有记忆决定 ADD / UPDATE / INVALIDATE；
3. 进程重启丢失的定时器由 Worker 定期 sweep_idle() 兜底。

读取时，用户记忆不超过 full_recall_max 条就全部给模型（独立评测里数据量小时长上下文最稳），
超过才按向量相似度 + 权威等级召回。
"""
from __future__ import annotations

import asyncio
import json
import math
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from app.memory.policy import MemoryPolicy, parse_time
from app.prompts import load_prompt
from app.storage.store import DataStore
from app.utils.logging import get_logger

logger = get_logger(__name__)

INSTRUCTIONS_MAX = 1500
NOTE_MAX = 300
QUOTE_MAX = 80
NEIGHBORS = 5
MAX_FACTS = 8
CLAIM_SECONDS = 600        # 一次抽取最长占用时间，超时后别的进程可以接手
TRANSCRIPT_MAX = 8000
STATE = "memory_extraction_state"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _cosine(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def _squash(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def public_item(row: dict[str, Any]) -> dict[str, Any]:
    """返回给前端的记忆：去掉向量。"""
    return {k: v for k, v in row.items() if k != "embedding"}


class UserSemanticMemory:
    def __init__(self, store: DataStore, retention_days: int = 180, llm: Any = None, embeddings: Any = None,
                 auto_extract: bool = False, full_recall_max: int = 30, idle_seconds: int = 1800,
                 max_pending_turns: int = 10) -> None:
        self.store = store
        self.retention_days = retention_days
        self.llm = llm
        self.embeddings = embeddings
        self.auto_extract = auto_extract and llm is not None
        self.full_recall_max = full_recall_max
        self.idle_seconds = idle_seconds
        self.max_pending_turns = max_pending_turns
        self._timers: dict[str, asyncio.Task] = {}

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
        row["updated_at"] = _now()
        await self.store.upsert("user_instructions", row)
        return await self.get_settings(user_id)

    # ---------- 记忆条目 ----------

    async def remember(
        self, user_id: str, key: str, value: Any, category: str = "preference",
        source_type: str = "explicit_user", source_event_id: str = "",
        confidence: float = 1.0, consent: bool = True, actor_id: str = "system",
        embedding: Optional[list[float]] = None, kind: str = "",
        source: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        if MemoryPolicy.is_sensitive(key, value):
            raise ValueError("敏感信息禁止写入长期用户记忆")
        current = _now()
        item_id = "umem_" + uuid.uuid4().hex
        # 同一 key 的旧版本：不删除，记下何时、被哪条取代
        existing = await self.store.find("user_memory_items", {"user_id": user_id, "key": key, "status": "active"})
        revision = max((int(row.get("revision", 0)) for row in existing), default=0) + 1
        for row in existing:
            row.update({"status": "superseded", "invalid_at": current, "invalidated_by": item_id})
            await self.store.upsert("user_memory_items", row)
        item = {
            "_id": item_id, "user_id": user_id, "key": key,
            "value": value, "category": category, "source_type": source_type,
            "source_event_id": source_event_id, "authority": source_type,
            "confidence": confidence, "sensitivity": "low", "consent": consent,
            "status": "active", "revision": revision, "valid_at": current, "invalid_at": None,
            "source": source or {"session_id": source_event_id, "quote": "", "said_at": current},
            "last_confirmed_at": current, "created_at": current,
            "expires_at": current + timedelta(days=self.retention_days),
        }
        if existing:
            item["replaces"] = {"id": existing[0]["_id"], "value": existing[0].get("value")}
        if kind:
            item["kind"] = kind
        if embedding:
            item["embedding"] = embedding
        await self.store.upsert("user_memory_items", item)
        await self._audit(actor_id, "remember", item["_id"], user_id)
        return item

    async def remember_text(self, user_id: str, text: str, source_type: str = "explicit_user",
                            actor_id: str = "system", key: str = "", source_event_id: str = "",
                            quote: str = "") -> dict[str, Any]:
        """写一条自然语言记忆。key 相同的旧条目会被标为 superseded（用于 UPDATE）。"""
        text = text.strip()[:NOTE_MAX]
        if not text:
            raise ValueError("记忆内容不能为空")
        vec = await self._embed(text)
        if source_type == "explicit_user" and not quote:
            quote = text[:QUOTE_MAX]   # 手动添加的，原话就是这句
        return await self.remember(
            user_id, key or "note_" + uuid.uuid4().hex[:10], text, category="note", source_type=source_type,
            confidence=1.0 if source_type == "explicit_user" else 0.85, consent=True, actor_id=actor_id,
            embedding=vec, kind="note", source_event_id=source_event_id,
            source={"session_id": source_event_id, "quote": quote, "said_at": _now()},
        )

    async def invalidate(self, user_id: str, memory_id: str, actor_id: str,
                         source: Optional[dict[str, Any]] = None) -> bool:
        """事实不再成立（例如用户说换了项目）：保留记录，标记失效时间与依据。"""
        item = await self.store.get("user_memory_items", memory_id)
        if not item or item.get("user_id") != user_id or item.get("status") != "active":
            return False
        item.update({"status": "invalidated", "invalid_at": _now(), "invalidated_by": actor_id,
                     "invalid_source": source or {}})
        await self.store.upsert("user_memory_items", item)
        await self._audit(actor_id, "invalidate", memory_id, user_id)
        return True

    async def recall(self, user_id: str, query: str = "", limit: int = 8) -> list[dict[str, Any]]:
        rows = await self.list_items(user_id)

        def stable(row: dict[str, Any]) -> tuple:
            return (MemoryPolicy.authority(row), str(row.get("last_confirmed_at") or ""))

        # 记忆少：全部交给模型，不做向量召回
        if len(rows) <= self.full_recall_max:
            return sorted(rows, key=stable, reverse=True)

        query_lower = query.lower()
        qvec = await self._embed(query) if query and any(r.get("embedding") for r in rows) else None

        def score(row: dict[str, Any]) -> tuple:
            sim = _cosine(qvec, row.get("embedding") or []) if qvec else 0.0
            keyed = 1 if row.get("kind") != "note" and row.get("key", "").lower() in query_lower else 0
            return (keyed, round(sim + 0.3 * MemoryPolicy.authority(row), 4), str(row.get("last_confirmed_at") or ""))

        rows.sort(key=score, reverse=True)
        return rows[:limit]

    async def list_items(self, user_id: str) -> list[dict[str, Any]]:
        rows = [
            row for row in await self.store.find("user_memory_items", {"user_id": user_id, "status": "active"})
            if MemoryPolicy.user_item_readable(row, user_id)
        ]
        rows.sort(key=lambda r: str(r.get("last_confirmed_at") or r.get("created_at") or ""), reverse=True)
        return rows

    async def history(self, user_id: str, limit: int = 20) -> list[dict[str, Any]]:
        """已失效的记忆（被取代或被否定），最近失效的在前。用户自己删除的不在这里。"""
        rows = [
            row for row in await self.store.find("user_memory_items", {"user_id": user_id})
            if row.get("status") in {"superseded", "invalidated"}
        ]
        rows.sort(key=lambda r: str(r.get("invalid_at") or ""), reverse=True)
        return rows[:limit]

    async def forget(self, user_id: str, memory_id: str, actor_id: str) -> bool:
        """用户主动删除。"""
        item = await self.store.get("user_memory_items", memory_id)
        if not item or item.get("user_id") != user_id:
            return False
        item["status"] = "deleted"
        item["deleted_at"] = _now()
        await self.store.upsert("user_memory_items", item)
        await self._audit(actor_id, "forget", memory_id, user_id)
        return True

    # ---------- 自动记忆：会话级批量抽取 ----------

    async def note_turn(self, user_id: str, session_id: str) -> None:
        """一轮对话结束时调用：记下会话进度，攒够轮数立即抽取，否则等会话空闲。"""
        if not self.auto_extract or not user_id or user_id == "anonymous" or not session_id:
            return
        current = _now()
        seq_row = await self.store.get("memory_sequences", session_id) or {}
        state = await self.store.get(STATE, session_id) or {
            "_id": session_id, "session_id": session_id, "user_id": user_id, "extracted_seq": 0, "pending_turns": 0,
        }
        state.update({
            "last_seq": int(seq_row.get("seq", 0)), "last_turn_at": current,
            "pending_turns": int(state.get("pending_turns", 0)) + 1,
            "expires_at": current + timedelta(days=self.retention_days),
        })
        await self.store.upsert(STATE, state)
        delay = 0 if state["pending_turns"] >= self.max_pending_turns else self.idle_seconds
        self._schedule(session_id, delay)

    def _schedule(self, session_id: str, delay: float) -> None:
        old = self._timers.pop(session_id, None)
        if old is not None and not old.done():
            old.cancel()

        async def run() -> None:
            try:
                if delay:
                    await asyncio.sleep(delay)
                await self.consolidate_session(session_id, force=delay == 0)
            except asyncio.CancelledError:
                pass
            except Exception:  # noqa: BLE001 — 后台任务，失败不影响回答
                logger.exception("会话记忆整理失败 session=%s", session_id)
            finally:
                if self._timers.get(session_id) is task:
                    self._timers.pop(session_id, None)

        task = asyncio.get_running_loop().create_task(run())
        self._timers[session_id] = task

    async def sweep_idle(self) -> int:
        """Worker 定期调用：处理已空闲但还没抽取的会话（兜底进程重启丢失的定时器）。"""
        if not self.auto_extract:
            return 0
        cutoff = _now() - timedelta(seconds=self.idle_seconds)
        done = 0
        for state in await self.store.find(STATE):
            last_turn = parse_time(state.get("last_turn_at"))
            if int(state.get("last_seq", 0)) > int(state.get("extracted_seq", 0)) and last_turn and last_turn <= cutoff:
                try:
                    await self.consolidate_session(state["_id"])
                    done += 1
                except Exception:  # noqa: BLE001
                    logger.exception("会话记忆整理失败 session=%s", state["_id"])
        return done

    async def consolidate_session(self, session_id: str, force: bool = False) -> list[dict[str, Any]]:
        """读这段会话里还没处理过的对话，抽取并合并进长期记忆。返回实际执行的操作。"""
        state = await self.store.get(STATE, session_id)
        if not state or not self.auto_extract:
            return []
        current = _now()
        last_turn = parse_time(state.get("last_turn_at"))
        if not force and last_turn and last_turn > current - timedelta(seconds=self.idle_seconds):
            return []
        claimed = parse_time(state.get("claimed_at"))
        if claimed and claimed > current - timedelta(seconds=CLAIM_SECONDS):
            return []           # 另一个进程正在处理
        extracted_seq = int(state.get("extracted_seq", 0))
        events = sorted(
            (e for e in await self.store.find("conversation_events", {"session_id": session_id})
             if int(e.get("seq", 0)) > extracted_seq and e.get("type") in {"user_message", "assistant_message"}),
            key=lambda e: int(e.get("seq", 0)),
        )
        if not events:
            return []
        state["claimed_at"] = current
        await self.store.upsert(STATE, state)

        user_id = state["user_id"]
        applied: list[dict[str, Any]] = []
        try:
            if (await self.get_settings(user_id))["auto_memory"]:
                facts = await self._extract(events)
                if facts:
                    applied = await self._reconcile(user_id, facts, session_id)
        finally:
            # 抽取期间新到的轮次 seq 更大，会留给下一次
            state.update({"extracted_seq": max(int(e.get("seq", 0)) for e in events), "claimed_at": None,
                          "last_extracted_at": _now()})
            state["pending_turns"] = 0 if state["extracted_seq"] >= int(state.get("last_seq", 0)) else 1
            await self.store.upsert(STATE, state)
        return applied

    async def _extract(self, events: list[dict[str, Any]]) -> list[dict[str, str]]:
        lines, user_text = [], []
        for e in events:
            content = str(e.get("content") or "")
            if e["type"] == "user_message":
                lines.append(f"[用户] {content[:1500]}")
                user_text.append(content)
            else:
                lines.append(f"[助手] {content[:400]}")
        transcript = "\n".join(lines)[-TRANSCRIPT_MAX:]
        data = await self.llm.complete_json([
            {"role": "system", "content": load_prompt("memory/extract")},
            {"role": "user", "content": transcript},
        ], temperature=0, max_tokens=600)
        raw = list((data or {}).get("facts") or []) if isinstance(data, dict) else []
        said = _squash("\n".join(user_text))
        facts: list[dict[str, str]] = []
        for f in raw:
            text, quote = (f, "") if isinstance(f, str) else (str((f or {}).get("text") or ""), str((f or {}).get("quote") or ""))
            text = text.strip()[:NOTE_MAX]
            if not text or MemoryPolicy.is_sensitive("", text):
                continue
            quote = quote.strip()[:QUOTE_MAX]
            # 原话必须真的是用户说过的，且本身不含敏感内容；否则只保留事实、不保留原话
            if not quote or _squash(quote) not in said or MemoryPolicy.is_sensitive("", quote):
                quote = ""
            facts.append({"text": text, "quote": quote})
        return facts[:MAX_FACTS]

    async def _reconcile(self, user_id: str, facts: list[dict[str, str]], session_id: str) -> list[dict[str, Any]]:
        existing = await self.list_items(user_id)
        if len(existing) <= NEIGHBORS * 2:
            related = existing
        else:   # 每条候选取最相近的若干条已有记忆
            picked: dict[str, dict[str, Any]] = {}
            for f in facts:
                vec = await self._embed(f["text"])
                ranked = sorted(existing, key=lambda r: _cosine(vec or [], r.get("embedding") or []), reverse=True)
                for row in ranked[:NEIGHBORS]:
                    picked[row["_id"]] = row
            related = list(picked.values())
        new = {f"N{i + 1}": f for i, f in enumerate(facts)}
        if related:
            temp = {str(i): row for i, row in enumerate(related)}
            existing_text = "\n".join(f"[{i}] {self._text(row)}" for i, row in temp.items())
            facts_text = "\n".join(
                f"[{k}] {f['text']}" + (f"（原话：{f['quote']}）" if f["quote"] else "") for k, f in new.items())
            prompt = load_prompt("memory/update").replace("{existing}", existing_text).replace("{facts}", facts_text)
            data = await self.llm.complete_json([{"role": "user", "content": prompt}], temperature=0, max_tokens=800)
            ops = list((data or {}).get("ops") or []) if isinstance(data, dict) else []
        else:
            temp, ops = {}, [{"op": "ADD", "text": f["text"], "from": k} for k, f in new.items()]

        applied: list[dict[str, Any]] = []
        for op in ops:
            kind = str(op.get("op", "")).upper()
            if kind == "DELETE":
                kind = "INVALIDATE"
            text = str(op.get("text") or "").strip()
            target = temp.get(str(op.get("id", "")))
            origin = new.get(str(op.get("from", ""))) or (facts[0] if len(facts) == 1 else None)
            quote = origin["quote"] if origin else ""
            if text and MemoryPolicy.is_sensitive("", text):
                continue
            if kind == "ADD" and text:
                item = await self.remember_text(user_id, text, "conversation", source_event_id=session_id, quote=quote)
                applied.append({"op": "ADD", "id": item["_id"], "text": text, "quote": quote})
            elif kind == "UPDATE" and text and target:
                item = await self.remember_text(user_id, text, "conversation", key=target["key"],
                                                source_event_id=session_id, quote=quote)
                applied.append({"op": "UPDATE", "id": item["_id"], "old": self._text(target), "text": text,
                                "quote": quote})
            elif kind == "INVALIDATE" and target:
                await self.invalidate(user_id, target["_id"], "memory_extractor",
                                      {"session_id": session_id, "quote": quote, "said_at": _now()})
                applied.append({"op": "INVALIDATE", "id": target["_id"], "old": self._text(target), "quote": quote})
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
            "memory_id": memory_id, "owner_id": owner_id, "created_at": _now(),
        })
