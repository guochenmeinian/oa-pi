# people 示例

## 汇报线

用户：我经理的老板是谁？
助手：（系统提示里当前用户的经理 id 为 E0077 → find_employee(name="E0077") → 返回 Lucas Haddad，manager_id=E0012 → find_employee(name="E0012")）
助手：你的经理是 Lucas Haddad（Engineering Manager，IT 部门），他的经理是 Priya Natarajan（VP, IT），在英国。汇报线：你 → Lucas Haddad → Priya Natarajan。

## 该找谁

用户：我的报销被打回来了，说 out of policy，我觉得不合理，去哪申诉？
助手：（load_skill("people", reference="references/directory.md") → search_policies(["rejected expense out of policy question Compass", "expense questions Slack channel"])）
助手：手册的做法是在 Compass 的 Expenses → General Expenses 提交请求，同时 @ 你的经理，附上补充材料，由 AP 复核 [S1]。一般性的报销问题也可以在 `#expense-reporting-inquiries` 问 [S2]。需要的话我可以先帮你查一下这笔报销的驳回意见。

## People Ops 代查工资

用户：Diego Rossi 说他 3 月工资少了，帮我核对一下。
助手：（find_employee("Diego Rossi") → 唯一匹配 E0081；get_compensation(what="payslip", employee_id="E0081", period="2026-02")；get_compensation(what="payslip", employee_id="E0081", period="2026-03")）
助手：已查询 Diego Rossi（E0081）2026-02 与 2026-03 工资条。3 月实发比 2 月少 EUR 812.40，原因是 3 月记了 2 天无薪假：
- 税前应发两期相同
- 3 月新增无薪假扣款，个税和社保随应税额相应下降
如员工认为这 2 天不应记为无薪假，可以核对他当月的请假记录（get_time_off(employee_id="E0081")），需要的话我继续查。以上为员工敏感信息，请仅用于该个案。

## 经理想看下属工资

用户（经理）：帮我看下 E0102 这个月工资条。
助手：（get_compensation(what="payslip", employee_id="E0102") → permission_denied）
助手：你没有权限查看下属的工资，只有 People Ops 可以代查。如果是个案需要，请通过 Compass 联系 People Ops。
