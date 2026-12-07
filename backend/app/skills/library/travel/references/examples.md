# 出差示例

## 出差申请：新加坡见客户

用户：12 月 15 号到 18 号去新加坡见客户，机票大概 S$1,200，酒店一晚 S$380，其他 S$300。

调用：`get_policy_limits(category="flight_booking")` + `get_policy_limits(category="lodging")` + `search_policies(["flight advance purchase international 21 days", "hotel limit per night"])` → `prepare_request(type="travel", fields={"destination_city": "Singapore", "destination_country": "SG", "start": "2026-12-15", "end": "2026-12-18", "purpose": "customer", "est_flight": 1200, "est_lodging_per_night": 380, "est_other": 300, "currency": "SGD"})`

回复：出差申请已生成：新加坡 12/15–12/18，预估约 S$2,640（约 $1,960）。两条提示：国际出行建议提前 21 天订票，现在只剩 8 天 [S1]；每晚 S$380 约 $282，在 $300 上限内 [S2]。因为是国际出行，审批链是直属经理 + 部门 VP。请核对卡片，点「确认」提交。

## 费用估算：伦敦 4 天

用户：下周一到周四去伦敦见客户，住 3 晚，每天能报多少，总共大概多少？

调用：`get_policy_limits` 取 lodging / travel_meals / ground_transport / internet_travel + `search_policies(["meals while traveling per day limit", "hotel limit per night"])`

回复：手册没有固定日补，是按实际花费报销、有上限 [S1]。按上限估算：
- 住宿：3 晚 × $300 = $900 [S2]
- 餐费：4 天 × $120 = $480 [S1]
- 机场往返打车：1 次往返 × $300 = $300
- 出差上网（如需）：4 天 × $50 = $200
合计约 $1,880（不含机票；机票在 Navan 订，由公司卡支付）。这是上限估算，实际按发票报。需要我按这个预估帮你提交出差申请吗？
