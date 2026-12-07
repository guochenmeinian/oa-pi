# 权限申请选择指南

依据 Access Requests (ARs)、Access Requests (AR) in Compass FAQs、Lumos Access Request Guide、GitLab Data Classification Standard。系统清单、角色和负责人以 `get_it_info(view="systems")` 返回为准，本表只给选择规则。

## 敏感级别 → 申请要求

| sensitivity | 典型系统 | duration_days | 审批链（grant） | 备注 |
|---|---|---|---|---|
| standard | 协作、文档、日历类工具 | 可不填（长期） | 经理 + 系统负责人 | baseline 权限不要重复申请 |
| confidential | CRM、财务系统、HR 系统 | 可不填，建议按项目给 | 经理 + 系统负责人 | 涉及 Orange 数据（个人数据、非公开财务） |
| restricted | 生产环境、客户数据、密钥库 | **必填，1–90** | 经理 + 系统负责人 + security | 涉及 Red 数据；超过 90 天到期后重新申请 |

## 选角色

| 用户想做的事 | 推荐角色（从 `roles[]` 里找最接近的） |
|---|---|
| 查看、导出报表、排查问题 | read_only / viewer |
| 日常录入、编辑自己负责的记录 | user / editor |
| 配置系统、管理他人账号 | admin（需要充分理由，通常只给系统管理员） |

原则：最小权限；临时任务给临时权限；不同系统分开申请。

## justification 写法

| 不好 | 好 |
|---|---|
| 工作需要 | 排查客户 Acme 的 pipeline 失败（工单 ZD-48211），需要只读查询 builds 表 |
| 要看数据 | 准备 FY27 Q4 销售预测，需要导出 EMEA 区商机报表 |
| 新项目 | 加入 Billing 迁移项目（负责人 Lucas Haddad），需要在 staging 配置 webhook |

## 不需要走本 skill 的情况

| 情况 | 去向 |
|---|---|
| 入职默认权限缺失 | 先确认是否属于 baseline；是的话仍可申请，justification 写"入职遗漏" |
| 加入 Google 群组 / Slack 群组 | 通常无需经理审批，仍可在此申请对应系统 |
| 生产 Rails / 数据库控制台 | 手册要求通过 Teleport 申请临时访问，先检索再答 |
| 系统目录里没有这个软件 | 本 skill 的「软件申请」场景 |
| 密码、2FA、账号锁定 | `it-support`（`category="account"`） |
| 经理撤销下属权限 | `team` |
