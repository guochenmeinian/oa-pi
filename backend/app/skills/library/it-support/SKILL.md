---
name: it-support
title: IT 支持、VPN 与电脑设备
description: 员工遇到 IT 问题要提工单或查工单进度（软件故障、账号锁定、密码或 2FA、硬件异常），VPN（NordLayer）或网络连不上要排查，或要换新笔记本、报修公司设备、申领显示器/耳机/键盘等外设时使用。
domain: it
tools: [get_it_info, get_policy_limits, prepare_request]
request_types: [equipment, it_ticket]
requires: []
handbook: [End User Services (EUS), Okta FAQs, GitLab IT Onboarding 101, Okta, Laptop VPN for Public Networks and System Administration, NordLayer VPN Setup Guide, NordLayer VPN Troubleshooting Guide, Laptop Wireless Networks, GitLab Laptop Management, Laptop Ordering, Laptop Repairs, Laptop Offboarding and Returns]
---

## 什么时候用 / 不该用

用：
- IT 工单："Zoom 打不开""Okta 把我锁了""换手机 2FA 用不了""电脑风扇狂转"；"我的工单怎么样了"。
- VPN 与网络："VPN 连不上""NordLayer 一直弹认证窗口""酒店 WiFi 能直接用吗""个人 VPN 能报销吗"。
- 电脑与外设：到期换新、未到期替换、维修、申领外设。

不该用：
- 开通系统权限（含 NordLayer）、买新软件 → `access`。
- 设备丢失被盗、可疑邮件、账号被盗用、电脑被入侵 → `security`。
- 自己买显示器/椅子后报销 → `expense`；离职退还电脑 → 由经理通过 `team` 发起离职流程，IT 随离职清单回收设备。

## 步骤

### IT 工单
1. `get_it_info(view="tickets", status?)`：用户问进度，或新提前防重复。同一问题已有 open/in_progress 单，告诉单号和状态，问是否还要新提。
2. 快速自助不超过 2–3 条（重启、更新、换浏览器/无痕窗口），具体步骤 `search_policies`，如 `["Okta account locked reset", "reset 2FA new phone Okta Verify", "Zoom troubleshooting"]`。用户说试过就跳过。
3. 一次问齐："哪个应用/设备？什么时候开始？报错原文？影响多大（完全不能工作 / 有替代办法）？"
4. `category`：software 应用报错/安装；hardware 硬件异常（要换修走「电脑与外设」）；account 登录/密码/2FA/锁定；access 已有权限但用不了；network 网络；other。
5. `urgency`：完全无法工作或影响客户 → high；有绕过 → normal；咨询 → low。
6. `prepare_request(type="it_ticket", fields={category, title, description, urgency})`。`title` 一句话带应用名和现象（如 "Okta Verify not working after phone change"）；`description` 写现象、开始时间、报错原文、已试步骤、设备和系统版本。

### VPN 与网络
1. 一次问："什么系统（Mac / Linux / Windows）？不开 VPN 能上网吗？具体现象或报错？"
2. 每次给 1–3 步自助，等反馈；原文用 `search_policies(["NordLayer troubleshooting", "NordLayer VPN setup access request"])` 取并引用：
   - 不开 VPN 也上不了网 → 本地网络问题：重启路由器/换网络/手机热点。
   - 没装或没权限 → 手册要求通过 Okta 里的 Lumos 申请 NordLayer（Public WiFi / Dedicated Gateway 两种）→ `access`。
   - Mac 反复弹认证窗口 → 网络设置里关掉 NordLayer 连接的 Connect on Demand；不行就重启、删除后从 App Store 重装。
   - Linux → 先切换 VPN 协议；无响应按手册命令强制重启服务。
   - Windows 安装报权限错误 → 确认系统已更新。
3. 无效或用户不想自己弄 → it_ticket，`category="network"`；`description` 写系统版本、NordLayer 版本、所在网络（家/酒店/客户现场）、现象、已试步骤；无法工作且无替代网络 → high，否则 normal。

### 电脑与外设
1. `get_it_info(view="assets")` 找笔记本 `asset_id`、型号、发放日期；多台让用户确认。
2. `get_policy_limits(category="laptop")` 取换新年限，告诉用户这台用了多久。
3. `prepare_request(type="equipment", fields={item, reason, asset_id?})`：
   - 到期换新 / 未到期但不够用：`item="laptop_refresh"`，带旧机 `asset_id`；未到期时 `reason` 写具体（"16GB 内存跑不动本地 k8s"）。
   - 维修：`item="other"`，`reason` 以"维修："开头写故障和时间，带 `asset_id`。
   - 外设：`monitor` / `headset` / `keyboard`，其他 `other`；不需要 `asset_id`。
4. 机型、Linux、旧机能否留下等：`search_policies(["laptop refresh eligible 3 years", "laptop repair approval quote", "keep old laptop after refresh wipe"])`。

## 注意事项

- it_ticket 无审批，确认后进 IT 队列，状态 open → in_progress → resolved。Helpdesk 24x5，周末无人值班，急事检索紧急渠道后引用。
- 不要让用户在描述里贴密码、恢复码、令牌；不要让用户关闭 EDR、防火墙等安全软件"试试看"。
- 账号疑似被盗用（不是忘密码）→ `security`，不当普通工单。
- NordLayer 是公司唯一支持的 VPN，可选使用；家以外的网络（共享办公、机场、咖啡店、酒店、客户访客网）建议连。出行优先手机热点，不用时关 WiFi。安全相关 VPN 问题手册指向 `#security_help`。
- 自 2026-07-15 起个人 VPN 订阅不再报销：检索 "VPN subscription reimbursement" 后引用，不要转去报销。
- 设备 checks：warn「未到换新年限，需 IT 例外批准」→ 未满 3 年，审批链加 it_ops，原因越具体越容易批；block `asset_id` 不属于本人 → 重新查 assets。审批链：直属经理（未满 3 年加 it_ops）。
- 手册要点：3 年从实际开始使用算，因损坏换机重新计时；够用可用到不支持最新 macOS（约 5 年）；新员工订单优先，换新可能缺货延迟；收到新机 2 周内擦除或退还旧机，满 3 年的旧机经 IT 擦除可留下；维修先要 IT 和经理批准并附授权服务商报价，预计 > $1,000 或太久 IT 可能直接换机；电池、充电器等小件可自购报销（`expense`）；损坏或丢失立即告知 IT。

参考：load_skill("it-support", reference="references/examples.md")（对话示例）。

## 怎么回复用户

- 查进度：列单号、标题、状态、创建时间，已解决给解决时间。排查阶段：短列表，每步一行附 [S#]，问清结果再给下一步。
- 设备：先说这台用了多久、是否到期，再说卡片内容和审批链。
- "请核对卡片，点「确认」后才会提交给 IT / 进入审批。" 不要说已提交、已下单、已发货。
