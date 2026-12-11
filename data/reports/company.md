# 公司与业务介绍

评测和对话用的是同一个虚构的公司环境：一家叫 **ServiceNow** 的企业软件公司，内部有四套业务系统。
员工在对话框里提需求，调度 agent 分给对应系统的业务 agent 去办。

数据来自 EnterpriseOps-Gym 的 4 个种子库（每个系统一个），所有题目和会话都从这同一份数据开始。
逐表的字段和样例行见 [seed-dbs.md](seed-dbs.md)。

```
                         ServiceNow（公司本身）
   ┌──────────────┬──────────────┬───────────────────┬──────────────┐
   │ HR 系统       │ ITSM 系统     │ CSM 系统           │ Calendar     │
   │ 管员工        │ 管公司 IT     │ 管外部客户的售后    │ 管日程        │
   │ 入职/福利/薪资 │ 故障/变更/资产 │ 客户/合同/产品/案件 │ 日历/会议/权限 │
   └──────────────┴──────────────┴───────────────────┴──────────────┘
   用户：员工、HR 专员  用户：员工、IT 工程师  用户：客服、客户经理    用户：所有人
```

## 公司画像

- **员工**：HR 和 ITSM 共用一份 100 人的名录，其中 53 人属于 ServiceNow 本公司，其余 47 人分属 19 个关联组织
  （Globex、Initech、Stark Industries、Wayne Enterprises……每家 2～3 人）。
- **岗位**：行政 33、IT 支持 21、销售 16、软件工程师 12、经理 9、测试 9。
- **用工类型**：全职 66、兼职 19、外包 15；办公方式：坐班 34、远程 33、共享工位 33。
- **系统角色**：普通员工 47、处理人员（agent）35、经理 9、管理员 9。管理员和停用账号在题目里经常出现，
  因为很多操作需要特定角色才能做。

同一个人在四个系统里各有一条记录，靠**邮箱**对上，但 ID 格式不一样：

```
Karen Watkins <karen.watkins@servicenow.com>（出了 92 道题）
  HR        user_id = 39               role = admin
  ITSM      user_id = USER_039         role = admin   location = LOC_001
  CSM       user_id = 39               role = admin
  Calendar  user_id = karen_watkins    timezone = America/Toronto
```

## HR 系统：员工的人事服务台

**谁在用**：员工提申请，HR 专员处理。

**业务结构**是三层目录，员工的每个申请最终落到一个 HR 服务上：

```
主题大类（12）         主题细项（15）          HR 服务（54）
Benefits         →   Dental            →   Dental Benefits Enrollment/Modification
Payroll Admin    →   Direct Deposit    →   Direct Deposit Setup
Talent Acquisition → Background Check  →   Request Background Check by Sterling
……
```

54 个服务大致分几类：
- **福利**：医疗、牙科、视力、药房、401(k) 的咨询和变更，受益人增改。
- **入职**：新员工资料、入职建档、背景调查、药检、签保密协议、改入职日期。
- **薪资**：工资差异、直接入账设置、税表收集。
- **员工资料与合规**：资料更新、雇佣证明、个人数据导出/删除、签证、搬迁补助。
- **账号与系统**：HR 门户账号、权限申请、密码重置。

**核心对象**：

| 对象 | 数量 | 说明 |
|---|---|---|
| HR 案件 `hr_case` | 60 | 一次申请。9 种状态：草稿 → 就绪 → 待审批 → 处理中 → 完成 / 未完成 / 挂起 / 取消…… |
| 案件子任务 `hr_case_task` | 149 | 案件拆出的步骤：勾选清单、填问卷、点链接、标记完成 |
| 员工档案 `hr_profile` | 100 | 岗位、用工类型、入职日期、经理、办公方式 |
| 用户组 | 18 | HR Service Desk、HR Leadership Approval、各公司的全职/兼职/外包员工组 |
| 技能 | 19 | 员工关系、入职、薪资、外语……，派单时按技能匹配 |
| 准入条件 `hr_criteria` | 7 | 例如“仅限员工”“需要公司信用卡”“需要搬迁” |
| 派单规则 | 8 | 按业务线把案件分给对应团队（Total Rewards、Payroll、HRIT……） |

**员工会提的需求**（题池 90 道 HR 题，按关键词粗分）：
- 账号、角色、组、权限调整，约 30 道。例：“Diana Johnson 要紧急外派，核对她的资质，缺 IT 证书就补上……”
- 入职、新员工，约 20 道。
- 福利咨询与变更，约 15 道。例：“给 Samantha Stone 开一个医疗福利咨询案件，交给 HR Service Desk 组……”
- 薪资、离职、调动、签证，各约 10 道。例：“为高管搬迁项目新建一个主题大类 Relocation Services，再配置下面的服务……”
- 配置类：新建服务、模板、规则，大约占 1/5，这类题要连着建好几层对象。

## ITSM 系统：公司内部的 IT 服务台

**谁在用**：员工报故障、申请软件，IT 工程师（L1 / L2 支持组）处理。

**管的东西**：

| 对象 | 数量 | 例子 |
|---|---|---|
| IT 服务 `service` | 48 | SAP ERP、Enterprise Email、Global VPN、Active Directory、Office Printing、Guest WiFi |
| 服务档位 `service_offering` | 60 | Enterprise Email - Gold / Silver、Visitor Kiosk - Lobby A |
| 配置项（资产）`configuration_item` | 100 | SAP-DB-01 (Oracle Database)、Core-Switch-HQ (Cisco)、VPN-Gateway-Lon |
| 故障单 `incident` | 100 | 硬件 41、软件 17、密码重置 17、网络 13、咨询 8、数据库 4 |
| 问题单 `problem` | 10 | SAP DB Crash Analysis、Laptop Battery Recall、VPN Stability |
| 变更单 `change` | 25 | Apply Oracle Patch 19.4.2 to SAP DB、Monthly Windows Server Patching |
| 知识库 | 25 | VPN Error 412 Fix、Setting up MFA on iOS、Bitlocker Recovery Key |
| SLA | 8 | P1～P4，每档分响应和解决两个时限 |
| 地点 | 23 | ACME HQ、London Datacenter、Bangalore Support Center |

故障单的状态：已解决 41、新建 21、处理中 18、挂起 10、已关闭 10。来源渠道有自助、邮件、电话、网页、到场、聊天。

**流程**：员工报故障（incident）→ 分到 L1 / L2 组 → 关联受影响的资产和知识库文章 → 解决。
同一个根因反复出现就开问题单（problem）；需要改系统就走变更单（change），重大变更要过变更委员会。

**员工会提的需求**（49 道 ITSM 题）：绝大多数（约 40 道）围绕故障单：建单、改优先级、关联资产和知识库、
拆子单、按 SLA 推进状态。例：“INC-000014 解决后发现没引用知识库文章，新建一篇内部文章并关联上……”。
其余是建用户和组（“印度新开服务台，录入四名新成员……”）、问题单、变更单。

## CSM 系统：对外的客户售后服务

这是四个系统里数据最多的一个（10,616 行）。ServiceNow 在这里是**供应商**，给 52 家客户公司卖软硬件和服务，并负责售后。

```
客户账户 account（52）
  ├─ 联系人 contact（124，每家有一个主联系人）
  ├─ 合同 contract（153：生效 117 / 草稿 13 / 暂停 12 / 过期 11）
  │    └─ 服务权益 entitlement（431）：支持级别、覆盖时段（如 8x5）、每月最多几个案件
  ├─ 已安装产品 installed_product（300：在用 175 / 维修中 48 / 库存 48 / 退役 29）
  │    └─ 对应产品目录 product（240：软件 120 / 硬件 60 / 服务 60）
  └─ 客户案件 customer_case（1,232）
       ├─ SLA 计时 case_sla（2,464，每个案件一个响应、一个解决）
       ├─ 关联知识库 case_knowledge（527）
       ├─ 沟通记录 interaction（1,232）
       └─ 通知 notification（733）
```

- **客户**：Globex、Initech、Stark Industries、Wayne Enterprises、Hooli、Umbrella、Wonka Industries……再加 40 来家自动生成的公司（Clark and Sons、Larson PLC……）。
- **产品**：Windows Server 2022、RHEL 9、Oracle Database 19c、MySQL Enterprise 8.0、VMware vSphere、Palo Alto PA-3220 防火墙、NetApp 存储……
- **案件**：
  - 7 个来源渠道，各占约 1/7：网页、邮件、电话、聊天、社交、自动告警、社区。
  - 6 种状态：新建 281、处理中 257、待定 218、已解决 167、已关闭 156、已取消 153。
  - 4 档优先级，分布比较平均。
- **SLA**：Critical 案件 15 分钟内响应、4 小时内解决；High 30 分钟 / 8 小时；Moderate 1 小时 / 1 天；Low 2 小时 / 2 天。
- **处理团队**：80 个组，包括一线 / 二线支持、案件分诊、权益核实、合同与保修、升级管理、续约、计费、现场服务……
- **人员**：802 个用户，其中客户方 386 人、客服 304 人、经理 80 人、管理员 32 人。

**会提的需求**（64 道 CSM 题）：大部分围绕某个客户的案件：找到案件 → 升级 / 改优先级 / 换处理组和处理人 →
挂 SLA 和知识库 → 通知客户主联系人。也有开新客户、续签合同、调整权益、换已安装产品。例：

> Apex Industries 昨天签了一年的 NGINX Plus 支持合同，金额 3.5 万美元。签约后……（要求建账户、合同、权益，再处理后续案件）

> Stark Industries 总部那台 Palo Alto PA-3220 的告警单，优先级调到次高，从供应商对接组转给二线专家……

## Calendar 系统：日历与会议

- 806 个用户（ServiceNow 员工 417 人，其余是客户和外部人员）。
- 210 个日历：每人一个主日历，另有项目、团队协调、开发排期、销售活动等共享日历。
- 146 个日程：迭代规划、专注时间、休假、客户演示、生日；还有不少带 CSM 案件号的工作日程，如 `[CS-0000005][Critical] Office Day`。
- 日历权限 612 条：拥有者、可编辑、只读三种。
- 办公地点用的是另一套命名（TechCorp Main Campus - Building 2, Floor 3, West Wing……）。

题池里 Calendar 只有 1 道题。日历功能主要在对话里用，例如“下周三帮我和 Carol 约个会”。

## 读数据时要注意的地方

这套数据是为评测造的，不是一家真实公司的完整快照，有几处对不上：

1. **四个系统的世界观不完全一致**：HR / ITSM 的名录是 100 人；CSM 和 Calendar 各有 800 多人，
   日历里的办公楼叫 TechCorp。只有邮箱能把四个系统串起来。这 100 名员工在四个系统里都有账号，
   但**只有 13 人在日历系统里有自己的日历**（806 个日历用户里一共只有 104 人有日历），Karen Watkins 就没有。
   之前对话里日历 agent 交不回结果，就是因为这个。
2. **ID 格式各不相同**：同一个人在 HR 是 39，在 ITSM 是 USER_039；地点在 ITSM 是 LOC_001，在 CSM 是数字。
   业务 agent 跨系统传 ID 时容易弄混。
3. **字段取值很挑剔**：比如 CSM 案件的升级原因只有 urgency / impact / breach_risk / customer_request / vip 五种，
   1,232 个案件里只有 61 个填了这个字段。题目说“客户要求紧急恢复”，判分要的是 customer_request，
   模型填了 breach_risk 就算错。全量评测里大量“做了但没全对”的题，都是这类原因。
4. **CSM 的 gym 服务每次查询最多返回 100 行**，网页“库”面板里 CSM 的表看起来都只有 100 行，实际要多得多。
