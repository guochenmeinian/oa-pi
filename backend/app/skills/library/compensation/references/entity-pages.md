# 国家 / 实体 → 福利手册页对照表

用法：先按员工 profile 里的 `country` 找到行，再把「检索关键词」拼进 `search_policies` 的 queries（英文），必要时传 `departments`。
回答时只引用检索返回的段落 [S#]；本表只用于定位，不是制度原文。

## 有员工的国家（与 `backend/scripts/data/config.py` 的 ENTITIES 一致）

| country | 雇佣实体 (entity) | 福利页标题（手册 title） | departments | 检索关键词示例 | 备注 |
|---|---|---|---|---|---|
| United States | GitLab Inc. | GitLab Inc (US) Benefits | dept_total_rewards | "GitLab Inc US medical dental 401k" | 长假/FMLA 另见 United States Leave of Absence Policies；州别政策见 People Policies - GitLab Inc (USA)（dept_people） |
| United Kingdom | GitLab Ltd | GitLab LTD (UK) Benefits | dept_total_rewards | "GitLab LTD UK pension private medical" | 含英国法定产假/陪产假工资说明 |
| Ireland | GitLab Ireland Ltd | GitLab Ireland Ltd | dept_total_rewards | "GitLab Ireland Ltd pension health insurance" | 另见 GitLab Ireland Ltd Right to Disconnect Policy（dept_people） |
| Netherlands | GitLab BV | GitLab BV (Netherlands) Benefits | dept_total_rewards | "GitLab BV Netherlands pension holiday allowance" | |
| Belgium | GitLab BV | GitLab BV (Belgium) Benefits | dept_total_rewards | "GitLab BV Belgium benefits meal vouchers pension" | 与荷兰同一法人，但福利页不同，不要混用 |
| Japan | GitLab GK | GitLab GK (Japan) Benefits | dept_total_rewards | "GitLab GK Japan social insurance benefits" | |
| Germany | Remote.com (PEO)（数据中） | GitLab GmbH (Germany) information & benefits | dept_company | "GitLab GmbH Germany retirement social insurance" | **注意**：合成数据把德国员工记为 Remote.com，但 Remote.com 页不含德国章节；手册里德国福利在 GmbH 页。回答时说明以 GmbH 页为准，若员工确实经 PEO 雇佣，建议向 People Ops 确认 |
| France | GitLab France SAS | GitLab France S.A.S. | dept_total_rewards | "GitLab France SAS mutuelle benefits" | 另见 GitLab France S.A.S. Remote Work Charter、Right to Disconnect Charter（dept_people） |
| Canada | GitLab Canada Corp | GitLab Canada Corp | dept_total_rewards | "GitLab Canada Corp health dental RRSP" | 长假通过 Tilt 申请（见 General & Entity Specific Benefits & Information） |
| Australia | GitLab Pty Ltd | PTY LTD Benefits | dept_total_rewards | "GitLab PTY Australia superannuation" | |
| New Zealand | GitLab Pty Ltd | GitLab PTY Ltd. Benefits - New Zealand | dept_total_rewards | "GitLab PTY New Zealand KiwiSaver" | 与澳洲同一法人，福利页不同 |
| South Korea | GitLab Korea Ltd | GitLab Korea Limited Benefits | dept_total_rewards | "GitLab Korea Limited benefits national pension" | |
| Singapore | GitLab Pte Ltd | GitLab Singapore Pte Ltd | dept_total_rewards | "GitLab Singapore Pte Ltd CPF medical" | |
| India | GitLab India Pvt Ltd | GitLab India Private Limited information & benefits | dept_company | "GitLab India Private Limited provident fund medical gratuity" | config 指向 GitLab India Private Limited EOP Policy（dept_people，平等机会政策，不是福利页）；福利问题用 information & benefits 页 |
| Brazil | Remote.com (PEO) | Remote.com（Brazil 章节） | dept_total_rewards | "Remote.com Brazil benefits" | 检索时务必带 Brazil，避免拿到 Sweden/Italy 等其他章节 |
| Spain | Remote.com (PEO)（数据中） | GitLab Iberia s.r.l. (Spain) Information and Benefits | dept_company | "GitLab Iberia Spain medical insurance 13th 14th salary" | **注意**：同德国，Remote.com 页不含西班牙；手册中西班牙福利在 Iberia 页 |

## 全员通用（任何国家都适用，国家页没写时先查这里）

| 主题 | 手册 title | departments | 检索关键词示例 |
|---|---|---|---|
| 公司通用福利总览、实体列表 | General & Entity Specific Benefits & Information | dept_total_rewards | "company wide benefits all team members" |
| 福利入口 | Benefits | dept_total_rewards | "benefits overview contact" |
| 心理健康 | Modern Health | dept_total_rewards | "Modern Health sessions" |
| 理财支持 | Financial Wellness | dept_total_rewards | "financial wellness program" |
| 其他国家（PEO / 扩展） | Global Expansion | dept_total_rewards | "Global Expansion {country} benefits" |
| 意大利高管 | Papaya Global Italy Dirigente | dept_total_rewards | "Papaya Global Italy Dirigente" |

## 手册中有页、但当前没有员工的实体

- Israel：GitLab Israel Ltd. information & benefits（dept_company）
- Remote.com 其他章节：Sweden、Italy、Switzerland、Hungary、Luxembourg
