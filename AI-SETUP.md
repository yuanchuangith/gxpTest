# 第一次连接 GXP 测试环境

Codex 和 Antigravity 共用本机常驻 Playwright、专用 Chrome 和角色凭据。完成第 1 节后按需登记测试账号，按第 4 节安装插件并核对第 5 节的 Look 项目。首次校准见[参数化样板](docs/PILOTS.md)。

## 1. 装本机执行器

Windows，Node.js 22.18.0 或更高版本、npm、本机 Chrome。用 PowerShell 进入项目根目录：

```powershell
npm ci
npm run build
.\gxp-test.cmd init
```

`init` 仅首次执行，已有配置请直接编辑。默认配置是 `%LOCALAPPDATA%\GxpCpmTest\config.json`。先核实站点确为隔离测试环境，再填 `browser.baseUrl`、`browser.allowedOrigins` 和 `browser.roles.drafter`。不要直接信任[示例里的域名](config/environments.example.json)。登录密码、验证码、Cookie 不写入配置。

### 把看板固定到桌面

1. 运行 `.\gxp-test.cmd doctor` 或在插件中调用 `test_status({})`，复制返回的 **`dashboardUrl`**，用本机 Chrome 或 Edge 正常窗口打开。完整地址包含本机访问令牌，请勿转发。只输入端口会返回 404。
2. 点右上角「安装应用」并确认。浏览器未显示按钮时，可从 Chrome 菜单选择「将网页安装为应用」，或在 Edge 的「应用」菜单中选择「将此站点作为应用安装」。打开独立窗口后可将它固定到任务栏。

看板默认使用 `127.0.0.1:19836`。需要换端口时，在本机 `config.json` 顶层添加 `"dashboard": { "port": 19837 }`（整数 1024–65535），按第 4 节安全重启。首选端口已占用时，`dashboardPortFallback:true` 表示本次用了临时端口；用当前返回的地址查看，等恢复固定端口后再安装。不要删除或分享本机运行目录中的 `dashboard.json`。

固定看板的「技能健康」按故障汇总，便于跨任务查找同一操作的失败、修复和复发记录。[查看证据和登记修复](docs/SKILL-HEALTH.md)不会打开业务页面或安排任务。

## 2. 两次登记，供八个角色使用

先备份已有 `config.json`，把 `browser.headless` 设为 `true`，核对下表的 `browser.roles.<角色>.identity` 和账号策略。保留原 `account` 值和旧目录，已有有效凭据不用重新登记。不要用示例文件覆盖站点、机构、流程或页面设置。

| 页面账号 ID | 逻辑角色 |
|---|---|
| `yuan1` | `drafter` |
| `yuan2` | `departmentReviewer`、`relatedReviewer`、`qaReviewer`、`approver`、`trainingReviewer`、`qaConfirm`、`effectiveConfirm` |

默认单路执行时，起草人用一个无头会话，七个审核、审批和确认角色共用另一个。一个常驻 Chromium 进程按真实 `identity` 隔离浏览器上下文，`account` 仍用于匹配原凭据。`identity:"@login"` 按 `account` 区分会话，不能代替明确身份参加并行分配。角色与节点授权仍分别核对。

将以下策略合入顶层配置：

```json
{
  "automation": {
    "allowSelfReview": true,
    "accountId": "yuan1",
    "allowedAccounts": ["yuan1", "yuan2"],
    "excludedAccounts": ["yuan"],
    "dualSignAccounts": ["yuan1", "yuan2"]
  }
}
```

`excludedAccounts` 优先，非空 `allowedAccounts` 只放行列出的账号。策略比较去除首尾空格、忽略大小写，按完整 ID 匹配：`Yuan` 也被排除，`yuan1` 与 `yuan2` 不混用。只有指定的 `yuan1` 可在获准节点自审，`allowSelfReview:false` 关闭自审。第二签只在 `yuan1 ↔ yuan2` 之间互选，不改变待办归属或审批权限。

由本人在本机 PowerShell 核对每条命令显示的站点、环境和角色。第一条为起草人登记，第二条为其余七个角色一次登记。每次只输入一组对应的测试用户名和密码，均不回显。若站点使用 HTTP，传输未经加密，不要复用其他系统的密码。

```powershell
.\gxp-test.cmd set-account --identity yuan1
.\gxp-test.cmd set-account --identity yuan2
```

用户名与密码存到当前用户的 Windows 凭据管理器，仍按环境、站点、角色和原 `account` 绑定。仅当某角色没有登记项且已指定 `identity` 时，执行器可复用同一身份下另一角色的合规凭据；已有错误绑定需本人修正。密码变更后重新运行 `set-account --identity` 更新对应组。`credentials.local.json` 只保存登记索引，不提交此文件，不向 MCP、对话、命令行参数或问题备注提供凭据。

- **只更新部分角色**：用 `set-account --roles "departmentReviewer,qaReviewer"` 选择同一明确身份下的角色，或用 `set-account --role drafter` 更新一个角色。`--role`、`--roles`、`--identity` 和 `--identities` 互斥；不传范围默认仅登记 `drafter`。
- **清理旧绑定**：若需单独移除旧账号，先核对环境，再用 `.\gxp-test.cmd remove-account --identity yuan` 按实际登记的旧账号清理，不会按新分工删除 `yuan1` 或 `yuan2`。只清一个角色时用 `remove-account --role drafter`；这会清除该角色当前的绑定，不会退出已登录窗口。清理后重新登记受影响的角色。
- **核对状态**：两端使用 `test_status({detail:true})`，或在终端运行 `.\gxp-test.cmd doctor --detail`。逐项检查八个角色的 `identity`、`hasCredential:true`、`policyBlocked:false`，并核对 `automation` 和 `pkgVersion`。这只说明凭据就绪，不能证明站点已登录。`policyBlocked:true` 时核对配置身份和旧绑定。若启用了允许名单，绑定到另一个允许账号也会被拒绝，请按角色指定的身份重新登记。若 `staleDaemon:true`，先按第 4 节处理旧服务。

**登记后仍提示无法登录？** 用 `test_status({detail:true})` 或 `.\gxp-test.cmd doctor --detail` 查看 `credentialIssues` 中对应角色的原因。若活动旧服务不提供分类，`localReadiness` 仅表示本机配置自检，旧服务的任务状态仍单独保留。

- `NOT_REGISTERED`：该身份在当前环境没有可用登记项。若七个角色都指向 `yuan2`，本人只需运行一次 `.\gxp-test.cmd set-account --identity yuan2`。看到「已登记并读回 7 个角色的凭据」后，用 `doctor --detail` 复查。登记在下次登录时生效，不必逐角色登录或重启服务。
- `BINDING_CHANGED`、`IDENTITY_MISMATCH`：核对站点、环境、角色和测试账号，确认后重新登记。
- `VAULT_MISSING`、`VAULT_UNAVAILABLE`、`VAULT_INVALID`：核对当前 Windows 用户和凭据管理器权限。不要在对话中粘贴凭据。

### 按需开启并行

原配置不加 `automation.parallel` 就保持单路，`maxConcurrency:1` 也可关闭并行。若已配置至少两条泳道但上限仍为 1，`test_status({detail:true})` 和清单规划摘要都会返回 `parallelWarning`。需要提速时，先处理完在途任务、草稿和待核回执，保留原断点，备份配置：

```powershell
$gxpHome = Join-Path $env:LOCALAPPDATA 'GxpCpmTest'
$backups = Join-Path $gxpHome 'backups'
New-Item -ItemType Directory -Force -Path $backups | Out-Null
Copy-Item -LiteralPath (Join-Path $gxpHome 'config.json') -Destination (Join-Path $backups ("config-{0}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmssfff')))
```

**已有两个账号时，优先用自动分路。** 保留上表的角色配置和 `browser.headless:true`。本人分别用 `set-account --identity yuan1` 和 `set-account --identity yuan2` 完成两组登记后，将下面的字段合入现有配置。示例关闭自审：

```json
{
  "automation": {
    "allowSelfReview": false,
    "accountId": "yuan1",
    "allowedAccounts": ["yuan1", "yuan2"],
    "excludedAccounts": ["yuan"],
    "dualSignAccounts": ["yuan1", "yuan2"],
    "parallel": { "maxConcurrency": 2 }
  }
}
```

不填 `lanes` 时，排除禁用项后须恰好剩两个不同的允许账号。独立的单人分支或定向只读快测可分别使用 `yuan1`、`yuan2` 和 `W1-`、`W2-` 前缀。双签、多角色、需要造数或尚未明确签名要求的写入会一起占用两号，其他分支等账号释放。

例如，两个独立的单人分支都获准 `autoSeed:true`，需要同一条文件变更明细。没有合格样本时，执行器先同时租下两号，只做一次 T01，再按机构和本批明细 ID 核库。确认样本可共享后，两号就能分开跑下游分支。按个人筛选的明细不能跨账号复用。

并行不会扩大自审范围。若设置 `allowSelfReview:true` 和 `accountId:"yuan1"`，只有 `yuan1` 能在获准节点自审。其他泳道须用各自获准的独立复核人；没有符合条件的泳道时，在写入前阻塞。

**两个分支都需要双签时，使用四个独立获准的测试号。** 以下配置保留默认单路的 `yuan1 ↔ yuan2`，只给第二条泳道分配 `yuan3 ↔ yuan4`。示例关闭自审，需预先确认两组起草与复核账号的机构、权限和接收范围：

```json
{
  "automation": {
    "allowSelfReview": false,
    "accountId": "yuan1",
    "allowedAccounts": ["yuan1", "yuan2", "yuan3", "yuan4"],
    "excludedAccounts": ["yuan"],
    "dualSignAccounts": ["yuan1", "yuan2"],
    "parallel": {
      "maxConcurrency": 2,
      "lanes": [
        {
          "id": "W1", "prefix": "W1-",
          "drafter": "yuan1", "reviewer": "yuan2",
          "dualSignAccounts": ["yuan1", "yuan2"]
        },
        {
          "id": "W2", "prefix": "W2-",
          "drafter": "yuan3", "reviewer": "yuan4",
          "dualSignAccounts": ["yuan3", "yuan4"]
        }
      ]
    }
  }
}
```

**四个账号同时跑独立分支。** 对照[四账号配置片段](config/four-accounts.example.json)，只合并 `automation` 中需要的字段，保留原站点、角色、`account`、超时和排除策略。先核实各账号的机构和岗位，逐个删去 `parallel.singleRoles` 中未经批准的角色。示例允许四号做独立的起草操作；若 `yuan2` 或 `yuan4` 只获准复核，先去掉相应的 `drafter`。示例的 `selfReviewGrants:[]` 沿用 `accountId:"yuan1"`，仅允许该账号在获准节点自审。要停用自审请设 `allowSelfReview:false`；要启用双起草人自审则按[审批节点授权](docs/WORKFLOW.md#按账号和机构授权自审)逐项登记。

- 两个双人组且 `maxConcurrency:4` 时，独立单人分支按 `W1-A`、`W1-B`、`W2-A`、`W2-B` 分别绑定 `yuan1` 至 `yuan4`。只有列明角色的账号才参与分配；省略整张 `singleRoles` 表时，每对默认仅起草号承接 `drafter`，复核号承接其余角色。
- 单人分支不能自审或借用另一号签名。涉及流程、双签等工作仍按 `W1`、`W2` 整组占用。保留 `maxConcurrency:2` 就只使用原双人组，四个账号不会拆开。

配置核实后，由本人在交互式终端补登第二组。若两号共用同一测试密码，使用下面一条命令；核对站点、角色和账号后，只输入一次密码，不回显。执行器使用配置中的各自账号 ID，独立存储并逐项读回，失败时撤销本组更新。原 `yuan1`、`yuan2` 不用重登，也不必改动 `browser.roles`。

```powershell
.\gxp-test.cmd set-account --identities "yuan3,yuan4"
```

若两号密码不同，改为逐个登记：

```powershell
.\gxp-test.cmd set-account --identity yuan3
.\gxp-test.cmd set-account --identity yuan4
```

`maxConcurrency` 范围 1–4，已开启 `parallel` 但未填上限时取 2。各泳道的 `id` 和 `prefix` 分别唯一，起草、复核必须不同且都在本泳道双签池内。账号池不得重叠，也不能包含 `yuan` 或其他被排除账号。保留完整流程的同一泳道和账号配置，换组不能续跑旧断点。

**卡顿阈值**按毫秒配置在 `automation` 下。`hangThresholdMs` 默认取 `20000` 与 `browser.timeoutMs` 的较大值，`hardTimeoutMs` 默认是预警值的两倍。若需调整，例如分别设为 `30000`、`60000`，硬超时须大于预警值。预警保留现场，硬超时隔离受影响的执行分支；按[异常与恢复](docs/WORKFLOW.md)核对后再继续。

修改后按下节安全重启，再用 `.\gxp-test.cmd doctor --detail` 核对实际生效的 `automation.parallel` 和服务版本。检查 `accounts.yuan1` 到 `accounts.yuan4` 的 `hasCredential` 和 `policyBlocked`；`issue` 提供缺失或无效原因。原 `roles` 仍只列八个业务角色。回到单路可将 `maxConcurrency` 设为 1，保留泳道及凭据索引。若彻底撤去第二组，须同时核对并移除仅适用于该组的授权。

### 登录与续接

专用执行器默认在无头 Chrome 中执行清单、快测、批次和试填，不打开桌面窗口，也不抢焦点。按需复用会话，不必逐个调用 `open_test_browser`。被其他登录挤下线或跳回登录页时，只有在没有草稿、业务弹窗、待核写入和身份挑战的情况下，执行器才可用已登记凭据自动重登一次。核对身份与机构后只恢复已验证的导航，不重放提交或审批。

明确身份的无头登录态按站点和账号保存在`profiles\<环境>\<站点主机名>\<identity>-state.json` 中。文件包含 Cookie 和站点存储，不是凭据索引，也不能恢复未保存的表单。保留旧有头浏览器目录，不复制、共享或提交这些文件。恢复登录后仍核对账号与机构。

首次打开持久化测试目录时，若检测到被排除的旧登录，只有在已允许自动登录、已有可用的合规凭据、当前为同一测试站点且无草稿、弹窗或身份挑战时，才清退该站点的旧登录状态后重登。复用窗口不自动清退；有未保存内容、无法确认身份或传 `autoLogin:false` 时保留现场，交本人核对。允许名单内但与角色不符的登录也不得沿用。

缺凭据、遇验证码、OTP 或 MFA 时由本人接手。干净的临时无头登录页会关闭并给出提示。本人在插件中显式调用 `open_test_browser({role:"drafter",headless:false,autoLogin:false})`，或运行 `.\gxp-test.cmd login --role drafter --no-headless --manual`，把角色换成提示中的角色。已有会话保持原模式；若有草稿、弹窗或待核回执，先按[恢复规则](docs/WORKFLOW.md)处理，不要强制关窗。

无活动任务且需要验证登录时，选目标账号下的一个角色即可。例如核对默认的 `yuan2`：

```powershell
.\gxp-test.cmd login --role approver
.\gxp-test.cmd session --role approver
```

第一条看 `loggedIn:true`，第二条核对 `identity` 和 `orgName`。核对起草人时把两条命令的角色换成 `drafter`。`test_status` 返回的 `session.open` 只对应 `drafter`；[已恢复登录态](skills/gxp-test/references/operations.md#核实实际登录)时，`autoLoginAttempted:false` 是正常结果。若无法识别身份或机构，对照[身份与页面定位](docs/BROWSER.md)修正选择器。`@login` 只读取实际身份，不能作为批量登记的目标账号，也不自动切换机构或赋权。

第二组按泳道核对，以下两条命令对应 `yuan3`；把角色都换成 `approver` 即核对 `yuan4`。先确认两个账号都是预期机构下的专用测试身份，再用于执行。

```powershell
.\gxp-test.cmd login --lane-id W2 --role drafter
.\gxp-test.cmd session --lane-id W2 --role drafter
```

命令会自动启动或复用常驻服务。改过配置或需要切换现有会话的显示模式时，先确认没有活动任务，处理未保存内容并核对待核回执，再执行 `.\gxp-test.cmd stop`、`.\gxp-test.cmd start`，按需重新打开并检查 `session`。`stop` 会关闭所有专用浏览器。

## 3. 校准文件入口，测一次填表

确认「文件 → 已生效文件 → 变更」对应空白申请后，回到工作台，在已登录的起草账号下运行 `.\gxp-test.cmd draft`。程序填写变更原因，打开新增明细，预填文件名、英文名和变更内容，不保存、不提交。

若沿用已打开的新增明细，父申请的变更原因和目标文本框都须为空。已有新增或修订草稿时先自行处理，程序不会替你关闭。旧配置缺少入口时，对照[示例配置](config/environments.example.json)校准 `fileMenu`、`openChange`、`addChangeDetail` 和相关表单字段。

若菜单或控件不匹配，需要本人示教，首次打开起草会话时显式运行 `.\gxp-test.cmd login --role drafter --no-headless`。以下以新增为例：

```powershell
.\gxp-test.cmd learn --page newdocument --mode start
# 只演示「文件 → 已生效文件 → 新增」，不填写或提交
.\gxp-test.cmd learn --page newdocument --mode stop
.\gxp-test.cmd discover --page newdocument --view runtime
.\gxp-test.cmd inspect --component DocChangeDetailId
```

`runtime` 看的是当前窗口。核对候选路径后，将 `steps` 合入 `navigation.newdocument`，将控件合入 `browser.components`。其他入口分别校准。`browser.pages` 仅放已验证的固定入口，不拼接临时 URL。可参照 [DMS 映射示例](modules/dms/calibration.example.json)，不要用它覆盖整份配置。

## 4. 同步 Codex 和 Antigravity 插件

两端都用时，在项目根目录运行 `npm run sync:plugins`。该命令构建源码、依次安装两端插件并比较实际安装版本、内置浏览器边界、默认自审、电子签名与审计留痕、凭据安全与两端各自的浏览器指引。仅安装一端时用下面的独立命令。

**Codex** 需要 Python 3 和 Codex CLI。在项目根目录安装本地插件：

```powershell
python -B scripts/install_codex_plugin.py --dry-run
python -B scripts/install_codex_plugin.py
codex plugin list --marketplace cpmtest-local
```

**Antigravity** 使用另一个安装入口：

```powershell
node scripts/install_antigravity_plugin.mjs
agy plugin list
```

确认 Codex 的 `gxp-test@cpmtest-local` 或 Antigravity 的 `gxp-auto-test` 已启用。安装或升级后刷新客户端插件与 MCP 工具并新建对话。两个插件都使用此项目的构建产物；移动项目或更新技能、清单、启动脚本后要重新安装。

**在任一宿主的新对话试用**：

> 用 gxp-test 核实测试站点和 Look 项目，复用专用测试窗口，检查当前页面、账号和机构，不执行写入。需要登录时交给我。

两端默认使用常驻 Playwright：已标定路径整段执行，`NEEDS_BATCH` 时使用任务内 [batch 操作组](skills/gxp-test/references/acceptance.md)，无需单独安装 Playwright MCP。缺少标定不会自动改走内置浏览器。仅显式选择 `native` 或独立排查 PDF、排版时，才用 Codex 内置 IAB 或 Antigravity 内置 `browser` 子代理。已有单据不跨浏览器。两端共用[清单任务](docs/ACCEPTANCE.md)、回执、实时进度和报告。任务运行中可在 `progressUrl` 看板[观看或接管实时画面](docs/BROWSER.md#后台执行与查看页面)，按当前泳道或账号查看无头业务页。

插件声明 `CPMTEST_HOST=codex` 或 `antigravity`，按宿主注册工具。两端均不开放任意动态写入和批次确认。仅无宿主标识的旧版独立 MCP 可显式设置 `CPMTEST_ENABLE_LEGACY_BROWSER=1` 维护旧集成。

构建更新后，客户端在下次连接时比较构建指纹，空闲服务会自动重启。`staleDaemon:true` 表示旧服务尚未替换。旧服务无法识别账号策略时，`test_status` 可能返回 `source:"local-config"`、`status:"RESTART_REQUIRED"`。此时只展示本机配置自检，不能据此判断旧服务已启用新策略。

先按原任务 ID 查进度、保留断点并核对待核回执，不重放操作。待在途任务结束、未保存内容已处理后再释放窗口，必要时按第 2 节安全重启。不要强制结束进程。重新检查 `staleDaemon:false` 和生效版本后再启动新任务。仅修改 `config.json` 不会触发构建更新。

## 5. 准备可执行的回归批次

- **发布与机构。** 将 `look.root` 指向已选对测试项目的 Look 目录。执行 `.\gxp-test.cmd doctor --detail`，核对 `lookScope` 后填写 `look.projectId`、`look.appId`。重启后用 `.\gxp-test.cmd discover --page newdocument --view static` 查看发布动作。详见 [Look 配对](docs/LOOK.md)。
- **只读入口。** 先用 `.\gxp-test.cmd plan --suite smoke --detail` 查看缺口，核准新增和修订两条空白起草路径。计划无缺口不代表控件已实测。
- **业务写入。** 按[用例表](docs/CASES.md)准备固定值与[测试附件](fixtures/README.md)，核对同机构的角色和接收范围。在隔离环境，缺失的编号策略、文件类型和等级可在运行时探测；[动态审批](docs/WORKFLOW.md)只处理已核实的授权节点。未配置接收名单和控件时记录提示，已配置的白名单必须核对。不要绕过预览、签名或审批要求。
- **前置样本。** 定向快测和清单的地图前置默认只复用现有数据。明确授权后，`autoSeed:true` 允许补建并审批新增变更；新清单还可用 `seedScope` 限定[备样阶段与全任务建单上限](docs/CASES.md#清单按阶段备样)。原生模式不造数。

有本次 Write 交接时，用以下命令替代 README 的计划步骤：

```powershell
$source = Read-Host '本次 review_spec.json 或单版交接目录的绝对路径'
$import = .\gxp-test.cmd import --review-spec $source | ConvertFrom-Json
$plan = .\gxp-test.cmd plan --suite dms-full --import-id $import.importId --detail | ConvertFrom-Json
$plan | ConvertTo-Json -Depth 30
```

固定套件按 [登记、本人确认与报告](README.md#从计划到报告)继续。AI 可登记手动批次，不能代替你在终端核准。新清单或已标定的专用样板在你明确要求执行后由 `test_task` 启动，不转换已有待确认批次。
