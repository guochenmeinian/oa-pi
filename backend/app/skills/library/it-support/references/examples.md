# it-support 对话示例

## IT 工单：换手机后 Okta Verify 失效

用户：我换了新手机，Okta Verify 用不了，现在登不进任何系统。
助手：（`get_it_info(view="tickets", status="open")` 无相关 → `search_policies(["account password and 2FA resets IT helpdesk"])`）
助手：账号密码和 2FA 重置由 IT Helpdesk 负责 [S1]，需要 IT 帮你重置 Okta Verify。我帮你提一张高优先级工单。请补充一下：旧手机还在手边吗？你现在用的电脑是公司 Mac 吗？
用户：旧手机已经恢复出厂了，电脑是公司的。
助手：（`prepare_request(type="it_ticket", fields={"category": "account", "title": "Okta Verify reset needed after phone change", "description": "New phone; old phone factory reset so Okta Verify factor lost. Cannot log in to any Okta app. Company MacBook.", "urgency": "high"})`）
助手：已生成工单草稿：账号类，高优先级。请核对后点「确认」提交，IT 收到后会联系你验证身份并重置。

## VPN：Mac 上 NordLayer 反复弹认证窗口

用户：Mac 上 NordLayer 每隔几分钟就弹一个认证窗口，烦死了。
助手：（`search_policies(["NordLayer VPN authentication pop up Mac"])`）
助手：手册针对这个现象的做法 [S1]：
- 打开 系统设置 → 网络，选中 NordLayer 连接，关掉 Connect on Demand，然后点取消；
- 还弹的话，重启 Mac，把 NordLayer 拖进废纸篓，再从 App Store 重新安装。
试完告诉我结果；还不行我帮你提一张网络工单。

## 电脑换新：满 3 年、电池老化

用户：我电脑好像该换了吧？
助手：（`get_it_info(view="assets")` → MacBook Pro 14"，asset LT-2231，发放于 2023-08-14 → `get_policy_limits(category="laptop")` + `search_policies(["laptop refresh eligible 3 years"])`）
助手：你的 MacBook Pro 14"（LT-2231）2023-08-14 发放，已用约 3 年 4 个月，满足 3 年换新条件 [S1]。要我帮你生成换新申请吗？顺便说一下想换的原因（例如性能不够、电池老化），写进申请里。
用户：电池不行了，开会半小时就没电。
助手：（`prepare_request(type="equipment", fields={"item": "laptop_refresh", "reason": "3-year refresh; battery lasts ~30 min in meetings", "asset_id": "LT-2231"})`）
助手：已生成换新申请草稿，审批人是直属经理。注意收到新机后 2 周内要擦除或退还旧机 [S1]。请核对卡片后点「确认」提交。
