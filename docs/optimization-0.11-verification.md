# GXP Test 0.11.0 双端复核单

2026-12-27（北京时间） · [实施计划与验收清单](optimization-plan-0.11.md)

Antigravity 已按第 4 节对源码、测试与本单逐项完成只读复核，未发现阻塞性实现缺陷，建议合入。命令结果与本机备份由 Codex 核实；以下三项本机启用条件仍需处理。

## 如何启用

- 已同步 Antigravity `0.11.0`、Codex `0.11.0+codex.local-20261226-174700465591`。两端的 stdio 工具各 23 项，通用入口 11 项，旧版独立入口 26 项。安装副本检查包含 RMS 申请入口和带 T01 的条件造数计划。
- 本机 `%LOCALAPPDATA%\GxpCpmTest\config.json` 仅将 `browser.headless` 从 `false` 改为 `true`。原文件备份在 `%LOCALAPPDATA%\GxpCpmTest\backups\config-before-0.11-20261227-010849-274.json`。未迁移或清理旧角色目录。
- 安装后的 `test_status({detail:true})` 返回 `pkgVersion:"0.11.0"`、`source:"local-config"`、`staleDaemon:true`、`RESTART_REQUIRED`。原服务不能加载新账号策略。先由原任务负责人核对 B2 待核回执及未保存内容，安全结束旧服务，再刷新两端 MCP 和插件、新建对话，确认 `staleDaemon:false`。不要强关窗口或重发审批。见[本机启动说明](../AI-SETUP.md)。
- 本机 `yuan1` 的凭据已登记。`yuan2` 所属的 7 个角色还需本人运行 `.\gxp-test.cmd set-account --identity yuan2` 一次，具体以新版状态的 `hasCredential` 和 `policyBlocked` 为准。凭据就绪不代表已登录。
- `build_test_plan({suite:"smoke",page:"newdocument",autoSeed:true})` 只规划。`seed.recipes[].gaps` 列出需新建时才用到的校准。本机缺变更审批节点及回执、任务表、接收范围、编号策略、文件类型、页记录等级等。执行负责人应按隔离站点的授权值完成[校准](CASES.md)，不把示例审批人或测试夹具值写入本机配置。已有合格前置可直接复用。

## 按第 4 节复核

| 目标 | 检查入口与结果 |
| --- | --- |
| 真无头和直播 | 默认真无头，显式 `headless:false` 才启动可见窗口。回环站点实测真实 Chrome → CDP → 本机看板；先不推流，开启后核验 JPEG 像素变化、身份切换、认证清屏、多订阅及最后一个看板离开后停止。直播不进入报告。[直播](../tests/live.test.ts) · [权限](../tests/progress.test.ts) · [登录挑战](../tests/credentials-autologin.test.ts) |
| 身份池 | 部门审核、QA、审批共用一个 `yuan2` 上下文，登录一次；无草稿、无待核写入时恢复受信导航。草稿、回执未明、真实认证挑战不重放。[会话策略](../tests/session-policy.test.ts) · [凭据绑定](../tests/account-issues.test.ts) |
| 地图与缓存 | 30 个菜单入口，DMS 16 页 / 21 节点，RMS 14 页 / 14 节点。校验路径、容器、别名、拓扑及旧缓存兼容。隔离复跑命中菜单与字段缓存，控件清单扫描由 1 次降至 0 次；这不是完整业务线的耗时对比。[目录](../tests/map-catalog.test.ts) · [导航](../tests/menu-navigation.test.ts) |
| 按需造数 | 默认只复用；明确允许 `autoSeed:true` 后，`dms.doc_change_new` 调用 T01。快测与 B23 操作组均走真实无头 Chrome 及单、双签弹窗：一次发起、一次审批，累计 3 个签名槽（`yuan1`，`yuan1 / yuan2`）。按机构与本批明细 ID 复核，实际用新编号和 ID 填写并回读。管理员配置缺失、只有别批数据符合时保留截图，重复启动不重发。[端到端](../tests/auto-seed-browser.test.ts) · [清单续接](../tests/assisted.test.ts) |
| 范围 | A4、B2 及指定原单保留各自的来源约束。不将未校准的 RMS 组合或其他地图节点当成可写脚本。测试使用临时配置、回环页面和隔离 Look 读取适配，不计为真实站点通过。 |

## 验收命令

Windows PowerShell 5.1。各轮使用独立临时 `CPMTEST_HOME`。

| 命令 | 结果 |
| --- | --- |
| `npm run check` | TypeScript 通过 |
| `npm run sync:plugins` | 构建、双端安装、版本与关键规则比对、宿主探测通过 |
| `node scripts/check_hosts.mjs` | 两宿主分别返回清单 PLANNED、原生观察 FINISHED，通用和旧入口工具集符合预期 |
| `npm test` 第 1 轮 | 240 通过，0 失败，5 条件跳过，208.93 秒 |
| `npm test` 第 2 轮 | 240 通过，0 失败，5 条件跳过，183.25 秒 |

其中电子签名 7 项、参数化浏览器 4 项、操作组 14 项、自动登录 10 项、会话策略 12 项和造数端到端 4 项均通过。未提供 `CPMTEST_PROGRESS`（原清单 3 项）、`CPMTEST_ARCHIVE`（历史归档 1 项）和 `CPMTEST_LOOK_ROOT`（在线 Look 1 项）。

排障记录：早期并行测试出现过清理超时，单独复跑通过。首次全量测试有一项缺凭据场景在冷启动首屏报无法进入站点。用 500 ms 控件超时、750 ms 延迟响应复现后，改为首屏共享 Chrome 启动时限。新增用例验证仅请求一次首页且不提交登录，保留原控件超时和断言。表中两轮是修复版的连续全量结果。
