# GXP Test 0.9.0 双端复核单

2026-12-27（北京时间） · 对应[优化计划第 4 节](optimization-plan-0.9.md)。下面是 Codex 在本机完成的验证记录，供 Antigravity 独立复核。

## 安装与使用

- Antigravity `0.9.0`，Codex `0.9.0+codex.local-20261226-162438093103`。刷新插件和 MCP 工具后新建对话，用 `test_status({detail:true})` 检查 `pkgVersion`、`staleDaemon` 和角色就绪状态。已打开的对话可能仍持有旧工具表。
- 已有任务或专用窗口需要保留时，继续原任务。若出现 `staleDaemon:true`，在任务结束、专用窗口不再使用后，下次连接将更新服务。不要强制停止旧进程。
- 仅规划可试 `build_test_plan({suite:"smoke",page:"newdocument",role:"drafter"})` 或 `build_test_plan({suite:"smoke",action:"UnhVyDLx"})`。核对 `smoke.path` 和 `gaps`；只有另有业务执行授权时才启动。[快测步骤](../skills/gxp-test/references/pilots.md)

## 复核重点

| 项目 | 结果与复核入口 |
| --- | --- |
| P0-1 双端 | 两端均 23 项工具。已标定分支走 `dedicated`；动态分支走 `assisted` + `NEEDS_BATCH`；视觉、预览和显式 `native` 保持原生。已绑定单据不跨浏览器。[宿主契约](../scripts/check_hosts.mjs) · [任务测试](../tests/acceptance-task.test.ts) |
| P0-2 批处理 | 未配置收件控件、空名单、默认自审及先填意见再审批均有覆盖。已配置限制、角色和实例归属、已取得回执禁止重提、结果不明仅核对原单仍生效。[10 项测试](../tests/assisted.test.ts) |
| P1-2 服务更新 | 协议保持 `0.2.0`。构建指纹一致复用，同步后空闲时只重启一次；忙碌或仍需保留现场时不打断。[真实替换进程与临时管道](../tests/daemon-build.test.ts) |
| P1-3 登录 | 双端可选 `autoLogin`、`headless`。Windows 新开后台登录窗口采用最小化，以便在验证码、OTP 或 MFA 出现时恢复同一窗口。凭据自检只给布尔值。[配置示例](../AI-SETUP.md) · [登录测试](../tests/credentials-autologin.test.ts) |
| P1-1 快测 | 复用机构内前置、检查页面并核库。缺数据只返回准备顺序。指定动作还要求本站本轮成功请求；不为触发写动作而自动建单、提交或审批。[快测测试](../tests/smoke.test.ts) · [脱敏证据](../tests/smoke-evidence.test.ts) |
| P2 同步与稳定性 | [主技能第 6 条](../skills/gxp-test/SKILL.md)将普通密码框兜底限定在隔离业务页的电子签名窗。调整 4 个 Chrome 测试文件的等待预算，保留性能上限、错号不输入和一次确认断言。 |

## PowerShell 5.1 验收

使用独立的临时 `CPMTEST_HOME`，采用本机 Chrome 回环页面和离线 Look 数据，没有启动真实业务批次。`npm run check`、`npm run sync:plugins`、`node scripts/check_hosts.mjs` 依次通过。安装副本的 6 条核心规则和宿主专用指引与源文件一致。独立宿主检查：Codex / Antigravity / generic / legacy 工具数分别为 23 / 23 / 11 / 26。

| 连续执行 `npm test` | 通过 | 失败 | 条件跳过 | 总耗时 | DMS 补发 | RMS 申请 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 第 1 次 | 191 | 0 | 5 | 89.42 s | 7.039 s | 6.708 s |
| 第 2 次 | 191 | 0 | 5 | 89.81 s | 7.078 s | 6.755 s |

两轮均为 `--maxWorkers=2`，每轮共 196 项。跳过项：未指定 `CPMTEST_PROGRESS` 的原清单检查 3 项，未指定 `CPMTEST_ARCHIVE` 的归档检查 1 项，未指定 `CPMTEST_LOOK_ROOT` 的在线 Look 检查 1 项。业务样板耗时取 `tests/pilot-browser.test.ts` 中执行器的 `elapsedMs`，不含夹具启动和清理。

**待复核**：在两端刷新 MCP 后按上表核对加载情况。若要判断完整 DMS B 线的实际提速，需另行授权相同清单、相同角色和站点的在线对照运行；以上离线时间仅覆盖两条样板。
