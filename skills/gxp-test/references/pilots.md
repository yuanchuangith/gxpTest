# 单项快测和参数化样板

## 修复后的单项快测

只测页面用 `build_test_plan({suite:"smoke",page:"newdocument",role:"drafter"})`。要证明某个动作本次确实执行过，用 `build_test_plan({suite:"smoke",action:"UnhVyDLx"})`。命中多个入口时加 `page` 限定唯一路由。两者均不传 `importId`，也不要省略目标改跑固定套件。

**只规划**：返回 `planId`、`executionMode`、`smoke.path`、`roles`、`writes` 和 `gaps`。规划即返回 `dashboardUrl` 和 `progressUrl`，不为取链接启动任务。

**明确要求执行且范围已核实**：先看计划模式。只有用户明确指定的 `native` 计划走[原生观察](#原生观察与流程回执)，用例编号 `SMOKE`。未指定原生的 PDF 版式观察或未标定样板保留专用模式，列出缺口，不调用 `fallback`。其余无缺口的模式按下列步骤：

1. 无缺口时发一次 `test_task({command:{action:"start",planId}})`。仅在 `NEEDS_BATCH` 时用返回的编号和角色发 `test_task({command:{action:"batch",taskId,runId,role,steps:[{action:"runPlan"}]}})`。定向快测只接受这个单步操作组。
2. 用 `get_test_progress({runId,waitFor:"settled"})` 等结果，`get_test_report({runId})` 取报告。页面快测核对入口、控件和机构内数据；动作快测还需 `smoke.actionObserved:true`，仅打开页面不能判动作通过。若动作只在提交时触发，改走有独立写入授权、回执和断言的用例。
3. 异常用 `get_test_failures({runId})` 查诊断。将报告 `smoke.failure` 中的脱敏报错、请求、截图路径、草稿与发布状态、相关表及 `smoke.db` 交给 `/gxp-lowcode-debug`。修复后重新规划同一目标。只有[已结束的清单](acceptance.md#增量复测与异常排查)才使用 `retry.actionCodes`。

默认快测只复用数据。若本次明确授权创建并审批测试用变更，规划时用 `build_test_plan({suite:"smoke",page:"newdocument",autoSeed:true})`，先看 `smoke.seedPlan.upstream` 和 `writes`。缺合格明细时由服务按 T01 创建受控主记录、两条页记录并审批；只有按本批明细主键核库通过才打开新增页。`smoke.seed` 给出复用、创建、签名槽数、阶段耗时及阻塞证据。原生模式不接受此选项。

## 单版交接的两个样板

整份清单用[任务协议](acceptance.md)。单版样板先用 `import_write_cases({source})` 导入指定版 `review_spec.json`，再用 `build_test_plan({suite,importId,parameters})`。只接受动作、分组、输入、独立预期同时匹配的正常路径。样本编号、版本、单位、组合和页数来自本次确认的独立基线，不能用临时元素编号、选择器、JS 或 SQL 填参数。两个样板都不接受 `autoSeed`。

**样板计划的编号字段是 `id`**。下例的 `plan` 指本次规划返回值。仅明确要求执行后选一个入口：

- `executionMode:"dedicated"` 且已标定、无缺口：核准对象、接收范围和自审授权后发 `test_task({command:{action:"start",planId:plan.id}})`。按返回的 `runId` 查进度或报告，控制批次用 `control_test_run`。
- `executionMode:"native"`（仅用户明确指定）：发 `test_status({observe:{planId:plan.id}})` 开始[原生观察](#原生观察与流程回执)，不再调用 `start`。
- 已手动登记：按原 `runId` 等本人在终端确认，不另开自动任务。

`approverAccount` 默认 `@login`。专用样板须显式启用自审并核对 `automation.accountId`；指定其他审批人时不能代为办理。

## 文件补发

套件 `dms-reissue`。`parameters.scenario` 为 `dms.reissue`，`training:false`。`objects` 每项含 `kind`（`document` 或 `templateRecord`）、`code`、`version`。`distributions` 每项含完整 `department` 路径、整数 `copies` 和布尔 `next`。核实文件有效且无附录、模板有效、单位不存在重复有效关系。对象、输入行、有效关系和任务分别核对。

- TC-029-3 / -4：1 或 2 个普通文件及 2 个模板，甲 2 份、乙 1 份。两行输入，分别落账 6 / 8 条，任务 6 / 8 个，批准 9 / 12 份。
- TC-034-F / -T：普通文件或模板单独一张单、一个单位，显式填写数字 `0`，不能空白。有效关系 1，任务 0。
- 不自动重放审批、回调或构造异常数据。核库用 `reissueInput`（已保存的 `objectCount`、`inputCount`）和 `reissueSettlement`，均附 `sourceId` 与 `parameters`。

## 记录使用申请

套件 `rms-record-apply`。`parameters.scenario` 为 `rms.record-apply`。`group` 是组合名称，`members` 恰好三项，各含 `code`、`version`、`extend`（`"Y"`、`"N"`、JSON `null` 各一）、`pages`（预期 `page_count`）、`totalPages`（预期 `total_pages`）、`copies`（默认 1）。三行分别选全部、填写用途「批次号 空格 编号 空格 打印验证」、份数、灭菌纸，逐次保存核库。

`recordApplyDetails` 核 Y 的申请副本独立于原件和组合副本，N 和 NULL 保留原文件及版本。`recordApplyPages` 另传 `batch`、`saved`（1、2、3）。不把两个页数字段视为相同。E4.1 归属跨账号验证单列。

## 原生观察与流程回执

仅适用于**非清单**的原生计划。定向快测用 `test_status({observe:{planId}})`，样板用上节的 `plan.id`，只创建一次。保留 `observation.traceId`，给用户 `observation.progressUrl`。清单的 `NEEDS_NATIVE` 仍用原 `taskId`，按[原生段协议](acceptance.md#整段交给原生浏览器)续接。独立观察可在已有的 `verify_db_assertion` 或问题登记、更新中附带：

```json
{"progress":{"traceId":"返回的观察编号","caseId":"本次计划中的用例编号","phase":"编辑申请明细"}}
```

- 发起、节点、办结均核 `workflowReceipt`。`scenario`、`sourceId`、`account` 为本批实际值；`stage` 为 `submitted` / `task` / `completed`。后两者还要 `incident`，节点另加 `taskId`、`node`。原生核库附 `vars.orgId`，核对审批已办及主表、明细和视图归属。
- 仅有用例结论时带 `outcome`：PASSED / FAILED / BLOCKED / UNVERIFIED / SKIPPED。最后一个节点可加 `finish:true`，或用 `test_status({progress})` 收尾。按 `traceId` 取 `get_test_progress` 或 `get_test_report`。观察进度来自原生上报，不作为执行器自动通过证据。
- 仅在实际核库成功后附 `candidate:{marker,control,componentKey}`，填页面可见特征键、标准控件名和发布元数据中的控件键。用 `query_business_map({experience:{planId,marker}})` 复用同项目、应用、页面和发布版的候选。仅查标准入口与语义可省略 `marker`。候选经不同观察复验、人工审核后才可纳入地图。
