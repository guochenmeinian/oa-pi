"""列出一批评测里失败题的失败检查：python3 agent/scripts/failures.py <tag> [api]"""
import json
import sys
import urllib.request

tag = sys.argv[1]
api = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:8000/api/v1"


def get(path):
    with urllib.request.urlopen(api + path) as r:
        return json.load(r)["data"]


for run in get(f"/runs?tag={tag}&limit=500"):
    if run.get("passed"):
        continue
    r = get(f"/runs/{run['run_id']}")
    checks = r.get("checks") or []
    bad = [c for c in checks if not c.get("passed")]
    print(f"\n## {r.get('task_id')}  ({len(checks) - len(bad)}/{len(checks)})  {r.get('error') or ''}")
    for c in bad:
        print(f"  - {c.get('name')}: expected={json.dumps(c.get('expected'), ensure_ascii=False)[:160]} "
              f"actual={json.dumps(c.get('actual'), ensure_ascii=False)[:160]} {c.get('error') or ''}")
