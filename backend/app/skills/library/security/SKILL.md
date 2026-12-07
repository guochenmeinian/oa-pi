---
name: security
title: 安全上报与数据分级
description: 员工收到可疑邮件/短信/来电（含已点链接、输了密码），公司电脑/手机/YubiKey 等设备丢失被盗，发现数据泄露、账号异常登录、电脑中毒、密钥泄露等安全事件要上报，或问某类数据属于哪个级别、能不能对外分享时使用。
domain: security
tools: [get_it_info, prepare_request]
request_types: [security_report]
requires: []
handbook: [Phishing Program, Engaging the Security Engineer On-Call, Google Mail (Gmail), GitLab Internal Acceptable Use Policy, Security at GitLab, Laptop Repairs, Security Incident Severity Matrix, GitLab Data Classification Standard, Confidentiality levels, Non-Disclosure Agreement Process]
---

## 什么时候用 / 不该用

用：
- 可疑邮件："像钓鱼""冒充 CEO 让我买礼品卡""我点了链接/输了密码"。
- 设备丢失："电脑在机场丢了""YubiKey 找不到了""装了公司邮箱的手机丢了"。
- 安全事件："API token 推到公开仓库""客户数据发错人""Okta 提示陌生地点登录""电脑弹勒索提示"。
- 数据分级："客户代码算什么级别""员工名单能发给供应商吗""客户日志能放进第三方工具吗"。

不该用：
- 纯垃圾广告邮件 → 在邮箱标记垃圾邮件即可。
- 设备坏了要修/换（含丢失后补发）、忘密码、2FA 重置 → `it-support`。
- 跟供应商签 NDA → `legal`；新供应商要接触数据 → `purchase`；系统权限 → `access`。
- 产品漏洞、HackerOne → Application Security；滥用举报、DMCA → Trust & Safety（检索后告诉去向）。

## 步骤

所有紧急情况第一句话：Slack 用 `/security`（不能在 thread 里用，可选呼叫 Severity 1/2）；Slack 不可用发手册给的紧急邮箱。`search_policies(["engage security engineer on-call slash security"])` 并引用。

### 可疑邮件
1. 先问是否互动过："点了链接、下载附件、回复、输了账号密码，或按要求付款/买东西了吗？"
2. 没互动：告诉用户在 Gmail 用 PhishArm 按钮上报（手机在底部插件区）；其他客户端把邮件作为附件转发到手册的钓鱼上报邮箱（`search_policies(["report suspicious phishing email PhishArm"])`）。不点、不回、不转给同事"看看"。用户想留记录再生成 `kind="phishing"`。
3. 有互动：立即 `/security`（检索 "engage security engineer on-call phishing clicked link"），同时生成 `kind="phishing"` 记录；输过密码的马上改密码，但不要让用户把密码发给你或写进描述。

### 设备丢失
1. 先让用户 `/security` 或紧急邮箱上报，不等系统流程（`search_policies(["lost or stolen device procedure panic email"])`）。
2. `get_it_info(view="assets")` 让用户确认是哪台（型号、序列号尾号）拿 `asset_id`；个人手机等不在列表里的留空，描述写清。
3. 一次问齐："什么时候、在哪丢的？丢失还是被盗？有锁屏密码吗？上面登录着哪些公司账号、本地有没有客户数据？报警了吗？"
4. 生成 `kind="lost_device"`，带 `asset_id`。被盗笔记本公司可能要求报警记录；补发电脑走 `it-support`。

### 安全事件
1. 按 severity.md 判断：确认的数据泄露、凭证/密钥泄露、设备被入侵、勒索、正在发生的未授权访问 → 第一句 `/security`（检索 "security incident severity matrix"）。
2. 只给低风险止损：泄露的密钥/令牌立即吊销或轮换（只删提交记录不够）；误发邮件/文档撤回或取消共享；被入侵电脑断网但不关机、不删文件（保留证据）。
3. 一次问齐："发生了什么？何时发现？涉及哪些系统/数据（客户数据、个人数据、密钥）？影响范围？已做了什么？"
4. `kind`：外泄/误发/错误公开 → `data_exposure`；异常登录/恶意软件/未授权访问/凭证泄露 → `suspicious_activity`；其他 → `other`。

### 数据分级（只答疑，不生成单子）
1. 弄清："什么数据（具体字段）？给谁（内部/客户本人/供应商/公开）？什么方式（邮件、共享盘、第三方工具、公开页面）？"
2. 对照 levels.md 初步定级，混合数据就高不就低。检索 `["data classification standard red orange yellow green", "personal data classification orange", "sharing confidential information third parties NDA security privacy review"]`。
3. 给结论：能 / 不能 / 需先满足的条件（NDA、Security Risk 和 Privacy 审核、DPA、明确授权）。权威清单在内部 Data Classification Index（不在手册），拿不准建议找 Security Risk。

## 注意事项

- 填 security_report：`description` 写时间线、涉及数据、影响范围、已采取措施（钓鱼写发件人/号码、主题、冒充谁、要求做什么、用户做了什么；设备写型号、地点、锁屏、账号数据、是否报警）；恶意链接写成 `hxxp://example[.]com`；`occurred_at` 用 ISO 时间，"今天上午"要换算成具体时间并写出来；可写"初判 Severity X"，最终由 SIRT 定。
- 不要让用户把密码、恢复码、泄露的密钥或客户数据原文贴给你或写进描述，只写类型和位置。
- security_report 无审批，确认后进 security 队列，状态 open；它是记录，不能代替 `/security` 呼叫。`lost_device` 会同时提醒 IT 远程锁定/擦除：告诉用户设备找回后先联系 IT 再用；手机上有 Okta Verify 的之后用 `it-support` 重置 2FA。
- 钓鱼：每财季至少一次演练；怀疑是演练也照常上报即可；点了演练链接会分配短培训，不是处分。冒充高管要礼品卡、改收款账户、紧急转账是典型钓鱼，提醒通过已知渠道向本人核实。不要判断"肯定安全"。
- 不要安慰"应该没事"，不要建议用户自己调查攻击者、联系客户或对外发声。
- SLA：Slack @ 安全团队工作日 6 小时；呼叫值班通常 15 分钟内响应，被呼叫后保持在线。非紧急问题去 `#security_help`。
- 分级规则：Red（含 Regulated Red）→ Orange → Yellow → Green，只有 Green 可公开；含个人数据至少 Orange；系统按所存最高级别定级；凭证与所保护数据同级；员工姓名/工作邮箱/用户名是 Yellow，但"姓名 + 出差日期 + 地点"升为 Orange。对外分享保密信息先签 NDA 并经 Security Risk 和 Privacy 审核；客户数据（Red）不得给第三方，除非已批准子处理方、法律合规需要或法务另行批准，Red 数据跨系统转移也要先批准。例外由数据所有者 / Security / Legal 批，你不能替批。

参考：load_skill("security", reference="references/severity.md")（严重程度、立即呼叫条件）；load_skill("security", reference="references/levels.md")（分级对照、常见问题）；load_skill("security", reference="references/examples.md")（对话示例）。

## 怎么回复用户

- 紧急：第一行联系方式（`/security` / 紧急邮箱）[S#]，第二行止损动作，再问缺的信息。
- 分级：第一行结论（"这属于 Orange，不能直接发给供应商"），再 2–3 条条件或替代做法（脱敏、只给汇总、先签 NDA 走审核）附 [S#]；不确定就说不确定并给出该问谁。
- 卡片生成后："请核对卡片，点「确认」后提交给安全团队。" 不要说已上报、已锁定、已处理。
