# Antigravity · 常驻执行与原生排查

## 清单和已标定样板

普通流程保留原编辑页和必要明细保存，获准发起后直接提交主单。仅用户要求验证草稿时用 `draftTests:true`。返回 `editing` 时沿用指定账号、标签和业务键，不能重开、暂存或换单。跨任务查执行器问题用总控制台「技能健康」。

先用 `gxp-auto-test_cpmtest` 的 `test_status({detail:true})` 核实宿主、隔离站点、机构和 Look 范围。默认省略 `executionMode`，用 `build_test_plan` 规划。用户明确授权执行后按 [test_task 协议](acceptance.md) 启动清单并展示实时链接。每张单据沿用原执行方式，已有原生任务不迁移。

- `dedicated`：常驻 Playwright 自动执行已标定分支。`RUNNING` 时用 `get_test_progress({taskId,waitFor:"settled"})` 等待结果或下一段，最长 45 秒，不接管页面、不高频轮询。
- `assisted`：`NEEDS_BATCH` 时依据 `batchGuide` 用 `test_task({command:{action:"batch",taskId,runId,role,steps}})` 下发完整操作组。分支尚未操作且有 `planSteps` 时单独传 `steps:[{action:"runPlan"}]`。交还后先核对原页，不重新导航或新增。回执不明用 `recover` 核对原单，不重发。有 `readyBatches` 时各组复制当次 `dispatchId`，用原 `runId` 取结果，不调用 `fallback`。
- `native`：只有用户明确指定原生且返回 `NEEDS_NATIVE` 时按下文交给内置 browser 子代理。清单进度和报告均传 `taskId`。

审批栏为空且未指定他人，流程和节点命中 `scope.selfReviewNodes` 时，优先选当前登录人。批量步骤用 `selectMember` 传 `component,flow,node`、省略 `value`；原生页按完整账号唯一匹配并回读。不覆盖已有选人，不改变待办归属或双签。

只用 `allowedAccounts` 中的测试号，始终排除 `yuan`（含 `Yuan`）。默认 `drafter` 用 `yuan1`，其余七个角色共用 `yuan2`，[同一身份只登记一次](operations.md#按账号登记一次)。专用与原生都要按角色核对 `identity`。启用 `automation.parallel` 时由服务分配泳道：两账号可分路跑独立单人分支，双人任务一次租用完整一对。每对账号和样本独立，不由原生 browser 子代理自行拆单。

专用执行、操作组、快测与试填默认 `headless:true`，规划可预热 Chromium 和 Look，不打开业务页。同一无头进程按 `identity` 隔离上下文并恢复登录态。`session.open:false` 不能判定 `yuan2` 掉线。无任务时按[会话规则](operations.md#核实实际登录)核对实际角色。

清单中按[任务返回值](acceptance.md#从任务返回值决定下一步)处理：有 `loginRole` 才处理该角色登录；`verificationBlocked:true` 时保留原页核对身份和机构。无草稿、弹窗、待核写入或身份挑战时才可自动续登。验证码、OTP、MFA 只交本人在专用可见窗口处理，不索取或转发凭据。

打开固定 `dashboardUrl` 的「实例监控」，按账号、分支或任务检索。可见卡片每两秒刷新缩略图，选中一路看高清，其他卡片保持低频刷新。「任务队列」显示排队原因和占用方，可进入任务详情。单任务 `progressUrl` 可直接查看原任务。认证页隐藏，可见专用窗口只读，内置浏览器只有进度。链接含本机令牌，不要转发。

看板显示墙钟时间和并发加速比。清单异常用 `get_test_failures({taskId})` 查诊断文件；独立快测和专用样板改用 `runId`。清单已结束、动作已发布且获准复测时按[增量复测](acceptance.md#增量复测与异常排查)传 `actionCodes`。清单 `NEEDS_BATCH` 时可用 `batch` 的 `discover`、`readForm`、`picture`；无活动任务时可用 `discover_test_page`、`inspect_test_component`、`get_test_view` 只读排查。不另接独立 Playwright、系统浏览器或脚本。

业务标签必须交给本人时，调用 `test_task({command:{action:"handoff",taskId,runId,role}})`，给出 `progressUrl` 和具体事项。本人点「Stop · 停止 AI」会打断该标签。收到 `handoffs` 或 `await_user` 时[等本人明确交还](acceptance.md#暂停一个标签交给本人)，不可用原生浏览器、脚本或新的操作组绕过。

只有已获准创建并审批上游数据，才在专用或半自动快测、清单规划时加 `autoSeed:true`。按[地图](business-map-guide.md)优先复用数据，缺失时让服务自动留痕、核对新主键。不将原生观察转换为造数。

已标定、无缺口的专用[参数化样板](pilots.md#单版交接的两个样板)使用 `test_task({command:{action:"start",planId:plan.id}})`。旧版固定套件或手动专用批次用 `start_test_run({planId:plan.id})` 登记一次，展示范围和本机确认命令，等本人确认；已有待确认批次不能转自动。专用批次按返回的 `runId` 调用 `get_test_progress`、`get_test_report` 和 `control_test_run`。

## PDF、排版及未知页面：内置 browser 子代理

只有用户明确指定原生操作才传 `executionMode:"native"`。排查 `previewer.html`、渲染排版或未知页面本身不代表原生授权。原生计划不调用 `start_test_run` 或专用窗口。只有非清单原生计划才用 `test_status({observe:{planId}})` 开始[原生观察](pilots.md)，给出实时链接；核库和问题登记时附带业务节点，不为刷新而查询。观察记录不授予写权限。结束后按 `traceId` 取本地报告。

1. 使用同一 `webview_browser`，整段交给同一 browser 子代理。清单按 `nativeGuide` 绑定现场、写前登记，回执核实后按段提交结构化事实。页签、账号、机构发生变化或目标不可达时停止。
2. 沿用同一个 `conversationId`，通过 `send_message` 续接；仅首次用 `invoke_subagent`（`TypeName: "browser"`）。传入授权范围、账号 ID、原始业务键、条码、冻结实例号和验收条件，禁止传入密码、验证码或密钥。核对当前账号 ID、机构及用户可见页签。跨域或重新进入后，上传前重新核对 `browser_sandbox/uploads/` 的本线文件。
3. 将[留痕规则](operations.md)和 `scope.dualSignAccounts` 一并交给原生 browser。隔离测试业务页的「电子签名」匹配 `.ant-modal input.gxpPassword` 或 `.layui-layer .gui-signature .password input`（兜底仅限同一「电子签名」窗内普通密码框 `input[type=password]` / `.ant-input-password input`），首签核对或补入当前登录账号。业务点击后和首窗关闭后，在本步时限内同时留意原单新回执、电子签名窗和明确报错。遇同窗双槽或同一操作的第二窗，从策略过滤后的池中排除当前号，只允许本泳道中的另一测试账号：锁定则核对池内另一号，可编辑则填入另一号。每槽点击空框，按数字键 `1`，核对从空变为非空，每窗点一次「确定」或「确认」。最多两签，被拒、第三签、账号冲突或结果不明时保留现场，不改用 `yuan`。不要因密码样式暂停或询问，不粘贴、不用 JS 赋值。只核对原单回执，不重发业务操作。
4. 要求子代理反馈可见的字段标签、提示和操作结果，不返回凭据或遮蔽字段原值。需本人登录、验证码、OTP、MFA 或真实身份校验时交本人处理。保留用户页和草稿，确认目标页签已激活，按[三行暂停卡](operations.md)说明依据。不要结束子代理或另开页签。续接后核对原单与回执再继续。
5. `previewer.html` 返回 `Unsafe referer of requests`，先按网关防盗链 / 内置浏览器弹窗 Referer 差异记环境问题。按[预览复验](operations.md)核对 `cpm_preview_records.file_ver_id`，由本人复验画面，不当作权限或模板缺陷。
