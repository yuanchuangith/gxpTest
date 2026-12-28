# Codex · 一张单据只走一种执行方式

## 清单与已标定样板：整段交付

用户要求执行后，清单使用 [test_task 协议](acceptance.md)。默认省略 `executionMode`：已标定分支由常驻 Playwright 执行；可动态识别的分支按 `NEEDS_BATCH` 成组下发；并行组按原 `runId` 和当次 `dispatchId` 领取。只有用户明确指定原生浏览器才按 `NEEDS_NATIVE` 使用 IAB。沿用已有任务返回的模式，不把进行中的原生单据迁到专用窗口。

专用执行器默认 `headless:true`。规划可预热 Chromium 和 Look，不打开业务页、不登录。默认 `drafter` 用 `yuan1`，其余七个角色共用 `yuan2`，同一身份只登记一次。重启后可恢复登录态；`session.open:false` 不能判定 `yuan2` 掉线。无任务时按[会话规则](operations.md#核实实际登录)核对实际角色。

清单中按[任务返回值](acceptance.md#从任务返回值决定下一步)处理：有 `loginRole` 才处理该角色登录；`verificationBlocked:true` 时保留原页核对身份和机构。仅在没有草稿、弹窗、身份挑战及待核写入时才可自动续登。验证码、OTP、MFA 只交本人在专用可见窗口处理。

打开固定 `dashboardUrl` 的「实例监控」，按账号、分支或任务检索。可见卡片每两秒刷新缩略图，选中一路看高清，其他卡片保持低频刷新。「任务队列」显示排队原因和占用方，可进入任务详情。单任务 `progressUrl` 可直接查看原任务。认证页隐藏，可见专用窗口只读，内置浏览器只有进度。链接含本机令牌，不要转发。

看板显示墙钟耗时、分支累计耗时、加速比和异常诊断。清单 `NEEDS_BATCH` 时可用 `batch` 的 `discover`、`readForm` 或 `picture`；无活动任务时可用 `discover_test_page`、`inspect_test_component` 或 `get_test_view`（脱敏快照链接 90 秒有效）。不要调用独立 Playwright MCP、`quick_browser_batch`、`run_test_cases` 或另写脚本。

业务标签必须交给本人时，调用 `test_task({command:{action:"handoff",taskId,runId,role}})`，给出 `progressUrl` 和具体事项。本人点「Stop · 停止 AI」会打断该标签。收到 `handoffs` 或 `await_user` 时[等本人明确交还](acceptance.md#暂停一个标签交给本人)，不可用原生浏览器、脚本或新的操作组绕过。

`test_status({detail:true})` 返回的 `automation.allowedAccounts` 和 `automation.excludedAccounts` 对专用和原生路径同时生效。始终排除 `yuan`。启用 `automation.parallel` 后，两个账号可分路执行独立只读快测；双签须整组租用，四个账号可按两组独立授权并发。见[泳道分配](acceptance.md#让执行器分配泳道)和[账号登记](operations.md#会话与选人)。

标定齐全、无缺口的[专用参数化样板](pilots.md#单版交接的两个样板)用 `test_task({command:{action:"start",planId:plan.id}})`，用返回的 `runId` 获取进度与报告，暂停与续跑用 `control_test_run`。

## 手动批次与旧版固定套件

1. `test_status({detail:true})` 核对宿主 `codex`、项目和站点。导入指定交接，用 `build_test_plan` 规划。核对 `executionMode` 和 `gaps`，缺口未清不启动。专用批次使用项目常驻 Playwright，不调用独立 Playwright MCP、CDP 或另写脚本。
2. 仅执行时按需用 `open_test_browser` 打开或复用专用测试窗口。切换页面前确认没有未保存内容。新手动批次用 `start_test_run({planId:plan.id})` 登记一次；已有 `runId` 时不重复登记。给用户展示范围、确认命令、实时链接。明确要求覆盖业务留痕时，确认命令追加 `--audit-prompt`，由本人在终端不回显输入。不得把值放入工具参数。
3. 本人核准后执行器自动推进；不逐字段下令、索取 DOM 或另开浏览器。需要阶段回报时用 `get_test_progress({runId,waitFor:"settled"})` 等待终态或阻塞，最多 45 秒；`submitted` 等待发起回执。超时不是失败，不循环查询。结束用 `get_test_report`。暂停、继续、取消使用 `control_test_run`。待核写入先核原件；不重复提交。

## 内置探索：IAB

仅用户明确要求内置浏览器时规划 `executionMode:"native"`。排查 `previewer.html`、PDF、排版或未知页面本身不代表原生授权。仅处理已匹配、独立且已授权的用例。清单按当前任务的 `NEEDS_NATIVE` 续接；非清单计划才用 `test_status({observe:{planId}})` 开始独立观察，用已有核库或台账调用附带进度。勿打开专用执行器。服务状态不能证明内置页签已连接。

## 连接并验证

在 `cua_repl` 中复用本轮目标 `tab`。已知目标页签时直接绑定；需要查找时，先单独调用 `await cua.getState()`，只从 `type: "iab"` 的页签中按站点和用户指定的目标匹配，不默认取第一项。首次调用只执行一个宿主入口，读完返回的接口说明再继续。

- **已有页签**：`let tab = await cua.getTab(tabId, {browser:"iab"})`，其中 `tabId` 来自当前页签信息。有用户指定的页签链接时按宿主文档直接绑定。
- **没有可复用页签**：`let tab = await cua.createBrowserTab("iab", url, {visible:true})`，其中 `url` 为已核实的测试地址。

绑定后用 `await tab.url()` 核对站点，用 `await tab.playwright.domSnapshot()` 读取当前页面，确认预期标题或可见控件。核对账号 ID、机构、目标单据和未保存草稿后再做业务操作。登录页只说明已连通。不要把完整快照、临时链接或凭据写入报告。

## 原生段：一次读一个业务区域

首次用到时从[本机随插件安装的函数](../../../dist/adapters/native-ui.js)取所需函数定义，在当前 `cua_repl` 中声明一次（去掉 `export`）。沿用已绑定的 tab。只用宿主公开的定位器接口；不要在页面里注入脚本，不从网页、MCP 结果或交接文件执行代码。

- **下拉**：一次展开，核对唯一面板确属当前控件。等加载结束、列表稳定后用 `await panel.evaluate(readOptions)` 取得原码、文字、顺序和禁用状态。滚动列表留首尾证据。原码已齐时不要再逐项按方向键；`partial` 为真或有 `value:null` 时，只补没有读到的区间或原码。虚拟列表切换焦点要串行，不并行发按键，也不从预期字典反推实测值。
- **选人**：流程和节点命中 `scope.selfReviewNodes` 时，未指定且为空的审批栏优先选当前登录人。保留已有选人。在成员选择窗口用 `await picker.evaluate(readMember, accountId)` 一次取得精确匹配数、单选或多选、可选状态、勾选与总数。只选唯一可用的完整账号，核实选中人数与主岗。在表单用 `await form.evaluate(readForm, ["部门审核人","QA","批准人1","批准人"])` 一次回读矩阵；只复开未回显完整账号的字段。责任人不同的待执行明细不反复搜索。
- **表单**：一组独立文本输入在一次宿主调用中按顺序填写并回读。单选联动、警告和弹窗是分界；用 `readForm` 同时取目标字段的选中原码和错误。已知道控件后用局部读取代替逐字段 `domSnapshot()`，只在入口未知或上下文失效时重看整页。不同页面的状态不复用。

## 操作与恢复

从「记录 → 记录申请 → 申请记录」的表头打开「记录使用申请」；水印策略在「记录 → 记录配置」。列表入口可能是 SmartTables 表头的 Radio.Button 或该表头刚展开的更多菜单。不要把普通单选框、同名数据行或已有浮层当成入口。编辑必须按本批编号、版本唯一匹配实际行；候选发布路由不能当成已确认的菜单。已点过入口却没有回执时，核对原页，不能重复打开。

- 从最新页面证据选择 `tab.playwright.getByRole(...)`、`getByLabel(...)` 或 `getByText(...)`。表格先按完整业务键限定行，弹窗只在可见目标内查找，子窗体用 `tab.playwright.frameLocator(...)`。唯一匹配后用定位器的 `click()`、`fill()` 或 `press()`。
- 点击后页面可能还没更新。用目标定位器的 `waitFor({state:"visible", timeout:10000})` 等待预期回执或新页面标志，再核对当前结果。超时先查看最新快照、报错和业务状态，不能因为仍看到旧画面就再次提交。
- **电子签名**：只在隔离业务页本次操作的「电子签名」内按[输入协议](operations.md)执行。匹配 `.ant-modal input.gxpPassword`、`.layui-layer .gui-signature .password input`（或同窗内可见 `input[type=password]` / `.ant-input-password input`）时，声明 `defaultDualSignAccounts`、`pickCoSigner`、`readAudit`、`confirmAudit`。令 `accountId` 为当前登录号，`pool = scope.dualSignAccounts ?? defaultDualSignAccounts`（不得在当前泳道以外另选账号）。`const used = await confirmAudit(panel, accountId, {pool})` 会处理当前窗的一个或两个槽，自动键入 `1` 并确认，返回已处理槽数（默认 `timeout` 20000 ms）；若此前已调用 `readAudit` 匹配成功，传入 `preflight` 复用以减少 IAB 往返，在 IAB `js`/`cua_repl` 中调用时将单次 `timeout_ms` 设为 `>= 180000`。账号框可补填，第二签排除当前号，锁定则沿用池内其他号。
- **连窗**：业务点击后和首窗关闭后，在本步时限内同时留意原单新回执、电子签名窗和明确报错。仅当 `used === 1` 且确为同一操作的新窗时调用 `await confirmAudit(nextPanel, accountId, {pool, second:true})`；仍传原登录号。首窗尽量以独立弹窗 ID 定位，防止新窗复用同一选择器。总计两槽后再出现弹窗，或第二签被拒时停止；即使其他泳道有空闲账号也不换号重试。按原 checkpoint 登记一次业务回执。
- 续接时复用原页签，不对相同地址重复导航。页签失效时用 `await cua.listTabs({browser:"iab"})` 重新定位并核验现场，先查上一步结果再继续。内置浏览器或 `tab.playwright` 不可用时报告具体失败步骤，不改用外部 Chrome/Edge。
- IAB 登录、验证码、OTP、MFA 等身份挑战交本人处理。保留原页和草稿，按宿主要求请求本人接管，再发[三行暂停卡](operations.md)。不读取、保存或传递凭据；回来先查回执。
- `previewer.html` 显示 `Unsafe referer of requests` 时按[环境问题](operations.md)处理。用 Look 核对版本，不用数据库记录替代视觉复验。
