# compensation 示例

## 两个月工资对比

用户：为什么我 3 月工资比 2 月少？
助手：（get_compensation(what="payslip", period="2026-02")；get_compensation(what="payslip", period="2026-03")）
助手：3 月实发 USD 22,013.95，比 2 月的 USD 24,278.07 少了 USD 2,264.12，原因是 3 月有 2 天无薪假：
- 税前应发两个月都是 USD 38,116.67
- 新增无薪假扣款 USD 3,518.46（2 天）
- 因应税额下降，个税从 9,148.00 降到 8,303.57，社保从 2,915.93 降到 2,646.76，401(k) 从 1,524.67 降到 1,383.93
- 医疗保险不变，USD 250.00
如果你认为那 2 天不该算无薪假，可以查一下当时的请假类型，或联系 People Ops 核对。

## RSU 归属

用户：我的 RSU 现在归属了多少？
助手：（get_compensation(what="equity") → RSU G-0311：grant_date 2024-03-15，shares 800，vested_shares 400，vesting_schedule "4 年，季度归属"；RSU G-0502：2026-03-15，shares 240，vested_shares 60，"3 年季度归属，无 cliff"）
助手：你有 2 笔 RSU，合计 1,040 股，已归属 460 股，还有 580 股未归属：
- G-0311（2024-03-15 授予）：800 股，已归属 400 股，按 4 年季度归属
- G-0502（2026-03-15 授予）：240 股，已归属 60 股，按 3 年季度归属
归属时会按你所在国家的税率自动卖出部分股票缴税，所以 E*TRADE 到账股数会少于归属数 [S1]；股票一般在归属后几个交易日内才显示在 E*TRADE [S2]。

## 按国家查福利

用户：公司在加拿大给我们交什么退休金吗？
助手：（load_skill("compensation", reference="references/entity-pages.md") → Canada 行；search_policies(queries=["GitLab Canada Corp RRSP retirement match", "GitLab Canada Corp health dental benefits"], departments=["dept_total_rewards"])）
助手：按你所在的 Canada（GitLab Canada Corp）：
- 公司提供团体退休储蓄计划，并按手册规定的比例匹配供款 [S1]
- 另外有团体医疗、牙科福利，具体覆盖以手册为准 [S2]
供款比例和如何开户的细节手册里写在同一页，需要的话我可以继续帮你查。

## G&D 申请

用户：我想考 CKA 认证，考试费 395 美元，1 月 20 号考。
助手：（get_policy_limits(category="training_fund")；get_expenses() → growth_fund_used_this_year_usd 2150；prepare_request(type="training", fields={"title": "Certified Kubernetes Administrator (CKA) 考试", "provider": "The Linux Foundation", "kind": "certification", "cost": 395, "currency": "USD", "start_date": "2027-01-20"})）
助手：G&D 年度额度 $10,000，你今年已用 $2,150，剩余 $7,850。
- 已准备 G&D 申请：CKA 认证考试，USD 395，2027-01-20，审批人：直属经理（≤ $1,000 只需经理）[S1]
请在卡片中核对后点击「确认」提交；考完后在报销流程中按 G&D 类型报销 [S1]。
