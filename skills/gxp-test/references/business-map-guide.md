# 业务地图与 Look 断言

## 清单中的只读核验

清单内按[当前执行段](acceptance.md#从任务返回值决定下一步)核库。`dedicated` 由执行器核验；`NEEDS_BATCH` 把 `{action:"check",objectId,db}` 放进 `batch` 的 `steps`；`NEEDS_NATIVE` 用 `test_task({command:{action:"check",taskId,runId,context,objectId,db}})`。不要在清单中另起 `verify_db_assertion` 或更换机构。

普通 `A4.children` 在同一新增编辑页核对两次反例，`objectId` 与 `editKey` 均为本批文件编号。按[专项条件](acceptance.md#不可丢失的专项条件)传原变更明细；执行器核实未使用来源、两次新提示及未发起状态，不要求主单草稿号。

只有明确要求的 A4 草稿专项才用 `db:{template:"dmsA4Draft",stage:"bothBlank",fileCode,draftId,sourceDetailId}`，`objectId` 为 `draftId`。第二次改用 `onlySecond` 并传首轮返回的 `extracted.baselineId`；只在同一执行器会话、任务、账号及草稿下有效。两次预期拦截仍须各自登记写前断点和实际回执。

B4.lineage 用 `db:{template:"dmsB4Lineage",fileCode}`；草稿专项 B5.reopen 用 `db:{template:"dmsB5Reopen",fileCode}`。两者 `objectId` 均为同一 UAT 文件编号。任务外使用 `verify_db_assertion` 时，账号必须能从本机配置或专用会话独立核实，不能临时替换。

## 从页面或动作找前置

用 `query_business_map` 传 `module` 和 `targetNodeId`、`page` 或 `action`。例如 `{module:"rms",page:"recordApply"}` 对应 `dayinshenqing`。检查 `target.menu` 和 `flowOrder`；页面元数据缺失时用 `build_business_map` 补充 Look 发布信息。统一菜单索引提供路径、页面容器和按钮。执行器按身份、机构与发布版缓存验证过的路径、控件；定位失效时重新识别。独立文本合并用 `fillBatch`，联动、选择和提交以实际回执或页面状态分隔。

| 节点 | 入口 / 线索 |
|---|---|
| `dms.org_level_config`、`dms.external_doc_type` | 机构记录等级与审核矩阵、外来文件类型 |
| `dms.external_doc` | 外来文件登记 |
| `dms.doc_change_new` → `dms.doc_new` → `dms.doc_revision` | 变更明细可引用 → 新增生效 → 修订 |
| `dms.effective_template_record` | 模板正式版本；区分模板主表与来源受控文件 |
| `dms.template_record_apply`、`dms.template_record_change` | 申请 `YzgsRgjI`、变更 `8W1RKB8A` |
| `dms.doc_reissue`、`dms.file_print`、`dms.printed_codes`、`dms.file_issue` | 补发、打印、已打印条码 `yidayintiaoma`、文件发放 `wenjianfafang` |
| `dms.file_recovery`、`dms.file_archive`、`dms.file_destroy` | 共用回收页 `wenjianhuishou`，按目标节点区分操作 |
| `rms.application_config`、`rms.record_template`、`rms.combination_record`、`rms.record_apply` | 申请信息、记录模板、组合记录、记录申请 |
| `rms.record_review`、`rms.record_approval`、`rms.record_receive`、`rms.record_return` | 审核、审批、领用 `jilulingyong`、交回 `jilujiaohui` |

## 前置复用与自动造数

`resolve_prerequisites({module:"dms",targetNodeId:"dms.doc_new"})` 从最近上游查起，查到合格明细就跳过更远的前置。`REUSED` 表示命中；`AUTO_SEED` 只说明可编排，`seed.planned` 不计作已完成。`MANUAL_NEEDED` 需准备指定样本，`ADMIN_GAP` 由管理员补配置。此工具只读。

用户明确授权新建、发起和审批上游变更时，才在适用的 `dedicated` 或 `assisted` 计划中加 `autoSeed:true`。定向快测看 `smoke.seedPlan.upstream`，清单看 `seedTargets`。只传这个开关时，只有执行时确实缺少合格数据，才按 `dms.doc_change_new` 的 T01 通过页面建单并审批。必要的明细保存、主单直接发起和审批分别核对[签名与回执](operations.md#gxp-电子签名输入协议)。按机构、本批明细 ID、类型及状态重新核库后，导出 `changeNewDetailId`、`newFileCode` 和 `changeNewFileCode`。不以同表另一条匹配记录顶替，原单及已绑定样本沿用原链。

例如两条独立单人分支都缺同一条新增变更明细，服务先租用一对账号完成一次 T01。仅当同任务、站点、项目、应用、机构和查询条件一致，且直接前置已唯一核实时，其他分支才可复用导出值。按创建人或处理人筛选的数据不能跨账号借用；不得共享可编辑草稿。

新清单授权范围还包括下游建单或审批时，在 `build_test_plan` 中同时传 `autoSeed:true` 和 `seedScope`。例如 `seedScope:{stages:["S01","S02","S03"],maxCreates:2}` 允许备出一条新增待 QA 的链。只列获准阶段；`maxCreates` 是全任务上限。按 `seedTargets[].chain.goal` 核对目标：

| 前置与编辑 | 获准后从原标签继续 |
|---|---|
| S01 办结新增变更；S02 选入来源、录入新增并保存必要子行 | S03 发起新增至 QA、退回或重提；S04 新增生效 |
| S05 的 `change` 只办结修订变更；S05 编辑阶段选入并保留未修改的甲 Y、乙 N | S06 发起修订至 QA、退回、重提或生效 |
| S04 → S07 取记录来源或准备组合；S08 保存记录申请的两条明细 | S09 从原申请发起并核实办结，不另做文件修订 |

S02、S05 编辑阶段和 S08 交接的是[原标签的编辑状态](acceptance.md#在原编辑页继续)，不把 `editing` 当作已存草稿、已发起或下一阶段授权。目标是待办时，核实唯一待办后停下，不提前审批。

规划时看 `seed.recipes` 的角色、`allowed`、`creates`、`writes` 和 `gaps`。缺上游授权或剩余额度不足时，只读复用完整核实的样本；没有合格来源就记录阻塞，不扩大范围。可编辑单据和待办按任务、分支及阶段绑定。E7 会修订来源，必须独立备出整条链。

E6.2、E6.3 要用能显示批号的检验记录。E6.5 的名称、规格和包装分别按成册或批包装记录核对。执行器要求同主件的 Y/N 双行都与目标类型一致；等级优先取该类型配置，缺失时可按机构读取唯一有效默认值。批号标签、类型或必填条件不符时保留具体缺口。不要用页记录替代其他类型，也不要把空字符串当成历史 SQL NULL。

核对额度看任务的 `preparation.reservedCreates` 与 `maxCreates`，占用包含尚未完成的阶段。`preparation.created` 按已核实的备样阶段汇总，不能据此推断主单已发起，也不能凭零推断没有写入。旧记录没给占用数时查原流水。

备样明细看 `reused`、`created`、`timings`（探测、造数、复核毫秒数）。`auditCount` 只计已确认的签名槽数；审批看 `approvals.agreed`、`approvals.returned` 和 `approvals.pending`。失败看 `blocked.nodeId`、`evidence` 和可用的脱敏截图。回执未明时只查原批次，不用新计划重放。

## DMS/RMS 高频表键名速查

| 对象 | 机构列与关键关系 |
|---|---|
| `gxp_rms_template_record` | `org_id`，不要用可能为 NULL 的 `orgId`。版本列 `template_record_version`，不是 `version`。`id` 是正式版 ID，`data_source_id` 指向本版申请或变更。 |
| `gxp_rms_view_templaterecord` | 模板选择视图，前缀为 RMS；核实模板和来源双生效。 |
| `gxp_dms_document_business_ext` | `org_id`，`ref_id` 指向补发单。模板明细 `business_type='templateRecord'`、`template_record_id` 指向正式版、`doc_id IS NULL`。 |
| `gxp_dms_distribution_dept` | `orgId`。首发：`ref_id=申请ID`、`file_reissue_id IS NULL`。补发按 `file_reissue_id` 查本单；输入行 `ref_id IS NULL, validation='0'`，落账行 `ref_id IS NOT NULL, validation='1'`。办结后两类行可并存，不能相加。 |
| `gxp_dms_paper_distribution` | `orgId`，`distribution_id` 指向落账关系，`ref_id` 指向本次单据。比对 `paper_copies / printed_copies / issued_copies`。 |
| `gxp_dms_paper_document` | `orgId`，`paper_distribution_id` 指向任务。模板任务和条码均以 `template_record_id` 锁版、`doc_id IS NULL`。换码字段原拼写 `orgin_barcode`。 |
| `gxp_dms_print_supplement_record` | `org_id`，无 `orgId`。按本次补打记录 ID 核对补打方式 `pages`、`execute_status='success'` 和实际页码。 |
| `cpm_preview_records` | 按本次预览记录核 `file_ver_id`，不等于已见正文。 |

## 直接调用 verify_db_assertion

先核对项目、机构与业务键。实例号不是申请主键。用 `vars.orgId` 传已核实的机构 ID（配置已有固定 ID 时须一致）。以下 JSON 为 **db 参数**，示例键替换为本批真实值。预期来自操作前的基线或实物清点，不能从待验结果反推。

**升版回收**：`pending` 列全应转待回收的旧版码，`settled` 列全已平衡码及其原状态。逐码对比，不把已作废的平衡码当实收。另按当时回收期比对期限、新版任务及其他版本未变。

```json
{"template":"revisionRecovery","oldTemplateId":"旧版ID","pending":["码1","码2"],"settled":[{"barcode":"旧原码","status":"voided"}]}
```

**零份补发**：以实际补发单、模板扩展明细、输入和落账关系为起点，必须有唯一零份落账行且没有任务。不能用查不到任何数据证明零份正确。

```json
{"template":"zeroCopyReissue","sourceId":"补发单ID","templateId":"正式版ID","detailId":"扩展明细ID","inputId":"输入行ID","distributionId":"落账行ID"}
```

**按页补打**：先用 Look `describe_table` 核实补打方式列，把列名填入 `modeField`。这条断言核对 `pages / success`，还要独立核对页码、原码不变、无新码及实际出纸。失败场景单独查本次无成功记录。

```json
{"template":"pageReprint","supplementId":"补打记录ID","modeField":"confirmedModeColumn"}
```

**TC-083 两条链各跑一次**：首发/本版变更用第一种，补发用第二种。逐笔对照模板版本、分发、任务和完整条码集合，包括作废原码、换发新码（`original`）、实际回收、平衡与归档。归档时核对归档人；`completed` 不代表所有纸张已实收。仅一条链成功不算整例通过。

```json
{"template":"TC-083","chain":{"kind":"first","sourceId":"申请或变更ID","templateId":"正式版ID","distributionId":"首发关系ID"},"taskId":"首发任务ID","approved":2,"printed":2,"issued":2,"papers":[{"barcode":"码1","status":"recovered","balanced":"balanced"},{"barcode":"码2","status":"pendingRecovery","balanced":"pendingBalance"}]}
```

```json
{"template":"TC-083","chain":{"kind":"reissue","sourceId":"补发单ID","templateId":"正式版ID","detailId":"扩展明细ID","inputId":"输入行ID","distributionId":"落账行ID"},"taskId":"补发任务ID","approved":1,"printed":1,"issued":0,"papers":[{"barcode":"原码","status":"voided","balanced":"balanced"},{"barcode":"新码","original":"原码","status":"printed","balanced":"pendingBalance"}]}
```

**通用断言**：优先 `mode: "records"`，用 `filters` 锁定唯一键、`expectRowCount.exact: 1` 再核 `expectFields`（只看首行）。必要时用 `mode: "sql"` 单条只读 SELECT/WITH，显式约束机构和业务键；`{{变量}}` 只用于值，不用于表名或列名。提取字段用 `extract`。

```json
{"name":"核对模板正式版本","mode":"records","table":"gxp_rms_template_record","columns":["template_record_version"],"filters":[{"field":"id","value":"{{templateId}}"}],"expectRowCount":{"exact":1},"expectFields":[{"field":"template_record_version","value":"{{version}}"}]}
```

## 失败后怎么查

用 `analyze_test_defect` 传脱敏报错和已知动作。`UNSAFE_REFERER` 按[预览环境问题](operations.md)复验；`UNPUBLISHED_DRAFT` 核实发布版本；`DYNAMIC_CSHARP_EXCEPTION` 追踪异常；`PERMISSION_OR_CONFIG_GAP` 查角色和矩阵；`DB_ASSERTION_MISMATCH` 核对业务键及落库；`LOWCODE_ACTION_LOGIC` 查发布分支；`UI_SELECTOR_OR_RENDER` 区分脚本试错与真实渲染问题。诊断线索不等于已确认业务缺陷。
