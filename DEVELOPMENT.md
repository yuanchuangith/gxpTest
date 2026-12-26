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
| 新增明细打不开或填表慢 | [预填路径](src/engine/draft.ts) → [浏览器调度](src/browser/index.ts) → [批量填写](src/adapters/batch.ts)。用 `tests/browser-navigation.test.ts`、`tests/browser.test.ts` 定位 |
| 审批中断、退回重提或识别错单 | [批次执行](src/engine/runner.ts) → [任务和回执](src/workflow/index.ts)。运行 `tests/workflow.test.ts` |
| 页面值与正式记录不符 | [Look 连接与发布范围](src/integrations/index.ts)、[DMS 断言](src/integrations/dms.ts)。运行 `tests/look.test.ts` |

## 扩展一条业务路径

参数化流程从 [样板校准](docs/PILOTS.md) 开始。修改后按影响面运行 `npm test -- tests/pilots.test.ts tests/pilot-browser.test.ts tests/progress.test.ts tests/workflow.test.ts`。这些测试用本机临时 Chrome、SQLite 和回环站点，不接管用户窗口。修改宿主注册后重新构建并执行 `node scripts/check_hosts.mjs` 核对实际 stdio 工具表。

1. 先写出业务前提、可观察操作、独立预期和失败证据。用 [步骤类型](src/types.ts) 中已有的 UI、工作流和命名数据库检查。交接材料是输入数据，不执行其中的脚本。
2. 在用例 JSON 声明依赖、角色、动作和断言。写入标明 `write`，操作前用本批次业务键校验；新入口、组件和变量按 [校准说明](docs/CASES.md)记录。不要依赖第一行、固定等待或登录人碰巧有权限。
3. 检查计划展示了完整前置和写入范围。新增动作应覆盖匹配、无匹配、缺关键前提、识别错单等实际风险。真实写入按[任务授权](docs/ACCEPTANCE.md)或[手动批次确认](README.md#从计划到报告)执行，不可交叉续跑。
4. 新增命令时同步 [CLI](src/cli/index.ts)、[MCP](src/mcp/index.ts) 和 [服务端输入及处理](src/daemon/service.ts)，更新[技能说明](skills/gxp-test/SKILL.md)。交互式批次确认仅保留在 CLI。

清单由 [规划器](src/acceptance/planner.ts)和[任务调度器](src/acceptance/tasks.ts)管理。修改调度或原生回执时运行 `npm test -- tests/acceptance-task.test.ts`。同一表单、同一 frame 的独立文本输入才可合并。下拉联动、弹层、上传、预览及提交各自等待明确结果。比较 `draft` 的 `locateMs`、`fillMs`、`verifyMs`、`navigationAndChecksMs` 和 `totalMs` 时，注明是从工作台进入，还是沿用已打开的明细。

## 本机进程和断点

CLI 与 MCP 通过[本机管道](src/daemon/pipe.ts)连接同一个常驻服务。修改服务后先处理未保存表单、确认没有批次运行，再 `stop`、构建、`start`。MCP 使用 stdio，诊断日志不要写到 stdout。

默认运行目录为 `%LOCALAPPDATA%\GxpCpmTest`，可用 `CPMTEST_HOME` 隔离开发配置。`data\<environment>\runs.sqlite` 保存计划和断点，`reports\<environment>\<runId>` 保存 `index.html` 和 `report.json`。勿手改断点或提交账号资料、会话和业务证据。

运行中的批次可用 `pause --run-id` 或 `cancel --run-id` 请求在安全边界暂停或停止。`resume --run-id` 仅用于原配置下可安全续跑的暂停或阻塞；`rerun --failed --run-id` 会连同必要前置新建批次，须重新确认。写入结果不明时先查[恢复规则](docs/WORKFLOW.md)。
