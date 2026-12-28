# 首次启用文件补发和记录使用申请

单版样板用 `build_test_plan({suite,importId,parameters})` 规划。计划编号在返回值的 `id` 字段。明确要求执行后，已标定且无缺口的专用样板用 `test_task({command:{action:"start",planId:plan.id}})` 启动，按返回的 `runId` 查进度和报告。原生样板按[独立观察](../skills/gxp-test/references/pilots.md#原生观察与流程回执)取 `traceId`。使用 `start_test_run` 或 CLI 登记的手动批次仍由本人确认。整份清单使用[清单任务](ACCEPTANCE.md)。

在任一宿主里说「用 /gxp-test 只规划这份交接的文件补发，列出专用执行的标定缺口」，提供单版 Write 交接目录和本次对象、版本、单位、份数。只规划不会打开页面。核对 `executionMode`、`cases`、`gaps`。需要查看专用路径缺口时明确指定 `dedicated`。

| 决定 | Codex | Antigravity |
|---|---|---|
| 已标定样板 | 常驻 Playwright 整批执行，`dedicated` | 同左 |
| 用户明确指定内置浏览器 | IAB，`native` | 原生 browser 子代理 |
| 无匹配，或版本、授权、依赖不符 | 停止并说明缺口 | 同左 |

只有已有明确入口、页面特征、可核实账号和回执时才启用专用执行。未标定仍保留专用计划并列出缺口，不自行改用内置浏览器。已有校准但版本变化时停止重核，不切换浏览器续做同一单据。固定套件的原 CLI 入口不变。两个样板仍按下方参数准备对象，不能启用 `autoSeed`。

## 1. 选本次参数

把下面一份 JSON 保存到项目之外，替换示例值。每次一张新单。不要传操作脚本、选择器、历史实例号或任何认证信息。

**文件补发**，`dms-reissue`，三对象混选：

```json
{
  "scenario": "dms.reissue",
  "objects": [
    {"kind":"document","code":"FILE-A","version":"01"},
    {"kind":"templateRecord","code":"TEMPLATE-B","version":"02"},
    {"kind":"templateRecord","code":"TEMPLATE-C","version":"01"}
  ],
  "training": false,
  "distributions": [
    {"department":"测试机构/部门甲","copies":2,"next":true},
    {"department":"测试机构/部门乙","copies":1,"next":false}
  ],
  "approverAccount":"@login"
}
```

四对象加一个无附录的有效普通文件。零份分支只保留一个普通文件或模板、一个单位，`copies` 必须是数字 `0`。空白、重复对象或重复单位不进入写入。混选关系和任务分别为 6 或 8 条，批准 9 或 12 份；零份保留一条有效关系且没有纸质任务。

**记录使用申请**，`rms-record-apply`，三态组合：

```json
{
  "scenario": "rms.record-apply",
  "group":"本次已核准组合名称",
  "members":[
    {"code":"A","version":"01","extend":"Y","pages":2,"totalPages":1,"copies":1},
    {"code":"B","version":"01","extend":"N","pages":1,"totalPages":1,"copies":1},
    {"code":"C","version":"01","extend":null,"pages":4,"totalPages":4,"copies":1}
  ]
}
```

`pages` 是用例预期 `page_count`，`totalPages` 是独立的 `total_pages`，不能互相推算。每行按编号和版本定位，独立保存用途、份数、全部范围及灭菌纸。Y 核对原件、组合副本、申请副本文件与版本；N 和 NULL 核对原件与原码。自审不能覆盖跨账号归属 E4.1。审批重放、回调重试、在途及冻结拦截另行验证。

## 2. 对照 Write 交接

提供本次单版 `review_spec.json`。按交接核对场景，运行时由 Look 复核当前项目与实际发布版；历史保存回执不代替发布版。规划只接收一条对应的 `call_group`。下表每个字段均是 `{"value":原码}`，放到 `environment.fields` 或 `expect.fields`，按类型和完整字段集精确匹配。使用原始交接，不要为了获得匹配而改写验收证据。

| 动作 / 分组 | 输入 | 独立预期 |
|---|---|---|
| `iZGV7gXw` / `mKTMOjvJO` 混选 | `adjustment_type:"1"`、`is_training:"N"`、`object_count:3` 或 `4`、`template_count:2`、`copies:[2,1]` | `distribution_count`、`task_count` 各为 6 或 8，`total_copies` 为 9 或 12 |
| 同上，零份 | `adjustment_type:"1"`、`is_training:"N"`、`object_count:1`、`business_type:"document"` 或 `"templateRecord"`、`copies:0` | `distribution_count:1`、`task_count:0`、`total_copies:0` |
| `M7eIkGdT` / `mBxfuCQfP` | `allow_extend_edit:["Y","N",null]` | `detail_count:3`、`independent_copies:1`、`original_count:2`、`page_count:"positive"` |

不满足上述规范时保持未映射，先核对实际交接与对应正常分支。没有匹配时，即使传 `--action` 也不能强制执行样板。

## 3. 标定本机专用路径

在本人现有的 `%LOCALAPPDATA%\GxpCpmTest\config.json` 中合并本环境已经查证的项。下面只是结构示例，不能覆盖整个文件。站点和项目设置见 [AI-SETUP](../AI-SETUP.md)。不要改动账号目录、会话或断点。换配置前先处理未保存页面；正在运行时不可切换配置。

```json
{
  "automation":{"allowSelfReview":true,"accountId":"yuan1",
    "allowedAccounts":["yuan1","yuan2"],"excludedAccounts":["yuan"],
    "dualSignAccounts":["yuan1","yuan2"]},
  "calibrations":{
    "dms.reissue":{"projectId":"project","appId":"app","page":"wenjianbufaliucheng","revision":"r2","publishedDesignId":"publishedVersion","marker":"reissuePageMarker"},
    "rms.record-apply":{"projectId":"project","appId":"app","page":"recordApply","revision":"r3","publishedDesignId":"publishedVersion","marker":"applyPageMarker"}
  }
}
```

这两个专用样板的自审需显式启用 `allowSelfReview:true`。样板沿用单路角色配置；旧配置核对 `accountId`，启用 `selfReviewGrants` 后按该起草人、实际机构、流程、节点和角色逐项核对。固定套件和清单无需启用自审即可自动留痕。首签用实际登录号；同窗或连窗第二签从策略允许的候选池中排除首签，本例限 `yuan1 ↔ yuan2`。省略 `dualSignAccounts` 时默认只有这两个账号，空数组表示没有候选，不能改用 `yuan`。留痕不改变审批角色。见[留痕规则](../skills/gxp-test/references/operations.md)。

1. `browser.identitySelector` 读出完整账号而非同名用户的展示名。`browser.roles.drafter.identity` 绑定 `yuan1`；`automation.accountId` 必须和实际会话相同。`recipients` 列出获准通知对象和所有部门全路径。`recipientControls` 分别为发起、各节点同意按钮提供页面上读取接收范围的控件键。同名控件在两个模块中定位不同时，在各自的 `calibrations` 条目内添加 `components` 覆盖，优先级高于通用 `browser.components`。
2. `revision` 来自本次交接，`publishedDesignId` 来自 Look 当前动作发布版，`marker` 指向 `browser.components` 中唯一可见的版本页面特征。`browser.pages` 或 `navigation` 映射 `fileReissue`、`recordApply`、`taskMonitor`、`todo`。[菜单地图](../modules/common/menu-map.json)保留旧逻辑键：`fileReissue` 对应 `wenjianbufaliucheng`，`recordApply` 对应 `dayinshenqing`。`readySelector` 用于明确就绪，不能以固定等候代替页面状态。
3. 对照 [DMS 控件](../modules/dms/reissue.json)、[RMS 控件](../modules/rms/record-apply.json) 填入本环境实际的 `selector`、`frame`、`scope`，这两个模块只在对应样板生效。`reissueKey` / `applyKey` 须能在首次明细保存前读到新表单业务键；`reissueInstance` / `applyInstance` 是发起后页面实例号。发起后立即对比独立 Look 回执。若只能取得旧单号或看不到业务键，不走高速模式。
4. 业务对象选择器支持 `picker:{dialog,search,result,confirm}`，其中 `dialog`、`confirm` 为确切可见文字，`search`、`result` 为已标定的搜索框和行选择器；直接选入即关闭的弹窗省略 `confirm`。成员选择用完整账号，部门用完整路径，必要时用 `valueSelector` 标定回显。行唯一匹配编号、名称、版本和生效状态。保存按钮的 `readySelector` 要对应本次操作完成后的状态，不应在点击前已经满足。
5. `workflow.reissue` / `workflow.recordApply` 沿用[工作流配置](WORKFLOW.md)。每个逻辑节点用真实节点名（例如部门审核、QA 审核）单独登记，允许自审的节点绑定 `roles:["drafter"]`，依次核对唯一任务，至少配置一个必要正文预览节点。`opinion` 可指定自动填写及回读的审批意见控件键。逐节点配置 `agree`、`preview`、`readOnly` 和独立的实际同意、退回结果。`auditActivity` 可选，已标定时等待弹窗出现。未配置时也按[业务留痕规则](../skills/gxp-test/references/operations.md)识别当前账号的新旧电子签名弹窗并自动输入 `1`。手动批次可用 `--audit-prompt` 指定本批覆盖值。
6. 标定 `instanceGrid`、`monitorInstance`、`processStatus`、`todoGrid`、`taskId`、`taskInstance`、`taskNode`、`taskAssignee`。`activeTasks` 和 `completedTasks` 的 `taskColumns` 只匹配数据行，不含表头；已办须有 `result`。审批以本单实例、任务 ID、节点、处理人、结果和 Look 已办记录共同为准。
7. 核对本项目的[固定只读查询](../src/integrations/samples.ts)。重点确认文件来源键 `data_source_id`、组合主表与明细关联、Y 正文信息、`remarks` 用途、申请视图及流程任务的处理人字段。RMS 申请主表机构可为空时，必须以当前机构的明细与主表关联。字段、版本或业务键不同应先重新标定并复验，不能把离线 SQLite 结果作为本项目线上证据。

## 4. 登记、确认与恢复

```powershell
$import = .\gxp-test.cmd import --review-spec (Read-Host '单版交接绝对路径') | ConvertFrom-Json
$plan = .\gxp-test.cmd plan --suite dms-reissue --import-id $import.importId --parameters (Read-Host '本次参数文件路径') --execution-mode dedicated | ConvertFrom-Json
$plan | ConvertTo-Json -Depth 12
```

核对 `cases`、`roles`、`writes`、`parameters` 和 `gaps`。有缺口先处理。专用执行器默认按身份复用无头会话。无可用凭据或有身份挑战时，按[登录与续接](../AI-SETUP.md#登录与续接)由本人显式开窗处理。确认页面没有未保存输入后，仅登记一次：

```powershell
$run = .\gxp-test.cmd run --plan-id $plan.id | ConvertFrom-Json
$run | ConvertTo-Json -Depth 12
```

检查站点、项目、机构、接收范围、附件和写入影响，打开 `progressUrl`。运行时可[观看或接管实时画面](BROWSER.md#后台执行与查看页面)。**仅本人**运行返回的 `instruction`，在交互式终端输入完整批次号。AI 不代输。若已由 MCP 登记，不要再次 run。用 `status --run-id` 恢复摘要，`report --run-id` 取 HTML / JSON。等待核准、暂停与未验证不算通过。

审批丢回执时先查已办；保存或发起结果不明时原地重放被禁止，按[恢复规则](WORKFLOW.md)处理。原生模式用 `--trace-id` 查询观察记录。页面只监听本机，结束 30 分钟后查看持久化报告；服务重启后重新取链接。页面刷新、断线重连和计时不产生模型调用。

## 5. 量速度

在同站点、版本、角色和操作范围下比较。报告 `metrics` 中时间单位为毫秒，`phase:` 是阶段墙钟时间，`browserMs`、`lookMs`、`waitMs` 和 `manualMs` 是不同观察维度，不能与阶段相加。非写入操作取三次中位数；保存、审批不为计时重放。实际工具调用数和模型输入、缓存输入、输出从宿主会话取，缺失时不估算。两样板通过不代表完整 DMS B 线通过。

### 0.6.0 离线测量（2026-12-26）

[隔离 Chrome 用例](../tests/pilot-browser.test.ts)在本机回环站点执行，SQL 通过内存 SQLite 校验。计时从已有登录会话开始，包含页面操作和断言；不含真实 GXP 网络、Look 服务、人工登录和确认。可用 `npm test -- tests/pilot-browser.test.ts` 复现。

| 操作 | 历史真实会话 | 本次离线测量 | 真实环境目标 |
|---|---:|---:|---:|
| 部门审核人和 QA（两人次，3 次取中位数） | 110.6 s | 0.568 s | ≤10 s |
| DMS 基础字段（3 次取中位数） | 75.9–85.2 s | 0.124 s | ≤5 s |
| RMS 三行编辑、分别保存和核库 | 40.9 s | 0.997 s | ≤25 s |
| DMS / RMS 表单准备 | 未统一计时 | 2.576 / 2.045 s | ≤60 s |

包含发起、部门和 QA 审批、办结核库的离线链路：DMS 三对象 4.958 s，RMS 三态组合 4.217 s。历史会话与本次离线环境不同，不能据此换算线上提速比例。真实环境仍需独立授权的新批次来验证耗时、单据正常路径 ≤8 次模型调度及非缓存输入加输出 Token 下降 ≥60% 的目标。
