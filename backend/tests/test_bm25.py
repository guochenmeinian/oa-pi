"""测试 BM25 检索。"""
from __future__ import annotations

from app.retrieval.bm25 import BM25Index, tokenize


def test_tokenize_chinese():
    tokens = tokenize("员工报销管理办法 Expense Reimbursement Policy")
    assert "报销" in tokens or "expense" in tokens
    assert "reimbursement" in tokens


def test_bm25_search():
    idx = BM25Index()
    docs = [
        {"_id": "c1", "dept_id": "dept_finance", "content": "Expense reports must be submitted in Navan within 90 days; expense reimbursement is paid with the next payroll."},
        {"_id": "c2", "dept_id": "dept_finance", "content": "Corporate card holders reconcile statements at the end of each month."},
        {"_id": "c3", "dept_id": "dept_people", "content": "Parental leave requests should be submitted in Workday 30 days in advance."},
    ]
    idx.index(docs)
    hits = idx.search("expense reimbursement deadline", top_k=2)
    assert hits, "应返回检索结果"
    assert hits[0]["id"] == "c1"


def test_bm25_dept_filter():
    idx = BM25Index()
    docs = [
        {"_id": "c1", "dept_id": "dept_finance", "content": "Expense policy clauses."},
        {"_id": "c2", "dept_id": "dept_people", "content": "Expense clauses for relocation."},
    ]
    idx.index(docs)
    hits = idx.search("expense", top_k=5, dept_id="dept_finance")
    assert all(h["dept_id"] == "dept_finance" for h in hits)


def test_bm25_filters_before_topk():
    idx = BM25Index()
    docs = [
        {"_id": f"other-{i}", "dept_id": "dept_other", "content": "laptop laptop laptop"}
        for i in range(25)
    ]
    docs.append({"_id": "target", "dept_id": "dept_it", "content": "laptop"})
    idx.index(docs)
    hits = idx.search("laptop", top_k=5, dept_id="dept_it")
    assert [h["id"] for h in hits] == ["target"]
