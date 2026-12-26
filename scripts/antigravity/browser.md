# Antigravity · 常驻执行与原生排查

## 清单和已标定样板

先用 `gxp-auto-test_cpmtest` 的 `test_status({detail:true})` 核实宿主、隔离站点、机构和 Look 范围。默认省略 `executionMode`，用 `build_test_plan` 规划。用户明确授权执行后按 [test_task 协议](acceptance.md) 启动清单并展示实时链接。每张单据沿用原执行方式，已有原生任务不迁移。

- `dedicated`：常驻 Playwright 自动执行已标定分支。`RUNNING` 时用 `get_test_progress({taskId,waitFor:"settled"})` 等待结果或下一段，最长 45 秒，不接管页面、不高频轮询。
- `assisted`：`NEEDS_BATCH` 时依据 `batchGuide` 用 `test_task({command:{action:"batch",taskId,runId,role,steps}})` 下发完整操作组。有 `planSteps` 时单独传 `steps:[{action:"runPlan"}]`。回执不明用 `recover` 核对原单，不重发。仅在尚未绑定单据、未写入且当前分支不适用时，可用 `fallback` 说明原因转原生。
- `native`：`NEEDS_NATIVE` 时按下文交给内置 browser 子代理。清单进度和报告均传 `taskId`。

只用 `allowedAccounts` 中的测试号，始终排除 `yuan`（含 `Yuan`）。默认 `yuan1` 起草、`yuan2` 复核。已启用 `automation.parallel` 时，由服务分配泳道：两账号可分路跑独立单人分支，双人任务一次租用完整一对。每对账号和样本独立，不由原生 browser 子代理自行拆单。专用与原生都要按角色核对 `identity`。由本人在项目终端分别用 `.\gxp-test.cmd set-account --identity yuan1`、`.\gxp-test.cmd set-account --identity yuan2` 批量登记，以 `test_status({detail:true})` 的 `hasCredential` 和 `policyBlocked` 核对。服务提示 `RESTART_REQUIRED` 时先核查旧任务及回执。

专用执行、操作组、快测与试填默认 `headless:true`，规划可预热 Chromium 和 Look，不打开业务页。同一无头进程按 `identity` 隔离上下文并恢复各自的登录态；无草稿、弹窗、待核写入或身份挑战时才可重登恢复。缺凭据、验证码、OTP 或 MFA 时关闭安全可关的临时登录页，由本人用 `open_test_browser({role:"drafter",headless:false,autoLogin:false})` 交互（替换为实际角色）。不索取或转发凭据。

从 `progressUrl` 按需开启「实时画面」，按「泳道 · 账号」查看当前分支和步骤。全局仅直播所选一路，切换先停旧路，认证时隐藏，关页即退订。看板显示墙钟时间和并发加速比。异常用 `get_test_failures({taskId})` 查诊断文件；动作已发布且允许复测时用 `test_task({command:{action:"retry",taskId,actionCodes:["M7eIkGdT"]}})`。任务内使用 `batch` 的 `discover`、`readForm`、`picture`；无活动任务时可用 `discover_test_page`、`inspect_test_component`、`get_test_view` 只读排查。不另接独立 Playwright、系统浏览器或脚本。

业务标签必须交给本人时，调用 `test_task({command:{action:"handoff",taskId,runId,role}})`，给出 `progressUrl` 和具体事项。本人点「Stop · 停止 AI」会打断该标签。收到 `handoffs` 或 `await_user` 时[等本人明确交还](acceptance.md#暂停一个标签交给本人)，不可用原生浏览器、脚本或新的操作组绕过。

只有已获准创建并审批上游数据，才在专用或半自动快测、清单规划时加 `autoSeed:true`。按[地图](business-map-guide.md)优先复用数据，缺失时让服务自动留痕、核对新主键。不将原生观察转换为造数。

已标定、无缺口的专用[参数化样板](pilots.md)使用 `test_task({command:{action:"start",planId}})`。旧版固定套件或手动批次用 `start_test_run({planId})` 登记一次，展示范围和本机确认命令，等本人确认；已有待确认批次不能转自动。专用批次按返回的 `runId` 调用 `get_test_progress`、`get_test_report` 和 `control_test_run`。

## PDF、排版及未知页面：内置 browser 子代理

对 `previewer.html`、渲染排版、未知页面的独立排查，以及用户指定原生操作的场景，规划时传 `executionMode:"native"`。原生计划不调用 `start_test_run` 或专用窗口。只有非清单原生计划才用 `test_status({observe:{planId}})` 开始[原生观察](pilots.md)，给出实时链接；核库和问题登记时附带业务节点，不为刷新而查询。观察记录不授予写权限。结束后按 `traceId` 取本地报告。

1. 使用同一 `webview_browser`，整段交给同一 browser 子代理。清单按 `nativeGuide` 绑定现场、写前登记，回执核实后按段提交结构化事实。页签、账号、机构发生变化或目标不可达时停止。
2. 沿用同一个 `conversationId`，通过 `send_message` 续接；仅首次用 `invoke_subagent`（`TypeName: "browser"`）。传入授权范围、账号 ID、原始业务键、条码、冻结实例号和验收条件，禁止传入密码、验证码或密钥。核对当前账号 ID、机构及用户可见页签。跨域或重新进入后，上传前重新核对 `browser_sandbox/uploads/` 的本线文件。
3. 将[留痕规则](operations.md)和 `scope.dualSignAccounts` 一并交给原生 browser。隔离测试业务页的「电子签名」匹配 `.ant-modal input.gxpPassword` 或 `.layui-layer .gui-signature .password input`（兜底仅限同一「电子签名」窗内普通密码框 `input[type=password]` / `.ant-input-password input`），首签核对或补入当前登录账号。遇同窗双槽或首窗关闭后约 500 ms 内的第二窗，从策略过滤后的池中排除当前号，只允许本泳道中的另一测试账号：锁定则核对池内另一号，可编辑则填入另一号。每槽点击空框，按数字键 `1`，核对从空变为非空，每窗点一次「确定」或「确认」。最多两签，被拒、第三签、账号冲突或结果不明时保留现场，不改用 `yuan`。不要因密码样式暂停或询问，不粘贴、不用 JS 赋值。只核对原单回执，不重发业务操作。
4. 要求子代理反馈可见的字段标签、提示和操作结果，不返回凭据或遮蔽字段原值。需本人登录、验证码、OTP、MFA 或真实身份校验时交本人处理。保留用户页和草稿，确认目标页签已激活，按[三行暂停卡](operations.md)说明依据。不要结束子代理或另开页签。续接后核对原单与回执再继续。
5. `previewer.html` 返回 `Unsafe referer of requests`，先按网关防盗链 / 内置浏览器弹窗 Referer 差异记环境问题。按[预览复验](operations.md)核对 `cpm_preview_records.file_ver_id`，由本人复验画面，不当作权限或模板缺陷。
