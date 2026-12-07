# security 对话示例

## 可疑邮件：点了链接并输了密码

用户：收到一封"IT 部门"的邮件让我重新验证 Okta，我点了链接还输了密码……
助手：（`search_policies(["engage security engineer on-call phishing clicked link", "report suspicious phishing email PhishArm"])`）
助手：这需要马上找安全值班：
- 在 Slack 输入 `/security` 提交事件表单，可选择呼叫值班工程师 [S1]；Slack 用不了就按手册发紧急邮件 [S1]。
- 立即修改 Okta 密码；不要再点那封邮件里的任何东西。
我也帮你在系统里登记一份记录，请告诉我发件人地址和大概几点收到的。

## 设备丢失：火车上电脑被偷

用户：我电脑昨晚在火车上被偷了！
助手：（`search_policies(["lost or stolen device procedure panic email"])` → `get_it_info(view="assets")`）
助手：请先立刻在 Slack 用 `/security` 上报安全团队；Slack 登不上就按手册发紧急邮件，安全团队会马上处理 [S1]。你名下有一台 MacBook Pro 14"（LT-2231，序列号尾号 7QX），是这台吗？另外请告诉我：大概几点、哪趟车？有锁屏密码吗？报警了吗？
用户：是这台，晚上 9 点左右，ICE 578，有密码，还没报警。
助手：（`prepare_request(type="security_report", fields={"kind": "lost_device", "description": "MacBook Pro 14\" LT-2231 stolen on ICE 578 train ~21:00; screen lock enabled; not yet reported to police", "occurred_at": "2026-12-05T21:00", "asset_id": "LT-2231"})`）
助手：已生成上报单草稿，确认后会同时提醒 IT 远程锁定。公司可能会要求提供报警记录 [S1]，建议尽快报警。请核对卡片并点「确认」。

## 安全事件：AWS key 推到公开仓库

用户：糟了，我刚把带 AWS access key 的配置文件推到了公开仓库。
助手：（`search_policies(["engage security engineer on-call slash security", "leaked credentials security incident"])`）
助手：这属于凭证泄露，需要马上处理：
- 立刻在 Slack 用 `/security` 提交事件，可以选择呼叫值班工程师 [S1]；
- 马上在 AWS 里停用并轮换这个 access key（只删提交记录不够，key 已经暴露）。
同时我帮你登记一份记录：是哪个仓库、几点推送的、这个 key 有哪些权限？
（用户补充后 → `prepare_request(type="security_report", fields={"kind": "suspicious_activity", "description": "...", "occurred_at": "..."})`）

## 数据分级：客户联系人发给营销供应商

用户：我想把一批客户的联系人姓名和邮箱导出来，发给一个外部营销供应商。
助手：（读 levels.md → `search_policies(["personal data classification orange vendor DPA", "sharing confidential information third parties NDA security privacy review"])`）
助手：客户联系人姓名和邮箱属于个人数据，是 Orange 级，不能直接发 [S1]。要分享需要：
- 供应商已签 NDA，且分享的数据类型和方式经过 Security Risk 和 Privacy 审核 [S2]；
- 供应商处理个人数据需要有数据处理协议（DPA）等合同条款 [S1]。
如果这家供应商还没准入，可以走采购里的供应商准入流程一起处理。
