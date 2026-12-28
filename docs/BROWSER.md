# 校准一个 GXP 测试入口

第一次先登录起草账号，打开文件新增的真实起草页，再核对显示值和元素标识。运行时地图来自测试窗口当前文档及允许域内的 iframe；静态路由名不等于可直接发起的业务 URL。

## 后台执行与查看页面

**日常使用选固定控制台 `dashboardUrl`**。它默认打开「实例监控」，在一个窗口里看所有测试账号和任务。服务重启后自动重连，不会重放业务操作。

1. 在本机 Chrome 或 Edge 打开 `test_status({})`、`build_test_plan` 或 `get_test_progress` 返回的完整 `dashboardUrl`。
2. 点「安装应用」并确认，即可用独立窗口查看并固定到任务栏。也可从浏览器菜单选择「将此站点作为应用安装」。若 `dashboardPortFallback:true`，先按[端口说明](../AI-SETUP.md#把看板固定到桌面)恢复固定端口再安装。

- **实例监控**：按账号、分支或任务搜索，切换网格和列表。每页最多 6 个账号；「已打开」只算实际浏览器会话。一个任务可能占用两个账号，例如双签时预留的账号尚未打开浏览器，不算另一个任务。
- **任务队列**：同一任务只列一次。可查看正在等待的账号、占用方、并发名额或原单冲突，以及原生、专用或本机批处理的执行依据。保留全部当前任务、待核回执和最近 10 个尚未过期的结束项。已停止的任务仍有待核写入时，先查原单回执，不要重复执行。点一行查看任务详情。
- **任务详情**：点实例进入对应任务和账号的实时画面。右侧「其他实例」可直接切换，窄屏时位于画面下方。也可用顶部「最近任务」指定任务，或选「自动跟随」优先查看需本人操作的任务。展开分支可核对执行依据。原生浏览器任务只显示进度，回原对话操作。

- **[技能健康](SKILL-HEALTH.md)**：按版本、账号、泳道和操作查历史故障。点开故障查看原步骤、脱敏证据、修复和实测记录。待核写入只能复制原回执核对请求，不能直接重发操作。

**只看本次计划选 `progressUrl`**。从规划、登录、身份核验、等待本人到执行和结束，原链接持续显示状态、等待原因和下一步。服务重启后单任务链接可能失效，点「复制查询」发回原对话，或用 `get_test_progress({planId})` 获取新链接。已有任务优先传原 `taskId`、`runId` 或 `traceId` 之一，不重新启动测试。

任务会自动处理专用会话。确需在计划内单独登录时用 `open_test_browser({planId,role:"drafter"})`，让状态出现在对应计划上。普通密码框和 GXP 登录表单都可识别。后者要求同一表单中能唯一定位 `#account`、以 CSS 遮蔽的 `#pwd[name=password]` 和 `#sign-in`。不向普通明文输入框填密码。身份未核实或需要登录时，先解决当前会话问题，不能把登录失败当作转原生的理由。

两端的 `open_test_browser({role:"drafter"})` 优先复用同一测试身份的专用会话。默认启动真正的无头 Chrome，桌面和任务栏均不出现窗口。需要本人示教时，首次打开显式传 `headless:false`；同一会话不切换显示模式，以返回的 `headless` 和 `reused` 为准。

缺凭据、遇验证码、OTP 或 MFA 时，干净的临时无头登录页会关闭。按提示由本人调用 `open_test_browser({role:"drafter",headless:false,autoLogin:false})`，替换为实际角色。已有草稿、业务弹窗或待核写入时保留现场，不重开另一个窗口。见[登录与续接](../AI-SETUP.md#登录与续接)。

绑定业务页后点「开启实时画面」，选择当前泳道和账号。无头业务页支持接管；可见专用窗口只提供只读直播。认证或敏感页面不传画面。单纯查看不会中断执行。两种链接均含访问令牌，请只在本人电脑上使用，不要分享或贴到问题记录中。

**放大画面**：在「关闭实时画面」旁点「全屏」，可直接在全屏视图中切换账号、停止 AI 或接管标签。按 `Esc` 或点「退出全屏」回到看板。退出全屏不会关闭直播，也不会把操作权交回 AI。

1. **想自己操作**：点画面中下方的 **Stop · 停止 AI**。执行器停止派发新动作，已发出的点击或签名先安全收尾。看到「你已中断 AI」「由你操作」后再动手。若 AI 主动请求帮忙，从「需要你操作」点「查看画面」→「接管操作」。
2. **直接操作画面**：可点击、双击、拖动、滚动或在普通输入框中输入中文。需要调出键盘时点键盘图标。粘贴只接受单行纯文本，单次最多 2048 个字符。登录、验证码、敏感输入出现时清屏禁用输入；认证按上文处理。
3. **交还**：点「完成，交还 AI」。原标签从断点继续，执行器仍按原条件核对页面、身份和回执。例如「记录类型」已展开时，交还后可以直接读取选项，无需再点「新增」或重新打开页面。不要替执行器重复保存、提交、审批或签名。Stop 不会撤销已发出的请求，也不会取消整批任务。

同一标签只有一个操作者。本人接管时，其他看板只能旁观，不能切走正在操作的画面；独立泳道仍可执行。收起、刷新或断开接管页时，AI 继续等待。重新打开原进度链接并接管后再交还。要结束整个任务请用任务的暂停或取消命令。

网格和「其他实例」中，可见的只读缩略图约每 2 秒更新一次；滚出视口、切到列表、离开标签或进入全屏就停止缩略图更新并清屏。登录、签名、验证码和敏感页面不传图。缩略图不授予操作权。

同一服务只推送一个高清视角，页面变化时每秒最多约 2 帧。点实例只开启这一次；手动点「开启实时画面」后，固定控制台记住这个偏好，切回前台、重连或新任务就绪时可自动续看；点「关闭实时画面」清除偏好。单任务链接仍按次开启。最小化、切走标签或关闭窗口时立即取消该页订阅，最后一位观看者离开即停止推流。其他看板切换视角后，可手动重新开启。原生浏览器和保存的报告不提供直播，画面不写入历史记录。

独立排查可用 `get_test_view` 获取本机静态截图；链接 90 秒后失效，已打开的图片仍可见。画面和截图可能包含测试表单内容，不要转发。正文加载、业务值和审批回执仍以相应断言为准。

## 身份和范围

1. 按[账号登记](../AI-SETUP.md)自动登录，或由本人在专用窗口登录。默认单路起草用 `yuan1`，其余七个角色共用 `yuan2` 会话，排除 `yuan`。[配置并行](../AI-SETUP.md#按需开启并行)后，分支只用本泳道获准账号。执行器按 `identity` 去除首尾空白、忽略大小写选择上下文和专用目录。保留原 `account` 和角色凭据绑定，不移动旧目录，不使用日常浏览器目录。
2. 在登录后的顶层页面，找出唯一可见、只显示当前用户和当前机构的两个元素。把 CSS 分别填入 `browser.identitySelector`、`browser.orgSelector`。示例选择器需要在实际页面校准。若页面也显示唯一机构编号，可配置 `orgIdSelector`。只读文本取首尾空白处理后的内容。账号和机构要与实际业务待办、Look 核对所用身份一致。
3. `identity: "@login"` 和 `orgName: "@login"` 表示读取实际登录身份和默认机构。身份设为 `@login` 时按 `account` 分配会话。首次成功读取后，程序在当前服务中锁定该账号身份和跨账号机构；之后的变化会中止操作。人工重新登录后须重新核对本批身份。固定身份可用完整显示文本替代 `@login`。
4. 只有明确登记的测试站点能用作页面入口。站点跳转、上传服务、预览 iframe 若确实依赖其他测试域，请先核对，再加入 `browser.allowedOrigins`。不要添加正式站点。配置变更后重启常驻服务。

同一角色在同一页面连续操作时，执行器复用刚完成的会话核对；写入前仍读当前身份、机构并检查目标。切换角色、跳页或身份异常后重新核对。无头模式压缩动画和过渡，仅过滤已识别的装饰资源、第三方字体或统计请求，不跳过联动、验证码、附件与正文预览。

### 机构位于头像悬浮菜单时

SimpleView 头像旁的文字是姓名，不能直接与账号白名单比较。执行器用当前专用页同源的当前用户资料核对登录账号、头像身份编号和姓名。页面或头像变化时重新核对，资料不可用时保留现场。不需要把配置改成姓名，也不要放宽账号限制。

本机 GXP 的 `PersonalInfo` 默认 SimpleView 模式下，头像区域悬浮后由 Company 显示当前机构。以下是源码中的候选定位，须用实际页面核准，尤其要区分“主部门”和“当前机构”：

```json
{
  "identitySelector": ".inbiz-PersonalInfo-simpleview-name",
  "orgHoverSelector": ".inbiz-PersonalInfo-simpleview-infobox",
  "orgSelector": ".inbiz-PersonalInfo-Popover .simpleview-ul > .simpleview-li:first-child > div:first-child"
}
```

配置 `orgHoverSelector` 后，优先读取唯一可见的机构。首次核验时，浮层读空或超时会移开指针再悬浮一次；仍不可读时，只能使用当前文档中与账号、姓名及头像身份编号核实过的用户资料里的机构。同一角色在同一文档交还控制权后，若登录身份仍匹配，执行器沿用已核实的机构，不再移动鼠标去悬浮头像。刷新文档、换角色或重新登录后必须重新核验。机构冲突或没有可信来源时保留原页，不能仅凭机构读空要求重登。

写操作前仍核实机构。若页面已常驻显示机构名称，可省略 `orgHoverSelector`。身份和机构须在顶层页面核实，业务表单位于 iframe 时仅将业务控件的 `frame` 指向子页面。

## 定位与操作

先从[菜单地图](../modules/common/menu-map.json)核对模块、路径、路由和目标容器。例如：

- `query_business_map({module:"rms",page:"recordApply"})`：记录 → 记录申请 → 申请记录 → 记录使用申请（`dayinshenqing`）。编辑记录文件时先按本单编号和版本唯一定位明细行，再打开该行的编辑菜单。
- 水印策略：记录 → 记录配置 → 水印策略（`shuiyincelveliebiao`）。列表入口不代表已标定新增或编辑。
- `documentreversion` 是文件修订流程。仅当「文件 → 已生效文件」表头或其本次展开的更多菜单有可用的「修订」时才点。若只有行操作，先核实业务键，不能任选一行。另一个「文件修订」页面 `wenjianxiuding` 及历史文件同名页面目前只登记候选发布路由。
- 「我的待办」按模块区分 `wendang-wodedaiban`（文件）和 `wenjian-wodedaiban`（记录），不替换为通用待办。任务监控只认配置入口或同应用唯一菜单和 `instanceGrid`，不猜流程监控地址。
- 仅[草稿专项](CASES.md#直接发起与草稿专项)使用「文件-我的草稿」`wenjian-wodecaogao`，不能用通用「我的草稿」`qms_mydrafts` 代替。为 `draftList` 配置已核验的文件菜单路径或页面，标定 `draftTable`、`draftOpen`、`recordId` 的选择器。按已保存的唯一主键选行，打开后再次比对主键，不能靠首行或名称猜测。

优先使用已核准的 `navigation` 步骤或 `browser.pages`。旧导航只匹配普通按钮时，执行器也会检查已生效文件的 SmartTables 表头 Radio.Button。只有打开表单前未定位到导航控件，才可切换到已核实的菜单路径。入口不唯一、已点击后未等到表单、出现弹窗或未保存内容时停止，不重放。

`open:"menu"` 逐级打开菜单；`open:"route"` 直达未命中时，只有地图提供 `path` 且父级可核实时才回退。`open:"candidate"` 没有已核实的菜单路径；`requiresRow:true` 必须按业务键定位。导航只认已核实父页的入口，排除业务弹窗、数据行和写按钮。到达时核对唯一可见的目标容器，不拼 URL，不缓存新建或写入地址。

需要示教时，在可见窗口演示 GXP 顶部和左侧菜单、标准菜单，或已生效文件列表里打开“新增”“变更”表单的按钮。结束后检查候选 `steps` 和 `components`，核准后分别合入导航和组件配置；不要固化临时参数或页面随机 ID。输入、附件、密码、普通按钮和表格行内按钮不属于导航示教。

例如在 `browser.components` 定义以下入口，再按顺序执行 `click(file)`、`click(effective)`、`click(openNew)`。变更申请可将最后一步换成 `click(openChange)`，不涉及保存和发起。

```json
{
  "file": {"kind":"menuItem","scope":".pageContainer_top","label":"文件"},
  "effective": {"kind":"menuItem","scope":".pageContainer_left","label":"已生效文件"},
  "openNew": {
    "kind":"openForm","label":"新增",
    "scope":":is([class~='pageContainer_yishengxiaowenjian'],[class^='pageContainer_yishengxiaowenjian--'],[class*=' pageContainer_yishengxiaowenjian--'])"
  },
  "openChange": {
    "kind":"openForm","label":"变更",
    "scope":":is([class~='pageContainer_yishengxiaowenjian'],[class^='pageContainer_yishengxiaowenjian--'],[class*=' pageContainer_yishengxiaowenjian--'])"
  },
  "DocChangeDetailId": {"kind":"filePicker","scope":"[class*='pageContainer_newdocument--']"}
}
```

列表须限定唯一已生效视图。若同时命中多个父容器，改成该列表独有的范围。文件编号用 `select` 给 `DocChangeDetailId` 传完整编号。程序在刚打开的单选弹层中，仅按“文件编号”列逐字匹配可见数据，点击唯一匹配的编号单元格并等待弹层关闭，不点确认、不自动选第一行。不同表头用 `label` 指定；非标准弹层用 `readySelector` 指定。无数据、重号、缺少编号列或目标不在当前页时暂停，先检查上游变更是否完成以及当前机构和筛选条件。

### 批量填写

清单操作组用 `fillBatch` 一次下发同一表单的独立文本；执行器也会合并符合条件的连续填写。联动项单独执行并核对结果后再填下一组。

`executeBatch(role, steps, {emptyOnly:true})` 可用于尚未保存的测试草稿。先检查**整组输入框严格为空**，包括空格在内的已有内容都会阻止整组填写。填写时逐项核对焦点、关联回填和浏览器插入文本前的值。若第二项因第一项联动出现内容，会保留该内容并停止，前面已填的字段仍留在草稿中；不会自动清除、暂存或提交。省略该选项时，普通回归模式可按用例替换控件值。

- 只把同一页面范围、同一 iframe 内独立且不重复的文本框编入一组。组件可按 `{"kind":"text","selector":"[controlid='Reason']"}` 标定。日期、选择、上传、只读、带守卫、写入标记、跳页及触发业务联动的步骤应拆开。
- 已标定的遮蔽业务字段可标为 `kind: "password"`，`inspect` 不返回原值。普通密码框不能单独判定为业务留痕；只在符合[电子签名规则](../skills/gxp-test/references/operations.md)的同一弹窗内处理。登录密码、改密、验证码等认证字段不走业务填写。
- 每组一次核查身份、机构及页面范围，并行定位。输入和失焦按顺序执行，最后一次性回读所有值；字段被替换、联动清值或终值不符时，报告字段和已填数量。要快速识别页面入口时可用 `visiblePages(role)` 读取主框架可见容器类名（保留实例后缀）。
- `ms` 为浏览器侧该组总耗时，含身份和定位。输入及失焦占 `fillMs`，最后回读占 `verifyMs`；三者均按毫秒四舍五入。不包含上游审批、页面加载、附件处理或业务联动请求完成时间。

下例只展示 `browser.components` 的写法，标识须按当前版本、菜单和测试账号验证。

```json
{
  "FormType": {
    "scope": ".pageContainer_newdocument",
    "options": { "pageRecord": "页记录", "templateRecord": "模板记录", "template": "模板" }
  },
  "childCode": {
    "frame": "iframe[name=child]",
    "scope": "[role=dialog]",
    "selector": "[controlid=FormCode]"
  },
  "allow_extend_edit": {
    "valueSelector": "input[type=hidden][name=allow_extend_edit]",
    "options": { "Y": "是", "N": "否" }
  },
  "activeTasks": {
    "selector": "#taskGrid",
    "taskColumns": {
      "row": "tbody tr",
      "id": "td.taskId",
      "node": "td.activityNo",
      "assignee": "td.assignee"
    }
  }
}
```

- 在指定 iframe 中，以组件 `scope` 或全局 `pageSelector` 限定可见范围。没有自定义 `selector` 时按 `data-component-key`、`controlid`、`data-form-navigation-address`、已配置表单 `label` 查找。重名控件先收窄范围，不能指定第几项碰运气。
- 用 `select` 传原码。原生下拉、单选框或复选框优先按值匹配，Ant 下拉按 `options` 字典中的可见标签精确点击。人员和部门选择框支持可检索下拉；需要组织树弹窗时，将打开、搜索、选择、确认分别映射为子窗控件。日期控件接收 `YYYY-MM-DD`，使用可见日历选择。
- `assertOptions` 按英文逗号分隔的原码顺序核对，适用于非虚拟控件。要验证实际原码、文字、顺序及禁用状态，用 `assertChoices` 或 `readOptions`，等待加载稳定，虚拟列表按重叠区间读到末项，滚动列表留首尾截图。原码缺失或列表未读全时阻塞，不从预期字典反推。
- `assertHidden` 与 `assertEmpty` 分开验证。组件卸载不等于清空。隐藏字段只有能从真实输入、`data-value` 或经验证的 `valueSelector` 读取值才能断言。没有读值证据的场景保留阻塞，不把空白外观当作已清值。
- `selectRow` 用 `data-row-key` 或单元格精确文字定位行。默认单击；`kind: "rowOpen"` 双击；`kind: "rowCheckbox"` 勾选。表格内有唯一可用的搜索框时，先按业务键精确搜索，再逐行核对。没有明确搜索入口时不盲填，当前页无匹配时，组件内标准 Ant 分页控件可在时限内从首页查找后续页面，每页等待行内容刷新。
- `activeTasks` 与 `completedTasks` 分别绑定待办表和已办表，先限定本实例。待办按实例号查全所有当前任务，已办可再按任务号搜索；不要只取第一行或依靠搜索命中数认定已完成。按 `taskColumns` 逐行读取唯一任务 ID、节点编码和办理人；已办表增加 `"result": "td.decision"`（按实际列替换）读取该任务的处理结果。不能用“待办消失”代替“审批完成”。
- `capture` 只接受非空值。每次写入前复核角色、机构和当前页面目标值。已存在的其他测试单不能用于替代本批来源。

### RMS 备样所需的本机控件

在 `browser.components` 按实际页面标定。预检会列出缺少的 `selector` 和选择器弹窗；未绑定的写按钮不能用同名文字代替。

- 新建独立组合：`combinationName`、`combinationKey`、`addCombinationMember`、`saveCombination`。成员表按 `recordinfoTable` 限定。
- 保存申请明细：用 `applyKey` 锁定申请；直接申请用 `addRecord` 按编号、版本选入，组合申请用 `addCombination` 同时核对名称及主键。选择器设置 `picker.dialog`。在 `recordGrid` 中按行编辑，核对 `recordDetailKey` 后填 `recordRange`、`recordPurpose`、`recordCopies`、`recordPaper`，用 `saveRecord` 保存。每行以本批用途、页数、文件与版本核库。
- 发起和审批：只接续已核实的原申请，使用 `submitRecordApply`、`applyInstance` 和 `workflow.recordApply`。审批前复核机构、申请人、主键、实例及已保存明细。没有独立申请理由字段时不借用重复申请原因。

## 附件和预览

- 上传根控件需同时包含唯一文件输入框与可见附件结果。只接受 `fixtureDir` 内相对路径。GXP FileUploadExt 核对精确文件名和同一行的「已上传」；Ant 上传核对 `.ant-upload-list-item-done`。自定义 `readySelector` 优先，写成相对根控件的选择器，例如 `[data-file={{filename}}][data-state="done"]`。修订时须上传文件名唯一的新版本；已有同名文件或完成标记时停止。
- **新增、修订的标准主文件**：`mainUpload.selector` 为 `[data-component-key='File']`、未另设范围、框架或控件类型且未定义 `previewMain` 时，规划和执行共用[内置预览规则](../src/browser/document-preview.ts)。按本单编号或主键核对原页，点击唯一可见的主文件名。仅认本次新开的 `/previewer.html`，核对同版本正文响应已完成、文件名相符、PDF 首屏可见且绘制稳定后才关闭。本规则不依赖文本选择权限。空白首页、报错、错版、多个弹窗或原单变化时保留现场，不能继续发起。
- **其他预览**：显式配置的 `previewMain`、审批节点和定制预览器仍须指定各自的 `readySelector`，定位正文加载后的可见元素；若正文在当前页弹窗内，配置顶层 `closePreviewSelector`。仅有窗口标题、画布容器或 HTTP 成功都不能证明预览完成。核对正式版本与业务预览记录时仍需独立断言。
- 截图默认遮挡登录身份、机构、密码、验证码、人员选择器和标注 `data-sensitive` 或 `data-private` 的元素；页面其余业务字段可能仍可见。仅使用脱敏测试数据，报告留在受控本地目录。
