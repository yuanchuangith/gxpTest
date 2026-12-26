# GXP Test 0.10.0 双端复核单

2026-12-27（北京时间） · [实施与验收清单](optimization-plan-0.10.md)

## 安装与启用

- 已同步 Antigravity `0.10.0`、Codex `0.10.0+codex.local-20261226-170116241632`。两个安装副本均通过 stdio 验证：各 23 项工具、8 个角色及完整账号策略。通用入口 11 项，独立旧入口 26 项。
- 本机配置先备份至 `%LOCALAPPDATA%\GxpCpmTest\backups\config-before-0.10-20261227-005243-256.json`，再更新 8 个角色的 `identity` 和 `automation`。角色目录、站点、Look、工作流、导航与校准保持原值。备份仅在本机。
- 安装后的 Codex `test_status({detail:true})` 返回 `source:"local-config"`、`staleDaemon:true`、`RESTART_REQUIRED`：原服务 0.7.1 有一项待核回执，无法加载新策略。此处显示本机新配置，未表示旧服务已经切换。起草角色凭据已就绪，其余七个角色待本人登记，均为 `policyBlocked:false`。

## 复核要点

| 范围 | 本次验证与入口 |
| --- | --- |
| 账号隔离与双签 | 完整 ID 去空格、不分大小写，排除优先；旧绑定及角色错绑不能用于登录。只允许 `yuan1 ↔ yuan2`，同号、锁定池外、无候选不确认。[策略](../tests/account-policy.test.ts) · [凭据](../tests/account-issues.test.ts) · [签名](../tests/audit.test.ts) |
| 旧登录态与重登 | 新开干净专用窗口才清退本站禁用账号，复用窗口、草稿、弹窗、手动登录模式保留现场。两个账号过期均能重登一次。挑战在输入前、输入后或提交后出现都交本人，登录请求及延迟响应不作为业务证据。[会话](../tests/session-policy.test.ts) · [挑战](../tests/credentials-autologin.test.ts) |
| 执行入口 | 不预开窗口即可进入[专用清单](../tests/acceptance-task.test.ts)、[操作组与 B2](../tests/assisted.test.ts)、[快测](../tests/smoke.test.ts)、[试填](../tests/draft.test.ts)。Windows 最小化的专用 Chrome 保留原窗口接手能力，B2 两轮在原时限内完成（13.894 秒、10.276 秒）。 |
| 批量登记 | `set-account --identity`、`--roles` 与单角色登记，按角色或实际登记账号清理。用内存凭据库验证中途写入及索引替换失败回滚。[CLI](../src/cli/index.ts) · [凭据处理](../src/credentials.ts) |
| 服务切换 | [旧服务兼容测试](../tests/daemon-build.test.ts)覆盖空闲更换、旧版无法解析新策略时保留原任务及拒绝新登录。[双端检查](../scripts/check_hosts.mjs)在独立临时目录下验证工具、详细状态、规划和观察。 |

## PowerShell 5.1 验收

`npm run check`、`npm run sync:plugins`、`node scripts/check_hosts.mjs` 依次通过。两轮 `npm test` 连续执行，每轮独立 `CPMTEST_HOME`，使用本机 Chrome 回环测试和隔离数据。

| 轮次 | 通过 | 失败 | 条件跳过 | 耗时 |
| --- | ---: | ---: | ---: | ---: |
| 1 | 214 | 0 | 5 | 138.78 秒 |
| 2 | 214 | 0 | 5 | 126.86 秒 |

未提供 `CPMTEST_PROGRESS`（原清单 3 项）、`CPMTEST_ARCHIVE`（归档 1 项）、`CPMTEST_LOOK_ROOT`（在线 Look 1 项）。这些结果不计入真实站点验收。

## 交给 Antigravity 和本机用户

1. 原任务负责人按原任务 ID 核对 B2 原单回执，保留断点，不重发。处理完在途任务和未保存内容后，按[服务切换说明](../AI-SETUP.md)安全重启，刷新两端插件及 MCP，新建对话核对 `pkgVersion:"0.10.0"`、`staleDaemon:false`。
2. 复核通过后，本人在项目终端用 `.\gxp-test.cmd set-account --identity yuan1` 登记或更新起草人，用 `.\gxp-test.cmd set-account --identity yuan2` 一次登记其余七个角色。再次查看 `test_status({detail:true})`，应全部为 `hasCredential:true`、`policyBlocked:false`。凭据就绪与业务站点登录成功分别核对。
