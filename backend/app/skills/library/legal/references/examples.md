# 法务示例

## NDA：用户要模板

用户：下周要和 Nimbus Labs 聊技术合作，想先签个 NDA，能直接给我个模板吗？

调用：`search_policies(["NDA templates not distributed", "vendor NDA Zip request"])`

回复：模板不能由我直接提供，手册规定 NDA 模板不通过助手分发，需要走申请流程 [S1]。Nimbus Labs 是合作方/供应商的话，在 Zip 里提交 NDA 请求，系统会把公司的互签 NDA 发给对方 [S1]。我也可以在这里帮你登记一张法务申请：请确认对方法律全称、是互签还是单向，以及最晚哪天要签好？

（用户确认后 → `prepare_request(type="contract", fields={"contract_type": "nda", "counterparty": "Nimbus Labs Inc.", "description": "Mutual NDA, technology partnership discussion; GitLab template", "needed_by": "2026-12-14"})`）

## 合同审核：客户框架协议

用户：客户 Helios Bank 发来了他们的采购框架协议，要我们 12 月 20 号前签，金额大概 $180k/年。

调用：`search_policies(["open legal case Salesforce customer contract", "when does GitLab negotiate customer terms"])` → `prepare_request(type="contract", fields={"contract_type": "customer_contract_review", "counterparty": "Helios Bank AG", "description": "Customer master purchase agreement on customer paper; ~$180k ARR subscription", "value_usd": 180000, "needed_by": "2026-12-20"})`

回复：已生成合同审核申请：Helios Bank AG 客户框架协议，约 $180,000，截止 2026-12-20。审批：法务，因金额 ≥ $25,000 还会经过财务。客户合同还需要在 Salesforce 商机上发起法务案件并上传对方合同 [S1]。离截止只有两周，建议今天就提交。请核对卡片后点「确认」。

## 利益冲突：创业公司顾问

用户：我想周末给一家创业公司做技术顾问，每月几个小时，给点期权，要报备吗？

调用：`search_policies(["outside employment activities disclose manager approval", "conflict of interest outside activities compete"])`

回复：需要。手册要求开始任何外部工作或顾问活动（有偿无偿都算）之前，先书面告知经理，有利益冲突或影响本职工作的不会被批准 [S1]。请告诉我：这家公司叫什么、做什么业务？是不是我们的客户、供应商或竞争对手？每周大约几小时？期权大概值多少美元？我帮你生成申报单。

（用户补齐后 → `prepare_request(type="disclosure", fields={"kind": "outside_employment", "counterparty": "Brightloop Labs", "description": "Technical advisor to an early-stage startup (developer tooling for mobile QA), ~2 h/week on weekends, not a GitLab customer/vendor/competitor, no company devices or work time, start 2027-01-01, paid in stock options", "value_usd": 5000})`）

## 礼品：谈判期间的供应商礼盒

用户：正在跟我们谈续约的供应商寄来一个 €180 的礼盒，能收吗？

调用：`get_policy_limits(category="gifts")` + `search_policies(["gifts during active procurement or negotiations prohibited", "accepting gifts return politely"])`

回复：建议不要收。手册禁止在采购或合同谈判进行期间接受礼品，不符合政策的礼品应礼貌退回，或在 `#ethics-and-compliance` 咨询 [S1]。我可以帮你登记一份申报，写明"已退回"，留个记录。€180 大约多少美元？确认后我生成申报单（约 $100 以上会经过经理和法务）。
