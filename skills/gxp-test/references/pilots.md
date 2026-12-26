# 单项快测和参数化样板

## 修复后的单项快测

1. 用 `build_test_plan({suite:"smoke",action:"UnhVyDLx"})` 查动作，或 `build_test_plan({suite:"smoke",page:"newdocument",role:"drafter"})` 查页面。无需 `importId`。一个动作命中多个入口时再加 `page` 限定路由。检查 `smoke.path` 的前置顺序、角色与 `gaps`。
2. 用户明确要求执行且环境、角色与机构已核实后，用 `test_task({command:{action:"start",planId}})`。若为 `NEEDS_BATCH`，按返回的标识调用 `test_task({command:{action:"batch",taskId,runId,role,steps:[{action:"runPlan"}]}})`。显式选 `native` 或检查 `previewer.html` 时改用下文原生观察，用例编号 `SMOKE`。
3. 用 `get_test_progress({runId,waitFor:"settled"})` 等结果，`get_test_report({runId})` 取报告。查库复用前置，打开入口、检查控件并按机构回查数据。页面通过不代表保存或提交已通过；指定动作还须观察到本站本轮成功请求。需要写入才触发的动作改走有对应授权、回执和断言的业务用例。
4. 失败时把 `smoke.failure` 中的页面报错、失败请求、截图路径、动作草稿与发布状态、相关表及 `smoke.db` 交给 `/gxp-lowcode-debug`。修复后重新规划同一目标；测试不代替编排修改或发布授权。

默认快测只复用数据。若本次明确授权创建并审批测试用变更，规划时用 `build_test_plan({suite:"smoke",page:"newdocument",autoSeed:true})`，先看 `smoke.seedPlan.upstream` 和 `writes`。缺合格明细时由服务按 T01 创建受控主记录、两条页记录并审批；只有按本批明细主键核库通过才打开新增页。`smoke.seed` 给出复用、创建、签名槽数、阶段耗时及阻塞证据。原生模式不接受此选项。

## 单版交接的两个样板

整份清单用[任务协议](acceptance.md)。用户明确下达执行任务后，标定完整且无缺口的双端专用样板直接使用 `test_task` 的 start 动作，按返回的 `runId` 取进度和报告。手动登记的批次仍需本人确认；原生样板使用下文观察流程。

只接受指定 Write 版本且与动作、分组、输入、独立预期同时匹配的正常路径。传 `build_test_plan({suite,importId,parameters})`。样本编号、版本、单位、组合和页数来自本次确认的独立基线。不要用历史单号、临时元素编号、任意选择器、JS 或 SQL 填充参数。`approverAccount` 默认 `@login`，其他人须走独立授权。

## 文件补发

套件 `dms-reissue`。`parameters.scenario` 为 `dms.reissue`，`training:false`。`objects` 每项含 `kind`（`document` 或 `templateRecord`）、`code`、`version`。`distributions` 每项含完整 `department` 路径、整数 `copies` 和布尔 `next`。核实文件有效且无附录、模板有效、单位不存在重复有效关系。对象、输入行、有效关系和任务分别核对。

- TC-029-3 / -4：1 或 2 个普通文件及 2 个模板，甲 2 份、乙 1 份。两行输入，分别落账 6 / 8 条，任务 6 / 8 个，批准 9 / 12 份。
- TC-034-F / -T：普通文件或模板单独一张单、一个单位，显式填写数字 `0`，不能空白。有效关系 1，任务 0。
- 不自动重放审批、回调或构造异常数据。核库用 `reissueInput`（已保存的 `objectCount`、`inputCount`）和 `reissueSettlement`，均附 `sourceId` 与 `parameters`。

## 记录使用申请

套件 `rms-record-apply`。`parameters.scenario` 为 `rms.record-apply`。`group` 是组合名称，`members` 恰好三项，各含 `code`、`version`、`extend`（`"Y"`、`"N"`、JSON `null` 各一）、`pages`（预期 `page_count`）、`totalPages`（预期 `total_pages`）、`copies`（默认 1）。三行分别选全部、填写用途「批次号 空格 编号 空格 打印验证」、份数、灭菌纸，逐次保存核库。

`recordApplyDetails` 核 Y 的申请副本独立于原件和组合副本，N 和 NULL 保留原文件及版本。`recordApplyPages` 另传 `batch`、`saved`（1、2、3）。不把两个页数字段视为相同。E4.1 归属跨账号验证单列。

## 原生观察与流程回执

计划选 `native` 后仅在实际开始时调用 `test_status({observe:{planId}})`。给用户 `observation.progressUrl`。后续在已有的 `verify_db_assertion` 或问题登记、更新中附带：

```json
{"progress":{"traceId":"返回的观察编号","caseId":"本次计划中的用例编号","phase":"编辑申请明细"}}
```

- 发起、节点、办结均核 `workflowReceipt`。`scenario`、`sourceId`、`account` 为本批实际值；`stage` 为 `submitted` / `task` / `completed`。后两者还要 `incident`，节点另加 `taskId`、`node`。原生核库附 `vars.orgId`，核对审批已办及主表、明细和视图归属。
- 仅有用例结论时带 `outcome`：PASSED / FAILED / BLOCKED / UNVERIFIED / SKIPPED。最后一个节点可加 `finish:true`，或用 `test_status({progress})` 收尾。按 `traceId` 取 `get_test_progress` 或 `get_test_report`。观察进度来自原生上报，不作为执行器自动通过证据。
- 仅在实际核库成功后附 `candidate:{marker,control,componentKey}`，填页面可见特征键、标准控件名和发布元数据中的控件键。用 `query_business_map({experience:{planId,marker}})` 复用同项目、应用、页面和发布版的候选。仅查标准入口与语义可省略 `marker`。候选经不同观察复验、人工审核后才可纳入地图。
