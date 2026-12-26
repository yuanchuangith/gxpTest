# 用 Look 验证本轮页面结果

在本地配置的 `look` 段填入已安装并经你确认的 Look 插件目录。使用独立测试环境，本机 Look 的当前项目必须指向该环境。插件使用本机 stdio 启动器；不接受自定义命令、数据库连接串或 SQL。

```json
{
  "look": {
    "root": "../look",
    "projectId": "用 doctor 的 lookScope.projectId 替换",
    "appId": "用 doctor 的 lookScope.appId 替换",
    "orgId": "@login",
    "timeoutMs": 15000,
    "checks": {}
  }
}
```

相对目录以 Cpmtest 为起点，若安装位置不同，直接填 Look 的绝对目录（包含 `scripts/start_mcp.mjs`）。先确认浏览器站点、测试账号与 Look 项目配对，再采用 `doctor` 详细检查返回的标识。未登记项目或没有应用绑定时，先在 Look 中选好测试项目。Look 环境标记只允许 development、test、uat、staging；这些标记本身不能证明环境隔离。

## 机构与发布范围

并行分支通过常驻 Look 连接按请求 ID 分别接收结果，各自绑定当前机构。单个任务内可合并相同的元数据请求，成功后缓存 20 秒，连接重建后失效。发布判定、业务行查询与写后核验不使用这份缓存。不要在任务中切换 Look 项目或激活版本。

- `@login` 优先复用浏览器当前机构 ID。无 ID 时，按登录界面上的机构全名精确查询未删除的 DMS 等级配置，所有匹配行必须是同一 ID。重名、缺配置或截断时请提供页面中可读的 `browser.orgIdSelector`；不要猜 ID。若 `look.orgId` 填的是固定 ID，仍要求与实际机构一致。
- 发现页面时只收集已发布动作中的组件和公共调用线索。每个动作至多返回 20 个命中节点，`partial` 表示证据不全。运行控件和菜单路径需在测试浏览器内另行校准。
- [清单验收](ACCEPTANCE.md)按分支绑定 Look 的 `current_published`。历史保存回执和人工基线仅供追溯，未发布的草稿不参与判断。分支内复核的是同一动作的发布设计 ID 和发布内容。
- 单版交接和参数化样板要验证某次保存是否已发布，才把 `publication_targets[].expected_saved` 交给 Look，要求 `published_expected`。独立套件中未关联交接的动作仍要求草稿与发布同步。

## 审批前身份核对与六个内置检查点

进入每段审批前重查 `changeNewInstance`、`newInstance`、`changeRevisionInstance` 或 `revisionInstance` 对应的业务主表。实例号必须与本批页面取得的单据 ID 一致。新增变更还必须匹配本批主记录名称，修订变更必须匹配此前生效的文件编号和正式行 ID；新增、修订的流程记录必须指向本批变更单及目标明细。任一不符均阻止该段审批。

程序先核对列名，再按机构、单据业务键和未删除条件只读获取记录。每条查询要求身份确认且有唯一结果。字段与预期冲突为失败；未拿到唯一记录、缺版本或仍待生效为阻塞。报告不包含原始行。

| 检查 | 本阶段输入（沿用之前的批次变量） | 核对内容和返回值 |
|---|---|---|
| changeNewCompleted | changeNewRecordId、changeNewInstance | 变更完成、唯一待执行明细；返回 changeNewDetailId、newFileCode |
| newDraft | newRecordId | 主文件页记录 N；两行由对应变更复制，`批次-子记录Y` 与 `批次-子记录N` 取各自原值；返回 newChildYId、newChildNId、newChildYCode、newChildNCode |
| newEffective | newInstance | 新增完成、主子正式版已生效，关联到本单和原子行；保留 newDocumentId、newVersion、两子行正式 ID、版本以及正文文件对 |
| changeRevisionCompleted | changeRevisionRecordId、changeRevisionInstance | 修订变更完成且唯一明细指向上述正式文件；返回 changeRevisionDetailId |
| revisionDraft | revisionRecordId | 主文件 N，原 Y 行保留 Y，原 N 行改 Y；按原编号和复制链核对，返回 revisionChildYId、revisionChildNId |
| revisionEffective | revisionInstance | 修订完成；主文件和原 N 行各有新正式版本及正文版本，原 Y 行保留版本，旧版属性及正文关联不变；返回 revisionDocumentId、revisionVersion 及对应子行标识 |

此套件要求每份变更只有一个未删除的目标明细。Y/N 后缀跟随最初的子记录身份，修订后仍然区分两行。没有历史数据回填或跨机构查找。

[按需造数](CASES.md#按需造数)在 T01 的 `changeNewCompleted` 检查后，再按本批 `changeNewDetailId` 和当前机构查询 `gxp_dms_document_change_detailed`。只接受唯一、未删除、状态为 `pendingExecution`、类型为 `fileAddition`、`is_form=Y` 的明细，核对 `file_code` 与本批编号一致后再导出。Look 只读核验，创建和审批均走业务页面。

## 扩展单行断言

需要额外核对某个已捕获的记录 ID 时，可在 `look.checks` 增加命名检查，并在用例步骤中用 `{"action":"db","check":"newChildSaved"}` 引用。例如：

```json
{
  "newChildSaved": {
    "table": "form",
    "idVar": "newChildYId",
    "expect": {"form_type":"pageRecord","allow_extend_edit":"Y"}
  }
}
```

表别名只接受 change、detail、new、revision、form、document，分别对应变更主表、变更明细、新增主表、修订主表、记录明细和正式文件。检查必须有非空预期，字段限定为记录类型、扩展编辑、风险等级、流程或单据状态、业务版本、文档类型等允许字段。只比较指定值，不返回额外字段，不能重写内置检查。

开发者可以在 Cpmtest 下运行 `npm test -- tests/look.test.ts`。本机 Look 安装好并已选择受信测试项目时，设置 `CPMTEST_LOOK_ROOT` 为插件绝对目录，再运行 `npm test -- tests/look.live.test.ts`，只读检查发布版与页面关联，不运行单据。
