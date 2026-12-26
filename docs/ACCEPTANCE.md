# 从原清单生成验收任务

想只核对 A4 的漏选拦截，就在规划时加 `--item-ids A4`。不指定主项时，计划覆盖整份清单，包括已通过项、挂起项和 F 节汇总。清单主项、可执行分支和 Write 场景分别统计；同一主项有两个分支时，只算一个主项。

在 Codex 或 Antigravity 中先说「用 gxp-test 规划这份清单，给我实时看板」。两次调用即可生成计划：`import_write_cases` 传进度、清单和人工用例的绝对路径，`build_test_plan` 传 `suite:"acceptance"` 和 `importId`。明确下达执行任务后，智能体按[任务协议](../skills/gxp-test/references/acceptance.md)调用 `test_task`。原生段需要相应宿主的浏览器；关闭对话不会让原生浏览器自行完成剩余操作。

## 导入指定版本，先查看范围

在项目目录的 PowerShell 中执行。下例假设交接目录与原清单都放在桌面 `cpmCode` 下。

```powershell
$root = Join-Path ([Environment]::GetFolderPath('Desktop')) 'cpmCode'
$source = Join-Path $root '编排交接\进度.json'
$checklist = Join-Path $root '记录类型及限制编辑功能-测试全程清单.md'

$data = .\gxp-test.cmd import --review-spec $source --checklist $checklist | ConvertFrom-Json
$plan = .\gxp-test.cmd plan --suite acceptance --import-id $data.importId --detail | ConvertFrom-Json
$plan | Select-Object planId, taskId, selected, branches, modes, gaps, held, calibration
$plan.traceability.byItem | Where-Object id -eq 'A4' | ConvertTo-Json -Depth 8
$plan.jobs | Where-Object { $_.branch.itemId -eq 'A4' } | ConvertTo-Json -Depth 20
```

- 导入按 `version_order` 为每个动作选择首个指定方案，核对动作和修订号。指定版本有误时修正交接再导入，不自动改用其他版本。纯需求和未被场景引用的需求单列保留。
- 交接决定测什么，Look 的 `current_published` 决定测哪个运行版本。历史保存回执缺失、修复后重新发布、人工基线过期或未发布的草稿都不影响清单执行。每个分支记录实际发布版；动作身份不符、取不到发布版或分支执行中换版时，暂停受影响的分支。
- 人工用例默认取 `编排交接\验收\记录类型及限制编辑功能-人工测试用例.md`；其他位置用 `--manual-cases <路径>`。原清单是后续唯一回写目标。
- 只看部分范围可另做一次 `plan --suite acceptance --import-id $data.importId --item-ids A4 B1.2 --detail`。只选主项编号，不填分支编号或 `D-01` 等规则号。依赖不在选定范围会列入 `gaps`。
- CLI 使用专用执行器。`gaps` 列出不能直接执行的分支，`calibration` 列出专用页面的标定缺口，`held` 保留挂起项。需要动态识别或原生取证的未启动分支，可在 Codex 或 Antigravity 中从同一交接规划。

## 看清还缺规则、操作还是现场条件

`coverage` 统计整次导入，`traceability` 只统计所选主项，均为规划结果。即使不加 `--detail` 也能看到：

- `related` 按动作和指定修订列出关联需求、场景和人工规则的去重数。动作相同只能说明相关。`direct` 还要求交接输入、分组和预期已严格匹配，且实际保留了同一动作的目标用例。`offline` 只计关联的离线场景。
- `composed` 统计无直接映射、由人工规则和已登记操作组成的分支；`boundRules` 是已关联到具体配方的规则数。一个主项可同时包含两种分支，两类主项数不能直接相加。多项共用同一分支只安排一次。
- `readiness` 每个分支只计首要状态：可计划、待生成操作、缺人工规则、缺来源、缺依赖、缺样本参数、缺环境、待标定、需要原生操作、挂起或汇总。全部具体原因仍在 `gaps`。`dedicatedCalibration` 列出专用路径待标定的分支，部分仍可动态识别或原生取证。`recheck` 指原清单已有阻塞、需要重新核实的主项；现场样本可用性仍须实际检查。

加 `--detail` 后，`traceability.byItem` 逐项列出引用规则、已绑定规则、动作版本、关联数量、严格匹配的场景和需求 ID，以及组合分支 ID。

清单默认只复用业务地图中的前置数据，已有分支的专用备样流程不变。明确授权创建和审批测试变更后，Codex / Antigravity 在 `build_test_plan` 加 `autoSeed:true`。查看 `seedTargets` 中各分支的 `autoSeed` 和 `upstream`；仅已匹配到唯一业务节点、有写入范围的 `dedicated` 或 `assisted` 分支可按需造数。指定原单、已有样本链、只读分支和原生段不启用。CLI 清单不接受此开关。当前覆盖范围见[按需造数](CASES.md#按需造数)。

## 如何减少双端浏览器往返

Codex 和 Antigravity 默认按分支调度。`modes.dedicated` 是常驻执行器自动推进的分支数；`assisted` 时按 `NEEDS_BATCH` 向本机 Playwright [下发一组操作](../skills/gxp-test/references/acceptance.md)。设备操作及 `previewer.html`、排版或未知页面等独立排查选 `native`，用 Codex IAB 或 Antigravity 内置 browser 取证。CLI 只调度专用路径。老任务按原模式续接，已有单据不跨浏览器。

| 专用分支 | 运行条件 |
|---|---|
| B4.lineage、B7.released | 自动查询同一机构、登录账号下唯一符合来源结构的 UAT 修订单。多个候选时，用独立测试编号 `vars.b4FileCode` 或 `vars.b7FileCode` 缩小范围。不会按待验结果挑选样本。 |
| B5.reopen | 同上，支持 `vars.b5FileCode`，还需标定 `draftList`。重开后只复核原草稿。 |
| B1.1.request | 标定 `recordApplicationInfo`、`recordInfoAdd`、`recordApplicationType`、`recordInfoCancel`。必须能读到完整选项原码，不能用标签反推。 |
| B1.1.options | 六个入口及各自原筛选范围一次交给 `collectOptions`。按实际位置补齐虚拟列表，原码不明不判通过。 |
| A4.children、B2.switch | 核实专用测试账号、通知范围、变更流程、文件与附件参数。A4 优先复用唯一合格的待执行变更，缺样本才走获准的变更准备流程。A4 不办结新增流程。 |

B2 的 `runPlan` 使用原 T01–T04。优先读 `vars.fileCodeStrategy/fileType/pageLevel`，缺项时核对已批准的补充选值、等级默认项或唯一选项映射，再与页面可选原码匹配。按 `workflow.change.nodes` 授权的流程核对实际待办；`approveResult` 和 `returnResult` 也可来自 `changeApprovalResult.options` 中唯一的同意和退回码。仅同意的流程不要求提供退回结果。任务监控、我的待办和表头顺序可现场识别，完成后才复用。在 `assisted` 模式下，已配置的 `recipientControls` 要按页面原值核对，非空 `recipients` 白名单限制接收范围；没有配置不扩大本次授权，不从留痕账号池推断审批或接收权限。

在 `progressUrl` 看板查看当前分支、模式、阶段、步骤和阻塞原因。专用及操作组执行时可[观看或接管实时画面](BROWSER.md#后台执行与查看页面)，按当前泳道和账号切换无头业务页。耗时页区分规划、浏览器、Look 和流程等待，并列出操作组数、执行步骤数、已验证映射复用、原生回退和留痕槽数。等待可能包含在浏览器耗时中，不做累加。模型用时、调用数及 Token 只接受真实宿主分段数据。两小时是 DMS B 线同范围实测目标，不能由离线耗时推算。

## 并行执行与隔离

原配置按单路推进。[启用并行](../AI-SETUP.md#按需开启并行)后，服务只分派前置已通过、无缺口的 `dedicated` 分支。账号按真实身份整组占用，同一身份不会因角色名不同而重复分配。两个独立账号可各跑一个单人分支；需要双签、多角色或造数时，两号共同服务一个分支。两个双签分支同时运行需要四个获准账号。`assisted` 操作组和 `native` 交接不并行派发。

以下分支须等其他分支结束后单独执行：指定原单、`serial:true`、`Dms_AdvancePrint`、`Dms_RecoveryPeriod`、`TC-066`、共享字典、全局参数和在途冻结。并行分支的样本前缀、变量、页面、写入断点和回执相互隔离。相同条件下可复用经核库的[前置数据](CASES.md#按需造数)，不共用可编辑表单。恢复时沿用原泳道、账号组和单据，不能临时换号、改前缀或关闭并行后续接。

看板列出活跃泳道、各分支步骤和等待原因。`parallelMs` 为调度期间墙钟耗时，`sumBranchMs` 为各分支耗时之和。看板的并发加速比 `speedup = sumBranchMs / parallelMs` 反映本次执行的时间重叠程度；比较版本性能应另做同条件、同范围计时。

## 启动、查看与恢复

导入和规划不开业务页面。启动前按[环境配置](../AI-SETUP.md)核实隔离站点、项目、机构、角色、接收范围、附件和操作影响。只在已授权范围内启动。`dedicated`、`assisted` 和快测按测试身份复用无头会话，不必为每个角色单独登录。若状态显示 `source:"local-config"` 和 `RESTART_REQUIRED`，仅表示本机只读自检；保留原任务和待核回执，待服务安全重启后再确认策略。

```powershell
.\gxp-test.cmd task start --plan-id $plan.planId
.\gxp-test.cmd status --task-id $plan.taskId
.\gxp-test.cmd report --task-id $plan.taskId
```

`planId` 用于启动，`taskId` 用于后续控制和报告。`runId` 标识本次分支尝试。已有任务先查状态，不重复启动。报告返回 `html`、`json`，其中包括每个分支的状态、各次尝试及证据位置。

按需要使用以下命令，每次只执行对应的一条：

```powershell
.\gxp-test.cmd task pause  --task-id $plan.taskId
.\gxp-test.cmd task resume --task-id $plan.taskId
.\gxp-test.cmd task next   --task-id $plan.taskId
.\gxp-test.cmd task retry  --task-id $plan.taskId
.\gxp-test.cmd task cancel --task-id $plan.taskId
```

- 只查看用 `status`。`next` 续接活动任务、执行器意外中断的断点，或为已修复分支安排复测。主动暂停要用 `resume`；取消不会撤销已经提交的业务操作。
- 任务 `FINISHED` 后，前置已恢复的阻塞或未验证分支可用 `retry --task-id $plan.taskId --restored B4.lineage` 指定。普通复测中，失败分支须先把对应问题标为 `FIXED`。每个分支至多复测一次，原单、未决写入和挂起项不重跑。
- `pending` 或造数阶段的 `seedPending` 表示先核实原单和原回执，不能用复测代替未决结果。若遇超时，先看[异常诊断](WORKFLOW.md#排查异常与超时)。

## 按发布动作增量复测

任务 `FINISHED` 后，确认修复已发布并获准复测，可沿用原 `taskId` 指定本次变更动作码。以下两种入口任选一个，以实际动作码替换示例值：

```js
test_task({action:"retry", taskId, actionCodes:["x3QippJQ", "aI0sWVQt"]})
```

```powershell
.\gxp-test.cmd task retry --task-id $plan.taskId --action-codes x3QippJQ aI0sWVQt
```

调度器选取引用这些动作的分支、此前失败、阻塞或未验证的分支，以及依赖上述分支的下游。未受影响且有通过证据的分支沿用原尝试（`carried`）；报告时与本次实跑分开。没有动作命中就停止，不扩大到全量。不能同时传 `--restored`。未决写入、挂起、显式禁止复测、仍有配置缺口或已跳过的分支不重放。

## 用同一批实测结果核对新主项

例如同主题清单新增了 `- [ ] **A7 切换与逐行漏选（D-01、D-02）。**`，要求同时检查 A4 子行漏选和 B2 类型切换。先核对原配方的 `procedure`、`expect`、`facts`，再把以下内容保存为 `A7.json`：

```json
[
  {
    "itemId": "A7",
    "compose": [
      { "recipe": "A4.children", "rule": "D-01" },
      { "recipe": "B2.switch", "rule": "D-02" }
    ]
  }
]
```

```powershell
$combined = .\gxp-test.cmd plan --suite acceptance --import-id $data.importId --item-ids A4 B2 A7 --drafts .\A7.json --detail | ConvertFrom-Json
$combined.jobs | Where-Object { $_.itemIds -contains 'A7' } | ConvertTo-Json -Depth 20
```

每个 `recipe` 复用完整业务分支及其独立预期，保留角色和停点。选中 A4 和 A7 时，两者共用一次 `A4.children` 及其原始证据。只选 A7 时仅回写 A7，不补勾 A4。若 A7 对同一实测值有附加条件，可在对应的 `compose` 元素内写 `assertions`，单独判定。

只有“记录类型及限制编辑功能”主题下尚未登记的业务主项可组合。标题中列出的每个规则都要有对应分支和本次交接的关联动作。不能把其他清单的同号项直接套用，也不能重定义已有主项、复用限定原单的路径、解除挂起或在一项内混跑 DMS 与 RMS。

## 给已有主项补充预期

`plan --drafts <JSON路径>` 接受额外断言数组。`recipe` 必须来自所选主项的 `branch.id`，`rule` 必须是对应的人工用例，字段须在 `branch.facts` 内。例如 A4 子行分支需要保留两次不同的发起尝试：

```json
[
  {
    "itemId": "A4",
    "recipe": "A4.children",
    "rule": "D-01",
    "assertions": [{ "field": "attempts", "op": "count", "value": 2 }]
  }
]
```

可比较固定值（`equals`）、两字段相同或不同（`same`、`different`）以及数组长度（`count`）。补充断言需要采集额外事实，按宿主返回的模式取证；CLI 会在计划中列出限制。断言只加强原用例，不会增加一次发起或审批。

## 复用验证过的定位

自动登记只收录通过验收且与当前发布动作匹配的控件。运行时须在指定页面、子窗和弹窗内唯一定位；写入控件还需同一操作、同一业务对象的回执。已标定的定位优先。菜单缓存只保存导航区域及静态标识，不存临时 URL、输入值或业务单号。环境、站点、项目、应用、机构、身份、角色、宿主、模式、分支或发布版本变化时重新验证。

同一控件出现两个不同定位，或复用前发现旧定位失效时，只停用该控件。后续两次独立实测的 `runId` 必须不同，且唯一定位、页面与容器、控件类型和发布元数据一致，才会恢复登记。冲突当轮和重复上报不计数。写入控件每次都要有当次业务对象的真实回执，不为恢复定位额外提交。

## 核对差异和原清单回写

复跑先核对版本、样本和原始证据。只有规则、运行条件与原证据均符合复用条件时才复用，原有勾选本身不作通过依据。报告中的 `reused` 单列复用结果。

分支实测结果按记录 ID 去重，写在原文件末尾的“自动验收分支记录”。同一主项全部适用分支通过后再勾选；E7 的四种变更各分同 ID 和同编号异 ID 两格，八格独立记录。主项统计不重复计算这八格。

若其他人已编辑原件，回写会保留对方改动并报告 `writeError`。从报告 JSON 的 `pendingChanges` 查待写记录，先核对差异和原始证据，再合并或重新导入最新清单。不要为了补写记录重提业务单。
