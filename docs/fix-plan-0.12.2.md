# GXP 验收技能（`gxp-test` / `Cpmtest`）0.12.2 修复计划

> **适用范围**：`C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest`（当前版本 `0.12.1` → 目标版本 `0.12.2`）  
> **问题来源**：`codex://threads/01a2b521-5766-74e2-b00b-2f84d29f45b7` 实测阻塞排查 + 看板随机端口痛点  
> **协作方式**：由 Codex 按本计划实现与自测，完成后交由 Antigravity 逐项复核。

---

## 一、现场问题汇总与红线

### 本轮实测暴露的 3 个直接问题
1. **菜单校验误杀真实 GXP 菜单（导致 `B1.1.request`、`E8.old` 等直接阻塞）**
   - 实测报错：`导航入口位于业务区或不是只读菜单`
   - 定位：[src/browser/menu.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/menu.ts#L34-L45)
2. **无头模式下头像悬浮读机构偶发失败（导致 `B1.1.request` 首轮阻塞）**
   - 实测报错：`无法读取默认登录机构`
   - 定位：[src/browser/session.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/session.ts#L400-L420) / [src/browser/identity.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/identity.ts)
3. **看板随机端口频繁失效 + 无法固定为桌面应用**
   - 1 小时内看板端口随机更换了 6 次（`51187 → 49922 → 50291 → 59993 → 61303 → 62051`），daemon 重启后旧链接立刻 `ERR_CONNECTION_REFUSED`，且每次打开新看板都需要重头点一次「开启实时画面」。
   - 定位：[src/daemon/progress.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/progress.ts) / [src/daemon/live-panel.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/live-panel.ts)

### 不可突破的红线
- **严禁放行真实业务写按钮**（保存/暂存/发起/提交/发布/删除/终止/撤销/同意/审批/退回/退出登录/切换机构）或业务弹窗/数据表行内元素。
- **看板安全边界不变**：仅监听 `127.0.0.1`，不开放裸 `GET /`（`/` 仍返回 `404`），保留 `Host === this.origin`、`Origin`、`Sec-Fetch-Site: same-origin`（对 `POST .../control`）、`Cache-Control: no-store`、CSP 与能力令牌校验。
- **绝不关闭或削弱电子签名规则**（单签/双签 `yuan1 ↔ yuan2`，继续排除 `yuan`）；不绕过验证码/MFA/OTP；不泄露凭据；不修改 GXP 业务项目代码；单测保持端口 `0` 与临时 `CPMTEST_HOME`。

---

## 二、修复任务拆解

### P0-1：修复 `src/browser/menu.ts` `safeMenu()` 误杀真实 GXP 菜单

**现状根因**
[src/browser/menu.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/menu.ts#L34-L45) 的 `safeMenu()` 无差别用：
```js
n.closest('form,tbody,tr,[role=row],[role=dialog],[role=alertdialog],.ant-modal,.layui-layer,[contenteditable=true],[aria-disabled=true],[data-write],button[type=submit]')
```
拦截点击。当 GXP/InBiz 的真实导航菜单区域或列表页顶部只读入口按钮位于外层页面级 `<form>` / 布局 `<table>` 内时会被直接误杀，且报错没有指明具体菜单名和命中条件，难以排障。

**具体改造要求**
1. **精准区分“真实导航菜单 / 顶部只读入口按钮”与“业务数据区”**：
   - 若元素位于真实菜单容器（`[role=menuitem],.ant-menu,.ant-menu-item,.ant-menu-submenu,.edocMenu-normalItem,.edocMenu-popoverItem,.edocMenu-collMenuHeader,.inbiz-menu-item`），只禁止位于业务弹窗/数据行/可编辑表单控件内（`.ant-modal,.layui-layer,[role=alertdialog],.ant-table-tbody,table.ant-table tbody,[contenteditable=true],[aria-disabled=true],[data-write],button[type=submit]`），**不再被页面外层布局 `<form>` 或非数据表布局 `<table>/<tr>` 误杀**。
   - 对 `kind === 'entry'` 的列表页顶部只读入口按钮（如 `新增`、`变更`、`修订`、`分发信息调整`、`申请`），仍要求位于目标 `pageContainer_<route>` 内、不在数据表 `tbody`/弹窗/提交按钮内，允许外层是页面级布局容器（即使包了 `<form>`）；完整保留原有写动词黑名单（`保存|暂存|发起|提交|发布|删除|终止|撤销|同意|审批|退回|退出登录|切换机构`）。
2. **增强报错可诊断性**：
   - 拦截报错带上具体菜单文本与命中的拦截原因（如 `导航入口「记录申请信息」位于业务区或不可用（命中: ...）`），同时避免输出敏感值。
3. **补充 `open: "route"` 菜单回退**：
   - 当 `modules/common/menu-map.json` 某条目标记 `"open": "route"` 且直接路由/地址未命中时，若定义了 `path` 且父级菜单已核实，支持按 `path` 走菜单回退（仍经 `safeMenu` 校验）。
4. **单测覆盖**（`tests/menu-navigation.test.ts`）：
   - 外层 `<form>` / 布局 `<table>` 包裹的 GXP 菜单与列表页顶部「新增」按钮可通过；
   - `.ant-modal` 业务弹窗内按钮、`.ant-table-tbody tr` 数据行内按钮、`保存` / `发起` 写按钮仍被严格拦截。

---

### P0-2：加固默认机构读取（解决无头下悬浮 Popover 偶发 `无法读取默认登录机构`）

**现状根因**
`src/browser/session.ts` 的 `organization()` 强依赖悬浮 `.inbiz-PersonalInfo-simpleview-infobox` 展开 Popover 再读 DOM；在无头降动画或菜单遮挡时容易超时/读空，导致 `B1.1.request` 首轮报 `无法读取默认登录机构`。

**具体改造要求**
1. **复用已绑定同源资料接口** — [src/browser/identity.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/identity.ts)：
   - 在核实 `/gxp2/api/users/getcurrentuserinfo` 的 `Account`、`Name`、`IdentityId` 与当前页面头像一致的同时，若响应中携带有效的当前机构字段（如 `OrgName` / `CompanyName` / `CurrentOrgName` / `OrgId`，须核对字段类型并过滤空值与 `@login`），一并缓存到当前文档 `Profile` 中。
2. **DOM 优先 + 安全重试 + 可信回退** — [src/browser/session.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/browser/session.ts)：
   - 页面 `orgSelector` 可见且唯一时仍优先读 DOM；
   - 若悬浮 `orgHoverSelector` 未展开或超时，先轻移鼠标重试 1 次 hover，仍未取到时安全回退到 `identity.ts` 绑定在当前文档上的可信机构信息；
   - 继续执行 `orgName` 白名单与一致性校验，接口失败或机构不符仍严格 `Blocked`。
3. **单测覆盖**（`tests/gxp-identity.test.ts`）：
   - DOM 悬浮 Popover 不可见时可从同文档已核实资料安全取到机构；
   - 机构不一致或接口失败时仍严格 `Blocked`。

---

### P0-3：固定看板端口（默认 `19836`）+ 持久入口 `/app/<machine-token>` + 断线自动重连 + 一键安装桌面应用（PWA）

#### 1. 固定本地端口 + 冲突优雅回退
- **目标文件**：`src/config.ts`、`src/daemon/progress.ts`、`src/daemon/service.ts`
- `configSchema` 新增可选 `dashboard?: { port?: number }`（范围 `1024..65535`，默认 `19836`）。
- `ProgressHub` 构造支持可选 `preferredPort?: number`（单测默认 `0` 防止并行 `vitest` 争抢端口；`Service` 在非 `VITEST` 环境下传入 `config.dashboard?.port ?? 19836`）。
- `listen()` 优先尝试监听 `preferredPort`；若遇到 `EADDRINUSE`，自动优雅回退到 `0`（随机端口）并在 `test_status` 中返回 `dashboardPortFallback: true`，绝不阻断 daemon 启动。

#### 2. 持久本机入口 `/app/<machine-token>`（PWA 独立桌面应用）
- **令牌持久化**：在 `path.join(home, 'dashboard.json')` 原子写入 `{ token: randomUUID() }`（权限 `0o600`，校验普通文件非符号链接），跨 daemon 重启和跨任务保持不变；裸 `/` 仍返回 `404`。
- **新增同源受保护路由**（全部校验 `Host === this.origin` 及相应 `Origin` / `Sec-Fetch-Site`）：
  - `GET /app/<token>`：统一看板入口页，自动绑定当前活跃任务（`RUNNING` / `NEEDS_BATCH` / `PAUSED` / `AWAITING_CONFIRMATION`），无活跃任务时显示干净的「已连接 GXP Test `v0.12.2` · 等待新任务」待机态，顶部支持轻量切换最近任务；新任务启动后通过 SSE 自动无缝切换。
  - `GET /app/<token>/events`：入口级 SSE 流，推送当前绑定任务快照、增量、最近任务摘要（仅 `id`、`title`、`status`、`updated`）与任务切换事件。
  - `GET /app/<token>/live/<account>` 与 `POST /app/<token>/live/<account>/control`：复用现有 `subscribe()` 与 `controlRequest()`，绑定到当前选中活跃任务，安全规则与严格单路推流不变。
  - `GET /app/<token>/manifest.webmanifest` 与 `GET /app/<token>/icon.svg`：提供标准 PWA 清单（`display: "standalone"`、`start_url: "/app/<token>"`、`name: "GXP 验收看板"`）与 SVG 图标（同步更新 CSP 允许 `manifest-src 'self'` 和 `img-src 'self' data:`），使 Chrome / Edge 可一键「**将此站点作为应用安装**」变成无地址栏独立桌面窗口并固定到任务栏。
- **返回值兼容**：在 `test_status`、`build_test_plan`、`get_test_progress` 中同时返回固定 `dashboardUrl` 与原有单任务 `progressUrl`；旧 `/progress/<uuid>` 保持 100% 向后兼容。

#### 3. 断线自动重连 + 实时画面自动续看偏好
- **目标文件**：[src/daemon/live-panel.ts](file:///C:/Users/yuanchuan/Desktop/git/low_code/Cpmtest/src/daemon/live-panel.ts)
- 在 `/app/<token>` 模式下，daemon 重启连接中断时显示「服务重启中，自动重连…」并按 `1s → 2s → 4s`（上限 `5s`）退避自动重连；服务恢复后自动拉取最新快照无缝继续，无需回对话找新链接。
- 在 `localStorage` 仅保存 1 个布尔开关记忆用户是否手动开启了「实时画面」（默认关闭；点「开启」记住，点「关闭」清除）：
  - 当看板在前台可见（`!document.hidden`）且新任务就绪或重连恢复时，若用户此前开启了实时画面，自动重新订阅当前选中的 1 路画面；
  - 最小化、切走标签页或关闭窗口时立即停流（0% CPU 损耗）；登录/验证码/MFA 仍强制隐藏画面。

---

### P1：文档同步、版本升级与完整验证（`0.12.2`）

1. 升级版本号至 `0.12.2`（`package.json`、`skills/gxp-test/SKILL.md`、`.codex-plugin/plugin.json`），更新 `AI-SETUP.md`、`docs/BROWSER.md`（说明固定 `dashboardUrl` 及 Chrome / Edge「安装为应用」2 步操作）。
2. 补充单测（全部隔离 `CPMTEST_HOME`）：
   - `tests/menu-navigation.test.ts`：外层 `<form>` / 布局 `<table>` 菜单与顶部只读按钮放行；弹窗/数据行/写按钮仍严格拦截；
   - `tests/gxp-identity.test.ts`：DOM 悬浮不可见时从同文档已核实资料安全取机构；不一致/失败仍 `Blocked`；
   - `tests/progress.test.ts`：固定端口绑定与 `EADDRINUSE` 优雅回退；`/app/<token>` 跨重启不变、裸 `/` 与非法 `Host`/`Origin` 返回 `404`；待机态 → 新任务切换 → 重启自动重连；`manifest.webmanifest` / `icon.svg` 可访问且安全头完整；实时画面偏好记忆（可见时自动续看、隐藏/关闭即停流、认证隐藏）。
3. 必跑验证命令（PowerShell 5.1）：
   ```powershell
   Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; npm run check
   Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; npm run sync:plugins
   Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; node scripts/check_hosts.mjs
   Set-Location 'C:\Users\yuanchuan\Desktop\git\low_code\Cpmtest'; npm test
   ```

---

## 三、验收打勾表

- [ ] **P0-1**：GXP 真实菜单（含 `B1.1.request` / `E8.old`）不再被 `safeMenu` 误杀；弹窗、数据行与写按钮仍严格拦截；报错含具体菜单名与原因；`open: "route"` 支持 `path` 回退。
- [ ] **P0-2**：无头模式下悬浮 Popover 不可见时可重试并安全回退同文档可信机构资料；机构不符或接口异常仍 `Blocked`。
- [ ] **P0-3**：固定端口默认 `19836` 且 `EADDRINUSE` 自动回退；`/app/<token>` 持久有效、支持待机与任务切换、daemon 重启自动重连、PWA Manifest/图标齐全可安装为独立应用；裸 `/` 仍 `404`；实时画面支持前台自动续看与隐藏停流。
- [ ] **发布与测试**：版本统一 `0.12.2`；`npm run check`、`npm run sync:plugins`、`node scripts/check_hosts.mjs` 通过；连续 2 次 `npm test` 全绿（0 failed）；未改 GXP 业务代码、无明文密码泄露。

---

## 四、非代码侧的两个现场前置提醒（由本人在本地完成）

在 `codex://threads/01a2b521-5766-74e2-b00b-2f84d29f45b7` 中，除了上述 3 个代码问题外，还有 2 个配置/数据原因导致剩余分支停在阻塞：
1. **`yuan2` 尚未登记本机凭据**：请在本地 PowerShell 运行 `.\gxp-test.cmd set-account --identity yuan2`（输入一次密码，不回显）。
2. **部分业务分支缺少审批节点配置或独立生效/打印样本**（且该轮任务是 `autoSeed: false`）：补齐必要校准或在授权范围开启 `autoSeed: true` 后再续测即可。
