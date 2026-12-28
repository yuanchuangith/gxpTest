# GXP 验收技能（`gxp-test` / `Cpmtest`）0.15.0 架构松绑与稳定性重构计划

> **适用范围**：`C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest`（`0.14.0` → `0.15.0`）  
> **触发背景**：复盘 2026-12-27 `0.14.0` 验收任务 `8fbf824a-1d1a-4b1b-b7b9-e3433c479435`（115 个分支中 114 个阻塞、新增通过 0、S01–S09 建单 0、并发度仅 1；当日错误日志累计 288 条，含多次「浮层不属于当前列表」、「Look 项目、页面或版本已变化」与 3 次 `uncaughtException: write after end`）及本机配置陷阱（`maxConcurrency: 1`、`selfReviewGrants: []`）。  
> **协作方式**：由 Codex 按本计划分阶段实施与自测，不擅自直接写业务库、不跳过 4 条安全底线，修改本机 `config.json` 前必须备份至 `%LOCALAPPDATA%\GxpCpmTest\backups\`。

---

## 一、设计哲学纠偏：4 条不可妥协红线 vs 6 类过度防守松绑

当前版本将大量「隔离测试环境的可恢复/可探测条件」设计成了生产审计级的一票否决门禁，导致每次升级打补丁都会新增校验、把 AI 和自动造样链卡死。0.15.0 明确划分边界：

### 必须死守的 4 条安全底线
1. **隔离测试站点白名单**：保留 `isolated: true` 与 `allowedOrigins` 校验，绝不触碰非测试/生产环境。
2. **凭据安全与账号红线**：凭据仅存于 Windows 凭据管理器，不进入日志/对话/报告/MCP 参数；始终硬性排除 `yuan`（含大小写变体），仅使用 `allowedAccounts` 内测试号。
3. **电子签名与真实认证边界**：隔离测试业务页「电子签名」弹窗继续自动每槽键入 `1`，双签严格限定本泳道 `dualSignAccounts`；真实登录、图形/短信验证码、OTP、MFA 始终交本人处理。
4. **写操作结果不明防重放**：保留 `pending-write` 断点与 `recover` 原单回执核对机制，断网/超时/HTTP 200 绝不能作为盲目重复点击提交的依据。

### 明确松绑的 6 类过度防守/过死规则

| # | 规则领域 | 当前过死行为（0.14.0） | 0.15.0 松绑目标 |
|---|---|---|---|
| 1 | SmartTables 折叠菜单 / 列表入口 | 强制要求 `owner.closest(pageRoot)?.matches(scope)` 且 `region?.matches(scope)`，外层多套布局壳即报「浮层不属于当前列表」；存在任意无关 popover 即中止 | 放宽为 `owner.closest(scope)` + 点击后**新增**可见浮层判定；允许 portal 挂在 `body` 或公共布局壳下 |
| 2 | 自审开关与授权列表 | 本机 `selfReviewGrants: []` 空数组满足 `!== undefined`，静默杀死 `allowSelfReview: true` + `accountId: "yuan1"` | 空数组等同未启用细粒度白名单；仅当 `selfReviewGrants.length > 0` 时进入五元组校验，关闭自审只看 `allowSelfReview: false` |
| 3 | 造样与规划前置门禁 | `recipients`、`recipientControls`、`workflow.*.nodes`、`approveResult`、`fileCodeStrategy`、`fileType`、各类 `*Level` 缺 1 项即整链熔断；`requiredCalibration` 在存在其他缺口时连带放弃自动查等级 | 隔离环境下改为「按需校验 + 运行时 Look/页面自动探测 + 缺省告警不阻断」；用户显式配置了白名单才严格拦截 |
| 4 | `assisted` 操作组执行能力 | `positiveLaunch()` 硬编码 6 个中文 `operation` 字符串；`write` 强依赖独立只读 DOM 回执文本框；缺少受控通用点击原语 | 改为基于结构化 `effect`/`flow`/`submitControls` 与分支 `writes` 授权；支持 Look 断言回执（`receipt.mode === 'db'`）与受控唯一按钮点击 |
| 5 | Look 版本变化与配置微调 | 遇到 `evidence_binding_mismatch` 立即阻塞；`sameExecutionSettings` 对配置做全量 `isDeepStrictEqual`，补配置或改并发后无法续跑 | 只读查询与尚未进入写前断点的分支自动刷新快照重试 1 次并留痕；仅核心环境/项目/已绑定分支账号变化时阻止恢复 |
| 6 | 并发静默降级与共享前置撞墙 | 配置了 `W1`/`W2` 却因 `maxConcurrency: 1` 静默退化单路无告警；共享前置失败后下游反复撞墙；报告未清晰突出根因与级联计数 | `test_status` 与规划摘要显式输出 `parallelWarning`；共享前置失败同轮记忆缓存快速跳过；报告拆分 `rootBlockers` 与 `cascaded` 并排 Top 3 |

---

## 二、任务拆解

### P0-1：修复 SmartTables 折叠菜单与列表按钮误杀（解决 `ISS-0F75F67C` / `ISS-2D1558AA` / `ISS-D3B0EB43`）

**目标文件**：[src/browser/menu.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/menu.ts)、[src/adapters/dom.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/adapters/dom.ts)

**根因**：`0.14.0` 现场截图已确认 `申请记录` 右上角「更多」浮层明确显示「记录使用申请」「复制」，但 [menu.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/menu.ts#L76-L88) 用 `closest(pageRoot)?.matches(scope)` 匹配单一层级的 `pageContainer_*`，遇到 InBiz 外层壳容器或嵌套容器时直接误判为「浮层不属于当前列表」，并连带拦死了 `已生效文件` 的「新增」「修订」。

**具体改动**：
1. 修改 `safeMenu()` 中 `overflow` 校验（第 76–88 行）：
   - 将 `!owner.isConnected || !owner.closest(pageRoot)?.matches(scope)` 改为 `!owner.isConnected || !owner.closest(scope)`，确认触发按钮本身确实位于目标列表页面容器内。
   - 对 portal 浮层 `panel`：只要 `panel.contains(n)` 且浮层**未挂载在其他可见业务页面的 `pageContainer_<otherRoute>` 内**（允许挂在 `body`、公共布局外框壳容器或当前 `scope` 内）即放行。
   - `aria-controls` / `aria-owns` / `aria-describedby`：仅当这些属性存在且指向明确冲突的非本浮层唯一元素时才拦截；缺失属性不拦截。
2. 修改 `foldedEntry()`（第 120–160 行）：
   - 点击折叠按钮前，记录当前页面已存在的 `.ant-popover:visible, .ant-dropdown:visible` 句柄集合（`existing`）。
   - 不再因角落残留无关 popover/dropdown 直接抛 `存在其他菜单浮层，不能确认入口归属`。
   - 点击后只从**新增可见浮层**中定位本次菜单项，并在 `finally` 中安全释放全部句柄。
3. 核查 [dom.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/adapters/dom.ts) 中 `listToolbarButton` / `openFormButton` / `toolbarOverflow` 在 InBiz `<form>` 外壳包裹列表场景下的匹配，确保 `已生效文件 → 新增 / 修订` 与 `申请记录 → 记录使用申请 / 复制` 稳定可点。

**单测验证**：[tests/menu-navigation.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/menu-navigation.test.ts)  
新增 3 个回归用例：
- 多层 `pageContainer_*` 嵌套时点击列表工具栏/折叠菜单成功；
- 折叠菜单 portal 挂载在 `body` 或外层布局壳下时放行，挂载在其他业务页 `pageContainer_*` 下时拦截；
- 页面存在无关常驻可见 popover 时，点击折叠按钮仍能精确识别新增浮层并点击目标项。

---

### P0-2：修复 `selfReviewGrants: []` 静默陷阱与并行度可观测性

**目标文件**：[src/config.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/config.ts)、[src/daemon/service.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/service.ts)、[src/acceptance/scheduler.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/scheduler.ts)、[src/acceptance/tasks.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/tasks.ts)

**根因**：
- 本机 `config.json` 同时设置了 `"allowSelfReview": true`、`"accountId": "yuan1"` 和 `"selfReviewGrants": []`；`config.ts` 用 `policy?.selfReviewGrants !== undefined` 判断是否启用五元组白名单，导致空数组 `[].some(...)` 返回 `false`，静默禁掉了所有自审。
- 本机 `config.json` 已配好 `W1`/`W2` 两条泳道与 4 个账号（均 `hasCredential: true`），但 `maxConcurrency: 1` 使 `lanesFor()` 直接返回 `[]`，静默退化为单路且无任何提醒。

**具体改动**：
1. **修复空数组静默禁用自审**：在 [src/config.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/config.ts) 的 `allowsSelfReview`、`canSelfReview`、`sampleSelfReview`、`approvalMember` 中，将是否启用细粒度白名单的判定从 `policy?.selfReviewGrants !== undefined` 统一改为 `!!policy?.selfReviewGrants?.length`（抽取辅助函数 `hasSelfReviewGrants(policy)`）。明确：`allowSelfReview: false` 才禁用自审；空数组 `[]` 等同未启用五元组白名单。
2. **显式并行度告警**：在 [src/daemon/service.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/service.ts) 的 `test_status({detail:true})` 与清单规划摘要中新增 `parallelWarning`：当 `automation.parallel.lanes.length >= 2` 且 `maxConcurrency === 1` 时明确提示当前配置了多泳道但被 `maxConcurrency: 1` 限制为单路串行。
3. **放宽 `sameExecutionSettings` 与断点恢复校验**：
   - 仅当 `environment`、`browser.baseUrl`、`browser.allowedOrigins`、`look.projectId`、`look.appId` 或**已启动/待核分支**的原 `lane` / `accounts` 身份变化时，才阻止续跑。
   - 调整 `maxConcurrency`、补齐 `vars` 默认值、补充 `workflow` 节点或新增独立泳道后，允许安全续跑并对未执行分支生效。

**单测验证**：[tests/account-policy.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/account-policy.test.ts)、[tests/parallel-config.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/parallel-config.test.ts)、[tests/scheduler.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/scheduler.test.ts)

---

### P0-3：造样与规划门禁全面松绑（运行时自动探测取代全量静态手填）

**目标文件**：[src/engine/planner.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/engine/planner.ts)、[src/workflow/calibration.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/workflow/calibration.ts)、[src/engine/seed-recipes.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/engine/seed-recipes.ts)、[src/engine/dms-seed.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/engine/dms-seed.ts)、[src/workflow/index.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/workflow/index.ts)

**根因**：`0.14.0` 中 `S01` 第一步造样被 `recipientControls.submitChange`、`recipients`、`workflow.change.nodes`、`approveResult`、`fileCodeStrategy`、`fileType`、`*Level` 等静态缺口直接拦死（实际建单 0），连带阻塞下游 80 个分支；且 `requiredCalibration()` 在存在任意其他缺口时连带放弃了已经实现的 `discoverLevels()` 自动查库能力。

**具体改动**：
1. **`recipients` 与 `recipientControls` 在隔离环境改为可选**：
   - 在 [planner.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/engine/planner.ts) 的 `preflight()` 和收尾校验中，当 `config.isolated === true` 且未配置 `config.recipients`（空数组）或 `config.recipientControls[button]` 时，改为写入 `warnings`（非阻塞），不再加入 `gaps`。
   - 若用户显式配置了非空 `recipients` 白名单或 `recipientControls[button]`，则仍严格执行匹配核对。
2. **解除 `requiredCalibration()` 的连坐逻辑**：
   - 修改 [calibration.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/workflow/calibration.ts#L78-L85)，允许 `discoverLevels()` 独立自动补齐每个缺失的 `*Level`（`pageLevel`、`inspectionRecordLevel`、`documentRecordLevel`、`batchPackagingRecordLevel`），不再因为旁边还有其他缺口就拒绝执行自动发现。
3. **动态发现 `fileCodeStrategy` / `fileType`**：
   - 当 `config.vars.fileCodeStrategy` / `config.vars.fileType` 为空时，支持在隔离环境下通过 Look 查询本机构有效项或读取页面下拉选项自动选定唯一/首选有效测试项（编号策略优先匹配手动编号策略 `Manually` / 「手动」），并将实际选中的原码与显示名称写入报告证据。
   - 若存在多条候选且无明确首选，仍按规则优先选择已标记有效项并在 `warnings` 中记录选中依据。
4. **动态识别审批节点与回执**：
   - 隔离环境下，当 `workflow[flow].nodes` 为空或缺少 `approveResult` 时，不再在 `preflight()` 阶段直接熔断。
   - 允许在发起后通过 Look 只读查询本批实例号对应的 `act_ru_task` / `act_hi_taskinst` 与 `cpm_ext_task_state`，动态识别当前节点、任务号、处理人及审批办结状态（如 `150 / ProcessDesigner.approve`），并结合本泳道 `drafter` / `reviewer` 与自审策略自动推进。
   - `new` 流程的 `qaReviewer.preview` 和 `readOnly.allow_extend_edit` 仅在业务用例本身显式断言预览或只读时强制检查，不再阻断通用上游造样（`S01`–`S04`）。

**单测验证**：[tests/planner.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/planner.test.ts)、[tests/workflow-calibration.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/workflow-calibration.test.ts)、[tests/seed-recipes.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/seed-recipes.test.ts)、[tests/dms-seed.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/dms-seed.test.ts)

---

### P1-1：解放 `assisted` 操作组能力，移除硬编码中文文案与过度 DOM 限制

**目标文件**：[src/acceptance/assisted.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/assisted.ts)、[src/acceptance/native.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/native.ts)

**具体改动**：
1. **移除中文 `operation` 硬编码白名单**：改造 [assisted.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/assisted.ts#L28-L40) 的 `positiveLaunch()`，不再写死 6 个中文字符串；改为基于结构化字段判定（`s.effect === 'submit'`、存在 `s.flow` 且 `s.component === submitControls[s.flow]`、且 `s.operation` 在本分支已授权 `writes` 集合中）。
2. **支持 Look 断言回执**：扩展 `assisted` 的 `write` 步骤回执校验，除页面独立只读回执文本框外，允许声明 `receipt.mode === 'db'`（以写后通过 Look 只读核验本批业务键/状态落库作为独立回执），避免无独立回执文本框时整步阻塞。
3. **补充受控通用交互原语**：限定在当前测试站点和当前可见业务容器内，支持按标签/角色唯一匹配点击普通操作按钮，以及将非关键只读检查失败降级为「记录证据告警」而非中止整个操作组。仍禁止任意 JS 注入、越权 URL 或绕过写前断点。

**单测验证**：[tests/assisted.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/assisted.test.ts)、[tests/acceptance-task.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/acceptance-task.test.ts)

---

### P1-2：Look 版本变更自动刷新自愈 & Pipe `write after end` 修复

**目标文件**：[src/integrations/transport.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/integrations/transport.ts)、[src/integrations/index.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/integrations/index.ts)、[src/acceptance/assisted.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/assisted.ts)、[src/daemon/pipe.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/pipe.ts)

**根因**：
- 开发环境在测试期间刷新发布后，Look 返回 `evidence_binding_mismatch`，[transport.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/integrations/transport.ts#L165-L166) 立即抛阻塞，当日日志命中 5 次（如 `E4.2.empty` 调 `Look:list_page_actions`）。
- 客户端超时断开后，[pipe.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/pipe.ts#L63) 仍执行 `sock.end(...)`，当日日志出现 3 次 `uncaughtException: write after end`。

**具体改动**：
1. **Look 绑定自愈**：在 `transport.ts` / `integrations/index.ts` 中，对**只读查询**及**尚未进入写前断点（无 `pending-write`）**的分支，收到 `evidence_binding_mismatch` 时自动刷新一次当前发布版绑定并重试 1 次，同时在报告/诊断证据中记录 `publicationRefreshed: { from, to, at }`；仅当写操作正在进行中或重试仍不匹配时才抛 `Blocked`。
2. **修复 `write after end`**：在 [pipe.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/pipe.ts#L50-L66) 的请求回复回调中增加 `!sock.destroyed && !sock.writableEnded` 保护，必要时监听 `close` 取消挂起响应并避免向已结束流写入；确保 `shutdown` 场景下 `server.close()` 仍能正常触发。

**单测验证**：[tests/look.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/look.test.ts)、[tests/daemon-build.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/daemon-build.test.ts)

---

### P1-3：并发调度抗阻塞优化与根因/级联阻塞分层报告

**目标文件**：[src/acceptance/scheduler.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/scheduler.ts)、[src/acceptance/tasks.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/tasks.ts)、[src/acceptance/causes.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/causes.ts)、[src/acceptance/state.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/state.ts)（注：`src/reports/acceptance.ts` 仅负责外部 Markdown 台账汇总，任务级 JSON/HTML 报告由 `state.ts` 中的 `taskReport` 生成）

**具体改动**：
1. **共享前置失败同轮记忆缓存**：在 `SharedSamples` / 调度器中记录本轮已确认不可用的共享前置（如某个 `S01.*` 配置/样本缺失），同任务内后续依赖同一前置的分支直接命中失败缓存，快速标为级联阻塞，不再重复启动浏览器或占用泳道撞同一堵墙。
2. **独立分支立即并发推进**：某个共享前置失败后，调度器不等待全局排空，立即让不依赖该前置的只读/核库/其他独立分支在 `W1`、`W2` 并发推进。
3. **根因与级联阻塞分层统计**：扩展 [causes.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/causes.ts) 的 `breakdown()` 与 `taskReport`，拆分 `rootBlockers`（根因阻塞数及列表）与 `cascaded`（级联受阻数），并将 `blockers` 按 `affected`（解锁分支数）降序排列，在报告和看板摘要突出 Top 3 最值得先修复的阻塞点。

**单测验证**：[tests/scheduler.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/scheduler.test.ts)、[tests/acceptance-task.test.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/tests/acceptance-task.test.ts)

---

### P2：本机配置与插件同步落地（在 P0/P1 代码完成并通过单测后执行）

1. **备份本机配置**：
   ```powershell
   $gxpHome = Join-Path $env:LOCALAPPDATA 'GxpCpmTest'
   $backups = Join-Path $gxpHome 'backups'
   New-Item -ItemType Directory -Force -Path $backups | Out-Null
   Copy-Item -LiteralPath (Join-Path $gxpHome 'config.json') -Destination (Join-Path $backups ("config-before-0.15-{0}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmssfff')))
   ```
2. **修正本机 `config.json` 关键配置**：
   - 将 `automation.parallel.maxConcurrency` 从 `1` 改为 `2`（启用 `W1` / `W2` 双签双泳道并发；若以独立单人/只读分支为主且已校验 `singleRoles`，可按需改为 `4`）。
   - 移除空的 `"selfReviewGrants": []`（恢复 `allowSelfReview: true` + `accountId: "yuan1"` 正常生效）。
   - 补入成都分公司已核实的默认业务参数（来自 2026-12-27 只读核验记录）：
     - `fileCodeStrategy`：手动编号策略 `679faa32-16e9-26a1-31e5-19d133f10c76`
     - `fileType`：质量部 `4EB38AEB-4400-4CC4-A9C1-46E6D6B944CD`
     - `pageLevel`: `"A"`、`inspectionRecordLevel`: `"C"`、`documentRecordLevel`: `"B"`、`batchPackagingRecordLevel`: `"C"`
3. **升级版本号并同步双端插件**：
   - 同步更新 `package.json`、`.codex-plugin/plugin.json`、`skills/gxp-test/SKILL.md` 版本号至 `0.15.0`。
   - 先确认无在途任务和待核回执，安全重启守护进程（`.\gxp-test.cmd stop` → 构建 → `.\gxp-test.cmd start`），再执行 `npm run sync:plugins`。

---

## 三、分阶段实施顺序与验证清单

### 建议实施顺序
1. **第一批（立刻止血 + 消除崩溃）**：P0-1（`menu.ts` 浮层误杀） + P0-2（`selfReviewGrants` 陷阱与并行度告警） + P1-2（Look 自愈与 `pipe.ts` `write after end`）
2. **第二批（打通造样链）**：P0-3（门禁松绑与动态探测）
3. **第三批（提效与可观测）**：P1-1（解放 `assisted`） + P1-3（抗阻塞调度与根因/级联报告）
4. **第四批（配置与发布）**：P2（备份并更新 `config.json`、升版 `0.15.0`、同步双端插件）

### 自动化验证命令
```powershell
# 在 C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest 执行
npm run check
npm test
npm run build
npm run sync:plugins
node scripts/check_hosts.mjs
```
> 提醒：执行单元测试时保持使用隔离的 `CPMTEST_HOME`，不要污染本人运行目录或为验证代码擅自启动线上业务批次。

### 实站验收核对表
- [ ] `test_status({detail:true})` 返回 `version: "0.15.0"`、`staleDaemon: false`、`capacity >= 2`、`parallelWarning` 消失（配置 `maxConcurrency: 2` 后）。
- [ ] 无 `selfReviewGrants`（或空数组 `[]`）且 `allowSelfReview: true` 时，`yuan1` 在获准自审节点判定为允许；设 `allowSelfReview: false` 时仍正确拦截。
- [ ] 并发跑含独立分支的清单时，`W1`、`W2` 可同时活跃推进，报告输出有效 `speedup` 与墙钟耗时。
- [ ] `申请记录 → 记录使用申请 / 复制` 与 `已生效文件 → 新增 / 修订` 不再误报「浮层不属于当前列表」。
- [ ] 隔离环境下未配置 `recipients` / `recipientControls` 时不阻塞规划；`S01` 自动造样能够实际完成建单 ≥ 1 并通过 Look 核库验证。
- [ ] 测试期间发生一次 Look 发布刷新时，只读查询与未写入分支自动刷新重试并记录 `publicationRefreshed`。
- [ ] 守护进程日志中不再出现 `uncaughtException: write after end`。
- [ ] 报告明确拆分 `rootBlockers`（Top 3）与 `cascaded`，不再把上游单一缺口放大成看似全线崩溃的列表。
- [ ] **4 条安全红线全部回归通过**：非 `allowedOrigins` 站点拒绝、排除 `yuan` 且凭据不泄露、电子签名仅在隔离业务页键入 `1` 且不越池、待核写入只允许 `recover` 不盲目重放。
