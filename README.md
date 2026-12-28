# CpmTest · GXP 文件流程回归

在 Codex 或 Antigravity 中用 [`$gxp-test`](skills/gxp-test/SKILL.md) 核对一个动作、验收整份清单，或接着上次的任务查结果。首次使用先[安装并核实隔离环境](AI-SETUP.md)。

## 可以直接这样说

**只改了一个动作**，不需要准备交接或清单：

> 用 $gxp-test 规划文件新增页 `newdocument` 的动作 `UnhVyDLx` 快测。列出前置、角色和缺口，先不执行。

**要验收一份清单**，提供原清单、指定的 `编排交接/进度.json` 和可选的人工用例路径：

> 用 $gxp-test 读取这份交接和《记录类型及限制编辑功能-测试全程清单》，只规划 A4、B2。给我看板链接、可能写入的内容和阻塞项，不执行。

**已有任务**，用实际编号替换示例中的占位符：

> 用 $gxp-test 查看清单任务 `<taskId>`，告诉我卡在哪一步、有没有待核回执。只查进度和异常，不续跑。

清单规划会返回 `planId`、`taskId`、固定看板 `dashboardUrl` 和单任务链接 `progressUrl`。固定看板可[安装到桌面](AI-SETUP.md#把看板固定到桌面)，查看全部实例、任务和[技能健康](docs/SKILL-HEALTH.md)。确认范围后，明确指定执行哪个计划；执行器会记录写前断点、核对原单回执并按证据更新清单。只做规划不会登录或写入业务。详见[清单验收](docs/ACCEPTANCE.md)。

**想查技能本身哪里出错**，打开「技能健康」，按操作、页面或泳道查历史故障、截图和修复记录。这里登记修复不会启动业务复测。查某条业务用例的验收结论，仍看任务报告和业务问题台账。查看[0.16 优化计划与验收](docs/optimization-plan-0.16.md)，了解原来依赖草稿的 42 条分支现在走到哪一步。

## 观看、接管和续跑

两端默认用常驻 Playwright 在后台执行。固定控制台默认展示「实例监控」。按账号、分支或任务搜索，点选一路看高清，其他可见卡片每两秒刷新。「任务队列」会标出占用方和等待原因。单任务页面可用「开启实时画面」。只看画面不会暂停任务。要操作当前业务页，点 **Stop · 停止 AI**，等「由你操作」出现后再输入。完成后点 **完成，交还 AI**。其他独立任务继续运行。关页不会自动交还，也不会撤销已提交的操作。登录、验证码和 MFA 由本人在专用可见窗口处理。详见[观看与接管](docs/BROWSER.md#后台执行与查看页面)。

| 想查什么 | 提供哪个编号 |
|---|---|
| 清单进度、失败分支、报告和回写状态 | `taskId`，包含清单内原生段；`planId` 只用于启动 |
| 专用或半自动快测、专用样板或手动批次 | `runId`；在清单内它只代表一次分支尝试 |
| 非清单的原生观察 | `traceId`，用于查看观察进度和报告 |

卡住时先查[诊断与原回执](docs/WORKFLOW.md#排查异常与超时)，不要重复启动或提交。清单结束且修复发布后，可用原 `taskId` [按动作增量复测](docs/ACCEPTANCE.md#按发布动作增量复测)。未受影响的通过证据单列为复用，不计作本次实跑。

原配置保持单路。按[账号配置](AI-SETUP.md#按需开启并行)核实权限后，使用[四账号示例](config/four-accounts.example.json)配置 W1（`yuan1`、`yuan2`）和 W2（`yuan3`、`yuan4`）。四个单人任务、两组双签，或一组双签加两个单人任务可并行。清单内外和定向快测共用同一账号池；同文件排队，原单和待办互斥，全局参数、共享字典和在途冻结独占执行。

已标定路径自动推进，其他可识别页面按[操作组](skills/gxp-test/references/acceptance.md#一次下发同一角色的完整操作组)执行。只有明确指定 `native` 才用宿主内置浏览器；无法核实 PDF 版式、权限或样本时报告具体缺口，同一单据不跨浏览器。审批须核实身份、节点、待办归属和[业务留痕](skills/gxp-test/references/operations.md#gxp-电子签名输入协议)。

## 先试一次不保存的预填

首次使用请按[安装、登录与校准](AI-SETUP.md)配置隔离测试站点。默认用 `yuan1` 起草，其余七个逻辑角色共用 `yuan2` 会话，排除 `yuan`。首次登记由本人在 PowerShell 分别运行 `.\gxp-test.cmd set-account --identity yuan1` 和 `.\gxp-test.cmd set-account --identity yuan2`。

试填按需复用或登录起草会话。缺凭据或遇身份挑战时按[登录与续接](AI-SETUP.md#登录与续接)由本人处理。若需要直接查看和操作草稿，首次打开会话时先用 `.\gxp-test.cmd login --role drafter --no-headless` 显式开窗。在项目根目录运行：

```powershell
.\gxp-test.cmd draft
```

`draft` 从文件入口打开变更申请的新增明细，或沿用已打开的空白明细。检查返回的 `fields`，看哪些字段已填入。`timings.fillMs` 是文本填写耗时，`timings.totalMs` 还包括导航、定位和回读等操作。`UNSAVED` 表示**未保存、未提交，也没有生成已审批的可选编号**。正式跑批前先处理好这个未保存草稿。

CLI 后台试填的只读快照用 `.\gxp-test.cmd view --role drafter` 获取。不要用另一个客户端重复发起。

## 按目标选范围

| 目标 | 套件 | 业务影响 |
|---|---|---|
| 整份验收或指定主项 | `acceptance` | 只规划无写入；明确启动后备样、执行、核验、差异复测和清单回写 |
| 按动作或页面[单项快测](skills/gxp-test/references/pilots.md) | `smoke` + `action` 或 `page` | 无需交接；默认只读复用前置、验证入口和请求、核库；启用造数可能创建并审批变更 |
| 检查文件新增、修订的选择入口 | 不带目标的 `smoke` | 只读，不选明细；此时记录等级可能尚未渲染 |
| 验证变更带入、漏选拦截和主子记录回显 | `regression` | **会新建并审批测试变更、上传附件、保存必要明细**，停在新增原页 |
| 验证新增生效、修订退回重提和新旧版本 | `dms-full` | 包含前面的写入，另有新增审批、修订变更、修订审批与生效 |
| 文件补发混选、显式零份 | `dms-reissue` | 按交接匹配一个正常分支，保存分发单位、发起、自审和核对落账 |
| 记录使用申请三态组合 | `rms-record-apply` | 逐条保存三行，发起、自审，核对副本、页数和归属 |

普通流程在当前页直接发起，不先暂存主单。需要专门验证草稿时，请明确说“测试暂存和重开”，规划时用 `draftTests:true` 或 CLI 的 `--draft-tests`。未执行的草稿断言单列在 `omittedDraftChecks`，不计为通过。[直接发起与草稿专项](docs/CASES.md#直接发起与草稿专项)

执行新清单时可以直接说：**执行 E6.2。缺少生效的 Y、N 来源时，允许最多新建两单并按许可节点自动审批。** 执行器先查找合格来源，确实缺失时才按[限定阶段和额度](docs/ACCEPTANCE.md#让清单自动准备样本)补建，核库后把业务键交给下游。无强制分工的空审批栏默认选[获准自审的当前登录人](docs/WORKFLOW.md#空审批栏自动选当前登录人)，指定他人时再说明。

定向快测及仅传 [`autoSeed:true`](docs/CASES.md#按需造数) 的清单仍只补建 T01 新增变更。独立 RMS 记录申请样板按[样板参数](docs/PILOTS.md)准备。

有 Write 交接时，提供本次版本的 `review_spec.json` 绝对路径。例如：

> 用 $gxp-test 导入我指定的交接文件，在 dms-full 中仅规划可映射场景及必要前置。列出测试角色、写入和缺口，先不要跑。

除单项快测外，固定套件仅传导入 ID 时按映射缩小范围；没有匹配项就停止。指定 `--action` 会改为该动作的整条回归路径，包含必要前置。详见 [用例与映射](docs/CASES.md)。

## 从计划到报告

以下是旧版固定套件及手动批次的终端流程。清单使用 [task 命令](docs/ACCEPTANCE.md)，不使用下面的 `confirm`。

以下命令示范只读套件。需要写入时先完成[业务校准](AI-SETUP.md)，再换套件。若 AI 已给出待确认的 `runId`，在 PowerShell 执行 `$runId = Read-Host '输入 runId'`，填入该 ID 后跳到第 3 步，不要重复创建批次。

1. **看计划。** 检查 `cases`、`roles`、`writes`、`gaps`。有缺口先处理，再重新规划。

   ```powershell
   $plan = .\gxp-test.cmd plan --suite smoke --detail | ConvertFrom-Json
   $plan | ConvertTo-Json -Depth 30
   ```

2. **登记批次。** `run` 核对账号、机构和发布版本，返回 `runId` 与 `batch`。`AWAITING_CONFIRMATION` 表示还没执行。

   ```powershell
   $run = .\gxp-test.cmd run --plan-id $plan.id | ConvertFrom-Json
   $runId = $run.runId
   ```

3. **本人在本机交互式终端核准。** 执行下行后，先核对屏幕上显示的站点、环境、Look 项目、机构、各角色账号、附件、测试接收人、用例及前置写入。尤其确认上传、审批、退回、通知、分发、培训和生效均在授权范围内。相符才输入屏幕上的完整 `CPMTEST-…` 批次号；直接回车不执行。`runId` 是命令参数，不是要输入的批次号。无需把确认内容发给 AI。

   ```powershell
   .\gxp-test.cmd confirm --run-id $runId
   ```

4. **看进度和结果。** 运行时查看 `status`；结束后 `report` 返回本机 HTML 和 JSON 路径。仅 `passed: true` 表示所选计划全部通过，未映射和离线场景不在其中。

   ```powershell
   .\gxp-test.cmd status --run-id $runId
   .\gxp-test.cmd report --run-id $runId
   ```

出现阻塞先用 `.\gxp-test.cmd failures --run-id $runId` 查看原因。[审批回执与恢复](docs/WORKFLOW.md)说明何时可续跑。停止不会撤回已写入的测试数据。

## 记录问题，跟进修复

Codex 和 Antigravity 共用本机当前测试环境的台账。失败、阻塞、未验证的用例会自动记录，报告中的 `ISS-…` 对应问题编号。人工发现的问题可以直接说：

> 用 gxp-test 记个问题：修订页切换文件后仍显示上一份文件的等级，预期是新文件的等级。

> 列出待处理问题，根据报告和截图分析最值得先修复的三项。

也可以在项目目录使用命令行：

```powershell
.\gxp-test.cmd issue list --state OPEN --category business
$item = .\gxp-test.cmd issue add --title '修订页等级未刷新' --actual '仍是原文件等级' --expected '显示新文件等级' | ConvertFrom-Json
.\gxp-test.cmd issue update --issue-id $item.issueId --state IN_PROGRESS --note '排查文件选择后的字段回填'
```

`list` 可按 `--run-id`、`--case-id`、`--issue-id` 查询。修复后标为 `FIXED`，复测通过再标为 `VERIFIED` 并备注复测批次；若再次出现则改为 `OPEN`。更新台账不会改写原始测试结果。每个环境的记录保存在本机 `data\<environment>\runs.sqlite`。

`issue add/list/update` 都支持 `--category business|environment|script`。默认列表排除脚本试错，用 `--category script` 或具体编号可查。旧 QUICK 记录自动分开，原诊断码保留为 `defectCategory`。预览报 `Unsafe referer of requests` 按环境问题复核。

## 汇总多线验收

在项目目录传入主台账和任意数量的分线台账（UTF-8 Markdown），输出 JSON：

```powershell
npm run --silent acceptance -- "DMS模板记录与收发平衡验收测试用例.md" "codex-验收记录.md"
```

按 `TC-xxx` 去重。用例标题下的 `- [x]` 表示全例通过，也可写 `状态：受阻` 或表格行 `| TC-066 | 需专测窗口 |`。同一文件取最后明确判定；不同文件冲突标「待核对」。未勾选、仅在步骤中写了「通过」或只有成功分支的用例归「未验证」；分支明确不符合可判失败。结果列出来源行号、阻塞项和本环境按用例号或台账内 ISS 编号关联的业务问题。长段落中的粗体结论如 `**TC-019 受阻**` 分项解析；`partial` 标出只有分支通过证据的未验证项，`retest` 标出待补测项。

[浏览器定位](docs/BROWSER.md) · [Look 核验](docs/LOOK.md) · [开发与测试](DEVELOPMENT.md)
