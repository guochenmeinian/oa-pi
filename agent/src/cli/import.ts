/**
 * 把 EnterpriseOps-Gym 的题目和种子库导入 data/gym/（数据集是 CC-BY-NC，不进 git，用这个脚本重建）。
 * 只导入用到的四个系统（sandbox/tasks.ts 的 DOMAINS：HR、ITSM、CSM、Calendar）。
 *
 *   data/external/enterpriseops-gym/hf/oracle/<domain>-*.parquet  →  data/gym/tasks/<domain>.jsonl
 *   （数据集另有 plus_5/10/15_tools 三档，是同样的题多塞几个无关工具，我们不用）
 *   data/external/enterpriseops-gym/repo/gym_dbs.zip              →  data/gym/dbs/<domain>/dbs/*.sql
 *
 * data/gym/task_flags.json（preflight 的结果，进 git）里有标记的坏题不导入。
 *
 * 用法：npm run gym:import [-- --download] [-- --out <目录>]
 *   --download  源数据不在时先下载（HF 数据集的 parquet + GitHub 仓库里的 gym_dbs.zip）
 *   --out       输出目录，默认 data/gym（对比新旧导入结果时有用）
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { unzipSync } from "fflate";
import { asyncBufferFromFile, parquetReadObjects } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import { REPO_ROOT } from "../config.js";
import { badTasks, DOMAINS } from "../sandbox/tasks.js";

const SRC = join(REPO_ROOT, "data", "external", "enterpriseops-gym");
const HF_REPO = "ServiceNow-AI/EnterpriseOps-Gym";
const DB_PREFIX = "Domain Wise DBs and Task-DB Mappings/";

/** parquet 里的 int64 读出来是 BigInt，JSON 化前转成普通数字 */
const plain = (v: unknown): unknown => typeof v === "bigint" ? Number(v)
  : Array.isArray(v) ? v.map(plain)
  : v && typeof v === "object" && !(v instanceof Date) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]))
  : v;

async function download(): Promise<void> {
  const hf = join(SRC, "hf");
  const have = existsSync(join(hf, "oracle")) && readdirSync(join(hf, "oracle")).some((f) => f.endsWith(".parquet"));
  if (!have) {
    const tree = await (await fetch(`https://huggingface.co/api/datasets/${HF_REPO}/tree/main?recursive=true`)).json() as Array<{ path: string; type: string }>;
    for (const f of tree.filter((x) => x.type === "file" && x.path.startsWith("oracle/") && x.path.endsWith(".parquet"))) {
      const resp = await fetch(`https://huggingface.co/datasets/${HF_REPO}/resolve/main/${f.path}`);
      if (!resp.ok) throw new Error(`download ${f.path}: HTTP ${resp.status}`);
      mkdirSync(dirname(join(hf, f.path)), { recursive: true });
      writeFileSync(join(hf, f.path), Buffer.from(await resp.arrayBuffer()));
      console.log("downloaded", f.path);
    }
  }
  if (!existsSync(join(SRC, "repo", "gym_dbs.zip"))) {
    execFileSync("git", ["clone", "--depth", "1", "https://github.com/ServiceNow/EnterpriseOps-Gym", join(SRC, "repo")], { stdio: "inherit" });
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { download: { type: "boolean" }, out: { type: "string" } } });
  if (values.download) await download();
  const dst = values.out ?? join(REPO_ROOT, "data", "gym");
  const counts: Record<string, number> = {};
  const dir = join(SRC, "hf", "oracle");
  const bad = badTasks(join(REPO_ROOT, "data", "gym"));
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".parquet") && DOMAINS.includes(f.split("-")[0])).sort() : [];
  mkdirSync(join(dst, "tasks"), { recursive: true });
  for (const f of files) {
    const domain = f.split("-")[0];
    const rows = await parquetReadObjects({ file: await asyncBufferFromFile(join(dir, f)), compressors });
    const lines = rows.filter((raw) => !bad.has(String(raw.task_id))).map((raw) => {
      const r = plain(raw) as Record<string, any>;
      // 统一成对象；题目里 seed 路径去掉压缩包里的前缀目录
      for (const k of ["gym_servers_config", "verifiers"]) if (typeof r[k] === "string") r[k] = JSON.parse(r[k]);
      for (const c of r.gym_servers_config) {
        const seed: string = c.seed_database_file ?? "";
        c.seed_database_file = seed.startsWith(DB_PREFIX) ? seed.slice(DB_PREFIX.length) : seed;
      }
      return JSON.stringify(r);
    });
    writeFileSync(join(dst, "tasks", `${domain}.jsonl`), lines.join("\n") + "\n");
    counts[domain] = lines.length;
  }
  const dbDir = join(dst, "dbs");
  rmSync(dbDir, { recursive: true, force: true });
  let n = 0;
  const zip = unzipSync(readFileSync(join(SRC, "repo", "gym_dbs.zip")),
    { filter: (f) => f.name.startsWith(DB_PREFIX) && !f.name.endsWith("/") && DOMAINS.includes(f.name.slice(DB_PREFIX.length).split("/")[0]) });
  for (const [name, data] of Object.entries(zip)) {
    const target = join(dbDir, name.slice(DB_PREFIX.length));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
    if (name.endsWith(".sql")) n++;
  }
  console.log(JSON.stringify(counts, null, 1));
  console.log(`dbs: ${n} → ${dbDir}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
