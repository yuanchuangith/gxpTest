# GXP Test 0.12.0 验收记录

2026-12-27（北京时间） · [实施计划](optimization-plan-0.12.md) · [0.11.0 前置验收](optimization-0.11-verification.md)

Antigravity 已按第 4 节只读复核源码、隔离测试和本次实测记录，确认双账号共享样本修复及实时画面独占交接通过，未发现阻塞问题。操作组交接期间若又暂停并恢复整批，先用 `next` 领取原组结果，再派新组。两端已同步[交接指引](../skills/gxp-test/references/acceptance.md#暂停一个标签交给本人)。

## 本机启用

- 已同步 Antigravity `0.12.0` 和 Codex `0.12.0+codex.local-20261226-192421575694`，并检查安装副本。每个宿主提供 23 个 MCP 工具。启动新客户端或刷新插件与 MCP 后，用 `test_status({detail:true})` 核对版本。
- 本机安装版返回 `pkgVersion:"0.12.0"`、`source:"local-config"`、`staleDaemon:true`、`RESTART_REQUIRED`。旧服务仍保留原任务现场。先由原任务负责人核实 B2 写入回执、未保存的内容与待办；安全结束旧任务后再按[服务切换步骤](../AI-SETUP.md#登录与续接)停旧启新。不要重复提交或审批。
- 目前 `yuan1` 已登记，`yuan2` 的 7 个审核角色缺少凭据。本人可运行 `.\gxp-test.cmd set-account --identity yuan2` 一次完成登记。原配置未开启并行，仍按单路工作。本次不改本机 `config.json` 或会话，无新配置备份。启用前先按[两号和四号配置示例](../AI-SETUP.md#按需开启并行)备份配置，核准各号可操作范围，再在 `automation` 内添加 `"parallel":{"maxConcurrency":2}`（仅两个授权账号时）。重新启动后用 `.\gxp-test.cmd doctor --detail` 确认 `staleDaemon:false` 及身份与策略就绪。
- 自动造数仍需隔离环境的角色、流程节点、接收范围和审批回执校准。只对已授权的新建、发起和审批范围规划 `autoSeed:true`。仅规划不会触发业务登录或写入。

## 隔离实测

全部命令使用 Windows PowerShell 5.1.22000.2538 和独立临时 `CPMTEST_HOME`。浏览器用真实无头 Chrome 访问本机回环测试页；数据库探针和审批回执用隔离夹具。以下数值不代表线上 DMS B 线总耗时。

两路并发分别执行 `B4.lineage`、`B7.released`，排空后独占执行 `B23.exclusive`。报告中的加速比按 `sumBranchMs / parallelMs` 计算，反映分支执行时间的重叠程度。用 `actionCodes:["AggCsXzX"]` 复测时，只有 B4 新增一次执行，另两项沿用原证据。

| 轮次 | W1 · B4 | W2 · B7 | 独占 B23 | 分支累计 | 实际用时 | 并发加速比 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1565 ms | 1573 ms | 106 ms | 3244 ms | 1737 ms | 1.87× |
| 2 | 1575 ms | 1583 ms | 278 ms | 3436 ms | 1970 ms | 1.74× |

从触发本轮写入或插入新报错提示，到中断回执等待的耗时：

| 轮次 | HTTP 500 | JSON 业务拒绝 | 消息红字 | 通知红字 |
| --- | ---: | ---: | ---: | ---: |
| 1 | 21 ms | 68 ms | 4 ms | 3 ms |
| 2 | 18 ms | 71 ms | 3 ms | 10 ms |

实际站点的单路耗时降幅、DMS B 线吞吐量和资源占用尚未测量。

## 按第 4 节核对

| 项目 | 验收入口与关键结果 |
| --- | --- |
| 单进程与租约 | [浏览器池](../tests/pool.test.ts)：两个身份同一浏览器、不同上下文，Cookie 和本地存储互不串号，重启恢复。先到冲突请求排队，双账号一次申请，取消和异常释放。 |
| 账号策略 | [泳道配置](../tests/parallel-config.test.ts) · [账号策略](../tests/account-policy.test.ts)：上限 1–4，默认 2，未配置或指定 1 时单路。拒绝重叠、池外账号和 `yuan` 的大小写变体；指定自审人的授权不转移。 |
| DAG 与写回 | [清单调度](../tests/scheduler.test.ts) · [自动造数](../tests/auto-seed-browser.test.ts)：分别验证单一分支获准造数、两个分支均获准造数。两组各只提交和审批一次 T01，按机构和本批明细主键核对后，回环服务器均观察到 `yuan1`、`yuan2` 的下游请求同时在途。互斥组排空后执行。检查两路前缀、进度序号、SQLite、报告、原清单和暂停恢复。 |
| 留痕 | [双泳道签名](../tests/receipt-watch.test.ts) · [签名](../tests/audit.test.ts)：W1 与 W2 各用一对账号，首签、双槽、连签各槽输入 `1`；普通 HTTP 200、中间签名回执不能跳过下一签。 |
| 看板 | [直播](../tests/live.test.ts) · [清单看板](../tests/task-dashboard.test.ts)：多看板共用单路 CDP，切换等待旧路停止，最后一位关闭即停；认证隐藏、失效泳道撤权；检查桌面、手机视图及异常摘要、诊断路径。 |
| 热路径 | [会话与资源](../tests/pool.test.ts) · [菜单](../tests/menu-navigation.test.ts) · [Look](../tests/look-parallel.test.ts)：重复身份检查合并，保留写前快检；禁无头动画，保留验证码和业务请求；SPA 直达失败回退菜单。Look 同连接三路乱序响应配对，元数据 20 秒去重，同层并发探库。SQLite 普通进度 200 ms 合并，写前、回执与终态即时持久化。 |
| 闭环提速 | [快测](../tests/smoke.test.ts) · [回执](../tests/receipt-watch.test.ts) · [调度](../tests/scheduler.test.ts)：规划只预热浏览器进程与 Look 握手；精确搜索单号和待办；明确失败提前中止，网络不明查原回执。`retry.actionCodes` 复测相关分支、下游和可复测异常项，其余通过项沿用原证据。 |
| 故障诊断 | [看门狗](../tests/diagnostics.test.ts) · [清单卡死](../tests/scheduler.test.ts)：错误按日轮转，保留 14 天，单文件上限 4 MiB，另保留一份当日轮转文件。预警记录脱敏页面、挂起请求、控制台、租约与截图；硬超时阻塞该步并释放租约，迟到回执不能清除待核写入。报告、异常页签、失败查询与问题台账均能定位诊断。 |

## 命令结果

| 命令 | 结果 |
| --- | --- |
| `npm run check` | TypeScript 通过 |
| `npm run sync:plugins` | 构建、双端安装、关键规则与宿主指引比对通过 |
| `node scripts/check_hosts.mjs` | 两宿主清单 `PLANNED`、原生观察 `FINISHED`；通用入口 11 项、旧版入口 26 项；核对主动交接、增量复测和按任务查询故障的工具契约 |
| `npm test` 第 1 轮 | 298 通过，0 失败，5 条件跳过，191.69 秒 |
| `npm test` 第 2 轮 | 298 通过，0 失败，5 条件跳过，195.55 秒 |

上表只计最终版本连续两轮结果。验证期间修复了两条泳道共享同一 Look 异常时诊断归错分支的问题；卡死测试改为同时观察写入开始与任务终态，造数测试改为统计实际任务连接的探库调用，仍要求两次核库。

条件跳过项：未设置 `CPMTEST_PROGRESS`（原清单 3 项）、`CPMTEST_ARCHIVE`（历史归档 1 项）及 `CPMTEST_LOOK_ROOT`（在线 Look 1 项）。未发起真实 GXP 业务测试。

## 双账号共享样本复核

Antigravity 初审指出，仅有两个账号、两个单人分支都获准造数时，分支可能同排 W1。修复前两个分支都显示通过，但服务器未观察到两账号同时访问。修复后，只有同任务、站点、机构和查询条件匹配，且直接前置唯一核验通过时，新分支才可单独租号。消费者以 `autoSeed:false` 复核导出值，不能在单号模式下另行造数。已绑定的分支按原泳道续接。

## 实时画面的控制权

按后续需求，原只读直播现可由本人独占接管。实际使用见[看板操作与交还](BROWSER.md#后台执行与查看页面)。

- [交互](../tests/viewer-control.test.ts)与[输入](../tests/browser-input.test.ts)：真实无头 Chrome 验证 Stop、在途动作收尾、点击、双击、拖动、滚轮、中文输入与粘贴。其他看板不能抢占或代为交还；收起、刷新或断流继续等待本人。认证画面清屏且禁用输入。
- [专用用例](../tests/tab-control.test.ts)：带 `handoff:true` 的非写入等待步骤主动交接，只有同源、已订阅且持有最新控制权的页面能发送输入。交还后仍执行真实控件检查。等候本人不会触发卡死诊断，另一泳道的看门狗继续工作。
- [清单操作组](../tests/assisted.test.ts)与[并行清单](../tests/scheduler.test.ts)：`test_task.handoff` 按任务、当前执行段、角色和账号租约核对。W2 交接期间 W1 可先完成，暂停后释放租约，恢复仍用原执行段。操作组中途接管会先返回 `await_user`，归还后用 `next` 领取原组结果一次，避免长时间等待导致重发。交接只转移输入权；待核写入不能改用交接重放。
