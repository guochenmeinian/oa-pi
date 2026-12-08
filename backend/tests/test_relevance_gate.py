"""相关性门槛按单条 query 计算；Skill 模板用模型检索词填。"""
from app.loop.skill_executor import SkillPlan, SkillExecutor
from app.retrieval.relevance import filter_relevant

HOTEL = {"content": "However, the lodging policy in Navan is set up as a Dynamic Policy that caps hotel rates "
                    "at $300USD/night; exceptions need AP approval."}


def test_extra_chinese_query_does_not_raise_the_bar():
    english = ["lodging hotel per night limit travel policy", "hotel reimbursement limit business travel"]
    assert filter_relevant(english, [dict(HOTEL)])
    # 以前：再追加一条中文原问题，词数合并后门槛涨到英文段落够不着，整批判为"没找到"
    noisy = english + ["我负责 APAC 区的客户续约，经常去新加坡出差。出差酒店每晚上限是多少？ limit approval receipt"]
    assert filter_relevant(noisy, [dict(HOTEL)])


def test_gate_still_rejects_unrelated_chunks():
    assert filter_relevant(["parental leave weeks statutory pay"], [dict(HOTEL)]) == []


def test_skill_templates_keep_matter_placeholder():
    plan = SkillPlan(queries=[], top_k=5)
    skill = {"action": {"steps": [
        {"action": "retrieve", "params": {"query": "{matter} limit approval receipt"}},
        {"action": "retrieve", "params": {"query": "{matter}"}},
        {"action": "retrieve", "params": {"query": "expense report deadline"}},
    ]}}
    SkillExecutor._execute_workflow(None, plan, skill, "出差酒店每晚上限是多少？")
    assert plan.templates == ["{matter} limit approval receipt", "expense report deadline"]
    assert plan.queries[0] == "出差酒店每晚上限是多少？ limit approval receipt"  # 离线路径不变


async def test_shared_bm25_rebuilds_only_when_corpus_changes(fresh_container):
    from app.retrieval.bm25 import SharedBM25Index
    store = fresh_container.store
    await store.upsert("documents", {"_id": "d1", "dept_id": "dept_finance", "status": "active", "version": "1"})
    await store.upsert("chunks", {"_id": "d1:0", "doc_id": "d1", "dept_id": "dept_finance",
                                  "content": "hotel rates are capped per night"})
    idx = SharedBM25Index(store)
    first = await idx.search("hotel night")
    built = idx._index
    assert first and (await idx.search("hotel")) and idx._index is built  # 指纹没变，不重建

    await store.upsert("documents", {"_id": "d1", "dept_id": "dept_finance", "status": "archived", "version": "1"})
    idx._checked_at = 0.0  # 跳过 5 秒的检查间隔
    assert await idx.search("hotel night") == []  # 别的进程归档了文档：指纹变化，重建后不再返回
