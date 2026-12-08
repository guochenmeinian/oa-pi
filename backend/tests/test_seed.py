"""题目详情里种子库的表和行数。"""
from __future__ import annotations

from app.gym import tasks


def test_seed_tables_counts_multi_row_inserts(tmp_path, monkeypatch):
    (tmp_path / "dbs" / "hr").mkdir(parents=True)
    (tmp_path / "dbs" / "hr" / "s.sql").write_text(
        "-- header\n"
        "INSERT INTO user (id, name) VALUES\n(1, 'a'),\n(2, 'b');\n"
        'INSERT INTO "groups" ("id") VALUES (1);\n'
        "INSERT INTO empty_table (id) VALUES\n;\n", encoding="utf-8")
    monkeypatch.setattr(tasks, "GYM_DIR", tmp_path)
    tasks.seed_tables.cache_clear()
    assert tasks.seed_tables("hr/s.sql") == (("user", 2), ("groups", 1), ("empty_table", 0))
    assert tasks.seed_tables("missing.sql") == ()
    tasks.seed_tables.cache_clear()


def test_user_of_prefers_user_info_then_context_then_jwt():
    assert tasks.user_of({"context": {"x-user-email": "a@x.com"},
                          "user_info": {"name": "Ann Lee", "email": "ann@x.com"}}) == {"name": "Ann Lee", "email": "ann@x.com"}
    assert tasks.user_of({"context": {" x-user-email": "jose@sn.com"}}) == {"name": "", "email": "jose@sn.com"}
    jwt = "eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6ImpAYy5jb20iLCJuYW1lIjoiSiBTIn0.sig"   # {"email":"j@c.com","name":"J S"}
    assert tasks.user_of({"context": {"x-auth-token": jwt}}) == {"name": "J S", "email": "j@c.com"}
    assert tasks.user_of({"context": {"x-access-token": "tok_306099600e3ecd5e"}}) is None
