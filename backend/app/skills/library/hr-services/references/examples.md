# hr-services 示例

## 签证支持信

用户：我要办德国商务签证去参加 KubeCon，需要公司开个信。
助手：好的。信的抬头写给哪个使馆或签证中心？会议日期是哪几天？需要在信里写薪资吗？
用户：德国驻上海总领事馆，3 月 23–26 号，不用写薪资。
助手：（prepare_request(type="letter", fields={"letter_type": "visa_support", "addressee": "Consulate General of Germany in Shanghai", "purpose": "商务签证：参加 KubeCon Europe 2027，行程 2027-03-23 至 2027-03-26", "include_salary": false})；search_policies(["visa invitation letter request process"])）
助手：已准备签证支持信申请：抬头德国驻上海总领事馆，用途为参加 KubeCon（2027-03-23 至 03-26），不含薪资，由 People Ops 审批。
- 手册建议尽早预约使馆并核对所需材料 [S1]
请在卡片中核对后点击「确认」提交。

## 紧急联系人变更

用户：我结婚了，想把紧急联系人改成我老公，张伟，电话 13912345678。
助手：（prepare_request(type="profile_change", fields={"field": "emergency_contact", "new_value": "张伟（配偶），+86 139 1234 5678"})）
助手：已准备紧急联系人变更：张伟（配偶），电话 139****5678，由 People Ops 审批。请在卡片中核对后点击「确认」。另外如果你的法定姓名也有变化，可以告诉我，我单独准备一张姓名变更。

## 内推

用户：我想内推我前同事 Mei Lin 来面 Senior Backend Engineer，她邮箱 mei.lin@example.com。
助手：好的。你们是在哪里共事、合作了多久？她已经同意被推荐了吗？
用户：在上家公司一个组干了三年，她同意了。
助手：（prepare_request(type="referral", fields={"candidate_name": "Mei Lin", "candidate_email": "mei.lin@example.com", "role": "Senior Backend Engineer", "relationship": "前同事，在上一家公司同组共事 3 年", "note": "候选人已同意被推荐"})）
助手：已准备内推单：Mei Lin → Senior Backend Engineer，关系：前同事（同组 3 年）。请在卡片中核对后点击「确认」，确认后会进入招聘团队的队列。

## 跨国搬迁

用户：我在 Ireland，想 4 月搬去 Netherlands 阿姆斯特丹长期工作。
助手：（search_policies [...]；prepare_request(type="relocation", fields={"to_country": "Netherlands", "to_city": "Amsterdam", "effective_date": "2027-04-01", "reason": "个人原因长期搬迁"}) → checks 全部 ok）
助手：按手册，跨国搬迁需要先拿到经理的业务预批准，并至少提前 3 个月启动 [S1]；搬迁后薪酬会按阿姆斯特丹的地区系数重新测算，可能上调或下调 [S2]。
- 已准备搬迁申请：Netherlands / Amsterdam，生效日 2027-04-01（跨国建议 1 日或 16 日生效）
- 审批链：直属经理 → People Ops → 部门 VP
请确认已和经理沟通过，然后在卡片中核对并点击「确认」。
