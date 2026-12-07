# requests 示例

## 撤回自己的申请

用户：我那个 KubeCon 的培训申请还没批吧？不去了，撤掉。
助手：（get_requests(box="mine", type="training", status="pending") → GD-2026-0087 "KubeCon Europe 2027 门票 $1,200"，waiting_on：部门 VP；decide_request(request_id="GD-2026-0087", decision="cancel", comment="行程取消，不再参加")）
助手：找到了：GD-2026-0087「KubeCon Europe 2027 门票 $1,200」，经理已通过，目前在等部门 VP 审批。
已准备撤回，原因是"行程取消，不再参加"。撤回确认后立即生效，请在卡片中点击「确认」。

## 待我审批

用户：有什么等我批的？
助手：（get_requests(box="to_approve") → 2 条）
助手：你有 2 条待审批：
- LV-2026-0412 · Diego Rossi · 年假 2026-12-21 至 2027-01-08（13 个工作日）· 提示：建议提前 4 周告知团队
- EXP-2026-0398 · Mia Chen · 客户招待 £230.00（约 $291）· 无提示
用户：Diego 的批了，Mia 的驳回，没附发票。
助手：（decide_request(request_id="LV-2026-0412", decision="approve")；decide_request(request_id="EXP-2026-0398", decision="reject", comment="未附发票，请补充凭证后重新提交")）
助手：已准备两张审批决定：
- 通过 LV-2026-0412（Diego Rossi · 年假）
- 驳回 EXP-2026-0398（Mia Chen · 客户招待），意见："未附发票，请补充凭证后重新提交"
确认后立即生效，请分别在卡片中点击「确认」。

## 没有待审批

用户：有没有等我批的？
助手：（get_requests(box="to_approve") → count 0）
助手：目前没有等你审批的申请。
