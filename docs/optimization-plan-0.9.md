# GXP 验收技能（`gxp-test` / `Cpmtest`）0.9.0 优化计划

> **适用范围**：`C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest`（当前版本 `0.8.0` → 目标版本 `0.9.0`）  
> **协作方式**：由 Codex 按本计划实现与自测，完成后交由 Antigravity 按文末验收清单逐项复核。

---

## 一、目标与硬边界

### 核心目标
1. 让 `gxp-test` 真正适配隔离开发环境下的 **`/gxp-lowcode-debug` → `/gxp-lowcode-edit` → `/gxp-test`** 全自动迭代闭环。
2. 让 **Antigravity 与 Codex 双端共享常驻 Playwright 高速执行能力**（单条业务流 ~5–10 秒），同时保留各自内置浏览器用于视觉排版 / PDF 预览 / 未知新页面的排查补充。
3. 消除 `0.8.0` 新增 `assisted.ts` 中重新带入的隔离环境误拦、daemon 更新不重启、单测并发偶发超时等问题。

### 不可突破的硬边界（红线）
- **不修改 GXP 业务项目源代码**，所有改动仅限 `Cpmtest` 仓库与对应插件同步产物。
- **不绕过图形/短信验证码、MFA、OTP 或任何真实身份安全校验**；检测到上述控件时必须保留现场并交由本人处理。
- **凭据安全**：密码只存本机安全存储（`credentials.local.json` / keyring），绝不把明文密码写入 MCP 参数、Prompt、日志、报告、截图或仓库文件。
- **保护本机现场**：保留用户现有的 `%LOCALAPPDATA%\GxpCpmTest` 配置、会话和断点；不得强杀正在运行任务的 daemon；所有单测必须使用临时隔离的 `CPMTEST_HOME`。

---

## 二、优化任务拆解

### P0-1：向 Antigravity 开放常驻 Playwright（`dedicated` / `assisted` / `batch`），内置浏览器保留为视觉排查模式

**现状定位**
- [src/mcp/index.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/mcp/index.ts)（L25、L130–208）：`host==='antigravity'` 被强制锁定 `executionMode: 'native'`，仅暴露 14 个工具（Codex 为 23 个），屏蔽了 `batch`、`open_test_browser`、`start_test_run`、`control_test_run`、`get_test_view`、`discover_test_page`、`inspect_test_component`、`runId`、`waitFor`。
- [src/acceptance/planner.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/planner.ts)（L76）：`if (input.host === 'antigravity' || input.executionMode === 'native') return job;`，直接把 Antigravity 全部退回 `native`。
- [src/daemon/service.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/service.ts)（L244）：`b.plan.host === 'antigravity'` 直接拒绝启动专用执行器；`doctor` 返回的 `executionModes` 仅 `['native']`。
- [src/mcp/native-guide.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/mcp/native-guide.ts)（L9）：`NEEDS_BATCH` 指引仅对 `host === 'codex'` 输出 `batchGuide`。

**具体改造要求**
1. 解除 `src/mcp/index.ts`、`src/acceptance/planner.ts`、`src/daemon/service.ts`、`src/mcp/native-guide.ts` 中对 `host === 'antigravity'` 的硬限制，使其与 `codex` 一样支持 `['dedicated', 'assisted', 'native']` 三种模式，以及 `test_task` 的 `batch` / `fallback`、`open_test_browser`、`start_test_run`、`control_test_run`、`get_test_view`、`discover_test_page`、`inspect_test_component`、`runId`、`waitFor`。
2. 保留**单据级不切换浏览器**原则：
   - 默认省略 `executionMode` 时，已标定分支走 `dedicated`，动态可识别分支走 `assisted`（`NEEDS_BATCH`），特殊设备/视觉排查分支走 `native`。
   - 已按 `native` 启动的单据继续留在 Antigravity 内置 `browser` 子代理中完成，不中途切到常驻 Playwright。
   - 明确传入 `executionMode: 'native'` 或遇到 `previewer.html` / 渲染排版排查时仍走内置浏览器。
3. 同步更新插件与契约校验脚本：
   - [scripts/antigravity/browser.md](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/scripts/antigravity/browser.md)：补充 `dedicated` / `assisted` (`NEEDS_BATCH`) 主路径说明，并保留 `native` 内置 `browser` 子代理规则。
   - [scripts/install_antigravity_plugin.mjs](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/scripts/install_antigravity_plugin.mjs)：更新 `plugin.json` 的 `description`，并确保同步分发与 `codex` 一致的必要文件。
   - [scripts/sync_plugins.mjs](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/scripts/sync_plugins.mjs)：同步更新对 `scripts/antigravity/browser.md` 的内容断言（允许包含 `start_test_run` 与 `test_task`），并确认双端核心规则保持一致。
   - [scripts/check_hosts.mjs](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/scripts/check_hosts.mjs)：更新 `antigravity` 工具数量、`batch`/`fallback`、`runId`/`waitFor` 与 `executionModes` 的断言，验证双端都能跑通 `dedicated`、`assisted`、`native` 规划契约。
4. 补充单测：验证 `host: 'antigravity'` 在规划和执行层可正常进入 `dedicated`、`assisted`（`NEEDS_BATCH`）与 `native`，且 `native` 计划仍禁止误启专用执行器。

---

### P0-2：清理 `0.8.0` 新增 `src/acceptance/assisted.ts` 中的残留硬拦截

**现状定位**
[src/acceptance/assisted.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/assisted.ts)（L80–115）在 `0.8.0` 新引入了几处与此前 1–10 项松绑口径冲突的硬拦截：
- L101–103：`recipientControls[s.component]` 未配置时直接 `Blocked('缺少收件范围核对')`，且 `s.recipients` 硬卡 `config.recipients` 白名单。
- L82–84：`s.effect === 'approve'` 强依赖 `config.automation?.allowSelfReview && config.automation.accountId === context.identity`，本机未配齐 `automation` 时会直接阻断。
- L95：`if (node.fields.length || node.opinion) throw new Blocked('需要按已标定审批节点填写专用字段')`，直接拒绝带意见栏/常规字段的审批节点。

**具体改造要求**
1. **收件范围校验**：
   - `config.recipientControls[s.component]` **已配置**时，维持严格采集与校验；**未配置**时不阻断隔离环境业务流（可记录警告到事件或日志）。
   - `config.recipients` 非空时校验白名单；为空时不硬卡白名单。
2. **默认自审兼容**：
   - 当节点包含当前角色且 `config.automation?.allowSelfReview !== false` 时，允许隔离环境按默认自审执行；仅在明确关闭自审（`allowSelfReview: false`）、明确指定了其他审批人账号、或节点不包含当前角色时阻断。
3. **带意见栏 / 常规字段的审批节点**：
   - 允许在 `batch` 操作中先通过 `fillBatch` 填写常规文本字段或 `opinion` 后再点击审批同意/退回，不再一刀切拒绝；若存在未填写的必填专用字段再报错提示。
4. **必须保留的防误操作底线**：
   - 同一对象已取得回执后禁止重复点击；
   - 写入前校验只读业务键 / 流程实例归属；
   - 写入结果不明时进入 `recover` 查原回执，禁止盲重放。
5. 同步更新 `tests/assisted.test.ts`，覆盖以上放宽场景（未配 `recipientControls`、空 `recipients`、默认自审、带 `opinion` 审批）与保留底线（重复回执、错对象、未授权角色、结果不明禁重放）。

---

### P1-1：新增“单动作 / 单页面快测（`smoke`）”轻量入口，适配 `debug → edit → test` 循环

**现状痛点**
目前 `build_test_plan({ suite: 'acceptance' })` 必须提供整份 `进度.json` 和 Markdown 清单。修完单个低代码动作后，缺少一条“传一个动作码或页面路由就跑一次主路径 + 核库 + 回吐缺陷证据”的轻量命令。

**具体改造要求**
1. 扩展 [src/plans/scenario.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/plans/scenario.ts)、[src/mcp/index.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/mcp/index.ts) 与 [src/daemon/service.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/service.ts)，在 `suites` 中增加 `'smoke'`，支持：
   ```json
   { "suite": "smoke", "action": "<动作编码>", "page": "<可选路由>", "role": "<可选角色>", "executionMode": "dedicated|assisted|native" }
   ```
   无需 `importId` 和清单文件。
2. 串联现有能力：
   - 按 `action` 或 `page` 调用现有业务地图查询（`query_business_map`）定位入口与前置节点；
   - 优先查库复用可用前置数据（`resolve_prerequisites`），无数据则按拓扑提示或生成前置路径；
   - 通过常驻 Playwright 执行主路径并触发 `verify_db_assertion` 核库。
3. 失败结构化输出：自动附带供 `/gxp-lowcode-debug` 消费的证据摘要（页面报错文本、近期 XHR 失败、截图路径、Look 核查到的动作/草稿/表状态摘要），不暴露凭据。
4. 在 [skills/gxp-test/SKILL.md](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/skills/gxp-test/SKILL.md) 与 `skills/gxp-test/references/pilots.md` 中补充 `suite: "smoke"` 简明示例，并补充离线单测。

---

### P1-2：常驻 Daemon 构建指纹检测与空闲优雅热重启

**现状痛点**
每次 `npm run sync:plugins` 更新 `dist/` 后，已运行的 `dist/daemon/start.js` 仍停留在旧进程，容易出现“代码已改并同步，实际跑的还是旧逻辑”。

**具体改造要求**
1. 在 [src/daemon/pipe.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/pipe.ts) 和 [src/daemon/service.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/service.ts) 中新增构建指纹函数 `buildStamp()`，组合 `package.json` 的 `version` 与关键产物（如 `dist/daemon/service.js`、`dist/adapters/native-ui.js`、`dist/acceptance/assisted.js`、`dist/acceptance/tasks.js`）的 `mtimeMs` + `size`。
2. `ping` 响应扩展为：
   ```ts
   { version: '0.2.0', pkgVersion: string, buildStamp: string, busy: boolean }
   ```
   其中 `busy = Boolean(this.active || this.tasks.executing)`（注意保持现有 `version: '0.2.0'` 协议字段兼容）。
3. 在 `pipe.ts` 的 `alive()` 中对比当前磁盘 `buildStamp` 与 daemon 返回值：
   - **一致**：直接复用；
   - **不一致且 `!busy`**：自动发送 `{ op: 'stop' }` 并等待旧进程退出，再由 `launch()` 拉起新版 daemon；
   - **不一致且 `busy === true`**：绝不强杀正在执行的任务，继续复用并在 `doctor` / `test_status` 中返回 `staleDaemon: true` 与简短提醒。
4. 补充单测：覆盖“指纹一致复用”、“指纹变更且空闲自动热重启”、“指纹变更且 `busy: true` 不中断仅置 `staleDaemon: true`”。

---

### P1-3：增强多角色自动登录与状态自检

**现状痛点**
本机 `config.json` 可配置多个角色（如 `yuan` / `yuan1` / `yuan2` 对应各岗位），但目前 `open_test_browser` 在 `host` 模式下写死 `manual: true, headless: false`，且 `test_status` 看不到各角色凭据与 `automation` 是否就绪。

**具体改造要求**
1. 扩展 `open_test_browser` 参数（对 `codex` 与 `antigravity` 同步开放）：
   - `headless?: boolean`（默认保留可见窗口或按配置，支持传 `true` 后台跑、`false` 可见运行不抢鼠标）；
   - `autoLogin?: boolean`（默认当本机凭据库已存该角色凭据且页面无验证码/MFA 时，复用现有 `credentials-autologin` 流程自动登录；无凭据或遇到验证码/MFA 时，保留可见窗口交本人完成，绝不从 MCP 参数接收密码）。
2. `test_status({ detail: true })` 增加安全自检字段（严禁输出任何密码或密文）：
   - `roles.<role>.hasCredential: boolean`
   - `automation: { allowSelfReview?: boolean; accountId?: string; dualSignAccounts: string[] }`
   - `staleDaemon: boolean`
   - `pkgVersion: string`
3. 在 [AI-SETUP.md](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/AI-SETUP.md) 中补充为隔离环境 `yuan` / `yuan1` / `yuan2` 配置本机凭据与 `automation` 的最简示例（提醒使用独立测试账号，勿提交凭据文件）。

---

### P2：主技能文本同步、测试稳定性加固与 `0.9.0` 发布同步

1. **主技能文本同步**：在 [skills/gxp-test/SKILL.md](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/skills/gxp-test/SKILL.md) 第 6 条「电子签名与审计留痕」中补齐普通密码框兜底说明（`input[type=password]` / `.ant-input-password input`），与 `references/operations.md`、`references/browser.md`、`native-guide.ts` 保持一致。
2. **并发真实 Chrome 单测加固**：排查并适当放宽 `tests/draft.test.ts`、`tests/browser.test.ts`、`tests/pilot-browser.test.ts`、`tests/audit.test.ts` 中在 `npm test`（`--maxWorkers=2`）并发负载下过紧的夹具超时（如 `500ms` / `1800ms`），确保不会因本机 CPU 争抢偶发红灯；但保留对“超时不重提 / 不乱输入”的语义断言。
3. **版本统一与同步**：将版本升至 `0.9.0`（`package.json`、`skills/gxp-test/SKILL.md`、`.codex-plugin/plugin.json`），执行 `npm run sync:plugins` 同步 Antigravity 与 Codex 双端插件。

---

## 三、推荐实施顺序

1. **P0-1**：放开 Antigravity 常驻 Playwright（`dedicated` / `assisted` / `batch`）并更新同步/契约脚本  
2. **P0-2**：清理 `src/acceptance/assisted.ts` 残留硬拦截并更新测试  
3. **P1-2**：实现 daemon `buildStamp` 检测与空闲自动热重启  
4. **P1-3**：增强 `open_test_browser` 自动登录参数与 `test_status` 安全自检  
5. **P1-1**：新增 `suite: "smoke"` 单动作/单页面快测入口及缺陷摘要回吐  
6. **P2**：同步 `SKILL.md`、加固并发单测、升版 `0.9.0` 并执行 `npm run sync:plugins`

---

## 四、验收命令与检查清单（完成后交 Antigravity 逐项核验）

### 必跑命令（PowerShell 5.1，使用 `;` 分隔）
```powershell
Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; npm run check
Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; npm run sync:plugins
Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; node scripts/check_hosts.mjs
Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; npm test
```

### 验收打勾表
- [ ] **P0-1**：`host: 'antigravity'` 在 `mcp/index.ts`、`planner.ts`、`service.ts`、`native-guide.ts` 与 `check_hosts.mjs` 中支持 `dedicated` / `assisted` (`NEEDS_BATCH`) / `native` 三种模式，不再锁死 `native`；单据级不切换浏览器原则仍成立。
- [ ] **P0-2**：`assisted.ts` 在未配 `recipientControls`、空 `recipients`、未配 `allowSelfReview`、审批带 `opinion`/常规字段时不误拦；保留重复回执、错对象、未授权角色、结果不明禁重放底线；`tests/assisted.test.ts` 全绿。
- [ ] **P1-1**：`build_test_plan({ suite: 'smoke', action })` 或传 `page` 可无需 `importId`/清单规划并串联地图、前置与失败缺陷证据摘要；离线单测通过。
- [ ] **P1-2**：daemon `ping` 返回 `buildStamp` 与 `busy`；指纹变化且空闲时自动重启；`busy === true` 时不强杀仅返回 `staleDaemon: true`；单测通过。
- [ ] **P1-3**：`open_test_browser` 支持 `headless` / `autoLogin` 且不从 MCP 接收凭据、遇验证码必停交本人；`test_status({ detail: true })` 返回 `hasCredential`（布尔值）、`automation`、`staleDaemon`；`AI-SETUP.md` 已更新。
- [ ] **P2**：`SKILL.md` 第 6 条已同步普通密码框兜底；版本号统一为 `0.9.0`；`npm run check`、`npm run sync:plugins`（双端一致）通过；连续 2 次 `npm test` 全部通过（0 failed）。
- [ ] **安全与现场**：未修改任何 GXP 业务项目代码；未向报告/日志/MCP 泄露凭据；未破坏 `%LOCALAPPDATA%\GxpCpmTest` 配置与会话。
