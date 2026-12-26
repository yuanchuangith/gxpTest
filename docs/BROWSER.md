# 校准一个 GXP 测试入口

第一次先登录起草账号，打开文件新增的真实起草页，再核对显示值和元素标识。运行时地图来自测试窗口当前文档及允许域内的 iframe；静态路由名不等于可直接发起的业务 URL。

## 后台执行与查看页面

两端用 `open_test_browser({role:"drafter"})` 检查专用测试窗口。默认按 `browser.headless` 请求窗口，优先复用现有会话。需要示教时传 `headless:false`。Windows 桌面传 `headless:true` 时，新窗口以最小化方式运行，便于在原窗口交接。以实际返回的 `background`、`headless`、`reused` 为准。

执行器仅使用本机已登记的角色凭据自动登录；传 `autoLogin:false` 时不自动提交登录。缺凭据、遇验证码、OTP 或 MFA 时交本人在原窗口继续。复用窗口不自动清退旧身份，有草稿或弹窗时保留现场。已存在的真正无头页面无法直接显示；若需本人接手，先处理未保存内容和待核回执，待执行器空闲后再重启。详见[登录与续接](../AI-SETUP.md#登录与续接)。

独立排查可用 `get_test_view` 复核身份、机构并取本机静态截图；清单任务按 `test_task` 返回的操作组继续。截图链接 90 秒后停止响应，已打开的图片仍可见。截图可能保留测试表单内容，不要转发。核对正文加载、业务值或审批回执仍需相应的业务断言。

## 身份和范围

1. 按[账号登记](../AI-SETUP.md)自动登录，或在独立测试窗口由本人登录。`account` 指 Chrome 专用目录，`identity` 指页面身份。本机八个角色保留原目录，起草用 `yuan1`，其余七个角色用 `yuan2`，排除 `yuan`。不要因角色使用同一账号而合并目录，也不要用日常浏览器目录。
2. 在登录后的顶层页面，找出唯一可见、只显示当前用户和当前机构的两个元素。把 CSS 分别填入 `browser.identitySelector`、`browser.orgSelector`。示例选择器需要在实际页面校准。若页面也显示唯一机构编号，可配置 `orgIdSelector`。只读文本取首尾空白处理后的内容。账号和机构要与实际业务待办、Look 核对所用身份一致。
3. `identity: "@login"` 和 `orgName: "@login"` 表示读取实际登录身份和默认机构。首次成功读取后，程序在当前服务中锁定该账号身份和跨账号机构；之后的变化会中止操作。人工重新登录后须重新核对本批身份。固定身份可用完整显示文本替代 `@login`。
4. 只有明确登记的测试站点能用作页面入口。站点跳转、上传服务、预览 iframe 若确实依赖其他测试域，请先核对，再加入 `browser.allowedOrigins`。不要添加正式站点。配置变更后重启常驻服务。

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

`browser.pages` 把页面别名映射为已验证的固定入口。无直达链接的页面按 `navigation` 配置逐步进入。示教记录 GXP 顶部和左侧菜单、标准菜单，以及已生效文件列表里打开“新增”“变更”表单的按钮。结束后检查候选 `steps` 和 `components`，核准后再把它们分别合入导航和组件配置；不要固化临时参数或页面随机 ID。输入、附件、密码、普通按钮和表格行内按钮不属于导航示教。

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
- `selectRow` 用 `data-row-key` 或单元格精确文字定位行。默认单击；`kind: "rowOpen"` 双击；`kind: "rowCheckbox"` 勾选。优先筛选业务键，当前页无匹配时，组件内标准 Ant 分页控件可在时限内从首页查找后续页面，每页等待行内容刷新。
- `activeTasks` 与 `completedTasks` 分别绑定待办表和已办表，两表都需按当前实例筛选到一页。按 `taskColumns` 逐行读取唯一任务 ID、节点编码和办理人；已办表增加 `"result": "td.decision"`（按实际列替换）读取该任务的处理结果。不能用“待办消失”代替“审批完成”。
- `capture` 只接受非空值。每次写入前复核角色、机构和当前页面目标值。已存在的其他测试单不能用于替代本批来源。

## 附件和预览

- 上传根控件需同时包含唯一文件输入框与可见附件结果。只接受 `fixtureDir` 内相对路径。默认核对精确文件名和该文件对应的 `.ant-upload-list-item-done`。专用上传组件可用相对根控件的 `readySelector`，如 `[data-file={{filename}}][data-state="done"]`，其中 `{{filename}}` 由程序加引号并转义。修订时可保留原件，须上传文件名唯一的新版本；已存在同名或相同完成标记会阻止重复上传。
- `preview` 必须配置 `readySelector`，定位正文实际加载后的可见元素，不能只用窗口标题。独立预览窗口确认后关闭；若正文在当前页弹窗内，配置顶层 `closePreviewSelector` 关闭。需要核对版本和预览记录时仍要使用明确的业务断言。
- 截图默认遮挡登录身份、机构、密码、验证码、人员选择器和标注 `data-sensitive` 或 `data-private` 的元素；页面其余业务字段可能仍可见。仅使用脱敏测试数据，报告留在受控本地目录。
