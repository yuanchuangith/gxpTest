# GXP 验收技能（`gxp-test` / `Cpmtest`）0.10.0 优化计划

> **适用范围**：`C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest`（当前版本 `0.9.0` → 目标版本 `0.10.0`）
> **协作方式**：由 Codex 按本计划实现与自测，完成后交由 Antigravity 按文末验收清单逐项复核。

---

## 一、目标与硬边界

### 核心目标

1. **补齐本机多角色配置与 `automation` 策略块**，并提供按 `identity`（`yuan1` / `yuan2`）一键批量登记凭据的 CLI，避免对 8 个逻辑角色重复输 8 次密码。
2. **实现全链路常驻 Playwright 全自动登录**（首次打开、会话过期自动重登、`assisted` / `smoke` / `dedicated` 无缝拉起），同时在代码与配置层**硬性排除 `yuan`，只允许使用 `yuan1` 和 `yuan2`**（双签也严格在 `yuan1 ↔ yuan2` 间完成）。

---

## 二、任务拆解

### 任务 1（P0）：账号隔离策略——硬性排除 `yuan`，仅允许 `yuan1` 和 `yuan2`

#### 1.1 配置与策略函数：[src/config.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/config.ts)

- 在 `configSchema.automation` 中新增可选字段（去重 + `trim`）：
  - `allowedAccounts?: string[]`（白名单，例如 `["yuan1", "yuan2"]`）
  - `excludedAccounts?: string[]`（排除名单，例如 `["yuan"]`）
- 新增并导出纯函数（比较时 `trim().toLowerCase()` 精确匹配，防止 `Yuan` 绕过 `yuan`）：
  - `isAccountAllowed(policy, accountId): boolean`：命中 `excludedAccounts` 返回 `false`；`allowedAccounts` 非空且不在其中返回 `false`；否则返回 `true`。
  - `assertAccountAllowed(policy, accountId, scene?)`：不通过时抛出明确 `Blocked`（如 `账号 yuan 已被策略排除，仅允许使用：yuan1、yuan2`）。
  - `filterAllowedAccounts(policy, pool): string[]`：过滤候选账号池（如双签池）。

#### 1.2 全链路 5 处强制拦截

1. **凭据登记** — [src/credentials.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/credentials.ts) `saveAccount()`：
   - 写入 Windows 凭据管理器前调用 `assertAccountAllowed(config.automation, username)`，拒绝登记被排除账号（如 `yuan`）。
2. **凭据读取与自检** — [src/credentials.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/credentials.ts) `resolveRoleCredential()` / `hasRoleCredential()`：
   - 解析到的 `username` 违反策略时，`resolveRoleCredential()` 抛明确 `Blocked`（提示用允许账号重新登记）；`hasRoleCredential()` 返回 `false`。
   - [src/daemon/service.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/service.ts) `readiness()` 在 `roles.<role>` 下新增布尔字段 `policyBlocked`（仅布尔值，不泄密）。
3. **浏览器登录与会话核验** — [src/browser/session.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/session.ts)：
   - `tryAutoLogin()`：填写登录框前调用 `assertAccountAllowed(policy, cred.username)`。
   - `loginState()` 与 `session()`：读到页面实际 `identity` 后调用 `assertAccountAllowed(policy, actualIdentity)`。
   - **旧 Cookie 残留 `yuan` 自动清退切换**：当首次打开持久化窗口（`reused: false`）发现站点已缓存登录为被排除账号（如 `yuan`）、且允许自动登录（`allowAttempt: true`）、且无未保存草稿/弹窗时，自动清理该测试 Origin 的 Cookie / `localStorage` / `sessionStorage` 并重载登录页，随后用本角色已登记的允许账号（`yuan1` / `yuan2`）自动登录。若为复用窗口、存在未保存草稿或 `autoLogin: false`，保留现场并抛 `Blocked`。
4. **电子签名双签候选池** — [src/adapters/business.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/adapters/business.ts) `auditRoles()` & [src/acceptance/tasks.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/tasks.ts)：
   - 双签池强制经 `filterAllowedAccounts(config.automation, pool)` 过滤；在 `allowedAccounts: ["yuan1","yuan2"]`、`excludedAccounts: ["yuan"]` 下自动形成 **`yuan1 ↔ yuan2` 互为双签**，绝不选用 `yuan`。
5. **自动化入口统一校验** — [src/acceptance/dedicated.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/dedicated.ts)、[src/acceptance/tasks.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/tasks.ts)、[src/daemon/service.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/service.ts)（`calibrate()`、`smokeCommand()`）：
   - 绑定会话身份后均调用 `assertAccountAllowed`。

---

### 任务 2（P0）：全链路常驻 Playwright 全自动登录补齐

1. **修复复用窗口会话过期无法自动重登** — [src/browser/session.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/session.ts)（L95–115）：
   - 现状：`reused: true` 分支写死了 `this.loginState(role, opened.page, false)`，窗口因 Cookie 过期回到登录页时不会自动重登。
   - 改为：当 `!manual && this.autoLogin`、页面无未保存草稿/弹窗、且明确处于登录页（密码框可见、身份元素不可见、无验证码/MFA）时，允许执行一次自动重新登录；存在草稿或身份挑战时仍保留现场交本人。
   - 核查并兼容 GXP 登录页常见选择器（含 `登 录` 带空格按钮、隐藏 input 干扰等），保持严格唯一匹配与验证码即时暂停护栏。
2. **补齐未自动拉起登录的执行入口**：
   - [src/acceptance/tasks.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/tasks.ts) / [src/acceptance/assisted.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/acceptance/assisted.ts)：进入 `NEEDS_BATCH` 执行 `batch`（`open` / `discover` / `runPlan` 等）前，若该角色专用窗口未打开或未登录，自动调用 `openTestBrowser(role)`（默认 `autoLogin: true`）完成登录，无需手工先调一次 `open_test_browser`。
   - [src/daemon/service.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/service.ts)：`stage()`、`smokeCommand()` 与 `draft`（`prepare_change_draft`）在目标角色窗口未打开时统一调用 `openTestBrowser(role)`（已登录直接复用；未登录且凭据就绪则自动登录；无凭据或遇验证码/MFA 则明确返回需本人登录提示并保留可见窗口）。
3. **自检信息透明化** — [src/daemon/service.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/service.ts) `readiness()`：
   - `test_status({ detail: true })` 的 `automation` 返回 `{ allowSelfReview, accountId, allowedAccounts, excludedAccounts, dualSignAccounts }`；
   - `roles.<role>` 返回 `{ identity, hasCredential, policyBlocked }`（仅配置值与布尔值，绝不暴露凭据）。

---

### 任务 3（P1）：补齐本机多角色配置与一键批量凭据登记 CLI

#### 3.1 扩展 CLI 批量登记/清理命令 — [src/cli/index.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/cli/index.ts) & [src/credentials.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/credentials.ts)

- 扩展 `.\gxp-test.cmd set-account` 支持 `--roles <r1,r2,...>` 和 `--identity <id>`：
  - `.\gxp-test.cmd set-account --identity yuan1`：自动筛选 `config.json` 中 `identity === 'yuan1'` 的全部角色，交互式输入一次用户名与密码（不回显，经过 `assertAccountAllowed` 校验）后批量写入 Windows 凭据管理器并原子更新 `credentials.local.json`。
  - `.\gxp-test.cmd set-account --identity yuan2`：同理一次配齐全部 `yuan2` 角色。
  - 新增 `.\gxp-test.cmd remove-account --role <role>`（或 `--identity <id>`），方便清理旧的 `yuan` 凭据绑定。

#### 3.2 更新本机 `%LOCALAPPDATA%\GxpCpmTest\config.json`（先备份，不写密码）

1. **先备份**：复制原文件到 `%LOCALAPPDATA%\GxpCpmTest\backups\config-before-0.10-<timestamp>.json`。
2. **保留原有字段**：不改动现有 `environment`、`baseUrl`、`allowedOrigins`、`look`、`workflow`、`components`、`navigation`、`calibrations` 等。
3. **更新角色 `identity` 分工（绝不含 `yuan`）**：
   - `drafter` → `"identity": "yuan1"`
   - `departmentReviewer`、`relatedReviewer`、`qaReviewer`、`approver`、`trainingReviewer`、`qaConfirm`、`effectiveConfirm` → `"identity": "yuan2"`（保留各自原有 `account` 目录名，避免会话互串）。
4. **写入 `automation` 块**：
   ```json
   "automation": {
     "allowSelfReview": true,
     "accountId": "yuan1",
     "allowedAccounts": ["yuan1", "yuan2"],
     "excludedAccounts": ["yuan"],
     "dualSignAccounts": ["yuan1", "yuan2"]
   }
   ```
5. **不碰密码**：不在 `config.json` 或仓库中写任何密码；旧 `credentials.local.json` 若仍绑定 `yuan`，在验收报告中提醒用户清理并重录 `yuan1` / `yuan2`。

---

### 任务 4（P2）：文档同步、单测覆盖与 `0.10.0` 双端发布

1. **文档同步**：
   - 更新 [AI-SETUP.md](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/AI-SETUP.md)、[skills/gxp-test/SKILL.md](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/skills/gxp-test/SKILL.md)、`skills/gxp-test/references/operations.md`、`skills/gxp-test/references/browser.md`、`scripts/antigravity/browser.md`，说明 `allowedAccounts` / `excludedAccounts`、`yuan` 排除策略、`set-account --identity` 批量登记与全自动登录行为。
2. **新增/扩展单测**（全部使用临时隔离 `CPMTEST_HOME`，不触碰真实凭据库或真实配置）：
   - `yuan`（及大小写变体 `Yuan`）在 `saveAccount`、`resolveRoleCredential`、`tryAutoLogin`、`session` 核验、双签候选池、`dedicated`/`assisted`/`smoke` 校准全部被拦截；
   - 残留 `yuan` Cookie 的持久化 profile 在首次干净打开 + `autoLogin: true` 时自动清退并改登 `yuan1`；有未保存草稿或 `autoLogin: false` 时保留现场不强清；
   - 已打开复用窗口因会话过期跳回登录页时自动重登 `yuan1` / `yuan2`；
   - `assisted` (`NEEDS_BATCH`) 与 `smoke` 未预先调 `open_test_browser` 时自动拉起登录；
   - 双签在 `allowedAccounts: ["yuan1","yuan2"]` / `excludedAccounts: ["yuan"]` 下严格只在 `yuan1 ↔ yuan2` 间切换，绝不选 `yuan`；
   - 遇验证码/MFA/OTP 立即保留可见窗口交本人，返回值与日志零密码泄露；
   - `set-account --identity` 与 `remove-account` 逻辑单测（mock vault 写入，不污染真实凭据管理器）。
3. **版本升级与同步**：
   - 统一升版至 `0.10.0`（`package.json`、`skills/gxp-test/SKILL.md`、`.codex-plugin/plugin.json`），执行 `npm run sync:plugins` 同步 Antigravity 与 Codex 双端插件。

---

## 三、推荐实施顺序

1. **任务 1.1**：`src/config.ts` 新增 `allowedAccounts` / `excludedAccounts` 与纯函数
2. **任务 1.2 + 2.1**：`src/credentials.ts`、`src/browser/session.ts` 全链路账号隔离、旧 Cookie 清退与会话过期自动重登
3. **任务 1.2（续）+ 2.2 + 2.3**：`business.ts`、`dedicated.ts`、`tasks.ts`、`assisted.ts`、`service.ts` 自动拉起登录与自检字段
4. **任务 3.1 + 3.2**：CLI 批量登记/清理命令 + 备份并更新本机 `%LOCALAPPDATA%\GxpCpmTest\config.json`
5. **任务 4**：文档同步、单测、升版 `0.10.0`、`npm run sync:plugins` 与验证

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

- [ ] **账号隔离策略**：`yuan` / `Yuan` 在登记、读取、登录、会话核验、双签池、任务校准 5 处全部被硬拦截；双签严格只在 `yuan1 ↔ yuan2` 间完成。
- [ ] **旧 Cookie 清退**：持久化 profile 残留 `yuan` 登录态时，干净打开 + `autoLogin` 自动清理该站点存储并改登 `yuan1` / `yuan2`；有草稿或 `autoLogin: false` 时保留现场不强清。
- [ ] **全自动登录**：会话过期回登录页自动重登；`assisted` / `smoke` / `dedicated` / `draft` 未预先开窗时自动拉起登录；遇验证码/MFA/OTP 仍保留可见窗口交本人且零密码泄露。
- [ ] **本机配置与备份**：`%LOCALAPPDATA%\GxpCpmTest\backups\` 存在修改前备份；`config.json` 已配 `automation`（`allowedAccounts: ["yuan1","yuan2"]`、`excludedAccounts: ["yuan"]`、`dualSignAccounts: ["yuan1","yuan2"]`）且所有角色 `identity` 均只使用 `yuan1` / `yuan2`；`test_status({detail:true})` 返回 `policyBlocked` 与完整 `automation` 状态。
- [ ] **批量 CLI**：`set-account --identity` / `--roles` 和 `remove-account` 实现完整并有单测。
- [ ] **发布与测试**：版本统一 `0.10.0`；`npm run check`、`npm run sync:plugins`、`node scripts/check_hosts.mjs` 通过；连续 2 次 `npm test` 全部通过（0 failed）；未修改任何 GXP 业务项目代码。

---

## 五、验收后用户在本地只需做的 2 步

Codex 完成且 Antigravity 验收通过后，你自己在本地 PowerShell 执行以下 2 条命令（输入一次密码即可批量绑定对应角色，均不回显）：

```powershell
Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'
.\gxp-test.cmd set-account --identity yuan1
.\gxp-test.cmd set-account --identity yuan2
```

完成后调用 `test_status({detail:true})`，确认所有角色 `hasCredential: true` 且 `policyBlocked: false`，即可在 Antigravity 或 Codex 中全自动运行 `/gxp-lowcode-debug` → `/gxp-lowcode-edit` → `/gxp-test` 闭环。
