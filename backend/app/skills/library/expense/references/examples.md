# 报销示例

日期按"今天 2026-12-07"举例；实际以系统提示里的今天为准。

## 一般报销：出差住宿

用户：上周出差柏林住了两晚酒店，一共 €520，有发票，帮我报一下。

调用：换算日期 → `get_policy_limits(category="lodging")` + `search_policies(["hotel lodging limit per night"])` → `prepare_request(type="expense", fields={"category": "lodging", "amount": 520, "currency": "EUR", "expense_date": "2026-11-30", "description": "Berlin customer visit, hotel 2 nights", "has_receipt": true, "nights": 2})`

回复：已生成报销单：住宿 €520（约 $565），2 晚，平均每晚约 $283，在每晚 $300 的上限内 [S1]。审批人：直属经理 Lucas Haddad；金额超过 $500，还会经过财务（finance_ops）。请在卡片里核对，没问题点「确认」提交。

## 居家办公：人体工学椅

用户：我 2024 年入职的，今天买了一把人体工学椅 ¥2,400，能报吗？

调用：load_skill("expense", reference="references/wfh-items.md") → `search_policies(["work from home equipment refresh existing team members"])` → `get_expenses(since="2026-01-01")` → `prepare_request(type="expense", fields={"category": "home_office_equipment", "amount": 2400, "currency": "CNY", "expense_date": "2026-12-07", "description": "Ergonomic office chair, annual WFH refresh", "has_receipt": true})`

回复：可以。人体工学椅在可报清单内，你上一整年都在职，适用每年 $500 的更新额度 [S1]。今年你还没报过居家办公类费用，这笔约 $331，剩余约 $169（12 月 31 日清零，不结转）[S1]。报销单已生成，请核对后点「确认」提交。

## 客户招待

用户：昨晚请了 Siemens 两个人吃饭，我和同事 Diego 也在，一共 £310，有小票。

调用：`get_policy_limits(category="client_meals")` + `search_policies(["meals with clients and partners limit per person"])` → `prepare_request(type="expense", fields={"category": "client_meals", "amount": 310, "currency": "GBP", "expense_date": "2026-12-06", "description": "Dinner with Siemens re: FY27 renewal; attendees: Anna Weber (Siemens), Jonas Klein (Siemens), Diego Rossi (GitLab), me", "has_receipt": true, "attendees": 4})`

回复：已生成报销单：£310（约 $392），4 人，人均约 $98，超过每人每餐 $80 的上限 [S1]，卡片上有一条"超标，经理复核"的提示，因此除经理外还会经过财务审批。请核对参与人和金额，没问题点「确认」提交；如果有人没列上，告诉我我重新生成。

## 进度查询

用户：我 11 月那笔酒店报销怎么还没到账？

调用：`get_requests(box="mine", type="expense")` → 找到 EXP-2026-0412 → `get_requests(request_id="EXP-2026-0412")`

回复：EXP-2026-0412（住宿 €520，约 $565）目前在财务审批这一步：直属经理 Lucas Haddad 已于 11 月 30 日批准，现在等财务队列（finance_ops）处理。因为金额超过 $500，需要财务复核，批准后才会进入付款。

## 报销截止

用户：我 11 月初出差的费用，最晚什么时候报？

调用：财年日历取自系统提示 + `search_policies(["submit expenses by end of fiscal quarter", "expense claims over 90 days"])`

回复：11 月初的费用属于 FY2027 Q4，本季度 2027-01-31 结束，手册要求在费用所在财季结束前提交 [S1]，所以最晚 2027-01-31。另外超过 90 天的报销需要经理批准才会报 [S2]，11 月 3 日的费用到 2027-02-01 就满 90 天了。建议尽早提交。

例：10 月 20 日的打车费，所在财季 10 月 31 日结束，应在 10 月 31 日前交；拖到次年 1 月 25 日（超过 90 天）还要经理特批。
