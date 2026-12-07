# 采购路径对照表

依据 The GitLab Procurement Team、Individual Use Software、Spending Company Money、Global Travel and Expense Policy。回答用户时用 `search_policies` 取原文引用 [S#]。

## 按情况选路径

| 情况 | 路径 | 本系统 skill |
|---|---|---|
| 个人已垫付、单笔 ≤ $5,000、属于报销类目 | Navan 报销 | `expense` |
| 单笔 > $5,000 | Zip 采购申请（不能报销） | `purchase` |
| 一次性采购 < $5K（或年 < $5K） | PO 政策例外，可不走 PO | 视情况报销或虚拟卡 |
| 个人使用软件，年 ≤ $5,000，系统目录没有 | Individual Use Software 流程 → 虚拟卡 | `access` |
| 系统目录已有的软件 | 申请权限（加入现有合同） | `access` |
| 多人用的软件 / 年 > $5,000 | Zip 采购申请 | `purchase` |
| 新供应商 | 先准入（NDA、安全/隐私审查、Coupa 注册） | `purchase`「新供应商准入」 |
| 续约、变更已有 PO | Zip 采购 / 变更申请 | `purchase` |
| $0 合同（演示、试用） | Zip 合同审核 | `legal` |

## 比价要求（新增支出、换供应商或续约满 3 年）

| 金额 | 要求 |
|---|---|
| < $25K | 不需比价 |
| $25K – $100K | 业务方快速比价，至少 2 家 |
| $100K – $250K | 业务方 RFP，2–3 家 |
| > $250K | 采购主导 RFP，通常 5 家以上 |

## 审核环节与参考时长

| 环节 | 什么时候需要 | 参考时长 |
|---|---|---|
| 制裁筛查 | 全部 | 30 分钟 – 3 天以上 |
| 采购初审 | 全部 | 2 天 |
| 新供应商注册（Coupa 银行/税务信息由供应商填） | 新供应商 | 2–3 天以上 |
| FP&A 预算审核 | 全部 | 2 天 |
| IT 审核 | 新软件、外包人员 | 2 天 |
| 法务审核 | 全部；老供应商 3–5 天，新供应商 1–3 周以上 | 3–21 天 |
| 采购谈判 | SaaS > $25K、一次性 > $100K | 12 天 |
| 安全审核 | 处理 Orange/Red 数据、软件供应商、外包人员 | 4–14 天 |
| 合规审核 | 回答了反腐败问题为"是" | 4–14 天 |
| People Ops 审核 | 专业服务（背景调查） | 1–4 天 |
| 隐私审核 | 所有 SaaS、接收或采集 Red/Orange 数据 | 4–14 天 |
| Coupa 审批与签约 | 全部 | 4 天 |

## 本系统审批链（prepare_request type="purchase"）

| 条件 | 增加的审批人 |
|---|---|
| 默认 | manager + finance_ops |
| ≥ $25,000 | + dept_head、+ legal |
| 涉及客户或个人数据 | + security，并 warn「需要安全团队做供应商安全评估」 |
| 供应商未准入 | + legal，并 warn「需先做供应商准入」 |
| category=software 且 ≤ $5,000 | warn：个人用软件不能报销也不必采购，走 Individual Use Software（见上表） |
