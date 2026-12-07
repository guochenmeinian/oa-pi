# time-off 示例

## 查假期：年假还剩几天

用户：我今年年假还剩几天？
助手：（调 get_time_off → vacation 已休 11 天，sick 3 天，pending 里有 12-22 至 12-31 的 vacation 申请在审批中，所在国家 United Kingdom 法定最低 28 天；调 search_policies 检索 Flexible PTO）
助手：GitLab 实行弹性休假，年假没有固定天数上限，所以没有"剩余天数"这个概念，只要和经理协调好并安排交接即可 [S1]。你 2026 年的情况：
- 已休年假 11 天，病假 3 天
- 在途申请：12-22 至 12-31 年假，等待经理审批
- 按你所在的 United Kingdom，法定最低年假是 28 天；手册也建议全年至少休 25 天 [S1]
你今年的年假明显低于这个量，建议和经理商量再安排一些休息。

## 请年假

用户：我想 12 月 22 号到 1 月 2 号请年假回家。
助手：（调 get_time_off → 无重叠；调 prepare_request(type="leave", fields={"leave_type": "vacation", "start": "2026-12-22", "end": "2027-01-02", "note": "回家探亲"})）
助手：已为你准备好年假申请：2026-12-22 至 2027-01-02，审批人是你的直属经理 Lucas Haddad。
- 提示：连续超过 10 个工作日，系统建议提前 4 周告知团队；按手册，PTO 需要和经理协调并安排好工作交接 [S1]。
请在下方卡片中核对日期，无误后点击「确认」提交。

## 补报病假

用户：我上周三到周五发烧没上班，忘记报了，帮我补一下。
助手：（今天 2026-12-07；get_time_off(type="sick") → 无重叠；prepare_request(type="leave", fields={"leave_type": "sick", "start": "2026-12-02", "end": "2026-12-04", "note": "病假补报"})）
助手：希望你已经好些了。已为你准备病假补报：2026-12-02 至 2026-12-04，共 3 个工作日，审批人是直属经理。
- 5 天以内的病假通常不需要病假证明，除非当地法规另有要求 [S1]
请在卡片中核对后点击「确认」提交。

## 陪产假（分段）

用户：我老婆 3 月中旬预产期，我想从 3 月 16 号开始休陪产假，先休 8 周。我在英国。
助手：（search_policies ["GitLab parental leave 16 weeks eligibility split", "GitLab LTD UK paternity statutory pay"]；get_time_off → 无重叠；prepare_request(type="leave", fields={"leave_type": "parental", "start": "2027-03-16", "end": "2027-05-10", "note": "育儿假第 1 段"})）
助手：按公司政策，你可以休带薪育儿假，并可以分段使用 [S1]；英国的法定陪产假工资由公司和法定部分合并发放，具体以手册为准 [S2]。
- 已准备第 1 段：2027-03-16 至 2027-05-10，审批人：直属经理 + People Ops
- 还需要按手册在 Workday 里登记 "GitLab Parental Leave"，Absence Management 会联系你补材料 [S1]
请在卡片中核对日期，无误后点击「确认」。剩下的周数想好时间后再告诉我。
