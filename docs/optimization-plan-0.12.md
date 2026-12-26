# GXP 验收技能（`gxp-test` / `Cpmtest`）0.12.0 优化计划

> **前置条件**：必须先完成并通过 [optimization-plan-0.11.md](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/docs/optimization-plan-0.11.md)（`0.11.0`）全部验收，再基于 `0.11.0` 实施本计划。  
> **适用范围**：`C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest`（`0.11.0` → `0.12.0`）  
> **协作方式**：由 Codex 按本计划实现与自测，完成后交由 Antigravity 按文末验收清单逐项复核。

---

## 一、目标与不可妥协的红线

### 核心目标
在**不弹窗打扰办公、不互相挤下线、不破坏电子签名与业务隔离**的前提下，通过：
1. **单无头 Chromium 进程 + 多隔离 `BrowserContext`**（省一半以上内存/CPU，冷启动快）
2. **账号租约池（`AccountLeasePool`）**（彻底杜绝同一账号并发互踢）
3. **DAG 依赖调度器**（公共前置造数 1 次 → 无冲突分支并发扇出 → 全局参数用例串行互斥）
4. **看板多泳道切换 + 严格单路按需 Screencast**（可随时看任意泳道画面，关页或非选中路 0 编码开销）
5. **单路热路径极致提速**（砍掉重复 `session()` / 悬停、禁无头过渡动画、去签名后硬等、SPA 路由直达、SQLite 节流合并、Look 并发去重）
6. **闭环提速与准确度增强**（Fail-Fast 报错 200ms 早停、只读规划预热 Chromium、长列表搜索框直达、按改动动作精准增量复测）
7. **错误日志与卡死自动诊断**（异常/卡死自动落盘脱敏 JSONL 错误日志 + 卡死诊断快照，硬超时自动释放租约不拖死全局）

将单路耗时再压 **40%–60%**，叠加多账户并行后整体吞吐提升 **2–3 倍+**。

### 不可突破的红线
- **严禁两个并行任务同时使用同一 GXP 账号**（双人审批/双签分支必须原子申请所需账号集合，避免死锁和互踢）。
- **继续硬性排除 `yuan`**，只允许 `allowedAccounts` 中的独立测试账号（如 `yuan1` / `yuan2`，以及后续扩展的 `yuan3` / `yuan4` 等）。
- **绝不关闭、跳过、Mock 或削弱现有电子签名规则**（每条并行泳道均独立挂载自动单签与本泳道双签池，继续键入固定值 `'1'`）。
- **串行互斥保护**：涉及全局系统参数（如 `Dms_AdvancePrint`、`Dms_RecoveryPeriod`）、共享字典或在途冻结拦截（如 `TC-066`）的分支必须排空并行泳道后独占串行运行。
- **不修改 GXP 业务项目源代码**、不绕过验证码/MFA/OTP、不泄露任何凭据；修改本机 `config.json` 前先备份至 `backups/`；单测必须使用隔离的 `CPMTEST_HOME`。

---

## 二、任务拆解

### P0-1：单无头 Chromium 进程 + 多隔离 `BrowserContext` 池 + 账号租约锁

**建议文件**：新增 `src/browser/pool.ts`，改造 `src/browser/session.ts`、`src/browser/index.ts`

1. **单进程多 Context（降内存、提速）**：
   - `headless: true` 时全局复用 **1 个无头 Chromium 进程**（`chromium.launch({ channel, headless: true })`）。
   - 每个真实测试账号（`yuan1`、`yuan2`、`yuan3`、`yuan4`…）对应 1 个完全隔离 Cookie / `localStorage` / `sessionStorage` 的 `BrowserContext`。
   - 登录态通过独立 `storageState` 文件（`profiles/<env>/<host>/<identity>-state.json`，权限 `0o600`，原子写入）持久化；服务重启后优先加载 `storageState` 复用会话，免重复登录。
   - 仅在显式请求 `headless: false` 时单独启动可见持久化窗口，不影响无头池。
2. **账号租约池（`AccountLeasePool`）**：
   - 任务/分支启动前必须向租约池**原子申请**所需的全部账号集合（单账号分支申请 `[account]`，双人审批/双签分支一次性原子申请 `[drafter, reviewer]`，防止两路互等死锁）。
   - 同一账号同一时刻最多只能被 **1** 个活跃任务持有；任务结束、取消或异常退出均在 `finally` 中释放租约。
   - 对被占用的账号采用异步排队等待，绝不抢占或重复登录。

---

### P0-2：并行泳道配置与智能降级

**目标文件**：[src/config.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/config.ts)

在 `configSchema.automation` 中新增可选 `parallel` 策略块：

```json
"parallel": {
  "maxConcurrency": 2,
  "lanes": [
    { "id": "W1", "prefix": "W1-", "drafter": "yuan1", "reviewer": "yuan2", "dualSignAccounts": ["yuan1", "yuan2"] },
    { "id": "W2", "prefix": "W2-", "drafter": "yuan3", "reviewer": "yuan4", "dualSignAccounts": ["yuan3", "yuan4"] }
  ]
}
```

**校验与降级规则**
1. `maxConcurrency` 限制在 **`1..4`**（默认 `2`，命中本机 CPU 与 GXP 测试服后端甜点区，避免开太多路反而引发超时）。
2. 所有出现在 `lanes` 中的账号均必须通过 `assertAccountAllowed`（排除 `yuan`），且**不同泳道之间不得有重叠账号**（发现重叠在 `loadConfig()` 直接报明确 `Blocked`）。
3. **仅配 2 个账号（`yuan1` / `yuan2`）时的智能模式**：
   - 只读校验、单人自审、独立 `smoke` 快测分支自动分别租用 `yuan1`、`yuan2` 实现 **2 路并发**（前缀自动隔离为 `W1-` / `W2-`）。
   - 需要双人审批或 `yuan1 ↔ yuan2` 双签的分支自动原子租用 `[yuan1, yuan2]`，安全互斥运行。
   - 后续只需在 `config.json` 中补入 `yuan3` / `yuan4` 并加入 `W2` 泳道，即可零改代码升级为完整审批流 2 路并发。

---

### P0-3：DAG 依赖调度器（共享前置造数 → 并发扇出 → 串行互斥组）

**建议文件**：新增 `src/acceptance/scheduler.ts`，接入 `src/acceptance/tasks.ts`（并核查 `src/integrations/transport.ts` 并发安全性）

1. **兼容单路模式**：当未配置 `parallel` 或 `maxConcurrency === 1` 时，行为与 `0.11.0` 完全一致。
2. **三阶段 DAG 调度**：
   - **阶段 1（共享前置复用/造数）**：分析所有待跑分支的 `requires` 依赖与业务地图上游节点；公共上游样本（如生效文件、模板记录）只核库复用或自主造数 **1 次**，导出只读变量共享给下游多路分支，避免各路重复造数浪费时间。
   - **阶段 2（无冲突分支并发扇出）**：将互不冲突的 `dedicated` / `smoke` / 只读分支按空闲泳道并发调度（不超过 `maxConcurrency`）；每条分支自动注入：
     - 独立样本前缀（`W1-` / `W2-`），互不抢单；
     - 独占账号租约（通过 `AccountLeasePool`）；
     - 独立 `BrowserDriver.forTask(components, laneAudits)`，保证本泳道单签/双签严格按本泳道 `dualSignAccounts` 执行且互不串账号。
   - **阶段 3（串行互斥组）**：标记 `serial: true` 或涉及全局系统参数（`Dms_AdvancePrint`、`Dms_RecoveryPeriod`）、共享字典、在途冻结拦截（如 `TC-066`）的分支自动等待所有并行泳道排空后独占执行。
3. **写盘与状态串行化**：
   - `Store`（SQLite）、进度事件序号 `seq`、报告生成与原清单 Markdown 回写全部通过单一协调队列串行提交，杜绝并发写竞态、丢行或文件损坏。
4. **Look 长连接并发安全**：
   - 核实常驻 `LookClient`（MCP stdio JSON-RPC）在多路并发查库/核版时按请求 ID 正确配对响应，无串包或状态互相覆盖；必要时对 `setOrgId` / 有状态查询加作用域保护或轻锁队列。

---

### P1-1：看板多泳道实时视角 + 严格单路按需 Screencast

**目标文件**：`src/daemon/live-panel.ts`、`src/browser/live.ts`、`src/daemon/progress.ts`、`src/daemon/task-dashboard.ts`

1. **多泳道视角切换**：
   - 看板顶部「实时只读画面」动态渲染所有活跃账号/泳道按钮（例如 `W1 · yuan1`、`W1 · yuan2`、`W2 · yuan3`、`W2 · yuan4`），并展示当前选中通道正在执行的分支与步骤。
2. **严格单路推流（保证零拖慢）**：
   - 无论后台并发几路，同一时刻最多只对当前选中的 **1 个页面** 开启 CDP `Page.startScreencast`。
   - 切换视角时先对旧页 `Page.stopScreencast`，再对新页开启推流；关闭「实时画面」或关闭看板标签页立即停止全部推流，确保其余并跑泳道 **0% 画面编码开销**。
3. **登录认证自动隐藏**：继续保留在自动登录/验证码/MFA 期间暂停推流并显示“登录认证中（画面已隐藏）”占位提示。
4. **并发效能指标**：在看板摘要和报告中新增并展示活跃泳道数、各分支泳道标签、总墙钟耗时 `parallelMs`、分支累计耗时 `sumBranchMs` 与并发加速比（`sumBranchMs / parallelMs`）。

---

### P1-2：单路热路径极致提速（6 项实测瓶颈）

1. **砍掉热路径重复 `session()` 与悬停查机构**（[runner.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/engine/runner.ts#L77)、[browser/index.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/index.ts#L370)、[session.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/session.ts)）：
   - 对同 URL / 同角色增加短窗口去重，避免 `runner.ts` 和 `browser/index.ts` 在同一步骤连续两次全量校验身份；
   - 仅在首次打开、切换页面或检测异常时执行 `orgHoverSelector` 悬停查机构（单次省 300–600ms），写操作前改用单次 ~0.5ms `page.evaluate` 身份快检。
2. **无头 `BrowserContext` 禁动画 + 拦截无关静态资源**：
   - 仅在无头 `BrowserContext` 中通过 `addInitScript` 注入 CSS `animation-duration: 0.001ms !important; transition-duration: 0.001ms !important;`（不影响任何业务逻辑与 JS 事件）；
   - 按资源类型/白名单拦截无关第三方字体、埋点统计、超大装饰背景图（**严禁拦截验证码图片、业务图片预览、PDF 预览与任何业务 API 接口**）。
3. **消除电子签名后硬等 500ms + 动态轮询退避**（[business.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/adapters/business.ts#L238)）：
   - `handleAudit` 将本轮写接口 HTTP 200 回执 / 成功 Toast 并入提前结束信号（未拿到明确回执前仍保留连签探测，绝不破坏双签与连签规则）；
   - `settle` 固定 45ms 轮询改为 `15ms → 30ms → 60ms` 渐进退避。
4. **SPA 路由直达切页，跳过多级菜单点击**：
   - 利用 `menu-map.json` 与 `session.ts` 已记录的同站点 SPA Hash/路由，切页优先直达；若目标 `pageContainer_<route>` 未挂载再自动回退菜单点击。
5. **SQLite 进度落盘节流合并（关键断点零延迟）**（[runner.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/engine/runner.ts#L45-L50)）：
   - **`beforeWrite` / `pending` / `receipt` / 终态**继续同步即时落盘，确保断点绝对安全；
   - 普通中间步骤改为每 150–250ms 合并落盘一次，显著降低多路并行磁盘 I/O 抖动。
6. **Look 核版/探库请求合并与并发**：
   - 同任务内短 TTL（15–30s）合并重复 `verifyScope()` 与只读元数据查询（in-flight dedup）；
   - `resolvePrerequisites` 对同层无依赖上游节点使用 `Promise.all` 并发探库。

---

### P1-3：Fail-Fast 早停、冷启动预热与精准增量复测（4 项闭环提速与准确度增强）

1. **Fail-Fast 接口 / 红字早停**：
   - 在 `execute` / `handleAudit` / `recover` 等待业务回执时，将本轮写请求 `HTTP >= 400` / 明确业务失败 JSON 及页面新出现的 `.ant-message-error` / `.ant-notification-notice-error` 并入 `Promise.race`；
   - 后端报错在 **~200ms** 内立即早停，直接把错误响应、截图与 Look 动作摘要回吐给 `/gxp-lowcode-debug`，省掉每次失败傻等 10–20 秒超时。
   - **安全边界**：网络超时 / 连接断开 / 结果不明等模糊场景仍坚持“查原回执、禁重放”，绝不误判为未提交而盲目重发。
2. **只读阶段进程预热**：
   - daemon 启动或执行只读 `build_test_plan` 时，异步预热 1 个无头 Chromium 进程与 Look 常驻连接（**不打开业务页、不触发任何登录或写入**），消除真正开测时的 5–10 秒冷启动等待。
3. **长列表 / 待办优先走搜索框精确过滤**：
   - 表格选行（`selectRow` / `readTasks`）遇到带搜索框的长列表时，优先按完整业务单号/实例号精确搜索定位，避免逐页翻页与大 DOM 全表扫描，防止历史测试数据越积越多导致越跑越慢。
4. **按改动动作精准增量复测**：
   - 支持按刚发布的 `actionCodes` 自动反查清单中受影响的分支与此前失败项；未受影响且已通过的分支直接复用结果，避免每次修 1 个小问题都重跑整份清单。

---

### P1-4：结构化错误日志与卡死诊断看门狗（Hang Watchdog）

**建议文件**：新增 `src/storage/diagnostics.ts`，接入 `src/engine/runner.ts`、`src/acceptance/scheduler.ts`、`src/browser/telemetry.ts`、`src/daemon/service.ts`、`src/daemon/task-dashboard.ts`

1. **结构化错误日志落盘（按日轮转）**：
   - 统一写入 `%LOCALAPPDATA%\GxpCpmTest\logs\errors-YYYY-MM-DD.jsonl`（自动保留最近 14 天并控制单文件上限，避免无限膨胀）。
   - 覆盖范围：步骤 `FAILED` / `BLOCKED` / `AssertionFailure`、电子签名失败、Look 调用异常、`daemon` 未捕获异常（`uncaughtException` / `unhandledRejection`）。
   - 每次分支或用例异常同时在 `<reportDir>/diagnostics/<caseId>-<step>-<ts>.json` 生成完整诊断包。
2. **卡死看门狗（Hang Watchdog）**：
   - 为每条活跃泳道的单步执行、Look 调用与账号租约等待挂载心跳计时器。
   - 超过卡死预警阈值（默认单步无进展 `> max(timeoutMs, 20000)` ms，支持可配置 `hangThresholdMs`）时，自动采集一份 **卡死诊断快照**：
     - 当前泳道、角色与脱敏账号、分支 / 用例 / 步骤编号、动作名与卡住时长 `stalledMs`；
     - 当前页面路径（去除 query 参数）、可见弹窗标题、报错 Toast、加载遮罩（`.ant-spin-spinning`）状态；
     - 最近 10 条脱敏网络请求（重点标出 `pending` 未返回与失败 XHR：`method`、`pathname`、`status`、`durationMs`、`actionCode`）以及最近 10 条 `console.error` / `pageerror`；
     - 当前 `AccountLeasePool` 租约占用表与等待队列（一眼定位是否租约排队或死锁）；
     - 自动截取脱敏现场截图 `hang-<caseId>-<step>.png`（登录认证 / 密码框 / 验证码页面自动跳过或打码）。
   - 超过硬超时阈值时安全中止该卡死步骤，记为 `BLOCKED（步骤卡死超时，已写入诊断日志）`，立即释放该泳道账号租约让其他独立泳道继续推进，绝不无限期卡死整个批次。
3. **严格脱敏与便捷查阅**：
   - 所有诊断日志与 JSON 均经过统一字段级脱敏，强制剔除 `password`、`cookie`、`authorization`、`token`、请求体敏感字段与 URL query 参数。
   - 在 `get_test_failures`、`get_test_report`、`list_test_issues` 与看板「异常」页签中直接展示最新错误 / 卡死诊断文件路径与关键摘要，方便直接交给 `/gxp-lowcode-debug` 或人工快速修复。

---

### P2：全面单测、文档同步与 `0.12.0` 发布

1. **必补单测**（全部使用临时隔离 `CPMTEST_HOME`，不触碰真实系统凭据库或用户配置）：
   - **单进程多 Context 隔离测试**：同一无头 Chromium 进程下 2 个 Context 分别登录 `yuan1` / `yuan2`，验证 Cookie/`localStorage` 互不串号，重启后通过 `storageState` 复用免重登。
   - **账号租约防互踢与防死锁测试**：并发提交多个单账号与双账号任务，验证同一账号绝不会被两路同时持有；双账号原子申请无死锁；异常抛出后租约必释放。
   - **DAG 调度与加速比测试**：2 路只读/单人分支在 `yuan1` / `yuan2` 并发执行，验证墙钟耗时明显小于串行累计耗时；公共前置只造数 1 次供 2 路复用；`serial: true` 的全局参数用例绝不与并行泳道时间重叠。
   - **多泳道自动电子签名测试**：2 条泳道（`W1: yuan1 ↔ yuan2`、`W2: yuan3 ↔ yuan4`）同时触发单签和双签，0 人工介入全部通过且绝不触碰 `yuan`。
   - **多泳道看板单路推流测试**：2 路并发期间同一时刻最多只允许 **1** 路 CDP screencast 活跃；切换视角立即停旧开新；关闭全部订阅即停流。
   - **并发写盘一致性测试**：多路同时结束写入 SQLite、生成报告和回写 Markdown 清单，验证 `seq` 单调递增、无丢行、无损坏。
   - **热路径提速与早停测试（P1-2 / P1-3）**：
     - 同 URL 同角色连续步骤去重 `session()`，写前保留轻量身份快检；
     - 无头上下文禁过渡动画且**绝不拦截**验证码图片与业务接口；
     - `handleAudit` 在收到明确 HTTP 200 回执时提前退出，且不破坏连签/双签流程；
     - `HTTP 500` 或新红字 Toast 在 ~200ms 内触发 Fail-Fast 早停（网络断开仍走 `recover` 查原回执）；
     - SQLite 普通中间步骤节流合并，`pending` / `receipt` / 终态同步即时落盘；
     - Look `verifyScope()` 短 TTL 去重与同层前置 `Promise.all` 并发探库；
     - 表格长列表优先按完整业务单号精确搜索定位；按 `actionCodes` 精准筛选受影响分支复用未改动通过项。
   - **错误日志与卡死看门狗测试（P1-4）**：
     - 模拟步骤失败/异常落盘 `logs/errors-*.jsonl` 与 `<reportDir>/diagnostics/*.json`，断言不包含密码 / token / cookie / URL query 参数；
     - 模拟永不返回的步骤或挂起 `pending` XHR，验证触发卡死诊断快照（含租约状态与 `pending` 请求），并在硬超时后自动中止、记为 `BLOCKED` 且释放租约不阻塞其他泳道。
2. **文档同步**：更新 `AI-SETUP.md`（补充 `yuan1~yuan4` 双泳道配置示例）、`skills/gxp-test/SKILL.md`、`skills/gxp-test/references/acceptance.md`、`skills/gxp-test/references/browser.md`、`scripts/antigravity/browser.md`。
3. **版本统一与同步**：升版至 `0.12.0`（`package.json`、`skills/gxp-test/SKILL.md`、`.codex-plugin/plugin.json`），执行 `npm run sync:plugins` 同步 Antigravity 与 Codex 双端插件。

---

## 三、推荐实施顺序

1. **P0-1**：`src/browser/pool.ts`（单无头 Chromium 多 Context + `storageState` + `AccountLeasePool`）  
2. **P0-2**：`src/config.ts`（`parallel` 泳道配置校验与 2 账号智能降级）  
3. **P0-3**：`src/acceptance/scheduler.ts`（DAG 三阶段调度 + 写盘串行队列 + Look 并发安全）  
4. **P1-2**：单路热路径 6 项提速（`session()` 去重、禁无头动画/资源拦截、签名回执早退、SPA 直达、SQLite 节流、Look 去重并发）  
5. **P1-3**：4 项闭环提速（Fail-Fast 报错早停、只读预热、搜索框精确过滤、按改动动作增量复测）  
6. **P1-4**：结构化错误日志（按日轮转脱敏）与卡死看门狗（自动采集诊断快照 + 硬超时释放租约）  
7. **P1-1**：多泳道看板切换 + 严格单路按需 Screencast + 并发效能指标  
8. **P2**：补齐全部单测、更新文档、升版 `0.12.0` 并执行 `npm run sync:plugins` 与连续 2 次 `npm test`

---

## 四、验收命令与检查清单（完成后交 Antigravity 验收）

### 必跑命令（PowerShell 5.1）
```powershell
Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; npm run check
Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; npm run sync:plugins
Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; node scripts/check_hosts.mjs
Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; npm test
```

### 验收打勾表
- [ ] **单进程多 Context + 租约池**：无头模式下共用 1 个 Chromium 进程、多隔离 `BrowserContext` + `storageState` 持久化；同一账号同一时刻最多 1 个任务持有，双账号原子申请无死锁。
- [ ] **泳道配置与防互踢**：`maxConcurrency` 限制 `1..4`；泳道账号重叠/包含 `yuan` 被拒绝；仅 2 账号（`yuan1`/`yuan2`）时只读/单人分支可 2 路并发、双签/双人分支自动互斥。
- [ ] **DAG 调度**：公共前置只造 1 次共享复用；无冲突分支按空闲泳道并发扇出（独立 `W1-`/`W2-` 前缀）；`serial` 用例独占串行；SQLite/报告/清单回写串行无竞态；Look 并发无串包。
- [ ] **电子签名完整保留**：多泳道均独立挂载 `handleAudit` / `confirmAudit`，单签/双签自动键入 `'1'`，绝不触碰 `yuan`。
- [ ] **看板多泳道单路直播**：支持动态切换活跃泳道/账号视角，同一时刻严格最多 1 路 CDP screencast，关页即停流，登录认证阶段自动隐藏；展示并发加速比指标。
- [ ] **单路热路径提速（P1-2）**：`session()` 去重与轻量写前快检生效；无头禁动画且不拦截验证码/业务接口；签名后收到明确回执提前退出不破双签；SPA 直达回退菜单；SQLite 节流合并（关键断点即时落盘）；Look 请求短 TTL 去重与同层并发探库。
- [ ] **闭环提速与准确度（P1-3）**：HTTP ≥ 400 / 红字报错 ~200ms Fail-Fast 早停（模糊结果仍查原回执）；只读规划异步预热无头 Chromium + Look；长列表优先搜索框精确过滤；支持按改动 `actionCodes` 增量复测复用。
- [ ] **错误日志与卡死看门狗（P1-4）**：异常与未捕获错误自动写入 `%LOCALAPPDATA%\GxpCpmTest\logs\errors-YYYY-MM-DD.jsonl`（14 天轮转）与 `<reportDir>/diagnostics/`；卡死自动采集页面/弹窗/loading/`pending` XHR/console/租约队列与脱敏截图，硬超时自动释放租约不拖死全局；全量严格脱敏并在报告与看板可查。
- [ ] **稳定性与发布**：版本统一 `0.12.0`；`npm run check`、`npm run sync:plugins`、`node scripts/check_hosts.mjs` 通过；连续 2 次 `npm test` 全绿（0 failed）；未修改任何 GXP 业务代码、无明文密码泄露。
