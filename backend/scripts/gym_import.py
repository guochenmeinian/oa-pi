"""把 EnterpriseOps-Gym 的题目和种子库导入 data/gym/（数据集是 CC-BY-NC，不进 git，用这个脚本重建）。

  data/external/enterpriseops-gym/hf/<mode>/<domain>-*.parquet  →  data/gym/tasks/<mode>/<domain>.jsonl
  data/external/enterpriseops-gym/repo/gym_dbs.zip              →  data/gym/dbs/<domain>/dbs/*.sql

需要 pandas + pyarrow（后端镜像里没有），在宿主机用 data/external/.venv 跑（make gym-data 会自动建）：
  data/external/.venv/bin/python backend/scripts/gym_import.py --download
--download：源数据不在时先下载（HF 数据集 + GitHub 仓库里的 gym_dbs.zip）。
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import zipfile
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "data" / "external" / "enterpriseops-gym"
DST = ROOT / "data" / "gym"
DB_PREFIX = "Domain Wise DBs and Task-DB Mappings/"


def _plain(v):
    if hasattr(v, "tolist"):
        v = v.tolist()
    if isinstance(v, list):
        return [_plain(x) for x in v]
    if isinstance(v, dict):
        return {k: _plain(x) for k, x in v.items()}
    return v


def download() -> None:
    if not any((SRC / "hf").glob("*/*.parquet")):
        from huggingface_hub import snapshot_download
        snapshot_download("ServiceNow-AI/EnterpriseOps-Gym", repo_type="dataset", local_dir=str(SRC / "hf"))
    if not (SRC / "repo" / "gym_dbs.zip").exists():
        subprocess.run(["git", "clone", "--depth", "1", "https://github.com/ServiceNow/EnterpriseOps-Gym",
                        str(SRC / "repo")], check=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--download", action="store_true", help="源数据不在时先下载")
    if ap.parse_args().download:
        download()
    counts: dict[str, dict[str, int]] = {}
    for mode_dir in sorted((SRC / "hf").iterdir()):
        files = sorted(mode_dir.glob("*.parquet"))
        if not files:
            continue
        out_dir = DST / "tasks" / mode_dir.name
        out_dir.mkdir(parents=True, exist_ok=True)
        for f in files:
            domain = f.name.split("-")[0]
            rows = pd.read_parquet(f).to_dict("records")
            with (out_dir / f"{domain}.jsonl").open("w", encoding="utf-8") as fh:
                for r in rows:
                    r = {k: _plain(v) for k, v in r.items()}
                    for k in ("gym_servers_config", "verifiers"):  # 统一成对象，题目里 seed 路径去掉压缩包里的前缀目录
                        if isinstance(r.get(k), str):
                            r[k] = json.loads(r[k])
                    for c in r["gym_servers_config"]:
                        c["seed_database_file"] = (c.get("seed_database_file") or "").removeprefix(DB_PREFIX)
                    fh.write(json.dumps(r, ensure_ascii=False) + "\n")
            counts.setdefault(mode_dir.name, {})[domain] = len(rows)
    db_dir = DST / "dbs"
    if db_dir.exists():
        shutil.rmtree(db_dir)
    with zipfile.ZipFile(SRC / "repo" / "gym_dbs.zip") as z:
        for info in z.infolist():
            if info.is_dir() or not info.filename.startswith(DB_PREFIX):
                continue
            target = db_dir / info.filename.removeprefix(DB_PREFIX)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(z.read(info))
    print(json.dumps(counts, indent=1))
    print("dbs:", sum(1 for _ in db_dir.rglob("*.sql")), "→", db_dir)


if __name__ == "__main__":
    main()
