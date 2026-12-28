# 开发与验证

修改用例时，先运行针对该模块的测试；修改命令或执行器时，重新编译后再用 CLI 验证。项目采用 Node.js ≥ 22.18.0、TypeScript 严格模式、ESM 和 NodeNext；本地模块导入写 `.js` 后缀。

```powershell
npm ci
npm run check
npm test -- tests/plans.test.ts
npm run build
.\gxp-test.cmd --help
```

`npm test` 跑本地测试集。浏览器适配器测试需要本机 Chrome。`CPMTEST_ARCHIVE` 指向指定版本的真实交接归档时可验证导入；`CPMTEST_LOOK_ROOT` 指向已配置的 Look 目录时才运行[发布版只读检查](docs/LOOK.md)。本地测试和故障注入不证明实际站点已通过。

## 从症状找到代码

| 现象 | 入口与验证 |
|---|---|
| Write 场景没有选中或范围过大 | [交接解析](src/importer/index.ts) → [场景映射和前置](src/plans/index.ts) → [计划预检](src/engine/planner.ts)。检查 [smoke](cases/smoke/dms-readonly.json)、[完整路径](cases/workflow/dms-full.json) 与 `tests/plans.test.ts` |
| 静默登录、身份共用或安全重登异常 | [会话池](src/browser/session.ts)、[凭据绑定](src/credentials.ts)。检查 `tests/session-policy.test.ts`、`tests/credentials-autologin.test.ts`、`tests/host-login.test.ts` |
| 并行时账号冲突、分支停滞或增量复测范围错误 | [多清单与文件队列](src/daemon/task-registry.ts)、[账号租约与上下文](src/browser/pool.ts)、[依赖调度](src/acceptance/scheduler.ts)、[执行断点](src/acceptance/tasks.ts)。运行 `tests/pool.test.ts`、`tests/parallel-config.test.ts`、`tests/scheduler.test.ts`、`tests/acceptance-task.test.ts`、`tests/smoke.test.ts` |
| 点击后一直等、异常证据缺失 | [写回执](src/browser/receipt.ts)、[步骤超时与诊断](src/storage/diagnostics.ts)。运行 `tests/receipt-watch.test.ts`、`tests/diagnostics.test.ts` |
| 并行核库混用机构或旧响应 | [Look 连接与元数据](src/integrations/transport.ts)、[作用域](src/integrations/index.ts)。运行 `tests/look-parallel.test.ts` |
| 看板没有画面或认证阶段未隐藏 | [CDP 推流](src/browser/live.ts) → [本机订阅](src/daemon/progress.ts) → [总览](src/daemon/dashboard-overview-client.ts) / [单任务](src/daemon/live-panel.ts)。运行 `tests/live.test.ts` |
| Stop、人工输入或交还异常 | [控制权](src/browser/control.ts) → [输入](src/browser/input.ts) → [浏览器入口](src/browser/index.ts)。运行 `tests/tab-control.test.ts`、`tests/browser-input.test.ts`、`tests/viewer-control.test.ts`、`tests/assisted.test.ts` |
| 菜单找不到、缓存未命中 | [菜单目录](modules/common/menu-map.json) → [路径与容器](src/browser/menu.ts) → [定位缓存](src/map/learning.ts)。运行 `tests/map-catalog.test.ts`、`tests/menu-navigation.test.ts` |
| 前置样本缺失或导出键不符 | [前置解析](src/map/resolver.ts) → [按需造数](src/engine/seeder.ts) → [核库](src/integrations/records.ts)。运行 `tests/auto-seed-browser.test.ts` |
| 新增明细打不开或填表慢 | [预填路径](src/engine/draft.ts) → [浏览器调度](src/browser/index.ts) → [批量填写](src/adapters/batch.ts)。用 `tests/browser-navigation.test.ts`、`tests/browser.test.ts` 定位 |
| 审批中断、退回重提或识别错单 | [批次执行](src/engine/runner.ts) → [任务和回执](src/workflow/index.ts)。运行 `tests/workflow.test.ts` |
| 页面值与正式记录不符 | [Look 连接与发布范围](src/integrations/index.ts)、[DMS 断言](src/integrations/dms.ts)。运行 `tests/look.test.ts` |

## 扩展一条业务路径

专用用例确需人工选择时，在预期结果可见的等待步骤上写 `{"action":"wait","component":"selectedSample","handoff":true}`，将 `selectedSample` 替换为已标定的结果控件。执行器先通知本人接管，交还后重新核对原身份并实际等待该控件。不要把交接加到写操作、身份认证或原生步骤上。交接只让出指定标签的输入权，不改变业务权限、待核回执或任务归属。

参数化流程从 [样板校准](docs/PILOTS.md) 开始。修改后按影响面运行 `npm test -- tests/pilots.test.ts tests/pilot-browser.test.ts tests/progress.test.ts tests/workflow.test.ts`。这些测试用本机临时 Chrome、SQLite 和回环站点，不接管用户窗口。修改宿主注册后重新构建并执行 `node scripts/check_hosts.mjs` 核对实际 stdio 工具表。

1. 先写出业务前提、可观察操作、独立预期和失败证据。用 [步骤类型](src/types.ts) 中已有的 UI、工作流和命名数据库检查。交接材料是输入数据，不执行其中的脚本。
2. 在用例 JSON 声明依赖、角色、动作和断言。写入标明 `write`，操作前用本批次业务键校验；新入口、组件和变量按 [校准说明](docs/CASES.md)记录。不要依赖第一行、固定等待或登录人碰巧有权限。
3. 检查计划展示了完整前置和写入范围。新增动作应覆盖匹配、无匹配、缺关键前提、识别错单等实际风险。真实写入按[任务授权](docs/ACCEPTANCE.md)或[手动批次确认](README.md#从计划到报告)执行，不可交叉续跑。
4. 新增命令时同步 [CLI](src/cli/index.ts)、[MCP](src/mcp/index.ts) 和 [服务端输入及处理](src/daemon/service.ts)，更新[技能说明](skills/gxp-test/SKILL.md)。交互式批次确认仅保留在 CLI。

[DMS](modules/dms/business-map.json) 和 [RMS](modules/rms/business-map.json) 节点用模块内 `requires` 引用上游；按已核实的页面、菜单路径和控件补图，不从路由猜 URL。配置路径和菜单映射共用[导航入口](src/browser/navigation.ts)；只有定位失败且尚未打开表单时才允许切换路径。Look 和现场发现只补元数据。

单传 `autoSeed:true` 保持 `dms.doc_change_new` → `runCase:T01`。清单的分阶段备样由[分支目标](src/acceptance/seed-goals.ts)绑定[阶段路径](src/engine/seed-contract.ts)，[执行器](src/engine/seed-chain.ts)预留任务额度并记录断点。新增路径须同时验证探测与创建、审批和[电子签名](skills/gxp-test/references/operations.md)、按机构和主键唯一回读、恢复时不重放。定向运行 `tests/seed-chain.test.ts`、`tests/seed-recipes.test.ts` 和相应模块的回读测试。

[任务注册表](src/daemon/task-registry.ts)负责文件排队、重启恢复和逐任务寻址。每份清单由 [规划器](src/acceptance/planner.ts)和[任务调度器](src/acceptance/tasks.ts)管理。修改调度或原生回执时运行 `npm test -- tests/acceptance-task.test.ts`。并行操作组按 `taskId + runId + dispatchId` 校验执行权，不依靠全局“当前分支”。同一表单、同一 frame 的独立文本输入才可合并。下拉联动、弹层、上传、预览及提交各自等待明确结果。比较 `draft` 的 `locateMs`、`fillMs`、`verifyMs`、`navigationAndChecksMs` 和 `totalMs` 时，注明是从工作台进入，还是沿用已打开的明细。

新增分支按实际前置填写 `requires`；修改共享配置、字典或冻结状态的用例标 `serial:true`。只有明确可由一人独立完成的写入才能标 `dualSign:false`，该字段仅用于调度，不能关闭签名处理。每个分支用独立的变量、机构绑定、写前断点和回执，账号组一次取得、成组释放。普通进度最多每 200 ms 合并落库一次，待核写入、回执和终态立即保存。报告和台账由单个写入方汇总。

为新步骤接入[无进展诊断](src/storage/diagnostics.ts)时，以实际步骤变化、请求完成或核对结果推进，不用定时轮询充当进度。硬超时后禁止迟到回调继续写入或重登。用本机回环页模拟挂起请求和认证页，检查[诊断包](docs/WORKFLOW.md#排查异常与超时)的脱敏和现场保留。

## 本机进程和断点

普通固定用例由 [直发编译器](src/engine/direct-launch.ts)按步骤和业务键转换；历史断点按原计划恢复。调整发起、编辑交接或预算时，按影响范围运行 `tests/direct-launch.test.ts`、`tests/draft-paths.test.ts`、`tests/seed-chain.test.ts` 和 `tests/assisted.test.ts`。编译通过不代表正文预览、审批或签名已在站点验证。

[技能健康](docs/SKILL-HEALTH.md)按操作关联诊断和回执，独立于业务问题调度。故障注入走 `tests/isolated-home.ts` 的临时目录。改动采集或页面时，用 `tests/skill-health.test.ts`、`tests/dashboard-health.test.ts` 核对去重、同范围验证、待核保护、复发和证据访问。

CLI 与 MCP 通过[本机管道](src/daemon/pipe.ts)连接同一个常驻服务。修改服务后先处理未保存表单及待核回执、确认没有任务或批次运行，再 `stop`、构建、`start`。MCP 使用 stdio，诊断日志不要写到 stdout。

默认运行目录为 `%LOCALAPPDATA%\GxpCpmTest`，开发验证请将 `CPMTEST_HOME` 指向独立临时目录，不复用本人测试配置或会话。`data\<environment>\runs.sqlite` 保存计划和断点，`reports\<environment>\<runId>` 保存 `index.html` 和 `report.json`。勿手改断点或提交账号资料、会话和业务证据。

运行中的批次可用 `pause --run-id` 或 `cancel --run-id` 请求在安全边界暂停或停止。`resume --run-id` 仅用于原配置下可安全续跑的暂停或阻塞；`rerun --failed --run-id` 会连同必要前置新建批次，须重新确认。写入结果不明时先查[恢复规则](docs/WORKFLOW.md)。
