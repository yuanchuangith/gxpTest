# GXP 验收技能（`gxp-test` / `Cpmtest`）0.11.0 优化计划

> **适用范围**：`C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest`（当前版本 `0.10.0` → 目标版本 `0.11.0`）
> **协作方式**：由 Codex 按本计划实现与自测，完成后交由 Antigravity 按文末验收清单逐项复核。

---

## 一、目标与不可妥协的红线

### 五大核心目标

1. **真无头静默执行 + 看板实时画面直播（不弹窗、也能随时看）**：Playwright 默认真正 `headless: true`，完全不弹出 Chrome 窗口、不闪任务栏、不抢焦点；同时在现有 `progressUrl` 本地看板页中内嵌按需开启的「实时只读画面」直播面板，随时可视化观察当前操作，关闭看板即零推流开销。
2. **同账号单会话池化（防挤下线）**：同一 GXP 账号（`yuan1` / `yuan2`）跨多个逻辑角色共享唯一个浏览器上下文与登录态，彻底杜绝再次登录把之前登录挤下线。
3. **菜单地图 + 业务地图 + 缓存提速**：构建准确的菜单树、页面路由、表单控件与业务流拓扑，显著提升操作准确度与执行速度。
4. **缺失数据自主造数**：前置数据缺失时，按业务地图拓扑自动造出所需上游数据并核库导出变量，不再一缺数据就阻塞停下。



---

## 二、任务拆解

### P0-1：真无头静默运行 + 看板内嵌「实时只读画面」直播（不弹窗也能随时看）

**现状根因**

- [src/browser/session.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/session.ts)（L101–105）：`openTestBrowser()` 传入 `interactive: true`，导致 `minimized = interactive && requested`、`headless = requested && !minimized`，即使传了 `headless: true` 仍会启动非无头 Chrome 再最小化，在 Windows 上仍可能弹出窗口、闪任务栏、抢焦点。
- 本机 `%LOCALAPPDATA%\GxpCpmTest\config.json` 当前 `browser.headless` 为 `false`。

**具体改造要求**

1. **真无头静默执行** — [src/browser/session.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/session.ts) 与 [src/browser/index.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/index.ts)：
   - 当 `headless` 为 `true`（或未传且配置 `browser.headless === true`）时，启动**真正的 Playwright `headless: true`**（无 GUI 窗口、无任务栏图标、无焦点抢占），不再悄悄降级为 `--start-minimized` 非无头窗口。
   - 仅当调用方显式传 `headless: false` 时，才启动可见窗口供本人交互。
   - 在真无头模式下若遇验证码/MFA/OTP 或未登记凭据，安全关闭该临时无头页并返回明确提示，由用户按需显式调用 `open_test_browser({ role, headless: false })` 在可见窗口处理。
   - 备份并更新本机 `%LOCALAPPDATA%\GxpCpmTest\config.json`，将 `browser.headless` 设为 `true`。
2. **看板内嵌「实时只读画面」直播** — [src/daemon/progress.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/progress.ts)、[src/daemon/dashboard.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/dashboard.ts)、[src/daemon/task-dashboard.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/task-dashboard.ts)、[src/browser/session.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/session.ts)：
   - 在 `ProgressHub` 本地 `127.0.0.1` 服务中新增受保护的只读画面流端点（复用现有随机 token 鉴权，仅监听 `127.0.0.1`，不对外网暴露）。
   - 使用 Playwright 原生 CDP `Page.startScreencast`（JPEG 低带宽约 1–2 FPS，质量 ~60，或按步骤/定时轻帧）将当前活动无头页面实时推到 `progressUrl` 页面的「实时画面」面板中，并支持按 `yuan1` / `yuan2` 切换视角。
   - **按需零开销**：仅当用户打开看板并开启「实时画面」（有活跃订阅者）时才启动 screencast；无人观看或关闭标签页立即 `Page.stopScreencast`，零额外 CPU / 速度损耗。
   - **凭据安全自动遮蔽**：在自动登录输入密码（`authenticating === true`）或检测到登录页/验证码/MFA 时自动暂停推流并显示“登录认证中（画面已隐藏）”占位提示，确保凭据永不出现在直播帧中。

---

### P0-2：同账号单会话池化（根治账号互相挤下线）

**现状根因**

- 本机 `config.json` 中 7 个审核/复核角色均映射到 `identity: "yuan2"`，但各自配置了不同的 `account` 目录名（`departmentReviewer`、`qaReviewer`、`approver` 等）。
- [src/browser/session.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/session.ts) 按 `role.account` 键控 `accounts` Map 与 profile 目录，切换逻辑角色时会新开 Chrome 再登录一次 `yuan2`，导致服务端把前一个 `yuan2` 会话挤下线，既慢又频繁重登。

**具体改造要求**

1. **内核级按真实身份池化** — [src/browser/session.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/session.ts)：
   - 新增 `sessionKey(role)`：当角色配置了明确 `identity`（非 `'@login'`）时，按 `identity.trim().toLowerCase()` 作为共享会话键与持久化 profile 子目录；否则回退 `role.account`。
   - **一账号一上下文**：所有绑定 `yuan1` 的角色共享同一个 Chromium 上下文与 Cookie/Token；所有绑定 `yuan2` 的角色共享同一个 Chromium 上下文与 Cookie/Token。整套流程最多只存在 **2 个无头上下文**（`yuan1` 和 `yuan2`），彻底杜绝同账号多开互踢。
2. **凭据兼容** — [src/credentials.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/credentials.ts)：
   - 确保按逻辑 `role` 解析凭据时，共享 `sessionKey` 不会破坏现有 vault key 校验（兼容已通过 `set-account --identity yuan1|yuan2` 登记的凭据；必要时支持按同一 `identity` 的已登记凭据回退读取，仍经 `assertAccountAllowed` 校验）。
3. **同上下文切角色清理**：
   - 同一共享上下文切换逻辑角色执行时，保留登录态不重登，清理悬停菜单状态并核实无未保存草稿冲突。
4. **外部挤下线检测与温和恢复**：
   - 识别 GXP 被踢下线提示（如“其他地方登录” / “已在别处登录” / 会话失效跳登录页）。若无未保存业务草稿与待核写入，自动按允许账号重登并恢复导航；若有待核写入，仍保留断点核对原回执，不盲重放。

---

### P0-3：菜单地图 + 业务地图 + 定位缓存（提升准确度与速度）

**具体改造要求**

1. **新增统一菜单地图** — `modules/common/menu-map.json`：
   - 建立完整菜单树与路由索引，覆盖 DMS、RMS 核心顶级菜单 → 子菜单 → 目标 `route` → 容器标志 `pageContainer_<route>` → 推荐打开方式（直达路由/菜单点击序列）→ 常用入口按钮。
   - 改造 `BrowserDriver.openMenu()`（[src/browser/index.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/index.ts)）与 `taskPage.open()`（[src/acceptance/task-page.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/task-page.ts)），优先查询菜单地图与已验证缓存路径，减少盲点与重试。
2. **补全业务流程地图**：
   - 完善 [modules/dms/business-map.json](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/modules/dms/business-map.json)：补齐缺失的 `menuPath`（如 `documentreversion`、文件补发、文件打印、归档/销毁等）、关键控件定位器与选项原码、流程上下游依赖（`requires` / `produces` / `dataCheck`）以及可执行、经核实的 `autoSeed.steps`。
   - 新增 `modules/rms/business-map.json`：覆盖 RMS 记录模板/记录申请、审核审批、领用/归还等主要路由、菜单路径、组件与前置依赖拓扑。
   - 增强 [src/map/resolver.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/map/resolver.ts) 及 `build_business_map` / `query_business_map`：合并 curated 业务地图 + 菜单地图 + Look 实时元数据，返回准确的路由路径、控件和依赖链。
3. **执行提速**：
   - 执行中验证成功的菜单路径与控件定位自动写入 SQLite `Learning` 缓存（绑定当前发布版），复跑直接复用跳过重复 DOM 扫描。
   - 独立表单字段优先走 `fillBatch` / `textGroup` 合并填写；用 `waitForApi` / 明确 DOM 状态替代固定长等待；减少无必要的整页扫描与重复 `session` 读取。

---

### P1-1：缺失前置数据自主造数（Auto-Seed）且强制保留自动电子签名

**现状定位**
[src/map/resolver.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/map/resolver.ts) 已有 `resolvePrerequisites` 拓扑排序和 `seedCases`，[src/engine/dynamic.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/engine/dynamic.ts) 已有 `runDynamicCases`，但 `smoke` / `dedicated` / `assisted` 遇到缺前置数据时仍直接 `Blocked` 拒绝造数。

**具体改造要求**

1. 打通自主造数执行引擎（新增独立模块如 `src/engine/seeder.ts` 或强化复用 `src/engine/dynamic.ts`）：
   - 执行目标测试（`smoke`、`dedicated`、`assisted`）前先走 `resolvePrerequisites` 查 Look DB：有可用数据则直接复用并导出变量（极速路径）。
   - 数据缺失且 `node.autoSeed.supported && !node.autoSeed.adminRequired`（且计划/请求启用 `autoSeed`，隔离环境可默认开启）时，按拓扑顺序自动执行 `seedCases`，在真无头 Playwright 中造出所需上游数据。
   - **强制挂载自动电子签名（核心要求）**：自主造数必须通过 `driver.forTask(components, auditRoles(sessions, filteredDualSignAccounts))` 执行；造数过程中的保存、发起、审批弹窗**全部必须经过** `handleAudit` / `confirmAudit` 自动键入 `'1'`（双签在 `yuan1 ↔ yuan2` 间自动完成，排除 `yuan`）。**禁止**在造数路径中关闭、绕过或 Mock 电子签名。
   - 每个上游节点造完后立即调用 Look `probeDataCheck` 核实落库，并导出新生成的业务键（如 `docCode` / `detailId` / `recordId`）供下游测试使用。
   - 遇到 `adminRequired: true` 或造数失败时，精准报告阻塞节点、截图与 Look 证据，单节点最多尝试造数 1 次，避免死循环。
2. 在 `build_test_plan`（含 `smoke`）、`resolve_prerequisites`、`test_task` 返回摘要中明确透出：复用了哪些数据、自主造了哪些数据、触发了几次电子签名及各阶段耗时。

---

### P2：文档同步、全面测试与 `0.11.0` 双端发布

1. **必补单测**（全部使用临时隔离 `CPMTEST_HOME`，不触碰真实系统凭据库或用户配置）：
   - **真无头静默 + 看板实时画面测试**：验证默认 `headless: true` 不降级为 `--start-minimized`、无可见窗口；仅显式 `headless: false` 才开可见窗；遇验证码安全关闭临时无头页并提示显式开窗处理；有订阅者时 `progressUrl` 直播端点能持续推送最新无头页面 JPEG 帧，断开订阅后自动停止推流；在登录认证阶段自动暂停推流不泄漏密码框画面。
   - **同账号单会话防挤下线测试**：多个逻辑角色（`departmentReviewer`、`qaReviewer`、`approver`）均绑定 `yuan2` 连续执行，验证只创建 **1** 个 Chromium 上下文、只登录 **1** 次、0 互踢；模拟“其他地方登录”提示/跳回登录页时可无草稿自动重登恢复。
   - **菜单地图与 DMS/RMS 业务地图测试**：验证 `modules/common/menu-map.json`、`modules/dms/business-map.json`、`modules/rms/business-map.json` schema 校验通过、拓扑无环、菜单路径查询准确。
   - **自主造数 + 自动电子签名端到端测试**：模拟库中缺上游数据时在真无头模式下自动按拓扑造数，造数中的发起/审批触发真实单签和双签（`yuan1 ↔ yuan2`，绝不用 `yuan`），0 人工介入完成并把新业务键传递给下游测试；同时验证 `adminRequired` 不盲造、单节点失败不死循环。
   - **电子签名防退化回归**：`tests/audit.test.ts`、`tests/pilot-browser.test.ts`、`tests/assisted.test.ts`、`tests/credentials-autologin.test.ts` 全部通过。
2. **文档同步**：更新 [AI-SETUP.md](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/AI-SETUP.md)、[skills/gxp-test/SKILL.md](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/skills/gxp-test/SKILL.md)、`skills/gxp-test/references/business-map-guide.md`、`references/pilots.md`、`references/browser.md`、`scripts/antigravity/browser.md`。
3. **版本升级与双端同步**：统一升版至 `0.11.0`（`package.json`、`skills/gxp-test/SKILL.md`、`.codex-plugin/plugin.json`），执行 `npm run sync:plugins` 同步 Antigravity 与 Codex。

---

## 三、推荐实施顺序

1. **P0-1**：真无头静默运行 + 备份并更新本机 `config.json` 的 `browser.headless: true`
2. **P0-2**：同账号单会话池化（防挤下线）+ 凭据兼容 + 被踢检测恢复
3. **P0-3**：新增 `menu-map.json`、完善 DMS 地图、新增 RMS 地图、接入 `Learning` 缓存与批量填表提速
4. **P1-1**：打通自主造数引擎并强制挂载现有自动电子签名逻辑（含双签 `yuan1 ↔ yuan2`）
5. **P2**：同步文档、补齐全部单测、升版 `0.11.0` 并执行 `npm run sync:plugins` 与双次 `npm test`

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

- [ ] **真无头静默 + 看板实时画面**：`headless: true` 时不降级为 `--start-minimized`、不弹出任何窗口、不抢焦点；本机 `config.json` 已备份并设为 `headless: true`；`progressUrl` 内嵌按需「实时只读画面」直播（支持切换 `yuan1`/`yuan2`，关页即停流，登录认证阶段自动隐藏画面防泄密）；遇验证码/MFA 安全提示显式 `headless: false` 处理。
- [ ] **同账号防挤下线**：同 `identity` 多逻辑角色共享 1 个上下文（最多 `yuan1` + `yuan2` 共 2 个上下文），切换角色不重登、不互踢；模拟被踢无草稿可自动重登恢复。
- [ ] **菜单地图与业务地图**：`modules/common/menu-map.json`、`modules/dms/business-map.json`、`modules/rms/business-map.json` 齐全、schema 合法、拓扑无环；`openMenu` / `taskPage.open` 优先命中地图与缓存。
- [ ] **自主造数 + 电子签名保留**：缺失前置时可自动按拓扑造数并核库导出变量；造数中的发起/审批严格走现有自动电子签名（单签/双签 `yuan1 ↔ yuan2`，键入 `'1'`，排除 `yuan`），未关闭/未削弱任何电子签名规则。
- [ ] **提速与稳定性**：独立输入批量化、定位缓存生效；版本统一 `0.11.0`；`npm run check`、`npm run sync:plugins`、`node scripts/check_hosts.mjs` 通过；连续 2 次 `npm test` 全绿（0 failed）。
- [ ] **安全与现场**：未修改任何 GXP 业务代码；无明文密码泄露；`%LOCALAPPDATA%\GxpCpmTest\backups\` 保留修改前备份。
