import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { checkedError, version } from '../config.js';
import { request } from '../daemon/pipe.js';
import type { Input } from '../daemon/service.js';
import { addIssue, listIssues, updateIssue } from '../storage/issues.js';
import { dynamicCaseSchema, dynamicStepSchema } from '../map/schema.js';
import { verificationSchema } from '../integrations/template-record.js';
import { checklistExecution, execution, scenarioSchema, suites } from '../plans/scenario.js';
import { milestone, nativeProgress, observe } from '../daemon/progress.js';
import { knowledgeQuery, visibleFeature } from '../map/experience.js';
import { taskCommand } from '../acceptance/native.js';
import { draftsSchema, itemFilter } from '../acceptance/planner.js';
import { seedScopeSchema } from '../engine/seed-contract.js';
import { nativeGuide } from './native-guide.js';
import { flowName } from '../types.js';

const server = new McpServer({ name: 'gxp-test', version });
const host=z.enum(['codex','antigravity']).optional().parse(process.env.CPMTEST_HOST);
const legacy = !host && process.env.CPMTEST_ENABLE_LEGACY_BROWSER === '1';
const id = z.string().uuid();
const key = z.string().min(1).max(150);
const browserRole: z.ZodRawShape = legacy ? { role: key.optional() } : {};
const runtimeOptions: z.ZodRawShape = legacy ? { ...browserRole, includeRuntime: z.boolean().optional() } : {};
const plan = { suite:z.enum(suites), action:key.optional(), importId:id.optional(),
  page:key.optional().describe('smoke 业务地图路由'),role:key.optional().describe('smoke 测试角色'),
  autoSeed:z.boolean().optional().describe('仅授权的专用或半自动快测、清单：缺前置时允许按地图创建并审批测试数据，默认仅复用'),
  seedScope:seedScopeSchema.optional().describe('仅限已获授权的 autoSeed 清单：允许的备样阶段和整个任务最多新建的业务单数；不传则沿用 T01'),
  itemIds:itemFilter.optional(),drafts:draftsSchema.optional(),
  draftTests:z.boolean().optional().describe('仅用户明确要求测试草稿时传 true；验收清单和固定文件流程默认不暂存、重开主单。与补充断言 drafts 无关。'),
  executionMode:(host?checklistExecution:execution).optional(),parameters:scenarioSchema.optional() };
const progress=nativeProgress.optional();

function register<T extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: T,
  input: (a: z.output<z.ZodObject<T>>) => Input
) {
  const inputSchema = z.object(shape).strict();
  server.registerTool(name, { description, inputSchema }, async (args: unknown) => {
    try {
      const payload=input(inputSchema.parse(args));
      const data = await request(host?{...payload,host}:payload);
      return { content: [{ type: 'text' as const, text: JSON.stringify(nativeGuide(host,payload,data)) }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text' as const, text: checkedError(e) }] };
    }
  });
}

// === Core Environment & Session ===
register('test_status', 'dashboardUrl 是统一控制台，dashboardPortFallback 表示首选端口已被占用。detail:true 查看 accounts、roles、credentialIssues、automation、activeTasks、instances、leases、queue 和 staleDaemon。仅用户明确指定 native 时用 observe.planId 开始观察，旧计划同时传 executionMode:native；结束时可附带 progress。', {
  detail:z.boolean().optional(),observe:observe.optional(),executionMode:z.literal('native').optional(),progress
}, a => ({ op: 'doctor', ...a }));
register('record_test_issue','登记测试问题，原生观察可附节点。不要写凭据。',{...addIssue,progress},
  ({progress,...a})=>({op:'issue',progress,issue:{kind:'add',...a}}));
register('list_test_issues','按清单任务、分类、状态、编号、批次或用例查询，含最新诊断。默认排除脚本试错；category=script 或指定编号可查脚本。',
  {...listIssues,taskId:id.optional()},({taskId,...a})=>({op:'issue',taskId,issue:{kind:'list',...a}}));
register('update_test_issue','更正分类或追加分析、修复、复测记录。',{...updateIssue,progress},
  ({progress,...a})=>({op:'issue',progress,issue:{kind:'update',...a}}));

// === Pillar 1: Complete Business Map & Prerequisite Auto-Seeder ===
register(
  'build_business_map',
  '从 Look MCP（GXP 页面/动作/业务图谱元数据）构建并缓存模块业务地图。',
  {
    module: key.optional().describe('业务模块名，默认 dms'),
    routes: z.array(key).optional().describe('要提取元数据的页面 route 列表；省略则扫描该模块已登记路由'),
    graphQuery: z.string().min(1).max(200).optional().describe('可选：按关键字检索 Look 业务逻辑图谱并合并节点'),
    ...runtimeOptions
  },
  a => ({ op: 'build_map', ...a })
);

register(
  'query_business_map',
  '查询业务地图与实际业务流转路径（从前置起点到目标页面的完整菜单、页面、组件键、低代码动作与数据表拓扑）。',
  {
    module: key.optional().describe('业务模块名，默认 dms'),
    targetNodeId: key.optional().describe('目标业务节点 ID（如 dms.template_record_apply）'),
    action: key.optional().describe('按低代码动作编码反查所属业务流程'),
    page: key.optional().describe('按页面 route 反查所属业务流程'),
    experience:knowledgeQuery.optional().describe('按计划查标准地图；附可见标识键时按当前发布版查本地候选')
  },
  a => ({ op: 'query_map', ...a })
);

register(
  'resolve_prerequisites',
  '按完整业务地图检查目标测试场景的前置数据：库里已有可用数据直接复用并导出变量；无数据自动按拓扑生成前置造数流程；缺少管理员权限/配置则精确指出阻塞项。',
  {
    module: key.optional(),
    targetNodeId: key.describe('目标业务节点 ID，如 dms.template_record_apply / dms.doc_new / dms.doc_revision'),
    vars: z.record(z.string(), z.string()).optional(),
    forceCreateNodes: z.array(key).optional().describe('强制重新走业务造数的节点 ID 列表（不复用旧数据）'),
    ...browserRole
  },
  a => ({ op: 'resolve_prerequisites', ...a, includeRuntime: legacy })
);

// === Pillar 3: Look MCP Declarative Database Verification ===
register(
  'verify_db_assertion',
  'Look 只读核验：记录、补发、三态申请、流程回执及 dmsA4Draft / dmsB4Lineage / dmsB5Reopen。清单任务中改用 test_task.check。',
  {
    ...browserRole,
    vars: z.record(z.string(), z.string()).optional(),
    db: verificationSchema, progress,detail:z.boolean().optional(),candidate:visibleFeature.optional()
  },
  a => ({ op: 'db_assert', ...a, includeRuntime: legacy })
);

// === Pillar 4: Low-Code Defect Analysis ===
register(
  'analyze_test_defect',
  '结合错误信息与常驻 Look MCP，对失败测试步骤做低代码缺陷溯源（检查草稿是否未发布、动态 C# 异常栈、动作节点与权限配置缺口）。',
  {
    errorMessage: z.string().min(1).max(2000),
    ...browserRole,
    module: key.optional(),
    page: key.optional(),
    component: key.optional(),
    actions: z.array(key).optional()
  },
  a => ({ op: 'analyze_defect', ...a, includeRuntime: legacy })
);

const file=z.string().min(1).max(1024).describe('本机绝对路径');
register('import_write_cases', '清单模式一次传 source=进度.json、checklist=测试全程清单.md、可选 manualCases=人工测试用例.md。也接受单版 review_spec.json 或目录。',
  {source:file,checklist:file.optional(),manualCases:file.optional()},a=>({op:'import',...a}));
register('build_test_plan', 'suite=smoke 传 action 或 page 即可定向快测，可指定 role，无需清单；suite=acceptance 将清单或指定 itemIds 编译为分支、预期与取证要求。默认使用专用 Playwright，缺少前置或取证能力时列出缺口，仅用户明确指定原生时传 executionMode:native。仅规划，不启动业务。返回 dashboardUrl 和 progressUrl。',
  {...plan,detail:z.boolean().optional()},a=>({op:'plan',...a}));
if(legacy||host){
  register('get_test_view', '截取已登录角色的当前测试页，返回脱敏快照链接，90 秒有效。', {role:key}, a => ({ op: 'view', ...a }));
  register('discover_test_page', '只读查询发布动作、当前专用窗口或缓存地图。', {page:key,role:key.optional(),view:z.enum(['static','runtime','cached'])}, a => ({op:'discover',...a}));
  register('inspect_test_component', '只读检查指定专用窗口中的单个业务组件。', {role:key,component:key}, a => ({op:'inspect',...a}));
}
// Unscoped dynamic commands belong to the opt-in legacy client only.
if (legacy) {
  const role = { role: key };
  const page = { page: key };

  register('open_test_browser', '后台打开专用 Chrome，复用会话或用本机已登记的角色自动登录。遇验证码停止；不接收用户名密码。经同意可打开可见窗口。',
    { ...role, headless: z.boolean().optional().describe('默认 true；false 仅供本人在专用 Chrome 中交互') },
    a => ({ op: 'login', role:a.role, headless:a.headless ?? true }));
  register('prepare_test_accounts', '核对已登录的角色和默认机构，并自动绑定 Look 机构过滤范围。', role, a => ({ op: 'session', ...a }));
  register('prepare_change_draft', '一次打开文件变更新增明细，试填空白文本并回读计时，停留在未保存页面。', {}, () => ({ op: 'draft' }));

  // === Pillar 2: High-Speed Dynamic Browser Executor ===
  register(
    'run_test_cases',
    '极速批量执行 AI 生成的动态测试用例：自动合并填表、监听 XHR 接口同步、自动求解前置数据（无数据自动走前置）、执行 Look 数据库断言、失败自动截图与低代码缺陷分析，并生成 HTML/JSON 报告。',
    {
      module: key.optional(),
      role: key.optional(),
      vars: z.record(z.string(), z.string()).optional(),
      cases: z.array(dynamicCaseSchema).min(1).describe('AI 根据改动与业务地图生成的结构化测试用例列表'),
      autoResolvePrerequisites: z.boolean().optional().describe('默认 true：执行前自动查库复用前置数据或前置造数'),
      autoAnalyzeDefects: z.boolean().optional().describe('默认 true：失败时自动通过 Look MCP 做低代码编排缺陷分析'),
      stopOnFailure: z.boolean().optional()
    },
    a => ({ op: 'run_dynamic', ...a })
  );

  register(
    'quick_browser_batch',
    '在当前已登录专用 Chrome 中执行一次高速批量操作或获取当前页面精简快照（含容器、可见按钮、弹窗、提示和近期 XHR 错误）。',
    {
      role: key.optional(),
      module: key.optional(),
      steps: z.array(dynamicStepSchema).optional(),
      vars: z.record(z.string(), z.string()).optional(),
      snapshotOnly: z.boolean().optional()
    },
    a => ({ op: 'quick_browser', ...a })
  );

  // === Legacy & Curated Regression Tools (Preserved) ===
  register('learn_navigation', '开始或停止菜单示教，返回待人工确认的路径。', { ...page, ...role, mode: z.enum(['start', 'stop']) }, a => ({ op: 'learn', ...a }));

}
if(host){
  register('get_review_candidates','只读核对指定流程已配置的参考实例与任务监控，使用原泳道已核准、空闲的起草人页面。会导航任务监控，不自动登录、不修改授权。仅在明确要求核实节点时调用。',
    {reviewFlow:flowName,laneId:key.optional()},a=>({op:'review_candidates',...a}));
  register('open_test_browser','按测试身份复用专用 Chrome，默认真无头。独立核实指定泳道用 laneId，计划内用 planId，并行分支登录传原 runId。缺凭据、验证码、MFA 或 OTP 时仅本人可显式用 headless:false、autoLogin:false 打开可见窗口。禁止传递凭据。',
    {role:key.default('drafter'),planId:id.optional(),runId:id.optional(),laneId:key.optional(),headless:z.boolean().optional().describe('默认 true 静默运行，显式 false 供本人操作'),
      autoLogin:z.boolean().optional().describe('false 只复用已有登录或交本人登录')},a=>({op:'login',...a}));
  register('prepare_change_draft','仅试填空白文件变更明细并回读计时，不保存。',{},()=>({op:'draft'}));
}
if(legacy||host){
  const run = { runId: id };
  register('start_test_run', '登记已规划的专用批次，返回范围、确认命令和实时页。仅本人在终端确认。', { planId: id }, a => ({ op: 'run', ...a }));
  register('control_test_run', '只操作指定批次，暂停、续跑或停止。', { ...run, command: z.enum(['pause', 'resume', 'cancel']) }, a => ({ op: a.command, runId: a.runId }));
  register('get_test_failures','用 taskId 或 runId 查看失败、阻塞与未验证场景及诊断文件。',
    {runId:id.optional(),taskId:id.optional()},a=>{
      if(!!a.runId===!!a.taskId)throw new Error('请指定一个 taskId 或 runId');
      return {op:'failures',...a};
    });
  register('rerun_failed_cases', '为失败项和必要前置建立新批次，需人工确认。', run, a => ({ op: 'rerun', ...a }));
}
if(host||legacy){
  if(host)register('test_task','明确要求执行测试时用 command={action:"start",planId} 启动隔离任务。'+
    'NEEDS_BATCH 用 {action:"batch",taskId,runId,role,steps} 成组下发给常驻 Playwright。readyBatches 逐组带上原 dispatchId，每组只领一次，next 按 runId 取结果。有预编排用 runPlan，待核回执用 recover。'+
    '需本人处理已绑定标签时发 {action:"handoff",taskId,runId,role}，提供 progressUrl。收到 handoffs 或 await_user 只等对应标签交还，不代点、不重放，其他就绪组可继续。'+
    '仅用户明确指定原生时按 nativeGuide 取证。隔离业务页电子签名每槽自动键入 1，首签当前账号，第二签从 scope.dualSignAccounts 排除当前号。结果不明禁止重放。支持 next、pause、resume、cancel 和 retry，retry 可传 actionCodes 增量复测。',
    {command:taskCommand},a=>({op:'task',...a}));
  const target={traceId:id.optional(),taskId:id.optional(),detail:z.boolean().optional(),runId:id.optional()};
  register('get_test_progress','按清单 taskId、专用 runId、原生 traceId 或计划 planId 只读恢复进度、固定 dashboardUrl 和本次 progressUrl。专用执行最多等待 45 秒；若 handoffs 非空，提示用户打断或需本人接管，等归还后继续。',
    {...target,planId:id.optional(),waitFor:milestone.optional()},a=>({op:'status',...a}));
  register('get_test_report','获取本机 HTML/JSON 报告路径及性能摘要。',target,a=>{
    if(!a.runId&&!a.traceId&&!a.taskId)throw new Error('需要 taskId、runId 或 traceId');
    return {op:'report',...a};
  });
}

await server.connect(new StdioServerTransport());
