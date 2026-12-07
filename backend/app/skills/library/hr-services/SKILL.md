---
name: hr-services
title: 证明信、个人信息、内推与搬迁
description: 要开在职证明 / 收入证明 / 签证支持信，改住址、法定姓名、常用名或紧急联系人，内推认识的人到具体职位，或长期搬到另一个国家 / 城市工作时使用。
domain: people
tools: [prepare_request]
request_types: [letter, profile_change, referral, relocation]
requires: []
handbook: [People Group, Visas, Relocation, Team Member Privacy Policy, Pronoun Guidance and Information, Referral Program and Process, Referral Operations, Incentives at GitLab, Employment Solutions - Overview, Compensation at Gitlab, General & Entity Specific Benefits & Information]
---

## 什么时候用 / 不该用

用：
- 证明信：在职证明（租房、贷款、开户）、收入证明（要写薪资）、签证支持信（出差 / 参会签证）。
- 个人信息：同城或同国家内改地址、法定姓名（结婚改名）、常用名、紧急联系人；只能改自己的。
- 内推：把认识、共事过的人推荐到具体职位。
- 搬迁：长期（半年以上）搬到另一个国家，或同国家但地区系数不同的城市；"搬过去工资会变吗"先检索解释。

不该用：
- 公司担保工作签证 / 办移民 → 不是开信能解决，检索 Visas 页说明政策，转 People Ops。
- 离职证明 → 离职流程（Offboarding Documents & Notices），联系 People Ops。
- 看工资数字 → `compensation`；出差 → `travel`。
- 改银行账户、税号 → 不支持，**不要**让用户在对话里发账号，去 Workday 自助或联系 People Ops。改职位 / 部门 / 经理 → 联系经理或 People Ops。
- 只转达陌生人求职意向（endorsement）→ 不起草，让用户联系该职位招聘负责人。自己内部转岗 → 检索 "Internal Hiring Process"。
- 短期旅居（不足 6 个月）→ 只检索 Relocation 页 short-term stay 规则，不起草。

## 步骤

### 证明信（type="letter"）
1. 定 letter_type：只证明在职 / 职位 / 入职日 → employment_verification；要薪资数字 → income；签证 → visa_support。
2. 一次问齐：addressee（如"招商银行上海分行""Consulate General of Germany in Shanghai""To Whom It May Concern"）、purpose；签证补问目的国、行程日期、事由，写进 purpose。include_salary：income 默认 true，其他默认 false。
3. `prepare_request(type="letter", fields={...})`。签证再检索 ["visa invitation letter request process", "employment verification letter visa application not sponsorship"]。

### 个人信息（type="profile_change"）
1. 用户说"我搬家了"先问：同城 / 同国家，还是长期搬去别的国家或城市？后者走搬迁。
2. new_value 格式：address 完整地址（街道、城市、邮编、国家）；legal_name 与证件一致的全名；preferred_name 希望显示的名字；emergency_contact 合成一行，如 "王芳（配偶），+86 138 0000 0000"。
3. `prepare_request(type="profile_change", fields={field, new_value})`。地址变更可检索 "relocation address change same country location factor Workday"。

### 内推（type="referral"）
1. 先确认是 referral 不是 endorsement："你和 ta 怎么认识的？共事过吗？"
2. 一次问齐 candidate_name、candidate_email、role（必须是具体职位）、relationship（如"前同事，在 X 公司共事 2 年"）、可选 note（2–3 句为何适合），并提醒"请确认 ta 已同意被你推荐"。
3. `prepare_request(type="referral", fields={...})`；问奖金资格检索 ["referral bonus eligibility", "referral vs endorsement definition"]。

### 搬迁（type="relocation"）
1. 界定是否长期（住半年以上、收信地址变更）。
2. 检索 ["long-term relocation eligibility entity hiring restrictions", "relocation compensation location factor adjustment", "relocation request timeline 3 months different country"]，跨国加 "relocating to {to_country}"，签证加 "visa sponsorship relocation eligibility to work"。
3. 一次问齐 to_country、to_city、effective_date（未来日期；跨国建议每月 1 日或 16 日）、reason → `prepare_request(type="relocation", fields={...})`。

参考示例：load_skill("hr-services", reference="references/examples.md")

## 注意事项

- 审批链：letter、profile_change → People Ops；referral 无审批，确认后 submitted 进招聘队列；relocation → 直属经理 + People Ops + 部门 VP，手册要求**先和经理沟通拿到业务预批准**。
- 证明信：warn「含薪资信息，People Ops 会核对」→ 正常提示，金额以系统数据为准，不能自行指定。要求写非事实内容（夸大职位、更高工资、"公司担保签证"）→ 拒绝。签证支持信 ≠ 签证担保（带 [S#]）。响应时间检索 "People Operations response timeline letters of employment"。提醒信件含个人信息，只发给需要的机构。
- 个人信息：地址跨国家 → 是搬迁，不能用改地址规避审批。改法定姓名 People Ops 会要证明文件，不要让用户把证件发到对话里。常用名不改法律文件。紧急联系人只收姓名、关系、电话；复述时电话打码（138****0000）。
- 内推：block「同一候选人邮箱已被推荐过」→ 不能重复，不透露是谁推荐的；不同岗位族建议联系招聘团队。不算 referral 的（招聘已接触过的人、前员工、只经你分享链接投递、合同 / 实习不发奖金）检索后带 [S#]。候选人在其他国家 → 检索 "Employment Solutions hiring countries"。不复述候选人联系方式，不评价能否通过。
- 搬迁：block「目标国家没有法律实体」→ 不能提交，只支持已有实体且开放招聘的国家 [S#]，不给变通办法。warn「生效日期距今 < 60 天」→ 可提交但时间紧，建议往后调。薪酬按新地点地区系数调整，可升可降，股权和福利也可能变（带 [S#]，不报金额，由 People Ops 测算）；工作许可员工自理；不能追溯生效（先搬再报不行，183 天居住规则有税务影响）；同国家但地区系数变化仍需审批。

## 怎么回复用户

- 一句话复述草稿要点（类型 / 字段、抬头或新值、候选人与职位、目的地与生效日）和审批人；有 warn 列出。搬迁先用 2–4 条 "- " 讲关键规则带 [S#]，并请用户先确认已和经理沟通。
- 结尾"请在卡片中核对后点击「确认」"。不要说信已开好、已修改、已推荐成功、已提交或已批准。
- 有 block：说原因和下一步，不让用户点确认。
