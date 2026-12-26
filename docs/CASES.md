# 从 Write 场景跑到 DMS 正式版本

先运行 `gxp-test plan --suite smoke`。在隔离环境的空白起草页只检查新增的「文件编号」和修订的「待修订文件」选择入口。选中变更明细之前，记录类型、等级和扩展编辑控件可能根本未渲染。**regression 也会创建变更、审批变更和暂存新增草稿。** 实际执行前按批次确认。

## 选择套件

| 套件 | 执行内容 | 最终证据 |
|---|---|---|
| 不带目标的 smoke | S01 文件新增、S02 文件修订；只打开和检查控件 | 已登录页面的可见性，不证明业务提交 |
| 定向 smoke（action 或 page） | 按业务地图核对上游数据、入口与页面请求；默认不造数 | 目标控件、请求与 Look 核验；显式指定动作还需命中该动作请求 |
| regression | T01–T08，从变更到新增草稿 | 主 N；同类型的甲 Y、乙 N；核对重开与数据库 |
| dms-full | T01–T16，T10 预览先于 T09 发起，含一次修订退回 | 两次变更、一次新增、一次修订、正式版本与旧版不变 |
| [dms-reissue](PILOTS.md) | TC-029 混选、TC-034 显式零份，按参数单独选一张 | 逐单位保存及落账、纸质任务、份数 |
| [rms-record-apply](PILOTS.md) | 三态组合，逐行保存，发起和自审 | 正文副本、两个页数字段、打印设置、归属 |

固定回归套件按动作筛选仍保留前置及其写入。例如 `gxp-test plan --suite dms-full --action UnhVyDLx` 会先创建变更，保留新增审批和生效核对。没有对应页面路径时阻断。审批中断恢复 T17、错账号/跨批次隔离 T18 由执行器和专门的中断测试验证，普通的顺畅业务流不代表这两项通过。

## 按需造数

只查文件新增入口时，先用 `build_test_plan({suite:"smoke",page:"newdocument"})`。执行器优先通过 Look 在本机构复用可用的变更明细。缺数据时，默认不为快测建单。`query_business_map` 能查看[文件](../modules/dms/business-map.json)和[记录](../modules/rms/business-map.json)的依赖；`resolve_prerequisites` 给出的 `AUTO_SEED` 是备样建议，不表示已执行。

**仅在明确授权创建和审批测试变更后**，按入口选择一种方式：

- Codex / Antigravity：`build_test_plan({suite:"smoke",page:"newdocument",autoSeed:true})`。核对 `writes`、`gaps` 和 `smoke.seedPlan` 后再用 `test_task` 启动。若为 `NEEDS_BATCH`，按[任务协议](../skills/gxp-test/references/acceptance.md)下发一次 `runPlan`。[规划清单](ACCEPTANCE.md#看清还缺规则操作还是现场条件)时也可指定同一选项。
- CLI：用 `$plan = .\gxp-test.cmd plan --suite smoke --page newdocument --auto-seed --detail | ConvertFrom-Json` 替换[手动批次](../README.md#从计划到报告)第 1 步中的规划命令，继续登记，并由本人在终端核准完整批次号。不能在已有 `planId` 上追加 `--auto-seed`。

规划阶段不创建数据。通用造数仅支持 `dms.doc_change_new`：确实缺少可用明细时，执行已标定的 T01 新建、保存、发起并审批新增类型的文件变更。T01 不提交下游新增单，也不代建 RMS 样本。

造数仅限隔离环境中获准测试账号的无头会话（默认 `yuan1`、`yuan2`）；原生段不切换执行器。先核对机构记录等级、手工编号策略、文件类型、接收范围和 `workflow.change`，按[审批规则](WORKFLOW.md)处理节点。业务电子签名每槽键入 `1`，双签只在本泳道获准的不同测试号之间互选。

只有 Look 按本机构和本批明细主键唯一回读并核对编号后，才向下游导出 `changeNewDetailId`、`newFileCode` 及兼容键 `changeNewFileCode`。

开启[并行](../AI-SETUP.md#按需开启并行)时，同一清单中就绪分支的共同前置先集中核对。只复用同站点、同项目与应用、同机构、同节点和同查询条件下已核实的导出值；涉及个人数据还须身份一致。已指定主键时必须唯一匹配该主键，不因复用改选其他原单。分支各自保留变量和写入回执。

查看执行结果的 `seed`：`reused` 为复用节点，`created` 为已造且已核验的节点，`auditCount` 为留痕槽数，`timings` 记录查找、造数和复核毫秒数。缺管理员配置或核验失败时按 `blocked.nodeId` 和原因排查。每个上游节点在同一批次或任务中最多尝试一次，有待核写入先查[原回执](WORKFLOW.md#如何判断能否继续)。

## Write 交接

```powershell
gxp-test import --review-spec "<本次交接目录>\review_spec.json"
gxp-test plan --suite dms-full --import-id <上一步的导入ID>
```

也可以指定归档根目录，最多向下四层读取名为 `review_spec.json` 的文件。保留同目录的 `人工保存回执.json`、`验收证据.json`、`operations.json`，分别用于取得保存目标、校验动作身份和提取涉及的分组。单独导出的用例应包含 action_code；历史归档支持从「动作编码/32 位方案 ID」取得身份。只读导入不会执行归档里的 JS、C# 或动作参数。

导入结果按动作、修订和场景 ID 区分。保存回执不代替发布核对。归档汇总若有同一动作多版，只选择实际对应本次发布的那版交接后执行。场景为空时保留一行纯需求，不算自动化用例。

只指定导入 ID 时，计划仅纳入 mapped 的用例及其前置步骤。例如单条 tmpl 会选 T01–T04，从发起变更到验证切换，不执行新增提交及修订。若没有可执行映射则停止。显式指定 `--action` 表示要测试该动作的整个回归路径，优先于导入用例的自动筛选。

| 分类 | 含义 |
|---|---|
| mapped | 已知动作、输入和预期能映射到可执行步骤；仍需实测 |
| prerequisite | 提供相关回归编号，缺少等价的触发条件或原始业务样本 |
| offline | 例如布尔值、非法码、丢列、异步中间态，只在离线层构造 |
| unverified | 缺少预期、缺少绑定或超出已定义业务路径 |

例如 `UnhVyDLx / tmpl` 的离线前提是普通模板仍残留 Y。T04 通过人工可操作路径依次选择「页记录 Y → 模板记录 → 普通模板 → 页记录」，要求先保留 Y，再隐藏并清值，切回仍为空。只有读到了实际空值才满足清值检查。确实已卸载且无可读原码时必须补充可核实的字段读取来源；不能把找不到组件当作清空。

## 标定真实页面

`modules/dms/calibration.example.json` 给出部分组件映射和变量示例，需人工核对后将需要的字段合入本机配置，不是可直接运行的环境文件。示例等级来自先前的成都分公司页记录，不会自动套用。取目标机构的实际可选原码顺序（英文逗号分隔）、默认值、样本填写等级分别设置 pageLevels、pageDefault、pageLevel。不要从本次 UI 回读值反推预期。

1. 在 browser.pages 中配置可直接访问的同站入口，或用 navigation 标定必须从工作台发起的路径；路由编码不是可直接拼接的 URL。起草入口应打开独立测试页面，不能进入已有业务单据。入口如会自动保存/发起，先核实其影响范围，不能用于只读 smoke。
2. 在 browser.components 中将下表里的语义名绑定到唯一控件。运行页面可直接匹配同名 controlId 时无需另配；否则指定 selector，按需设置 scope、frame、valueSelector。表格需要精确匹配 data-row-key 或单元格文本，不可依赖第一行。主子窗体同名组件必须分开作用域。
3. 将本机构要求的补充填写放在 extraFields 里，以保存按钮为键，每项只做填入、选择或验证。每次点击该按钮前都会执行，同一按钮的补充项要适用于每一次命中。不同审批节点的填写放在 workflow 的对应节点下。
4. 上传、预览、通知、培训、分发只允许测试对象。已授权操作的审计留痕按[全局留痕规则](../skills/gxp-test/references/operations.md)填写、确认并核对。任务无法辨明或缺少授权时暂停，不能关闭校验。附件准备见 `fixtures/README.md`。

### 对照业务步骤核对组件

| 步骤 | 逻辑键与证据要求 |
|---|---|
| T01、T12 变更申请 | wenjianbiangengliucheng 的 changeTitle 是变更原因 ChangeReason，必须初始为空。由 DcoumentInfoList 列表的 addChangeDetail 打开 xinzengwenjianbiangeng。changeType 对应 ReviewType（fileAddition / fileRevision）。保存和提交依次绑定 saveChangeDetail、saveChange、changeRecordId、submitChange、submittedInstance。 |
| T01 手工编号 | 填写 changeFileName、changeEnglishName，选择 changeStrategy（FileCodeStrategyId）。fileCodeStrategy 取当前机构手工编号策略（Manually）的实际选项。填写 changeFileCode，选择 changeIsForm=Y 及 changeFileType。不要在自动编号策略下强制填写隐藏字段。 |
| T01 变更子记录 | addChangeChild、changeChildName、changeChildEnglishName、changeChildCode、changeChildType、changeChildLevel、saveChangeChild、changeFormList。名称与编号含批次和甲/乙标记，复制到新单后不改名。 |
| T02、T12 从变更选择 | newdocument 用 DocChangeDetailId，documentreversion 用 ChangeDetailsId。单选层以本批 Look 返回的 newFileCode 精确选一行，不追加确认点击。随后核对 FileCode；暂存后由 newDraft、revisionDraft 对照变更和明细 ID。T12 在变更明细中另通过 FileSelect / EffectiveFileList 选已有正式版本，核对 sourceCode、sourceVersion。修订页面的「当前/最新版本」是组合显示值，不能与单一来源版号直接比较。 |
| T03–T05 主记录 | IsForm、FormType、allow_extend_edit、RiskLevel。单选和下拉如显示中文须提供原码映射；隐藏端的检查需要可读取的原值。 |
| T06–T08 暂存与重开 | mainUpload、saveNew、recordId、submitNew、validationMessage。draftList 的 draftTable 选中主键后由 draftOpen 打开。漏选应命中 missingSelectionMessage，且原单仍可编辑。 |
| T07、T13–T15 子窗体 | 新增表 formList、修订表 revisionFormList；editChild、childName、childCode、childType、childLevel、childEdit、childUpload、saveChild、closeChild。修订先读取两行各自来源，乙改 Y 后未更新正文应出现 missingUpgradeMessage。 |
| T10、T09、T15 提交与退回 | previewMain 配置能证实正文加载的 readySelector；revisionMainUpload、saveRevision、submitRevision。submittedInstance 须能读取刚提交的实例号。修订退回后由 returnedList 的 returnedTable、returnedOpen 按原修订单主键重开，重提后实例号应一致。 |
| 审批 | taskMonitor/instanceGrid、monitorInstance、processStatus、activeTasks.taskColumns；todo/todoGrid、taskId、taskInstance、taskNode、taskAssignee；按部署配置同意及退回按钮，指定前置预览、QA 开关只读和责任角色。修订必须能命中 departmentReviewer。 |
| T11、T16 正式版本 | 通过 Look 对照本轮发起得到的业务主键、来源关联、文件类型、有效版本及正文 ID。主记录为受控页记录 N。甲保留 Y 和原版本，乙从 N 到 Y、必须是自己的新版，主文件另有新版。 |

以上是字段与业务操作契约；不同租户的真实按钮、子窗体结构及触发顺序要在该环境核准。如果新增时系统自动保存且立刻关闭表单、提交回执不显示实例号或退回后不再使用原实例，不要把相邻的编号冒充业务键。应先按本环境的实际流程修订并复验对应的用例和衔接断言。
