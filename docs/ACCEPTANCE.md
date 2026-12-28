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

## 让清单自动准备样本

例如，要执行 E6.2，允许在缺少生效的 Y、N 来源时新建至多两张单并完成所需审批。Codex 或 Antigravity 导入一次清单后，按这次授权规划：

```js
build_test_plan({
  suite:"acceptance", importId, itemIds:["E6.2"], detail:true,
  autoSeed:true, seedScope:{stages:["S01","S02","S03","S04","S07"],maxCreates:2}
})
```

确认已获执行授权、站点和作用范围相符后，用返回的 `planId` 调用一次 `test_task({command:{action:"start",planId}})`。先找合格来源；没有时才办理变更和新增，核实生效后读取两条子记录。无需逐单确认。`NEEDS_BATCH` 表示宿主要下发操作组；用 `next` 取得原分支和 `seedValues`，不要自己拼主键。

- 默认地图前置只复用；仅传 `autoSeed:true` 仍只允许 T01。需要更长的链时按[阶段表](CASES.md#清单按阶段备样)给出 `seedScope`，建单额度仅计算全任务额外备样，不改变用例原有的写入范围。A4、B2 的专用流程保留。原单、只读分支、原生段和 CLI 清单不启用分阶段备样。
- `seedTargets[].chain.goal` 说明准备到哪一步。`blocked:true` 表示本次无法派发；`gaps[].blockedBy` 指向先要修复的分支。`seed.recipes` 也列出没有可复用来源时才需要的动作和缺口。计划不会建单，也不会承诺现场一定有样本。
- 进度的 `activity` 区分未派发、已派发、已执行、复用和汇总；`blockers` 列出上游影响范围。看 `preparation.reservedCreates` 了解已占用额度，`created` 只计已核验的新样本；另列复用、同意和退回数。同一入口引起的下游阻塞不另算业务失败。要跨任务查技能故障、复发与修复记录，见[技能健康](SKILL-HEALTH.md)。

普通计划直接发起，不先暂存主单。用 `omittedDraftChecks` 查看没有执行的草稿断言，不能将本次范围通过写成草稿测试通过。只有明确要求时，给新计划传 `draftTests:true` 或 `--draft-tests`。[草稿专项](CASES.md#直接发起与草稿专项)与补充断言 `drafts` 独立。

## 如何减少双端浏览器往返

Codex 和 Antigravity 默认按分支调度。`modes.dedicated` 是常驻执行器自动推进的分支数；`assisted` 时按 `NEEDS_BATCH` 向本机 Playwright [下发一组操作](../skills/gxp-test/references/acceptance.md)。缺少标定、登录或页面未识别都不会自动切到内置浏览器。设备取证、排版等独立排查确实需要原生浏览器时，在规划时明确指定 `executionMode:"native"`。CLI 只调度专用路径。已有单据不跨浏览器；旧版隐式原生断点须在 `resume`、`next` 或 `retry` 时明确指定 `executionMode:"native"`，只续接原来的原生分支。

| 专用分支 | 运行条件 |
|---|---|
| B4.lineage、B7.released | 自动查询同一机构、登录账号下唯一符合来源结构的 UAT 修订单。多个候选时，用独立测试编号 `vars.b4FileCode` 或 `vars.b7FileCode` 缩小范围。不会按待验结果挑选样本。 |
| B5.reopen | 默认跳过。草稿专项用 `vars.b5FileCode` 缩小来源，标定文件草稿入口、列表、打开按钮及主键回显后，只复核原草稿。B5.main、B5.child 普通运行仍核对换源与原任务退回。 |
| B1.1.request | 从 `recordApplicationInfo` 进入。自适应执行优先使用本机标定，缺项时按 RMS 地图识别列表表头「新增」、空白申请的「记录类型」和「取消」。固定标定使用 `recordInfoAdd`、`recordApplicationType`、`recordInfoCancel`。必须读到完整选项原码，不能用标签反推。 |
| B1.1.options | 六个入口及各自原筛选范围一次交给 `collectOptions`。按实际位置补齐虚拟列表，原码不明不判通过。 |
| B1.4.templates | 记录申请信息的新增页必须可见且禁用 `templateRecord` 和 `labeling`。分别保留原码、标签和禁用状态；隐藏不算禁用。 |
| A4.children、B2.switch | 核实专用测试账号、通知范围、变更流程、文件与附件参数。A4 优先复用同一账号唯一合格的待执行变更。只有无来源、已授权 `autoSeed:true` 且未指定 `seedScope` 时，才可新建 T01。来源不唯一、已被认领或不合格时停在原处。A4 不办结新增流程。 |

执行 B2 时，有 `seedScope` 就按预算只运行一次 S01，核对变更明细和文件编号后进入 T02–T04；无分阶段范围时仍走 T01–T04。优先用已配置的业务参数，缺项按[备样规则](CASES.md#清单按阶段备样)独立探测。即使已标定主单保存按钮，普通计划也从原页发起。先核实必要明细、起草账号和两条来源，发起后从 Look 验证同一主键、流程实例及待办。

操作组返回 `editing` 时，核对 `page`、`role`、`component` 和 `value`。同名页重新加载也不视作原页。B6.child 在原页仅升甲、乙改 Y，先观察指向乙的新提示，并确认未产生主单或实例。更新乙后用原文件编号及乙行的 `childCode`、`childFileVerId` 复验。未授权 S06 或证据不全就停在原页。C3 不发起，C4 按 S03/S06 的授权发起。

空审批栏按[本机构及泳道授权](WORKFLOW.md)选人，保留已有选人。隔离环境未设置接收名单和对应控件时记录警告；显式配置的接收范围仍需证明。不要从留痕账号池推断审批或接收权限。

在 `progressUrl` 看板查看当前分支、模式、阶段、步骤和阻塞原因。阻塞数拆成直接根因和级联受阻两部分。先看按下游影响排序的前三个根因，点击可查看波及的分支。专用及操作组执行时可[观看或接管实时画面](BROWSER.md#后台执行与查看页面)，按当前泳道和账号切换无头业务页。耗时页区分规划、浏览器、Look 和流程等待，并列出操作组数、执行步骤数、已验证映射复用、原生回退和留痕槽数。等待可能包含在浏览器耗时中，不做累加。模型用时、调用数及 Token 只接受真实宿主分段数据。两小时是 DMS B 线同范围实测目标，不能由离线耗时推算。

## 并行执行与隔离

原配置按单路推进。[启用并行](../AI-SETUP.md#按需开启并行)后，服务可同时分派前置已通过、无缺口的 `dedicated` 和 `assisted` 分支。`native` 仍逐段交接。多个任务按实际登录身份共用账号池，同一身份不会因角色名不同而重复分配。四个获准账号在角色范围内最多跑四个独立单人分支，或同时跑两个需要双签、流程审批或多角色的分支。账号不足时排队，等待租约不计作页面超时。

并行任务的 `start`、`next` 和状态查询返回 `readyBatches`。数组中的每项都有自己的 `branch`、`runId`、`lane`、`accounts`、`role`、`scope` 和一次性的 `dispatchId`。不同项可以同时处理；同一分支必须等上组结果返回。按该项的 `procedure`、`writes` 和 `next` 组合操作，`next:"recover"` 时只查原回执。

```js
const {runId, dispatchId, role} = group; // group 是刚领取的 readyBatches 中的一项
await test_task({command:{action:"batch", taskId, runId, dispatchId, role, steps}});
```

按分支报告 `blocked` 也要带同一组的 `runId` 和 `dispatchId`。每次下发后以新返回的列表为准；令牌过期、响应丢失或中途交接时，用 `next` 加原 `taskId`、`runId` 查询，不重发操作。本人接管只暂停对应的页面；归还后逐个读取 `deferredRunIds` 对应的原结果。单路任务仍使用顶层 `runId`，无需 `dispatchId`。

以下分支须等其他分支结束后单独执行：指定原单、`serial:true`、`Dms_AdvancePrint`、`Dms_RecoveryPeriod`、`TC-066`、共享字典、全局参数和在途冻结。并行分支的样本前缀、变量、页面、写入断点和回执相互隔离。相同条件下可复用经核库的[前置数据](CASES.md#按需造数)，不共用可编辑表单。原单或待办被另一分支占用时，保留现场，待其释放后核对原单；仍待核的写入不得重放。恢复时沿用原泳道、账号组和单据，不能临时换号、改前缀或关闭并行后续接。

看板列出活跃泳道、各分支步骤和等待原因。`parallelMs` 为调度期间墙钟耗时，`sumBranchMs` 为各分支耗时之和。看板的并发加速比 `speedup = sumBranchMs / parallelMs` 反映本次执行的时间重叠程度；比较版本性能应另做同条件、同范围计时。

## 启动、查看与恢复

导入和规划不开业务页面。启动前按[环境配置](../AI-SETUP.md)核实隔离站点、项目、机构、角色、接收范围、附件和操作影响。只在已授权范围内启动。`dedicated`、`assisted` 和快测按测试身份复用无头会话，不必为每个角色单独登录。若状态显示 `source:"local-config"` 和 `RESTART_REQUIRED`，仅表示本机只读自检；保留原任务和待核回执，待服务安全重启后再确认策略。

```powershell
.\gxp-test.cmd task start --plan-id $plan.planId
.\gxp-test.cmd status --task-id $plan.taskId
.\gxp-test.cmd report --task-id $plan.taskId
```

`planId` 用于启动，`taskId` 用于后续控制和报告。`runId` 标识本次分支尝试。已有任务先查状态，不重复启动。报告返回 `html`、`json` 路径，文件中包括每个分支的状态、各次尝试及证据位置。

在 Codex 或 Antigravity 中，只查状态用 `get_test_progress({taskId})`，查异常用 `get_test_failures({taskId})`。需要分支明细时用 `get_test_progress({taskId,detail:true})`。仅查看时不用 `next`，它可能恢复执行或安排复测。

如有 `handoffs` 或 `next:"await_user"`，先[等本人交还](../skills/gxp-test/references/acceptance.md#暂停一个标签交给本人)。操作组中途被打断时，交还后调用 `test_task({command:{action:"next",taskId}})` 领取原组结果，再决定下一步，不重发原组。`next:"recover"` 只核对原单回执。

按需要使用以下命令，每次只执行对应的一条：

```powershell
.\gxp-test.cmd task pause  --task-id $plan.taskId
.\gxp-test.cmd task resume --task-id $plan.taskId
.\gxp-test.cmd task next   --task-id $plan.taskId
.\gxp-test.cmd task retry  --task-id $plan.taskId
.\gxp-test.cmd task cancel --task-id $plan.taskId
```

- 只查看用 `status`。`next` 续接活动任务、执行器意外中断的断点，或为已修复分支安排复测。主动暂停要用 `resume`；取消不会撤销已经提交的业务操作。
- 任务 `FINISHED` 后，核实前置已恢复再用 `retry --task-id $plan.taskId --restored B4.lineage` 指定根分支。普通复测要求明确的恢复依据或已标记 `FIXED` 的问题；业务失败必须先标记 `FIXED`。实际恢复入口、样本或上游断言后，才安排受影响分支首次执行。普通复测每个分支至多一次，原单、未决写入和挂起项不重跑。补齐规划时缺失的角色、参数或授权后应重新规划。
- `pending` 或造数阶段的 `seedPending` 表示先核实原单和原回执，不能用复测代替未决结果。若遇超时，先看[异常诊断](WORKFLOW.md#排查异常与超时)。

## 按发布动作增量复测

任务 `FINISHED` 后，确认修复已发布并获准复测，可沿用原 `taskId` 指定本次变更动作码。以下两种入口任选一个，以实际动作码替换示例值：

```js
test_task({command:{action:"retry", taskId, actionCodes:["x3QippJQ", "aI0sWVQt"]}})
```

```powershell
.\gxp-test.cmd task retry --task-id $plan.taskId --action-codes x3QippJQ aI0sWVQt
```

调度器选取引用这些动作的分支、此前失败、阻塞或未验证的分支，以及依赖上述分支的下游。未受影响且有通过证据的分支沿用原尝试（报告 JSON 的 `results[].carried`）；报告时与本次实跑分开。没有动作命中就停止，不扩大到全量。`actionCodes` 与 `restored` 不能混传，CLI 同理。未决写入、挂起、显式禁止复测、仍有配置缺口或已跳过的分支不重放。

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
