# 校准一个 GXP 测试入口

第一次先登录起草账号，打开文件新增的真实起草页，再核对显示值和元素标识。运行时地图来自测试窗口当前文档及允许域内的 iframe；静态路由名不等于可直接发起的业务 URL。

## 后台执行与查看页面

两端的 `open_test_browser({role:"drafter"})` 优先复用同一测试身份的专用会话。默认启动真正的无头 Chrome，桌面和任务栏均不出现窗口。需要本人示教时，首次打开显式传 `headless:false`；同一会话不切换显示模式，以返回的 `headless` 和 `reused` 为准。

缺凭据、遇验证码、OTP 或 MFA 时，干净的临时无头登录页会关闭。按提示由本人调用 `open_test_browser({role:"drafter",headless:false,autoLogin:false})`，替换为实际角色。已有草稿、业务弹窗或待核写入时保留现场，不重开另一个窗口。见[登录与续接](../AI-SETUP.md#登录与续接)。

打开本机 `progressUrl`，点「开启实时画面」，选择当前泳道和账号。只有当前任务中已核实的无头业务页能接管。单纯查看不会中断执行。看板链接含本次任务的访问令牌，请只在本人电脑上使用。

1. **想自己操作**：点画面中下方的 **Stop · 停止 AI**。执行器停止派发新动作，已发出的点击或签名先安全收尾。看到「你已中断 AI」「由你操作」后再动手。若 AI 主动请求帮忙，从「需要你操作」点「查看画面」→「接管操作」。
2. **直接操作画面**：可点击、双击、拖动、滚动或在普通输入框中输入中文。需要调出键盘时点键盘图标。粘贴只接受单行纯文本，单次最多 2048 个字符。登录、验证码、敏感输入出现时清屏禁用输入；认证按上文处理。
3. **交还**：点「完成，交还 AI」。原标签从断点继续，执行器仍按原条件核对页面、身份和回执。不要替执行器重复保存、提交、审批或签名。Stop 不会撤销已发出的请求，也不会取消整批任务。

同一标签只有一个操作者。本人接管时，其他看板只能旁观，不能切走正在操作的画面；独立泳道仍可执行。收起、刷新或断开接管页时，AI 继续等待。重新打开原进度链接并接管后再交还。要结束整个任务请用任务的暂停或取消命令。

页面变化时最多每秒更新约 2 帧。同一服务一次只推送一个视角，另一看板切换视角后，原看板可手动重新开启。关闭面板、隐藏或关闭看板标签页即取消该页订阅；最后一位观看者离开即停止推流。仅打开进度页不会启动直播。原生浏览器和保存的报告不提供直播，画面不写入历史记录。

独立排查可用 `get_test_view` 获取本机静态截图；链接 90 秒后失效，已打开的图片仍可见。画面和截图可能包含测试表单内容，不要转发。正文加载、业务值和审批回执仍以相应断言为准。

## 身份和范围

1. 按[账号登记](../AI-SETUP.md)自动登录，或由本人在专用窗口登录。默认单路起草用 `yuan1`，其余七个角色共用 `yuan2` 会话，排除 `yuan`。[配置并行](../AI-SETUP.md#按需开启并行)后，分支只用本泳道获准账号。执行器按 `identity` 去除首尾空白、忽略大小写选择上下文和专用目录。保留原 `account` 和角色凭据绑定，不移动旧目录，不使用日常浏览器目录。
2. 在登录后的顶层页面，找出唯一可见、只显示当前用户和当前机构的两个元素。把 CSS 分别填入 `browser.identitySelector`、`browser.orgSelector`。示例选择器需要在实际页面校准。若页面也显示唯一机构编号，可配置 `orgIdSelector`。只读文本取首尾空白处理后的内容。账号和机构要与实际业务待办、Look 核对所用身份一致。
3. `identity: "@login"` 和 `orgName: "@login"` 表示读取实际登录身份和默认机构。身份设为 `@login` 时按 `account` 分配会话。首次成功读取后，程序在当前服务中锁定该账号身份和跨账号机构；之后的变化会中止操作。人工重新登录后须重新核对本批身份。固定身份可用完整显示文本替代 `@login`。
4. 只有明确登记的测试站点能用作页面入口。站点跳转、上传服务、预览 iframe 若确实依赖其他测试域，请先核对，再加入 `browser.allowedOrigins`。不要添加正式站点。配置变更后重启常驻服务。

同一角色在同一页面连续操作时，执行器复用刚完成的会话核对；写入前仍读当前身份、机构并检查目标。切换角色、跳页或身份异常后重新核对。无头模式压缩动画和过渡，仅过滤已识别的装饰资源、第三方字体或统计请求，不跳过联动、验证码、附件与正文预览。

### 机构位于头像悬浮菜单时

本机 GXP 的 `PersonalInfo` 默认 SimpleView 模式下，头像区域悬浮后由 Company 显示当前机构。以下是源码中的候选定位，须用实际页面核准，尤其要区分“主部门”和“当前机构”：

```json
{
  "identitySelector": ".inbiz-PersonalInfo-simpleview-name",
  "orgHoverSelector": ".inbiz-PersonalInfo-simpleview-infobox",
  "orgSelector": ".inbiz-PersonalInfo-Popover .simpleview-ul > .simpleview-li:first-child > div:first-child"
}
```

配置 `orgHoverSelector` 后，程序只悬浮读取，不操作切换机构；读取后移开指针并等待浮层隐藏。当前文档内的普通读取可以复用机构结果；主框架导航后重新获取，写操作前再次核实。若页面已常驻显示机构名称，省略 `orgHoverSelector`，每次直接读取。SmallView / CardView 的用户名类名不同，不能把部门名当作机构名；若没有可信的机构标记，执行会暂停。身份和机构均须能从顶层页面确认，业务表单位于 iframe 时仅将业务控件的 `frame` 指向子页面。

## 定位与操作

先从[菜单地图](../modules/common/menu-map.json)核对模块、路径、路由和目标容器。例：`query_business_map({module:"dms",page:"documentreversion"})` 对应「文件 → 已生效文件 → 修订」；`query_business_map({module:"rms",page:"recordApply"})` 对应「记录 → 记录使用申请 → 新增」，实际路由为 `dayinshenqing`。同名 `todo` 需区分 DMS 与 RMS。

已核准的 `navigation` 步骤或 `browser.pages` 固定入口优先。清单操作组未配置入口时按地图和已验证的缓存路径定位。`open:"menu"` 可按逐级菜单和受控的表单入口导航，`open:"route"` 只使用现有页面或已识别的路由入口，不拼 URL。到达时核对唯一可见的页面容器，缓存失效就废弃该路径。地图里的保存、提交等按钮不能当成菜单点击。 已从菜单验证过、只改变当前文档路由的入口可走快捷跳转；目标容器未挂载则退回原菜单。新建、保存、提交等业务操作不走此捷径。

需要示教时，在可见窗口演示 GXP 顶部和左侧菜单、标准菜单，或已生效文件列表里打开“新增”“变更”表单的按钮。结束后检查候选 `steps` 和 `components`，核准后分别合入导航和组件配置；不要固化临时参数或页面随机 ID。输入、附件、密码、普通按钮和表格行内按钮不属于导航示教。

例如在 `browser.components` 定义以下入口，再按顺序执行 `click(file)`、`click(effective)`、`click(openNew)`。变更申请可将最后一步换成 `click(openChange)`，不涉及保存和发起。

```json
{
  "file": {"kind":"menuItem","scope":".pageContainer_top","label":"文件"},
  "effective": {"kind":"menuItem","scope":".pageContainer_left","label":"已生效文件"},
  "openNew": {
    "kind":"openForm","label":"新增",
    "scope":"[class*='pageContainer_']:visible:has(button:text-is('变更')):has(button:text-is('新增'))"
  },
  "openChange": {
    "kind":"openForm","label":"变更",
    "scope":"[class*='pageContainer_']:visible:has(button:text-is('变更')):has(button:text-is('新增'))"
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
- `assertOptions` 按英文逗号分隔的原码顺序核对。Ant 虚拟下拉只提供可见项，完整断言请限定到非虚拟控件。批量操作不要把同一显示名映射到多个用户。
- `assertHidden` 与 `assertEmpty` 分开验证。组件卸载不等于清空。隐藏字段只有能从真实输入、`data-value` 或经验证的 `valueSelector` 读取值才能断言。没有读值证据的场景保留阻塞，不把空白外观当作已清值。
- `selectRow` 用 `data-row-key` 或单元格精确文字定位行。默认单击；`kind: "rowOpen"` 双击；`kind: "rowCheckbox"` 勾选。表格内有唯一可用的搜索框时，先按业务键精确搜索，再逐行核对。没有明确搜索入口时不盲填，当前页无匹配时，组件内标准 Ant 分页控件可在时限内从首页查找后续页面，每页等待行内容刷新。
- `activeTasks` 与 `completedTasks` 分别绑定待办表和已办表，先限定本实例。待办按实例号查全所有当前任务，已办可再按任务号搜索；不要只取第一行或依靠搜索命中数认定已完成。按 `taskColumns` 逐行读取唯一任务 ID、节点编码和办理人；已办表增加 `"result": "td.decision"`（按实际列替换）读取该任务的处理结果。不能用“待办消失”代替“审批完成”。
- `capture` 只接受非空值。每次写入前复核角色、机构和当前页面目标值。已存在的其他测试单不能用于替代本批来源。

## 附件和预览

- 上传根控件需同时包含唯一文件输入框与可见附件结果。只接受 `fixtureDir` 内相对路径。默认核对精确文件名和该文件对应的 `.ant-upload-list-item-done`。专用上传组件可用相对根控件的 `readySelector`，如 `[data-file={{filename}}][data-state="done"]`，其中 `{{filename}}` 由程序加引号并转义。修订时可保留原件，须上传文件名唯一的新版本；已存在同名或相同完成标记会阻止重复上传。
- `preview` 必须配置 `readySelector`，定位正文实际加载后的可见元素，不能只用窗口标题。独立预览窗口确认后关闭；若正文在当前页弹窗内，配置顶层 `closePreviewSelector` 关闭。需要核对版本和预览记录时仍要使用明确的业务断言。
- 截图默认遮挡登录身份、机构、密码、验证码、人员选择器和标注 `data-sensitive` 或 `data-private` 的元素；页面其余业务字段可能仍可见。仅使用脱敏测试数据，报告留在受控本地目录。
