# 报销类目对照表

金额上限均为美元，用户用本币报销时由工具按 `fx_per_usd` 换算比较。数值来自 Global Travel and Expense Policy；回答用户时仍要用 `search_policies` 取原文并引用 [S#]。

`prepare_request(type="expense")` 的 `fields.category` 一栏是本系统使用的类目值。如果工具返回 `bad_arguments` 并列出可选类目，以工具返回为准改正后重试。

| 用户场景 | category | get_policy_limits 类目 | 上限 / 单位 | 必填附加参数 | 备注 |
|---|---|---|---|---|---|
| 出差住宿（酒店、Airbnb） | `lodging` | `lodging` | $300 / 晚，含税，标准间 | `nights` | 迷你吧、电影不报；酒店账单里的餐费、停车要拆开报 |
| 借住亲友家的答谢礼 | `lodging` | `lodging` | 手册另有小额上限，先检索 | — | 检索 "self stay incentive host gift" |
| 出差个人餐费 | `travel_meals` | `travel_meals` | $120 / 天（含 ≤ 20% 小费） | `days` | 每人自己报自己的餐；描述里写行程 |
| 出差同事聚餐 | `travel_meals` | `travel_meals` | 手册另有每人每餐上限，先检索 | `days` | 检索 "team events and meals limit per person" |
| 客户/合作伙伴餐 | `client_meals` | `client_meals` | $80 / 人 / 餐 | `attendees`（总人数） | 见本 skill「客户招待」；名单写进 description |
| 打车、网约车 | `ground_transport` | `ground_transport` | 单程 $150，往返 $300 | — | 描述写起点终点和事由 |
| 停车、过路费 | `ground_transport` | `ground_transport` | 手册按天限额，先检索 | — | 不能同时报油费和里程 |
| 出差上网 | `internet_travel` | `internet_travel` | $50 / 天 | `days` | 描述写行程 |
| 书籍（含电子书、有声书） | `books` | `books` | $60 / 年 | — | 与岗位相关 |
| 名片 | `business_cards` | `business_cards` | $150 / 季度 | — | 超出需经理邮件批准 |
| 签证、入境许可 | `other` | `expense_general` | 无单独上限 | — | 仅限去公司活动、客户、会议；需 AP 审核 |
| 邮寄、快递、关税 | `other` | `expense_general` | 单笔超过一定金额会被标记，先检索 | — | 仅限工作文件或工作物品 |
| 笔记本小配件（电池、充电器） | `other` | `expense_general` | 无单独上限 | — | 维修要先找 IT，见 `it-support` |

## 通用规则（`get_policy_limits("expense_general")`）

| 规则 | 值 | 工具检查 |
|---|---|---|
| 单笔上限 | $5,000，超出走采购（Zip） | block |
| 提交时限 | 超过 90 天需经理批准 | warn |
| 月报销上限 | $10,000（含本笔） | warn，加 finance_ops |
| 凭证 | 非美国员工全部要；美国员工 > $50 要 | 缺凭证 → block |
| 加审批 | 折合 > $500 或有 warn | 加 finance_ops |

## 其他场景去向

| 场景 | 去哪个 skill |
|---|---|
| 居家办公设备、共享办公空间、家庭宽带、办公耗材 | 本 skill「居家办公」，见 `references/wfh-items.md` |
| 软件订阅 | `access`（手册规定软件不能刷个人卡后报销） |
| 培训、会议门票、证书、专业会费 | `compensation`（G&D 基金） |
| 单笔 > $5,000 或需签合同 | `purchase` |
| 送客户礼品 | `legal` |
