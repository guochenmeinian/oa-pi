# oa-rag-pi

企业文档检索问答（RAG）。评测用 [EnterpriseRAG-Bench](https://github.com/onyx-dot-app/EnterpriseRAG-Bench)（Onyx，arXiv 2605.05253，MIT）。

这个仓库有三个分支，三条线：

| 分支 | 内容 |
|---|---|
| `main` | **oa-gym-pi**：企业系统里的工具调用 Agent。环境和评测用 EnterpriseOps-Gym |
| `rag`（本分支） | **RAG**：企业文档检索问答。评测用 EnterpriseRAG-Bench |
| `archive` | **原来的 oa-pi**：OA 员工助手（制度问答 + RAG + 记忆），已停止开发 |

> **状态：刚起步。** 本分支从 `main` 分出，目前的代码还是 `main` 的 gym harness，可以直接复用的有三块：
>
> - pi Agent 循环，以及多轮对话的 history 机制；
> - 对话界面；
> - 评测脚本的骨架（批量跑、断点续跑、汇总报告）。
>
> 下面"计划"一节写的是要改成什么样，还没有实现。

## 基准是什么

语料模拟一家虚构公司 Redwood Inference（做模型推理服务）的内部资料，略多于 50 万篇文档，都是 `.txt`：

| 来源 | 篇数（约） |
|---|---|
| Slack | 275,000 |
| Gmail | 120,000 |
| Linear | 35,000 |
| Google Drive | 25,000 |
| HubSpot | 15,000 |
| Fireflies（会议纪要） | 10,000 |
| GitHub | 8,000 |
| Jira | 6,000 |
| Confluence | 5,000 |

- 文件名以 `dsid_<hash>` 开头，后面接一个可读的名字。
- 每个文件第一行是标题，下面是正文。

**题目**

`questions.jsonl` 里有 500 道题，分 10 类：

- 单文档查找（basic、semantic）
- 文档内推理
- 跨项目
- 带约束的检索
- 互相矛盾的信息
- 要找全所有相关文档（completeness）
- 高层次的模糊问题
- 资料里没有答案的问题

每道题的字段：

| 字段 | 含义 |
|---|---|
| `question_id` | 题号，以 `qst_` 开头 |
| `question_type` | 题目类别 |
| `source_types` | 涉及的来源 |
| `question` | 问题 |
| `expected_doc_ids` | 应该检索到的文档，以 `dsid_` 开头 |
| `gold_answer` | 参考答案 |
| `answer_facts` | 拆成原子事实的答案要点 |

另有 `extra_questions.jsonl`，100 道依赖元数据的题，不计入排行榜。

**一道题的样子**

`qst_0001`，类别 basic，来源 github，大意：

- 问题：OpenAI 兼容接口分片上传的默认上限是多少？
- 参考答案：每个文件 10 MiB，每次请求 50 MiB。
- `expected_doc_ids`：1 篇文档。
- `answer_facts`：2 条。

**提交格式**

每题一行 `{"question_id", "answer", "document_ids"}`。`answer` 和 `document_ids` 至少要有一个。

**判分**

官方脚本 `metrics_based_eval` 先去掉答案里的引用标记，然后每题出 4 个分：

| 指标 | 怎么算 |
|---|---|
| Correctness | LLM 判答案和 `gold_answer` 是否一致 |
| Completeness | `answer_facts` 里有几成被答案覆盖，逐条由 LLM 判 |
| Document Recall | `expected_doc_ids` 里检索到了几成 |
| Invalid Extra Documents | 检索到的文档里，既不是标准答案、也不算有效的有几篇 |

- 判分默认用 gpt-5.4 或 claude-sonnet-4-6。
- 另有 `comparative_eval`：两个系统的答案放在一起比好坏。用 3 个裁判投票，并随机交换两份答案的先后顺序。
- 排行榜在 HF Space `onyx-dot-app/EnterpriseRAG-Bench-Leaderboard`。

**下载**

数据在 GitHub Release，或 HF 数据集 `onyx-dot-app/EnterpriseRAG-Bench`，有两种打包方式：

- `all_documents.zip`：保留目录结构；
- `<source>_slice_NNNN.zip`：每个包最多 5000 篇。

## 计划

1. **数据导入**：
   - 下载题目和语料到 `data/rag/`，不进 git；
   - 写导入脚本，统计各来源的篇数和长度分布；
   - 先抽一个子集，比如每类题各 10 道，加上它们的 `expected_doc_ids` 和随机的干扰文档，用来快速迭代。
2. **三个检索基线**，和官方 README 列的三个对应：
   - BM25；
   - 向量检索；
   - Agent 用 grep / find 自己翻文件。
3. **Agent 化的 RAG**：
   - 复用 `main` 的 pi Agent 循环，把"检索"做成工具（关键词搜索、向量搜索、按 id 读全文、按来源过滤），让模型自己决定查几次、怎么改写查询。
   - backend 里的 gym 环境换成检索服务和文档库，pi 回调工具的链路不变。
4. **评测**：
   - 生成官方格式的答案文件，用官方 `metrics_based_eval` 判分；
   - 报告按题目类别拆开，重点看 completeness、conflicting、info-not-found 这三类；
   - 同时记录检索召回、工具调用次数、token 和费用。
5. **对话界面**：沿用 `main` 的对话页，每轮显示检索了什么、读了哪些文档，答案里的引用可以点开看原文。

## 许可

- 代码：Apache-2.0。
- EnterpriseRAG-Bench：MIT。仓库里不包含数据。
