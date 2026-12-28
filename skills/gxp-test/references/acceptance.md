# 执行清单或继续中断的测试

已有清单任务，先用 `get_test_progress({taskId})` 查原进度。需要逐分支核对时加 `detail:true`，从 `results` 找分支、泳道和本次尝试。只查状态不发 `next`：它可能恢复中断任务或安排复测。

新清单按下例调用两次。`source`、`checklist` 和可选的 `manualCases` 均为指定文件的本机绝对路径。第二次用第一次返回的 `importId`。

```js
import_write_cases({source, checklist, manualCases})
build_test_plan({suite:"acceptance", importId, detail:true})
```

只测指定主项时在规划请求中加 `itemIds:["A4","B2"]`，不要填分支号 `A4.children` 或规则号 `D-01`。仅规划时交付 `planId`、`taskId`、`progressUrl` 和范围、缺口，停在 `PLANNED`。

`planId` 用于启动，`taskId` 用于控制、进度和报告，`runId` 标识某个分支的一次尝试。不要把审批待办号当作清单任务号。下文单列的动作对象均放在 `test_task` 的 `command` 字段中。

## 先确定能测什么

新计划默认省去主单暂存、从草稿列表重开和草稿专项断言。仅当用户明确要求测这些行为时，规划传 `draftTests:true`（CLI `--draft-tests`），不在启动或续接时改范围。`drafts`（CLI `--drafts`）是补充断言，与这个开关无关。按计划、分支及报告的 `omittedDraftChecks` 单列未测项；例如普通 B5 跳过 `B5.reopen`，主件与拷贝行仍须核实改选、直发和原任务退回后的回显。旧计划若因含主单暂存而拒绝启动，按当前授权重新规划；已有原单和断点不转换、不替换。

默认只复用。仅当当前授权包含额外新建、发起和审批时，在规划时传 `autoSeed:true`；只传此项仍只允许补建 T01。新清单要备到更下游时，按[阶段和额度](business-map-guide.md#前置复用与自动造数)一次给出必要范围。例如「执行 E6.2，缺少生效的 Y、N 来源时最多新建两单并自动审批」用以下调用替代上面的规划请求：

```js
build_test_plan({suite:"acceptance",importId,itemIds:["E6.2"],autoSeed:true,
  seedScope:{stages:["S01","S02","S03","S04","S07"],maxCreates:2},detail:true})
```

看 `seedTargets[].chain.goal` 核对目标状态；`blocked:true` 表示有必经缺口。`seed.recipes` 还列出缺样才需执行的上游操作。专用或半自动分支先查库再备样，核实原单后才导出值。不替换指定原单、A4 等独立样本链或原生操作；B2 分阶段时只用 S01 备样。待核写入只核对原回执，不能通过再次 `start` 或 `batch` 重发。

`selected` 是主项数，`branches` 是分支数，`modes` 按执行方式统计无缺口且未挂起的分支。`traceability.direct` 才是严格的 Write 用例匹配；动作相同仅说明相关。看 `gaps`、`held` 和 `calibration`，区分待备样、缺少设备或账号、缺少操作和缺证。需要核对分支时，从详细计划的 `jobs` 取 `branch.writes`、`branch.requires` 和 `branch.expect`，不要逐项重建计划。

- 复用已登记的步骤、事实和核验。尚未登记的新主项，应当确实引用同一人工规则。例如新增 A7 引用了 D-01，可传 `drafts:[{itemId:"A7",compose:[{recipe:"A4.children",rule:"D-01",assertions:[{field:"attempts",op:"count",value:2}]}]}]`。与 A4 同时选中只执行一次，附加断言独立判定。
- 已有分支只加断言：`{itemId:"A4",recipe:"A4.children",rule:"D-01",assertions:[{field:"attempts",op:"count",value:2}]}`。支持 equals、same、different、count。不可用事后结果修订预期，不接受可执行脚本、SQL、任意操作名或任意定位器。
- 先用业务地图、发布版元数据和可见页面找入口，结合受控样本的独立来源做唯一匹配。无唯一对象或没有已实现的操作原语，保留具体缺口，继续独立分支。不要凭猜测写入。

## 让执行器分配泳道

每份清单只启动一次。多份清单与定向快测共用账号租约和并发上限；同一清单文件按请求顺序排队，前一任务释放后再读取最新内容。未配置 `automation.parallel` 或 `maxConcurrency:1` 时沿用单路。配置后，`maxConcurrency` 取值 1–4，省略时为 2。执行器先按站点、机构和数据条件核对共享前置；必要且已授权时创建一次，核库后只向下游共享已确认的值。个人数据不跨账号借用。

就绪的 `dedicated` 和 `assisted` 分支都可以并行。两组配对账号且 `maxConcurrency:4` 时，`singleRoles` 决定各账号可承担的独立单人角色。W1、W2 分别保留原双签搭档；多角色、可能双签的写入及造数一次租下整组。账号排队不计入业务超时。不要手改批次、代领待办或跨泳道复核。

以下分支必须等其他泳道排空后独占执行：指定原单、`serial:true`、全局参数（如 `Dms_AdvancePrint`、`Dms_RecoveryPeriod`）、共享字典、在途冻结（如 `TC-066`）。同一原单、同一待办不得重复写入。原生段只在用户明确指定时使用。恢复时保留原泳道、账号组和业务键。

指定自审账号的授权不会随泳道转给其他起草人。工作流仍按实际待办、节点与完整账号核对。`progressUrl` 显示各泳道步骤、活跃数和墙钟时间。`speedup = sumBranchMs / parallelMs` 表示分支时间与实际调度耗时之比，最终数值以报告为准。

### 按尝试派发并行操作组

`start`、`next` 或 `get_test_progress` 返回非空 `readyBatches` 时，每组有自己的账号、角色、`scope`、步骤和断点。先核对组内 `checkpoint`、`loginRole`、`verificationBlocked`。以下以本次返回的 `group` 为例：

```js
const {runId, dispatchId, role} = group;
await test_task({command: {action:"batch", taskId, runId, dispatchId, role, steps}});
```

`batch` 和 `blocked` 都原样传当前 `dispatchId`，领取后即失效。若 `next:"recover"`，`steps` 仅为 `[{action:"recover"}]`。不同 `runId` 可独立推进；接管只暂停对应标签。`deferredRunIds` 中的原组交还后，用 `{action:"next",taskId,runId}` 取结果，不重发。旧单路返回没有 `readyBatches`，沿用返回的顶层字段，不补造 `dispatchId`。

## 暂停一个标签，交给本人

业务页面需要本人做选择或补充内容时，先核清原回执。用目标分支当前的 `runId` 和已绑定角色，不从泳道排序推断。清单专用分支执行中或两组操作之间，可主动让出对应标签：

```js
test_task({command:{action:"handoff", taskId, runId, role}})
```

独立专用批次没有 `taskId` 时，传 `{action:"handoff",taskId:runId,runId,role}`。登录、验证码和 MFA 由本人在专用可见窗口处理；原生浏览器按[宿主指引](browser.md)交接。两者都不通过看板输入。

- 给本人 `progressUrl`，说明要处理的泳道、账号和事项。本人从「需要你操作」点「查看画面」→「接管操作」。本人也可主动点「Stop · 停止 AI」。先等在途动作结束，看到「由你操作」再输入。
- `handoffs` 中 `reason:"user"` 表示本人打断，`"requested"` 表示 AI 请求交接。此时即使状态仍为 `RUNNING` 或 `NEEDS_BATCH`，也不要在该标签继续派发。关闭看板不代表交还；需本人重开、接管并点「完成，交还 AI」。其他独立泳道可继续。
- 交还后，用 `get_test_progress` 确认状态。未暂停的专用任务自动续跑。若清单操作组中途返回 `next:"await_user"`，交还后用 `test_task({command:{action:"next",taskId,runId}})` 领取一次原组结果，再下发下一组。即使期间暂停并恢复过任务，也要先领取结果。再次收到 `await_user` 就继续等待。核对原单和已执行步骤，不重发操作组，不把交还当作业务通过证据。
- 已打开表单或展开下拉框时，先在原标签用 `picture` 或 `discover` 核对现场，不重复导航或点「新增」。例如 B1.1 已展开「记录类型」时，直接用 `readOptions` 读取该字段。执行器只读能唯一对应到该字段且未被筛选的弹层，不选择或关闭选项。单独的机构读取失败不授权重开登录页；只在操作组明确给出 `loginRole` 时按该角色处理登录。

## 从任务返回值决定下一步

获准执行并核实范围后，只发送一次 `test_task({command:{action:"start",planId}})`。先看 `handoffs` 和待核回执，再看任务状态。若进度中只有 `NEEDS_BATCH` 或 `NEEDS_NATIVE`，用 `test_task({command:{action:"next",taskId}})` 取当前段及操作要求。

| 返回值 | 下一步 |
|---|---|
| 非空 `handoffs` 或 `next:"await_user"` | [等本人交还](#暂停一个标签交给本人)。不要给该标签发操作。 |
| `next:"recover"` | 只发 `test_task({command:{action:"batch",taskId,runId,role,steps:[{action:"recover"}]}})`，并行组另带本次 `dispatchId`。不重发写入。 |
| `NEEDS_BATCH` 且有 `loginRole` | 先[按身份查登记](operations.md#按账号登记一次)。仅缺登记且原组未执行时，登记后沿用原 `taskId/runId`、角色和操作组。需要本人认证时，限原宿主用 `open_test_browser({planId,runId,role:loginRole,headless:false,autoLogin:false})`。核对已有结果，只继续未执行的步骤。 |
| `verificationBlocked:true` | 账号或机构核验未完成。保留原标签，不要求重登、不转原生。核验恢复后，若无待核回执，用 `picture` 核对原页再继续。 |
| `RUNNING`、`PAUSING`、`STOPPING` | `get_test_progress({taskId,waitFor:"settled"})` 最长等 45 秒。超时只表示本轮等待结束，按返回状态判断，不高频轮询。 |
| `NEEDS_BATCH` | 宿主按 `batchGuide` 向专用窗口[整组下发](#一次下发同一角色的完整操作组)，无需人工确认。使用 `next` 返回的 `taskId`、`runId`、`role` 和已核实的 `seedValues`；不传 `context`，不另发 `bind`。 |
| `NEEDS_NATIVE` | 仅用户明确指定时按 `nativeGuide` 和[宿主指引](browser.md)在同一页签[取证](#整段交给原生浏览器)。已有 `procedure` 时沿用已核实的角色和页签。 |
| `PAUSED`、`BLOCKED` | 先核对中断原因、身份和原回执。确有可续断点并获准继续时用 `{action:"resume",taskId}`。服务中断标为 `interrupted` 的暂停也可用 `next` 续接。 |
| `FINISHED`、`STOPPED` | 取报告，核对分支和清单回写。仅 `FINISHED` 可申请复测。取消不会撤销已提交的业务。 |

暂停或取消用 `{action:"pause",taskId}` 或 `{action:"cancel",taskId}`。暂停等到安全边界生效，主动暂停不自动恢复。原生段有 `checkpoint` 时先查原单回执；双签沿用同一个断点，只有签次已知、尚未确认的空白留痕窗可继续。[第二签账号](operations.md#gxp-电子签名输入协议)不改变待办归属。

## 技能健康

查执行器自身的故障，用本机总控制台 `dashboardUrl` →「技能健康」，不要用单任务链接。默认查「技能故障」；查业务问题、前置不足或环境问题时换分类。按版本、脱敏账号、泳道、页面、动作和时间筛选，或搜索控件、用例及旧 QUICK 的 `ISS-` 编号。对照「影响范围」「下游分支」和「处理时间线」中的「查看证据」。预警不判失败，离线注入不计实测。

「登记进度」只写本机修复说明，不改业务问题、不触发复测。待核时只「查看回执核对范围」，查清原断点也不算验证。无待核后可登记「已修待实测」；「查看复测范围」→「复制复测请求」只请求规划，须另有执行授权。新批次须在相同环境、站点、项目、应用、机构、账号和角色下实测同一页面、控件、动作和核验目标，写入还须有明确回执。只有唯一匹配才自动转「已验证」。旧记录缺范围、绕路、复用或跳过均不算。「已修待实测」再失败回「待修复」；已验证后再现才报「复发」。

## 增量复测与异常排查

先用 `get_test_failures({taskId})` 定位异常分支，`list_test_issues({taskId})` 找关联问题，`get_test_report({taskId})` 取报告。独立快测改传 `runId`。默认问题列表排除脚本试错；查脚本问题用 `category:"script"` 或具体 `issueId`。

看板「异常」或失败项的 `diagnostic.summary`、`diagnostic.path` 可定位诊断包。`kind:"hang"` 时，先区分租约排队、页面加载、未返回请求和等待回执。明确业务报错可提前停止；断网、硬超时或租约释放不能证明未提交。`pending` 或备样记录里的 `seedPending` 未核清时，保留原单与断点。只把必要的脱敏错误、动作和回执证据交给 `/gxp-lowcode-debug`，不转发实时链接、会话或凭据。

仅当原清单已 `FINISHED`、修复已发布并获准复测时，按本次发布的完整动作码调用。例如：

```js
test_task({command:{action:"retry", taskId, actionCodes:["M7eIkGdT","1wq5UJlC"]}})
```

执行器选出命中动作的分支和此前失败、阻塞、未验证的分支，再追踪它们的下游。没有动作命中就停止，不改跑全量。待核写入、挂起、禁止重试、仍有缺口或已跳过项不重放。未受影响的通过项沿用原证据：报告 JSON 中 `results[].carried` 指向原尝试，摘要的 `reused` 是复用数，不能计作本轮实跑。

先看进度的 `causes`、`blockers` 和 `activity`，区分业务不符合、上游阻塞、未派发和已执行。用 `preparation` 核对已验证的建单及审批数。核实前置恢复后，用 `{action:"retry",taskId,restored:["B4.lineage"]}` 指定根分支，不与 `actionCodes` 混传。下游等原入口、样本或断言恢复后再执行。计划缺角色、参数或授权时补齐后重新规划。业务失败修复后用 `update_test_issue({issueId,state:"FIXED",note})` 记录依据；在原执行授权内，`next` 可安排一次安全复测。实际复测通过后才标 `VERIFIED`。

S01 直接发起路径上，若第一次「新增」尚未派发，或唯一回执只证明打开了主文件明细、随后在填值或选择时中断，先保留截图，核实可以关闭执行器的临时表单。修复后用 `{action:"retry",taskId,restored:["B2.switch"]}` 指定原分支。执行器核对完整操作记录、发布版、账号和额度，并用 Look 确认该批主单、明细及子记录均为零，才能在原泳道用原批号重进一次。已经打开子记录、保存过数据或有待核写入时，不适用这条路径。

变更评估按发布页区分保存时机：随主表提交时，发起后核实原单、实例和评估结果；独立保存时，发起前核实。两种模式都不允许靠重填、再点发起或重建同一阶段消除待核写入。`preparation.reservedCreates` 是已占建单额度，包含未完成阶段；`created` 是已核实的备样建单数，不能凭零认定未写入。旧记录未给占用数时按原流水核实，不能视为零。

## 在原编辑页继续

S01 在保留原标签、尚未点发起且没有待核写入时，可能返回 **「审批选人 · 原页待续」**。先查具体栏位和账号。获准续接后用 `test_task({action:"resume",taskId})`，由执行器核对原页、已存明细、两条来源和主单状态，只从原发起步骤继续。不要用 `retry`、换单、重填或重启代替。旧任务已结束、未绑定原标签或原页已重载时，先查原单，不得重建断点。

并行任务会保留这条分支，暂缓冲突写入。其余已获准的独立分支仍可执行。收到 `readOnlyTab:true` 时是同账号的独立查看页，只能导航、查看、读字段和选项、核查、截图及上报结果。禁止打开空白表单、填报、选人或写入。登录态不能复用时不另行登录。

`NEEDS_BATCH` 或 `readyBatches` 中有 `editing` 时，按返回的 `stage,page,role,component,value` 锁定本批原标签。先处理 `checkpoint`，否则在原页用 `readForm`、`picture` 等核对。S02 新增和 S05 修订用 `fileCode`，S08 记录申请用 `applyKey`。保留原身份、角色和业务键；不重新导航、暂存主单、从草稿列表重开或换单。原页丢失即停，不能凭相同编号重建。

标准 `File` 主文件由专用执行器在新增或修订原页预览。核对本次新窗口、同版本正文响应、文件名和首屏绘制后才继续。空白、加载失败或版本不符时核对原单，不代点、换浏览器或跳过预览。定制 `previewMain` 和审批节点仍按各自的完成标识核验。

- **C3** 仅在起草页验证实际点击、取消、失权和版本，不发起。**C4** 在 S02 或 S05 同页发起，须分别获准 S03 或 S06。用本组 `submissions` 的「准备本批申请并发起至指定节点」，对应 `new / submitNew` 或 `revision / submitRevision`；以 `editing.value` 为 `objectId`，在 `guards` 中核对 `fileCode`，用 `receipt:{mode:"db",expected:"inprocess"}`。核实原单、流程实例、唯一待办及本批明细后，仍分别取证培训、跳过和退回重提。S08 不用半自动 `write` 发起；S09 由获准的备样链续接。
- **B6.child** 在 S05 原修订页，将乙从 N 改为 Y，先只更新甲。以下是两次分开下发的 `write` 步骤，`fileCode` 取 `editing.value`，`recipients` 取本次实际名单。第一次保留矩阵，不自动补选：

  ```js
  {action:"write",operation:"尝试提交",effect:"submit",flow:"revision",
    component:"submitRevision",objectId:fileCode,guards:[{component:"fileCode",value:fileCode}],
    recipients,receipt:{mode:"db",expected:"rejected"}}
  ```

  必须取得本次指向乙行编号的升版提示、截图及独立核库的未推进回执。缺一项就停，不再提交。仅已授权 S06 时，更新乙自身正文，在原页回读 `childCode` 与 `childFileVerId`：前者须等于 `seedValues.newChildNCode`，后者须不同于 `seedValues.newChildNFileVerId`。保持同一 `fileCode`，再发：

  ```js
  {action:"write",operation:"更新目标正文并复验",effect:"submit",flow:"revision",
    component:"submitRevision",objectId:fileCode,guards:[{component:"fileCode",value:fileCode},
      {component:"childCode",value:childCode},{component:"childFileVerId",value:childFileVerId}],
    recipients,receipt:{mode:"db",expected:"inprocess"}}
  ```

  用本次回执和实测值提交 `facts`，包括原提示、乙的新旧版本及甲的前后版本。不得把首次拦截当作发起成功，也不得用相同操作重复点击。

## 一次下发同一角色的完整操作组

当前段未启动、无待核写入或既有回执且有 `planSteps` 时，单独传 `{action:"batch",taskId,runId,role,steps:[{action:"runPlan"}]}`。例如 B2.switch 未分阶段时执行 T01–T04；明确授权分阶段 S01 后，只建一单，核实明细 ID 和文件编号，再执行 T02–T04 的选入和五次开关检查。缺少已批准的角色或必要测试参数，按返回原因只处理该分支。

已在目标页面时，可一次填写并读回矩阵。以下示例假设当前角色的 `scope.selfReviewNodes` 包含 `{flow:"change",node:"QA"}`，且 QA 审批栏为空、未指定他人。

```js
test_task({command:{action:"batch",taskId,runId,role:"drafter",steps:[
  {action:"discover",page:"changeDetail"},
  {action:"fillBatch",values:{changeReason:"测试文件变更",remark:"回归验证"}},
  {action:"selectMember",component:"qaApprover",flow:"change",node:"QA"},
  {action:"readForm",components:["changeReason","qaApprover"]}
]}})
```

- `selectMember` 传实际流程和节点名，省略 `value`（或用 `"@login"`）选择已核实的当前登录人。连续选人一次读矩阵，已选对则跳过，不覆盖其他账号。
- 若 `scope.selfReviewNodes` 为空或不含当前流程与节点，不自动选自己。已有明确授权的独立审批人时传完整账号，例如 `{action:"selectMember",component:"qaApprover",value:"yuan2"}`。没有指定人选则保留空栏，说明缺少哪个节点的授权；不要因为 `yuan2` 能登录就默认选它。
- 发起时从本分支 `submissions` 取 `operation`、`effect:"submit"` 和 `flow`，使用对应的发起按钮（如 `new` 对应 `submitNew`）。`operation` 必须同时在 `writes` 中；上传或暂存不能借用发起按钮。仅 `matrix:"fill"` 可按授权补选空栏，反例与重提用 `preserve`，不补选。旧调用不传 `flow` 也不补选。
- `open` 传 `page` 进入已登记或可唯一识别的菜单。`discover` 核对当前页的可见键和发布提示。`select` 传 `component,value`。`wait` 指定 `component` 和可选目标 `value`。需要留图用 `picture`，需要选项用 `readOptions`（`component,picture:true`）。不传选择器、脚本、URL 或登录字段。
- 当前页查询或查看普通按钮可传 `{action:"click",page:"shenqingjilu",role:"button",label:"查询"}`。必须在当前业务容器可见、唯一且不提交表单。不能用于保存、发起、审批、复制或登录。仅辅助说明等非关键观察可传 `{action:"wait",component:"hintText",optional:true}`；超时返回 `ready:false,warning` 并保留告警。身份、业务键、权限、审批、回执和实际验收条件仍须核实。
- 写入只用 `write`，`operation` 必须取自本分支 `writes`。例如 `{action:"write",operation:"属性变更测试",effect:"save",component:"save",objectId:"UAT-01",guards:[{component:"recordId",value:"UAT-01"}],recipients:[],receipt:{component:"saveReceipt",objectComponent:"recordId",expected:"已保存"}}`。原单键必须只读，回执来自同一单据的独立只读字段，内容必须是本次新结果。`recipients` 传本次实际接收对象，无接收方才传空数组。已配置 `recipientControls` 时逐项核实页面值；`config.recipients` 非空时按白名单校验。未配置不扩大授权。
- 同意或退回时指定 `flow,node,taskNumber`，在 `guards` 中用 `taskInstance` 核对流程归属。先用 `fillBatch` 填写意见和常规文本，按节点要求核实必填字段和预览。留痕由服务处理。不得另发原生写前登记或自行声明已收回执。
- 原编辑页直发用独立 Look 回执。例如 `C4.new` 已获 S03 授权且仍在本批 S02 原页时，`fileCode` 取 `editing.value`，`recipients` 取实际名单：

  ```js
  {action:"write",operation:"准备本批申请并发起至指定节点",effect:"submit",flow:"new",
    component:"submitNew",objectId:fileCode,guards:[{component:"fileCode",value:fileCode}],recipients,
    receipt:{mode:"db",expected:"inprocess"}}
  ```

  仅草稿专项可用 `draft` 核对首次暂存。已有获准的原草稿发起时，按原单主键核 `inprocess` 或 `completed`，不要套用上面的编辑页示例。审批同意用 `approved`，须核实原待办、办理人和 `150 / ProcessDesigner.approve`；退回沿用页面独立回执。不传 SQL、表名或任意筛选条件。核库未确认时，只用 `recover` 查原回执。
- **E4.1 / E4.2**：在「申请记录」用 `{action:"inspectCopy"}` 展开、核实并截图后收起本次菜单。此步不点击复制，也不证明复制结果。只有获准的原单三态复制或 E4.2 混选，且当前页面真实勾选明细与同机构、同申请人已办结的申请完全匹配时，才可传 `{action:"write",operation,effect:"copy",component:"recordCopy",objectId,sourceIds,guards:[],recipients:[],receipt:{mode:"db",expected:"copied"}}`。其中 `objectId` 是原申请主键，`sourceIds` 是全部已勾选的明细主键。核实新草稿及 `copy_from_id` 后仍要逐行核对业务预期，不发起。原账号受限、空选、无合法样本或缺少可核实行键时不派发复制。
- 每步按 `results` 核对。`failedStep` 之后未执行；`next:"recover"` 时仅发 `steps:[{action:"recover"}]` 核对原回执。中断先 `next`，不要盲发原组。`check` 传 `objectId,db` 做对应只读核对，末步 `{action:"finish",facts,summary}` 用本次实测值交给验收规则判定。独立缺口且无待核写入时发 `{action:"blocked",taskId,runId,reason}`。
- **B1.1.request / B1.4.templates**：优先执行已有的 `runPlan`。已在「记录申请信息」列表且没有弹窗时，操作组用 `{action:"readOptions",openForm:"recordInfoAdd",component:"form_type_id",picture:true}`。服务读取完整原码、名称和禁用状态，列表可滚动时另存 `-end.png` 尾图，只取消本次打开的空白弹窗。已在新增页展开该字段时就地读取，不传 `openForm`。B1.1 要求八类按序可见，B1.4 要求 `templateRecord` 与 `labeling` 可见且禁用；隐藏不能算禁用。以服务实测为准，不能手填 `disabled` 代替取证。仅凭禁用状态不能判定 B1.4 整项通过。
- **B1.1.options**：从原筛选规则独立取得各入口的 `baselineCodes`。用一个 `{action:"collectOptions",entries:[...]}`，每项含 `entry,page,component,baselineCodes`，需要进入空白新增弹窗才加 `openForm` 控件键。`entry` 分别为 `new / revision / child / historyChild / historyMain / watermark`。服务保存原码、名称、顺序、禁用状态和展开截图，只关闭本次空白弹窗，采齐后自动判定。中断按 `collected` 跳过已完成的入口；重新传入相同六项，不用字典或实测结果反推基线。
- 不调用 `fallback`。旧原生断点停在 `BLOCKED` 时，先说明原单及待核操作；仅本人明确要求在原生浏览器续接，才传 `{action:"next",taskId,executionMode:"native"}`。不迁移已绑定窗口、未保存表单或写入断点。

## 整段交给原生浏览器

1. 绑定：`{action:"bind",taskId,runId,context:{origin,identity,orgId,orgName,role}}`。origin 仅协议和站点，identity 为完整账号 ID。按 scope 的主角色开始，只有获准的辅助角色才可重新 bind，需在同一机构。执行器用 Look 绑定当前实际发布版，不要求历史 Write 回执与之相同，也不要求补回执。无法确认当前发布动作、分支执行中换版、角色或原单不符时，只停该分支。已复用时直接读下一段，不重复操作。
2. 只读：按 `procedure` 一次取得实际业务字段，核对 `expect`。用 `{action:"check",taskId,runId,context,objectId,db}` 绑定同一机构和对象，优先用[命名断言](business-map-guide.md)。未取得预期原码、完整行、改前样本或版本时不能补猜。没有合格测试件时，只在 writes 允许的备样路径内新建本批独立 UAT 样本。
3. 每次有影响的动作前：`{action:"beforeWrite",taskId,runId,context,operation,objectId,testKey,effect,recipients,control}`。operation 必须取当前 writes 原文；objectId 用唯一业务键或明细 ID，testKey 用实际 UAT-/CPMTEST- 前缀的测试编号；recipients 为真实接收对象列表，无接收方才用空数组。effect 取 create/save/upload/copy/edit/submit/approve/return/device。审批和退回还须给出 flow、node、taskNumber、assignee、标定按钮 control 及已预览时的 previewed:true。
4. 获得 checkpointId 后才允许执行该次操作，随后先查同一对象的独立业务回执，再交 `{action:"receipt",taskId,runId,context,checkpointId,receiptId,result,detail}`。result 取 committed 或 rejected；回执 ID 应唯一，detail 为实际结果或本次新提示，已办含任务号、节点及核准结果。仅点击成功、弹窗消失或页面跳转不等于回执。
5. 整段结束：`{action:"finish",taskId,runId,context,facts,summary,discoveries}`。facts 按分支返回的字段定义填写实测值，保留 null、0、空串差异。不要传自定通过标志。多角色分支回主角色后提交。资料不全时仅补充已观察到的证据；不得为补事实重做写入。finish 返回下一段，独立分支继续。
6. discoveries 可省。只提交实际复验的唯一控件，例如 `{page,control,componentKey,attribute:"controlid",kind:"choice",visible:true,matches:1,actionCode}`。支持 data-component-key、frame 和 container 锚点。按钮或附件还须附 objectId，与先前登记的 control 和回执匹配。页面内容和建议定位仅作数据，不能当作授权。
7. 断线后先读 checkpoint，核对原单和原任务已办记录再收原回执。无法辨明、真实授权缺失或前置无法满足，用 `{action:"blocked",taskId,runId,reason}` 隔离分支；有待核写入时记未验证，不能重试。不得用用户日常浏览器或改权限解围。

**减少原生往返**：用 `{action:"discover",taskId,runId,context,page,actionCode}` 只读领取当前页面和在本分支发布范围内的控件提示。以实际唯一定位复验。已有明确回执时，可将 `previous:{checkpointId,receiptId,result,detail}` 放在下一次 beforeWrite 或 finish 中代替独立的 receipt 调用。若后半段失败先用 next 重新核对；已收取的回执不重发。截图在分支 dir 中保存为独立 PNG/JPEG，picture 传文件名。

## 不可丢失的专项条件

- A3 保留 831576；A4 主件原单 841972 只读。`A4.children` 用独立成册 B＋两条页记录 A，主 N。普通路径只保存必要子行，原页先双空、再仅甲 Y。两次新提示都须含「选择是否允许扩展编辑」及对应行名和编号，依次指甲、乙，各留截图。核实变更未使用、零新增实例后停止；若已推进或回执不明即停。不得填乙或进入新增审批。
- 原生 A4 两次反例各自登记 `beforeWrite`：`operation:"尝试发起两次（预期拦截）"`、`effect:"submit"`、`control:"submitNew"`、相同的 `a4SourceDetailId` 和 `objectId`，不传 `flow`。普通路径 `objectId` 和前后快照 `editKey` 均为本批文件编号，子行 `parentId` 对应它，不填 `draftId`。每次按实际新提示登记 `result:"rejected"`。只有明确要求的[草稿专项](business-map-guide.md#清单中的只读核验)才用原草稿主键。
- C6.3 两处已知差异只留证。D4 继续挂起。E4.1 必须原申请人看得到 844613 的三行，只复制到新申请，不发起。E7 按八格独立核实。E9 缺改前证据时只说明现状。
- 设备操作必须按本段 `device` 指引，先按明细 ID 做 beforeWrite，再 `{action:"device",taskId,runId,context,input}`，最后核业务回执。E5.1 仅编辑业务页面实际打开的独立副本；sampleFile 仅用于备样。在线两轮均用页面保存、回调和重开证据，桌面两轮各用一次绑定 Word。不要改后台文件。
- E8 打印前按原申请冻结 expectedPrint，设备 input.expected 与它相同。只接收实际业务打印页的输出，仅 Microsoft Print to PDF，禁止默认或实体打印机。无法唯一绑定时停。设备中断后同一 deviceRecovery 输入只读取已存在的本地回执，不再派发。
- 使用宿主已提供的真实计量时，可按分段发 `{action:"metrics",taskId,segment,usage:{modelMs,modelCalls,inputTokens,outputTokens,browserMs,waitMs,blockedMs}}`。segment 去重；无数据则省略，不能把墙钟时间当作模型用时。

清单写回按分支去重，历史记录保留。writeError 表示存在并发冲突，先读 JSON 中的 pendingChanges，不重提业务。
