import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { BrowserDriver } from '../browser/index.js';
import { AccountLeasePool } from '../browser/pool.js';
import { daemonError, diagnose, executionAborted, watch } from '../storage/diagnostics.js';
import { isAccountAllowed, laneAllowsRole, laneConfig, lanesFor, parallelWarning, sampleSelfReview, type Lane } from '../config.js';
import { ensureSession } from '../browser/login.js';
import { liveFeed } from '../browser/live.js';
import { TabControl } from '../browser/control.js';
import { allowedDualSignAccounts, auditRoles } from '../adapters/business.js';
import { accountKey, assertAccountAllowed, checkedError, configPath, home, loadConfig, profileDir, version, type Settings } from '../config.js';
import { credentialsSummary, credentialReadiness } from '../credentials.js';
import { publishView } from './view.js';
import { buildStamp } from './pipe.js';
import { analyzeDefect } from '../defect/analyzer.js';
import { smokeFailure } from '../defect/smoke.js';
import { runSmoke } from '../engine/smoke.js';
import { seedPreview, seedRequirements } from '../engine/seeder.js';
import { seedScopeSchema } from '../engine/seed-contract.js';
import { planSmoke } from '../plans/smoke.js';
import { prepareChangeDraft } from '../engine/draft.js';
import { runDynamicCases, type DynamicRunSummary } from '../engine/dynamic.js';
import { type Plan, type Batch, type Identity, type ImportSet } from '../engine/model.js';
import { prepare, coverage, planView } from '../engine/planner.js';
import { runBatch } from '../engine/runner.js';
import { createBatch, newBatchName, resumeSettings } from '../engine/batch.js';
import { importCases } from '../importer/index.js';
import { importAcceptance } from '../importer/acceptance.js';
import { TaskRegistry } from './task-registry.js';
import type { FleetInstance, FleetSnapshot } from './fleet.js';
import type { SessionEvent } from '../browser/lifecycle.js';
import { reviewCandidates } from '../workflow/calibration.js';
import { discoverParameters } from '../workflow/parameters.js';
import { projection, type TaskState } from '../acceptance/state.js';
import { taskCommand } from '../acceptance/native.js';
import { draftsSchema, itemFilter } from '../acceptance/planner.js';
import { LookClient, discoverScope } from '../integrations/index.js';
import { BusinessMapEngine } from '../map/resolver.js';
import { menuEntry } from '../map/menu.js';
import { Experience, knowledgeQuery, visibleFeature } from '../map/experience.js';
import { dynamicCaseSchema, dynamicStepSchema, type PageMeta } from '../map/schema.js';
import { isDmsTemplate, verificationSchema } from '../integrations/template-record.js';
import { writeDynamicReport } from '../reports/dynamic.js';
import { brief, folder, report } from '../reports/index.js';
import { Store } from '../storage/index.js';
import { SkillHealth } from '../storage/health.js';
import { IssueLog, issueCommand } from '../storage/issues.js';
import { Blocked, flowName } from '../types.js';
import { z } from 'zod';
import { checklistExecution, hosts, isPluginHost, scenarioSchema, suites } from '../plans/scenario.js';
import { sampleConfig } from '../plans/samples.js';
import { milestone, nativeProgress, observe, Observations, ProgressHub, projectPlan, projectRun, progressBrief } from './progress.js';

const id = z.string().uuid();
const code = z.string().regex(/^[a-zA-Z0-9_.-]{1,120}$/);

export const inputSchema = z
  .object({
    op: code,
    role: code.optional(),
    laneId:code.optional(),
    reviewFlow:flowName.optional(),
    headless: z.boolean().optional(),
    autoLogin: z.boolean().optional(),
    issue: issueCommand.optional(),
    page: code.optional(),
    component: z.string().min(1).max(160).optional(),
    mode: z.enum(['start', 'stop']).optional(),
    action: code.optional(),
    source: z.string().min(1).optional(),
    checklist:z.string().min(1).optional(),
    manualCases:z.string().min(1).optional(),
    itemIds:itemFilter.optional(),
    drafts:draftsSchema.optional(),
    draftTests:z.boolean().optional(),
    command:taskCommand.optional(),
    taskId:id.optional(),
    planId: id.optional(),
    importId: id.optional(),
    runId: id.optional(),
    suite: z.enum(suites).optional(),
    host:z.enum(hosts).optional(),
    parameters:scenarioSchema.optional(),
    executionMode:checklistExecution.optional(),
    autoSeed:z.boolean().optional(),
    seedScope:seedScopeSchema.optional(),
    auditValue:z.string().min(1).max(100).regex(/^[^\x00-\x1f]+$/).optional(),
    manual:z.boolean().optional(),
    observe:observe.optional(),
    progress:nativeProgress.optional(),
    traceId:id.optional(),
    waitFor:milestone.optional(),
    experience:knowledgeQuery.optional(),
    candidate:visibleFeature.optional(),
    view: z.enum(['static', 'runtime', 'cached']).optional(),
    confirm: z.string().optional(),
    detail: z.boolean().optional(),
    // v0.2 4-pillar & Business Map parameters
    module: code.optional(),
    routes: z.array(z.string().min(1).max(160)).optional(),
    graphQuery: z.string().min(1).max(200).optional(),
    includeRuntime: z.boolean().optional(),
    targetNodeId: z.string().min(1).max(160).optional(),
    forceCreateNodes: z.array(z.string().min(1).max(160)).optional(),
    vars: z.record(z.string(), z.string()).optional(),
    cases: z.array(dynamicCaseSchema).optional(),
    steps: z.array(dynamicStepSchema).optional(),
    autoResolvePrerequisites: z.boolean().optional(),
    autoAnalyzeDefects: z.boolean().optional(),
    stopOnFailure: z.boolean().optional(),
    db: verificationSchema.optional(),
    errorMessage: z.string().min(1).max(2000).optional(),
    actions: z.array(z.string().min(1).max(120)).optional(),
    snapshotOnly: z.boolean().optional()
  })
  .strict();

export type Input = z.infer<typeof inputSchema>;
type SmokeDispatch={runId:string;state:'PLANNED'|'NEEDS_BATCH'|'STARTED'|'STOPPED'};

function required<T>(x: T | undefined, name: string): T {
  if (x === undefined || x === null) throw new Blocked('缺少参数：' + name);
  return x;
}

const displayScope = (b: Batch) => ({
  ...planView(b.plan),
  runId: b.id,
  batch: b.batch,
  status: b.status,
  site: b.config.browser.baseUrl,
  environment: b.config.environment,
  accounts: b.sessions,
  recipients: b.config.recipients,
  project: b.config.look.projectId,
  orgId: b.config.look.orgId,
  material: Object.fromEntries(Object.entries(b.config.vars).filter(([k])=>b.plan.needed.includes(k))),
  stages: b.plan.parameters?Object.keys(b.config.workflow[b.plan.parameters.scenario==='dms.reissue'?'reissue':'recordApply']!.nodes):b.config.workflow,
  attachments: b.plan.cases.flatMap(c=>c.steps.flatMap(s=>s.action==='upload'?[s.value]:[])),
  instruction: '只操作本批次隔离测试单。请本人在项目终端运行 .\\gxp-test.cmd confirm --run-id ' + b.id
});

export function readiness(config:Settings){
  const {automation}=config;
  return {
    ...credentialReadiness(config),
    parallelWarning:parallelWarning(config),
    automation:{allowSelfReview:automation?.allowSelfReview,accountId:automation?.accountId,
      allowedAccounts:automation?.allowedAccounts??[],excludedAccounts:automation?.excludedAccounts??[],
      dualSignAccounts:allowedDualSignAccounts(automation),
      ...(automation?.selfReviewGrants?{selfReviewGrants:automation.selfReviewGrants}:{}),
      ...(automation?.parallel?{parallel:automation.parallel}:{})}
  };
}

export class Service {
  private readonly loadedBuild=buildStamp();
  private get buildInfo(){
    return {version,pkgVersion:version,staleDaemon:this.loadedBuild!==buildStamp()};
  }
  readonly config: Settings;
  readonly store: Store;
  readonly issues: IssueLog;
  private readonly health:SkillHealth;
  private browser?:BrowserDriver;
  readonly progress:ProgressHub;
  readonly control:TabControl;
  private readonly driving=new Set<string>();
  readonly observations:Observations;
  readonly experience:Experience;
  readonly tasks:TaskRegistry;
  private readonly signals=new Map<string,SessionEvent>();
  readonly leases:AccountLeasePool;
  private readonly smokes=new Map<string,{batch:Batch;lane:Lane;cancel:AbortController}>();
  private smokeQueue=Promise.resolve();
  private reserving=0;
  private auditOverrides=new Map<string,string>();
  private preparing=new AsyncLocalStorage<string>();
  get driver(){
    return this.browser??=new BrowserDriver({ ...this.config.browser, profileDir: profileDir(this.config) },
      {autoLogin:existsSync(configPath), environment:this.config.environment, automation:this.config.automation,control:this.control,
        notify:event=>{
          const task=event.runId?this.tasks.monitorScope(event.runId):undefined;
          const id=task?.id??event.runId??this.preparing.getStore();
          if(event.stage==='closed')this.signals.delete(event.account);
          else if(event.account&&event.account!=='@login'&&isAccountAllowed(this.config.automation,event.account))
            this.signals.set(event.account,event);
          if(id&&!executionAborted())this.progress.session(id,event,task?.branch,task?.lane??this.smokes.get(id)?.lane.id);
          this.progress.refreshFleet();
        },
        pendingWrite:role=>this.active?.pending?.role===role||this.tasks.pending(role)});
  }
  readonly mapEngine: BusinessMapEngine;
  private lookClient?: LookClient;
  private busy = false;
  private active?: Batch;

  constructor() {
    this.config = loadConfig();
    this.leases=new AccountLeasePool(this.config.automation,()=>this.progress.refreshFleet());
    const owner=(id:string,identity:string)=>{
      const batch=this.active?.id===id?this.active:this.smokes.get(id)?.batch;
      if(!batch)return this.tasks.liveRun(id,identity);
      if(this.driving.has(id)&&batch.status==='RUNNING'&&
        Object.values(batch.sessions).some(session=>accountKey(session.identity)===identity))return id;
    };
    const selector=this.config.browser.identitySelector;
    this.control=new TabControl((id,account)=>{
      const runId=owner(id,account);
      if(!runId)return;
      const page=this.browser?.livePage(account,false,runId);
      if(page&&page!=='hidden')return {runId,page};
    },runId=>this.driving.has(runId)?runId:this.tasks.monitorScope(runId)?.id,selector);
    const screen=(id:string,account:string)=>{
      const runId=owner(id,account);
      return runId?this.browser?.livePage(account,true,runId):undefined;
    };
    this.progress=new ProgressHub(undefined,liveFeed(screen,selector),this.control,
      (id,account)=>!!screen(id,account),process.env.VITEST?0:this.config.dashboard?.port??19836);
    this.store = new Store(path.join(home, 'data', this.config.environment));
    this.issues = new IssueLog(this.store);
    this.observations=new Observations(this.store,this.config.environment);
    this.experience=new Experience(this.store);
    this.mapEngine = new BusinessMapEngine(this.store);
    this.tasks=new TaskRegistry({config:this.config,store:this.store,issues:this.issues,leases:this.leases,control:this.control,
      browser:()=>this.driver,look:()=>this.getLook(),maps:this.mapEngine},this.progress);
    this.progress.setFleetSource(()=>this.fleet());
    this.health=new SkillHealth(this.store,this.config);
    this.progress.setHealth(this.health);
    for (const run of this.store.interrupted<Batch>()) {
      run.status = 'PAUSED';
      run.message = '执行器中断，恢复前将重新核实版本、身份和待办';
      this.persist(run);
    }
    // Restore projections only, after interrupted work has reached a safe
    // checkpoint. Opening the app never resumes a task or opens a browser.
    for(const {kind,id} of this.store.dashboardRecords()){
      switch(kind){
        case 'task':this.progress.register(projection(this.store.get<TaskState>('task',id)));break;
        case 'run':this.progress.register(projectRun(this.store.get<Batch>('run',id)));break;
        case 'trace':this.progress.register(this.observations.get(id));break;
        case 'smoke-dispatch':{
          const plan=this.store.get<Plan>('plan',id);
          this.progress.register(projectPlan(plan,plan.executionMode==='native'?'NEEDS_NATIVE':'NEEDS_BATCH'));
          break;
        }
      }
    }
  }

  /**
   * Persistent LookClient reused across all daemon calls (eliminates 2-5s child-process cold starts).
   */
  private async getLook(orgNameHint?: string): Promise<LookClient> {
    if (!this.lookClient) {
      this.lookClient = new LookClient(structuredClone(this.config.look));
    }
    await this.lookClient.ensureConnected();
    if (orgNameHint && !this.lookClient.getOrgId()) {
      await this.lookClient.resolveOrgByName(orgNameHint).catch(() => {});
    }
    return this.lookClient;
  }

  private async lookForCheck(x: Input) {
    if (x.includeRuntime === false) {
      // A dedicated browser's last login is not evidence of the embedded tab's identity.
      const orgId = this.config.look.orgId === '@login' ? x.vars?.orgId : this.config.look.orgId;
      const scoped = x.op === 'resolve_prerequisites' ||
        (x.db && ('template' in x.db || (x.db.mode === 'records' && x.db.includeOrgScope)));
      if (scoped && (!orgId?.trim() || orgId === '@login')) throw new Blocked('请提供内置浏览器已核实的 vars.orgId');
      return this.getLook();
    }
    const session = await this.driver.session(x.role ?? 'drafter').catch(() => undefined);
    return this.getLook(session?.orgName);
  }

  private current(runId?:string,host?:Input['host']) {
    const run=this.active&&(!runId||runId===this.active.id)?this.active:
      (runId?this.smokes.get(runId)?.batch:undefined)??this.store.get<Batch>('run',runId);
    if(isPluginHost(host)&&run.plan.host!==host)throw new Blocked('批次与当前宿主不一致');
    return run;
  }

  private persist(b:Batch,critical=true){
    if(executionAborted())return;
    b.updatedAt=new Date().toISOString();
    b.eventSeq=(b.eventSeq??0)+1;
    if(critical)this.store.put('run',b.id,b);
    else this.store.progress('run',b.id,b);
    this.progress.publish(projectRun(b));
  }

  private prewarm(){
    // Do not create a profile, login, inspect a page or run any Look tool here.
    if(this.config.browser.headless!==false)
      void this.driver.prewarm().catch(e=>daemonError('预热浏览器',e));
    if(existsSync(path.join(this.config.look.root,'scripts','start_mcp.mjs')))
      void this.getLook().catch(e=>daemonError('预热 Look',e));
  }

  private fleet():FleetSnapshot{
    const {automation,browser}=this.config;
    const instances=new Map<string,FleetInstance>();
    const accounts=[...automation?.allowedAccounts??[],...Object.values(browser.roles).map(r=>r.identity),
      ...automation?.parallel?.lanes.flatMap(l=>l.dualSignAccounts)??[]];
    for(const account of accounts.map(accountKey)){
      if(account&&account!=='@login'&&isAccountAllowed(automation,account))
        instances.set(account,{account,headless:true,open:false,stage:'closed'});
    }
    const add=(event:SessionEvent,open:boolean)=>{
      const {runId,account,role,stage,headless}=event;
      const task=runId?this.tasks.monitorScope(runId):undefined;
      const batch=runId&&(this.smokes.has(runId)||runId===this.active?.id)?runId:undefined;
      const progressId=task?.id??batch;
      instances.set(account,{account,role,stage,headless,open,...(progressId?
        {progressId,runId,lane:task?.lane??this.smokes.get(progressId)?.lane.id,branch:task?.branch}:{})});
    };
    for(const event of this.signals.values()){
      if(['launching','conflict','blocked','missing','unrecognized','challenge'].includes(event.stage))add(event,false);
    }
    for(const event of this.browser?.inventory()??[])add(event,true);
    return {capacity:automation?.parallel?.maxConcurrency??1,instances:[...instances.values()],
      leases:this.leases.snapshot(),queue:[...this.tasks.queue,...this.leases.queue()]};
  }

  private smokeLanes(p:Plan){
    const single=!p.smoke?.seedPlan?.autoSeed;
    const lanes=lanesFor(this.config,single);
    const eligible=lanes.filter(lane=>laneAllowsRole(this.config,lane,p.smoke!.role));
    if(lanes.length&&!eligible.length)throw new Blocked('此快测角色未获并行账号授权：'+p.smoke!.role);
    return eligible;
  }

  private selectLane(p:Plan){
    const {held,waiting}=this.leases.snapshot();
    const occupied=[...held.map(h=>h.account),...waiting.flatMap(w=>w.accounts)];
    const load=(lane:Lane)=>occupied.filter(a=>lane.dualSignAccounts.some(b=>a===accountKey(b))).length;
    return this.smokeLanes(p).sort((a,b)=>load(a)-load(b))[0];
  }

  private laneSession(laneId:string|undefined,role:string){
    if(!laneId)return {config:this.config,driver:this.driver};
    const lane=[...lanesFor(this.config),...lanesFor(this.config,true)].find(l=>l.id===laneId);
    if(!lane||!laneAllowsRole(this.config,lane,role))throw new Blocked('泳道不存在或未授权该角色');
    const config=laneConfig(this.config,lane);
    return {config,driver:this.driver.forLane(config)};
  }

  private async review(x:Input){
    const flow=required(x.reviewFlow,'reviewFlow');
    if(!this.config.isolated||!this.config.workflow[flow]?.reference)
      throw new Blocked('仅限隔离环境已配置的参考实例：workflow.'+flow+'.reference');
    const {config,driver}=this.laneSession(x.laneId,'drafter');
    const identity=accountKey(config.browser.roles.drafter.identity);
    const bound=driver.inventory().find(i=>i.account===identity&&i.role==='drafter');
    if(!driver.ready('drafter').pinned||!bound||!['ready','visible'].includes(bound.stage))
      throw new Blocked('请先核实所选泳道起草人的专用会话，不自动登录或切换角色');
    return driver.withExistingSession(async()=>{
      await driver.assertClean('drafter');
      const session=await driver.session('drafter',true);
      const look=(await this.getLook()).fork();
      const orgId=session.orgId??await look.resolveOrgByName(session.orgName);
      if(!orgId||orgId==='@login'||config.look.orgId!=='@login'&&config.look.orgId!==orgId)
        throw new Blocked('当前机构与测试配置不一致');
      look.setOrgId(orgId);
      const candidates=await reviewCandidates({...config,look:{...config.look,orgId}},flow,look,driver,session);
      return {flow,laneId:x.laneId,orgId,identity,candidates};
    });
  }

  private async calibrate(zones: string[]) {
    const sessions: Record<string, Identity> = {};
    for (const role of zones) sessions[role] = await ensureSession(this.driver,role,this.config.automation);
    const names = new Set(Object.values(sessions).map(s => s.orgName));
    const ids = new Set(Object.values(sessions).map(s => s.orgId).filter(Boolean));
    if (names.size !== 1 || ids.size > 1) throw new Blocked('不同账号必须使用同一测试机构');
    const opts = this.config.look;
    const look = (await this.getLook()).fork();
    const orgId = [...ids][0] || (await look.resolveOrgByName([...names][0]));
    if (opts.orgId !== '@login' && opts.orgId !== orgId) throw new Blocked('测试机构与指定机构不一致');
    return { sessions, orgId, client:look };
  }

  private bindPlan(plan:Plan,progress:ReturnType<typeof projectRun>,kind:'run'|'trace'){
    this.store.put('progress-target',plan.id,{kind,id:progress.id});
    this.progress.attach(plan.id,progress);
  }

  private async planStatus(planId:string,host:Input['host']){
    const taskId=this.store.find<string>('task-plan',planId);
    if(taskId)return this.tasks.status(taskId,host);
    const plan=this.store.get<Plan>('plan',planId);
    if(host&&plan.host!==host)throw new Blocked('计划与当前宿主不一致');
    const target=this.store.find<{kind:'run'|'trace';id:string}>('progress-target',planId);
    const dispatch=this.store.find<SmokeDispatch>('smoke-dispatch',planId);
    if(target?.kind==='trace'){
      const trace=this.observations.get(target.id,host);
      return {planId,traceId:trace.id,status:trace.status,progressUrl:await this.progress.url(trace)};
    }
    const runId=target?.id??(dispatch?.state==='STARTED'?dispatch.runId:undefined);
    if(runId){
      const p=projectRun(this.current(runId,host));
      return {planId,runId,status:p.status,progressUrl:await this.progress.url(p)};
    }
    const status=plan.executionMode==='native'&&dispatch?.state==='NEEDS_BATCH'?'NEEDS_NATIVE':dispatch?.state??'PLANNED';
    const view=projectPlan(plan,status);
    return {planId,status:view.status,phase:view.phase,routeReason:view.routeReason,progressUrl:await this.progress.url(view)};
  }

  private async stage(plan: Plan,automaticPilot=false) {
    if(plan.executionMode==='native')throw new Blocked('原生计划仅供观察，不得切换专用浏览器');
    if(plan.executionMode==='assisted')throw new Blocked('半自动快测请使用 test_task.start 和 batch.runPlan');
    if (plan.gaps.length) throw new Blocked('计划尚不可运行：' + plan.gaps.join('；'));
    if(automaticPilot&&(!isPluginHost(plan.host)||!plan.parameters||!plan.importId||plan.executionMode!=='dedicated'))
      throw new Blocked('只有本次已标定的专用样板可直接执行');
    const { sessions, orgId, client } = await this.preparing.run(plan.id,()=>this.calibrate(plan.roles));
    if(plan.parameters)await this.driver.assertClean('drafter');
    if(plan.smoke)await this.driver.assertClean(plan.smoke.role);
    const cfg = sampleConfig(structuredClone(this.config),plan.parameters);
    if(plan.parameters&&(!sampleSelfReview(cfg,sessions.drafter.identity,
      plan.parameters.scenario==='dms.reissue'?'reissue':'recordApply',orgId)||
      plan.parameters.approverAccount!=='@login'&&accountKey(plan.parameters.approverAccount)!==accountKey(sessions.drafter.identity)))
      throw new Blocked('当前账号不是已核准的完整自审账号');
    cfg.look.orgId = orgId;
    client.setOrgId(orgId);
    await client.verifyScope();
    if(plan.discover?.length){
      const missing=await discoverParameters(cfg,plan.discover,client,plan);
      if(missing.length)throw new Blocked(missing.join('；'));
    }
    const publication = await client.verifyPublication(plan.actions, 'current_published');
    const run=createBatch(plan,cfg,sessions,publication);
    if(plan.smoke)this.store.put('smoke-dispatch',plan.id,{runId:run.id,state:'STARTED'});
    if(automaticPilot){
      run.automaticPilot=true;
      run.phase='核对样板范围';
      const active=await this.start(run,undefined,client);
      this.store.put('pilot-dispatch',plan.id,run.id);
      return active;
    }
    if(plan.parameters)this.store.put('pilot-dispatch',plan.id,'manual');
    this.persist(run);
    this.bindPlan(plan,projectRun(run),'run');
    return {...displayScope(run),progressUrl:await this.progress.url(projectRun(run))};
  }

  private async start(b:Batch,auditValue?:string,calibrated?:LookClient) {
    const savedAccounts=b.config.automation?.dualSignAccounts;
    const lane=b.lane&&b.plan.smoke?lanesFor(this.config,savedAccounts?.length===1,true)
      .find(l=>l.id===b.lane&&l.prefix===b.prefix&&isDeepStrictEqual(l.dualSignAccounts,savedAccounts)&&
        laneAllowsRole(this.config,l,b.plan.smoke!.role)):undefined;
    const actual=lane?laneConfig(this.config,lane):sampleConfig(structuredClone(this.config),b.plan.parameters);
    if(actual.look.orgId==='@login')actual.look.orgId=b.config.look.orgId;
    if(b.lane&&!lane)throw new Blocked('快测泳道或账号与原断点不一致');
    resumeSettings(b,actual);
    if(this.active||(!lane&&this.smokes.size))throw new Blocked('已有运行中的批次');
    if(b.plan.executionMode==='native')throw new Blocked('原生计划禁止启动专用执行器');
    if(auditValue&&(!b.plan.parameters||b.automaticPilot))throw new Blocked('仅手动审计留痕样板支持本批覆盖');
    if(b.customAudit&&!auditValue&&!this.auditOverrides.has(b.id))
      throw new Blocked('服务已重启，本人请用 resume --audit-prompt 重新提供本批业务留痕值');
    if(auditValue){this.auditOverrides.set(b.id,auditValue);b.customAudit=true}
    const role=b.plan.smoke?.role??b.plan.roles[0]??'drafter';
    const accounts=lane?.dualSignAccounts??[...new Set([
      ...Object.values(b.sessions).map(s=>s.identity),
      ...(!b.plan.smoke||b.plan.smoke.seedPlan?.autoSeed?allowedDualSignAccounts(actual.automation):[])
    ])];
    const audits=()=>{
      const roles=auditRoles(b.sessions,actual.automation,this.auditOverrides.get(b.id)??'1');
      for(const audit of roles.values())audit.running=()=>b.status==='RUNNING';
      return roles;
    };
    const browser=this.driver.forLane(actual,name=>b.pending?.role===name,b.id);
    let driver=browser.forTask(actual.browser.components,audits());
    if(!b.startedAt&&!b.automaticPilot&&!b.plan.smoke)(b.metrics??={}).manualMs=Date.now()-Date.parse(b.createdAt);
    const starting=projectRun(b);
    if(b.status==='AWAITING_CONFIRMATION'&&(b.automaticPilot||b.plan.smoke)){
      starting.status='RUNNING';
      starting.phase='等待账号租约';
      this.bindPlan(b.plan,starting,'run');
    }
    const progressUrl=await this.progress.url(starting);
    const cancel=new AbortController();
    if(lane)this.smokes.set(b.id,{batch:b,lane,cancel});
    else this.active=b;
    b.status='RUNNING';
    b.phase='等待账号租约';
    delete b.message;
    const save=(critical=true)=>this.persist(b,critical);
    // The runner can finish before the outer watchdog and issue writer. Store
    // the terminal checkpoint now, but only signal settled once they finish.
    const checkpoint=(critical=true)=>{
      if(executionAborted())return;
      if(['RUNNING','PAUSING','STOPPING'].includes(b.status))save(critical);
      else this.store.put('run',b.id,b);
    };
    save();
    const scope=(action:string)=>({
      config:actual,runId:b.id,dir:folder(b),caseId:b.plan.cases[b.caseIndex]?.id??'setup',step:b.stepIndex+1,
      action,role,identity:b.sessions[role]?.identity??actual.browser.roles[role]?.identity,
      lane:b.lane,leases:this.leases,onDiagnostic:(ref:NonNullable<Batch['diagnostic']>)=>{
        b.diagnostic=ref;checkpoint();
      }
    });
    const work=async()=>{
      let release:(()=>void)|undefined;
      let client:LookClient|undefined;
      try{
        if(accounts.length)release=await this.leases.acquire(accounts,b.id,cancel.signal);
        if(b.status!=='RUNNING')return;
        this.driving.add(b.id);
        b.phase='核对身份和版本';save(false);
        await watch({...scope('准备执行环境'),driver},async()=>{
          client=calibrated??(await this.getLook()).fork();
          if(lane){
            const session=await ensureSession(browser,role,actual.automation);
            await browser.assertClean(role);
            const orgId=session.orgId??await client.resolveOrgByName(session.orgName);
            if(!orgId||orgId==='@login'||actual.look.orgId!=='@login'&&actual.look.orgId!==orgId)
              throw new Blocked('快测机构与指定机构不一致');
            if(b.sessions[role]&&!isDeepStrictEqual(session,b.sessions[role]))throw new Blocked('原快测身份或机构已变化');
            if(executionAborted()||b.status!=='RUNNING')return;
            b.config.look.orgId=orgId;
            b.sessions[role]=session;
            driver=browser.forTask(actual.browser.components,audits());
            save();
          }
          client.setOrgId(b.config.look.orgId);
        });
        if(b.status!=='RUNNING')return;
        await watch({...scope('执行批次'),driver},async()=>{
          if(b.plan.smoke){
            await runSmoke(b,driver,client!,this.mapEngine,checkpoint,this.store);
          }else await runBatch(b,driver,client!,checkpoint,folder(b));
        });
        if(b.plan.smoke&&!['PAUSED','STOPPED'].includes(b.status)&&b.results[0]?.status!=='PASSED'&&b.diagnostic?.kind!=='hang'){
          const {nodeId,page,path}=b.plan.smoke;
          b.smoke??={nodeId,page,path};
          b.smoke.failure=await watch({...scope('快测异常分析'),driver},()=>smokeFailure(driver,client,b));
        }
      }catch(e){
        if(b.status!=='STOPPING'&&b.status!=='PAUSING'){
          b.status='BLOCKED';b.message=checkedError(e);
          b.diagnostic=await diagnose(scope('执行批次'),e);
        }
      }finally{
        this.driving.delete(b.id);
        this.control.cancel(b.id);
        await this.control.drain(b.id);
        try{
          if(b.status==='STOPPING')b.status='STOPPED';
          if(b.status==='PAUSING')b.status='PAUSED';
          this.issues.recordBatch(b);
          save();
          report(b);
        }finally{
          release?.();
          if(['FINISHED','STOPPED'].includes(b.status))this.auditOverrides.delete(b.id);
          if(lane)this.smokes.delete(b.id);
          else this.active=undefined;
          this.progress.refreshFleet();
        }
      }
    };
    // Register the reservation before the next task picks a lane.
    void work().catch(e=>daemonError('批次收尾',e));
    return {runId:b.id,status:b.status,batch:b.batch,progressUrl,lane:b.lane};
  }

  private async makePlan(input:Pick<Input,'action'|'importId'|'host'|'parameters'|'page'|'role'|'executionMode'|'autoSeed'|'draftTests'>&{suite?:string}, rerun?: string[]) {
    if(input.suite==='smoke'&&!input.importId&&(input.action||input.page)){
      if(input.parameters)throw new Blocked('定向快测不接受业务样板参数');
      const plan=planSmoke(this.config,this.mapEngine,input);
      this.store.put('plan',plan.id,plan);
      this.store.put('smoke-dispatch',plan.id,{runId:randomUUID(),state:'PLANNED'});
      return plan;
    }
    if(input.autoSeed)throw new Blocked('autoSeed 仅适用于定向 smoke 或清单计划');
    if(input.page||input.role)throw new Blocked('page 和 role 仅用于不带交接的定向 smoke 快测');
    if(input.executionMode==='assisted')throw new Blocked('assisted 仅用于清单或定向 smoke 快测');
    const data = input.importId ? this.store.get<ImportSet>('import', input.importId) : undefined;
    const {action,host,executionMode,parameters,draftTests}=input;
    const p = await prepare(this.config, {suite:input.suite??'dms-full',action,host,executionMode,parameters,draftTests},data,rerun);
    this.store.put('plan', p.id, p);
    if(isPluginHost(p.host)&&p.parameters&&p.executionMode==='dedicated'&&p.importId&&!p.gaps.length)
      this.store.put('pilot-dispatch',p.id,'available');
    return p;
  }

  private async checkedPlan(p:Plan,host?:Input['host']){
    if(host&&p.host&&p.host!==host)throw new Blocked('计划与当前宿主不一致');
    if(p.smoke){
      const checked=planSmoke(this.config,this.mapEngine,{...p,page:p.smoke.page,role:p.smoke.role,autoSeed:p.smoke.seedPlan?.autoSeed});
      if(!isDeepStrictEqual(p.smoke,checked.smoke)||!isDeepStrictEqual(p.actions,checked.actions))
        throw new Blocked('快测入口或前置路径已变化，请重新规划');
      return {...checked,id:p.id,createdAt:p.createdAt};
    }
    if(p.executionMode==='assisted')throw new Blocked('半自动路径请从任务入口启动');
    const checked=await prepare(this.config,
      {suite:p.suite,action:p.action,host:p.host,executionMode:p.executionMode,parameters:p.parameters,draftTests:p.draftTests},
      p.importId?this.store.get<ImportSet>('import',p.importId):undefined);
    if(!isDeepStrictEqual(checked.cases,p.cases)||!isDeepStrictEqual(checked.targets,p.targets))
      throw new Blocked('计划内容已变化，请重新规划');
    return {...checked,id:p.id,createdAt:p.createdAt};
  }

  private async smokeCommand(planId:string,dispatch:SmokeDispatch,command:NonNullable<Input['command']>,host:Input['host']){
    const p=await this.checkedPlan(this.store.get<Plan>('plan',planId),host);
    const {role,page}=p.smoke!;
    const seedPlan=p.smoke!.seedPlan;
    const seed=seedPlan?seedPreview([seedPlan]):undefined;
    const {runId}=dispatch;
    if(this.tasks.active&&!lanesFor(this.config).length)throw new Blocked('已有活动清单任务');
    if('runId' in command&&command.runId!==runId)throw new Blocked('快测执行段不一致');
    if(p.executionMode==='native')throw new Blocked('原生快测请用 test_status 的 observe.planId 在内置浏览器取证');
    if(p.gaps.length)throw new Blocked(p.gaps.join('；'));
    if(dispatch.state==='STARTED'){
      const run=this.current(runId,host);
      if((command.action==='cancel'||command.action==='pause')&&this.smokes.has(runId)&&run.status==='RUNNING'){
        run.status=command.action==='pause'?'PAUSING':'STOPPING';
        this.control.cancel(runId);
        this.smokes.get(runId)!.cancel.abort();
        this.persist(run);
      }
      if(command.action==='resume')return this.resume(run);
      return {...brief(run),...this.control.summary(runId),smoke:run.smoke,seed:run.smoke?.seed,progressUrl:await this.progress.url(projectRun(run))};
    }
    if(command.action==='cancel'||dispatch.state==='STOPPED'){
      this.store.put('smoke-dispatch',planId,{runId,state:'STOPPED'});
      return {taskId:planId,runId,status:'STOPPED',progressUrl:await this.progress.url(projectPlan(p,'STOPPED'))};
    }
    if(p.executionMode==='assisted'){
      if(command.action==='start'||command.action==='next'&&dispatch.state==='NEEDS_BATCH'){
        this.store.put('smoke-dispatch',planId,{runId,state:'NEEDS_BATCH'});
        return {taskId:planId,runId,role,branch:'SMOKE',page,mode:'assisted',status:'NEEDS_BATCH',planSteps:['SMOKE'],seedPlan,seed,next:'batch',
          progressUrl:await this.progress.url(projectPlan(p,'NEEDS_BATCH'))};
      }
      if(dispatch.state!=='NEEDS_BATCH')throw new Blocked('请先启动本次快测计划');
      if(command.action==='fallback')throw new Blocked('专用快测不转原生；仅本人明确要求观察时另建 executionMode:native 计划');
      if(command.action!=='batch'||command.role!==role||command.steps.length!==1||command.steps[0].action!=='runPlan')
        throw new Blocked('快测仅接受本角色的单步 runPlan');
    }else if(command.action!=='start')throw new Blocked('专用快测只接受 start');
    const lane=this.selectLane(p);
    if(lane){
      const b=createBatch(p,laneConfig(this.config,lane),{},[],undefined,runId,lane.prefix);
      b.lane=lane.id;
      const started=await this.start(b);
      this.store.put('smoke-dispatch',planId,{runId,state:'STARTED'});
      return {...started,seedPlan,seed};
    }
    const identity=await this.preparing.run(planId,()=>ensureSession(this.driver,role,this.config.automation));
    await this.driver.assertClean(role);
    const client=identity.orgId?undefined:(await this.getLook()).fork();
    const orgId=identity.orgId??await client!.resolveOrgByName(identity.orgName);
    if(!orgId||orgId==='@login'||this.config.look.orgId!=='@login'&&this.config.look.orgId!==orgId)
      throw new Blocked('快测机构与指定机构不一致');
    const cfg=structuredClone(this.config);
    cfg.look.orgId=orgId;
    const b=createBatch(p,cfg,{[role]:identity},[],undefined,runId);
    b.phase='核对快测前置';
    const started=await this.start(b,undefined,client);
    this.store.put('smoke-dispatch',planId,{runId,state:'STARTED'});
    return {...started,seedPlan,seed};
  }

  private resume(b:Batch,auditValue?:string){
    if(b.task)throw new Blocked('清单子批次只能从任务断点继续');
    if(!['BLOCKED','PAUSED'].includes(b.status)||(b.pending&&!b.pending.taskId))
      throw new Blocked('不可原地重试，请核对写入结果');
    return this.start(b,auditValue);
  }

  private async inspect(page: string, view: Input['view'], role: string,compact=false) {
    const mapId = (compact?'summary:':'')+page + '@' + role;
    const safe=(value:string)=>!/password|passwd|secret|captcha|credential|cookie|token|signature|密码|验证码|签名/i.test(value);
    if (view === 'cached') return this.store.get('map', mapId);
    const sources = this.store.find<Record<string, unknown>>('map', mapId) ?? {};
    if (view === 'runtime') {
      const data=await this.driver.discover(role);
      const visible=data.frames.flatMap(f=>f.controls.filter(c=>c.visible&&c.key&&safe(c.key))
        .map(({key,kind,container})=>({key,kind,container,main:f.main})));
      sources.runtime = { at:new Date().toISOString(),evidence:compact?
        {origin:data.origin,controls:visible.slice(0,80),partial:visible.length>80}:data };
    } else {
      const client = await this.getLook();
      const data=await client.discover(page);
      const controls=data.actions.flatMap(a=>a.components.filter(c=>safe(c.key+' '+c.label))
        .map(c=>({action:a.code,key:c.key,label:c.label.slice(0,120),type:c.type,event:c.event})));
      sources.static = { at:new Date().toISOString(),evidence:compact?
        {route:data.route,controls:controls.slice(0,80),partial:data.partial||controls.length>80}:data };
    }
    this.store.put('map', mapId, sources);
    return sources;
  }

  async handle(data: unknown): Promise<unknown> {
    const x = inputSchema.parse(data);
    const result=await this.execute(x);
    if(['doctor','plan','status','start'].includes(x.op)){
      const app=await this.progress.dashboard();
      if(x.op==='doctor'){
        const status=result as {observation?:{traceId:string}};
        return {...status,...app,...(x.detail?this.fleet():{}),activeTasks:this.tasks.activeIds,
          progressUrl:this.progress.progressUrl(x.host,status.observation?.traceId)};
      }
      return {...result as object,...app};
    }
    return result;
  }

  private async execute(x:Input):Promise<unknown>{
    if(x.draftTests!==undefined&&(!['plan','run'].includes(x.op)||!['acceptance','regression','dms-full'].includes(x.suite??'dms-full')))
      throw new Blocked('draftTests 仅适用于新建的验收清单或固定文件流程计划');
    if(x.seedScope&&(x.op!=='plan'||x.suite!=='acceptance'))throw new Blocked('seedScope 仅适用于清单计划');
    if(x.laneId&&(!['login','session','review_candidates'].includes(x.op)||x.planId||x.runId))
      throw new Blocked('仅允许在独立登录或核实节点时选择泳道，执行段不得改派');
    if(x.reviewFlow&&x.op!=='review_candidates')throw new Blocked('请使用独立的节点核实入口');
    // Older clients use this wire version to decide whether to shut down a shared daemon.
    if(x.op==='ping'){
      const busy=Boolean(this.active||this.tasks.executing||this.smokes.size||this.reserving);
      // A native receipt or an already open window may be waiting for its owner
      // even though no Playwright instruction is currently running.
      const protectedSession=Boolean(busy||this.busy||this.tasks.active||this.browser?.hasOpenSessions());
      return {version:'0.2.0',pid:process.pid,pkgVersion:version,buildStamp:this.loadedBuild,busy,protectedSession,planMonitor:true,fleetMonitor:true};
    }
    if([x.traceId,x.runId,x.taskId].filter(Boolean).length>1)throw new Blocked('原生观察、清单任务和专用批次不能混用');
    if(x.op==='status'&&x.planId){
      if(x.traceId||x.runId||x.taskId)throw new Blocked('计划与执行编号不能混用');
      return this.planStatus(x.planId,x.host);
    }
    if(x.taskId&&isPluginHost(x.host)&&['report','status','failures'].includes(x.op)){
      const dispatch=this.store.find<SmokeDispatch>('smoke-dispatch',x.taskId);
      if(dispatch){
        if(this.store.get<Plan>('plan',x.taskId).host!==x.host)throw new Blocked('计划与当前宿主不一致');
        if(dispatch.state!=='STARTED')return {taskId:x.taskId,runId:dispatch.runId,
          ...(x.op==='status'?await this.planStatus(x.taskId,x.host):{status:dispatch.state})};
        x.runId=dispatch.runId;delete x.taskId;
      }
    }
    if(x.taskId){
      if(x.op==='failures')return this.tasks.failures(x.taskId,x.host);
      if(x.op==='issue'&&x.issue?.kind==='list'){
        const links=new Map(this.tasks.linkedIssues(x.taskId,x.host).map(i=>[i.issueId,i]));
        return this.issues.list(x.issue)
          .filter(i=>links.has(i.issueId)).map(i=>({...i,diagnostic:links.get(i.issueId)?.diagnostic??i.diagnostic}));
      }
      if(x.op==='report')return this.tasks.report(x.taskId,x.host);
      if(x.op!=='status')throw new Blocked('清单控制需使用任务命令');
      return this.tasks.status(x.taskId,x.host,x.detail,x.waitFor);
    }
    if(x.command && x.op!=='task')throw new Blocked('任务命令仅由 task 处理');
    if(x.command?.action==='next'&&this.tasks.has(x.command.taskId)&&this.control.summary(x.command.taskId).handoffs)
      return this.tasks.handle(x.command,x.host??'cli');
    if(x.command?.action==='handoff'){
      const {runId,taskId,role}=x.command;
      if(this.tasks.has(taskId))return this.tasks.handle(x.command,x.host??'cli');
      const b=this.current(runId,x.host);
      if(!this.driving.has(runId)||![b.id,b.plan.id].includes(taskId)||b.pending||!Object.hasOwn(b.sessions,role))
        throw new Blocked('只能交接当前已绑定且无待核写入的业务标签');
      const identity=b.sessions[role].identity;
      if(!this.control.has(runId,identity))await this.control.offer(runId,identity);
      return {runId,taskId,status:b.status,next:'await_user',...this.control.summary(runId),progressUrl:await this.progress.url(projectRun(b))};
    }
    if(isPluginHost(x.host)&&['quick_browser','run_dynamic','learn'].includes(x.op))
      throw new Blocked('动态操作只能在当前清单分支内使用 test_task.batch');
    if(x.command&&(x.command.action==='pause'||x.command.action==='cancel')&&
        this.tasks.has(x.command.taskId))
      return this.tasks.handle(x.command,x.host??'cli');
    if(x.command?.action==='start'&&isPluginHost(x.host)&&(this.active?.automaticPilot||this.active?.plan.smoke)&&
       this.active.plan.id===x.command.planId){
      const run=this.current(this.active.id,x.host);
      return {runId:run.id,status:run.status,progressUrl:await this.progress.url(projectRun(run)),
        ...(run.plan.smoke?{seed:run.smoke?.seed,seedPlan:run.plan.smoke.seedPlan}:{})};
    }
    if((x.drafts||x.itemIds) && (x.op!=='plan'||x.suite!=='acceptance'))throw new Blocked('主项和草案仅适用于清单规划');
    if(x.suite==='acceptance'&&x.op!=='plan')throw new Blocked('清单请先规划，再使用任务入口');
    if(x.manualCases&&!x.checklist)throw new Blocked('缺少原测试清单');
    if(x.traceId){
      const p=this.observations.get(x.traceId,x.host);
      if(x.op==='report')return this.observations.report(p);
      if(x.op!=='status')throw new Blocked('观察记录不支持批次控制');
      return {...progressBrief(p),traceId:p.id,progressUrl:await this.progress.url(p)};
    }
    const parallel=isPluginHost(x.host)&&lanesFor(this.config).length>0;
    const resume=parallel&&x.op==='resume'&&x.runId?this.store.get<Batch>('run',x.runId):undefined;
    const laneResume=!!(resume?.lane&&resume.plan.smoke&&!resume.task);
    const smokeControl=x.runId&&this.smokes.has(x.runId)&&(x.op==='pause'||x.op==='cancel');
    const planning=parallel&&(x.op==='import'||x.op==='plan'&&['acceptance','smoke'].includes(x.suite??''));
    const ownerLogin=x.op==='login'&&x.headless===false&&this.tasks.active&&!x.laneId&&
      this.tasks.loginTarget(x.host??'cli',x.role??'drafter',x.runId,x.planId);
    if(this.tasks.active&&!ownerLogin&&!planning&&!laneResume&&!smokeControl&&
      !['task','doctor','issue','status','report','failures'].includes(x.op))
      throw new Blocked('清单任务正在进行，请使用 test_task 续接：'+this.tasks.active);
    if(x.op==='doctor'&&!x.observe&&!x.progress&&(this.tasks.active||this.active||this.busy||this.smokes.size||this.reserving))
      return {...this.buildInfo,host:x.host??'cli',activeTask:this.tasks.active,
        activeRun:this.active?.id,status:this.active?.status,
        session:this.browser?.ready('drafter')??{open:false,pinned:false},
        activeSmokes:[...this.smokes].map(([runId,{batch,lane}])=>({runId,lane:lane.id,status:batch.status})),
        executionModes:isPluginHost(x.host)?checklistExecution.options:['dedicated','native'],
        ...(x.detail?readiness(this.config):{})};
    if (x.op === 'status') {
      if (!x.runId && !this.active && !this.store.find('run')) {
        const latestDynamic = this.store.find<DynamicRunSummary>('drun');
        if (latestDynamic) {
          return {
            status: latestDynamic.passed ? 'FINISHED' : 'FAILED',
            mode: 'dynamic',
            runId: latestDynamic.runId,
            batch: latestDynamic.batch,
            environment: latestDynamic.environment,
            totals: latestDynamic.totals,
            durationMs: latestDynamic.durationMs
          };
        }
        return { status: 'IDLE', environment: this.config.environment };
      }
      const b=this.current(x.runId,x.host);
      const progressUrl=await this.progress.url(projectRun(b));
      if(x.waitFor)await this.progress.waitFor(b.id,x.waitFor);
      return {...(x.host&&!x.detail?progressBrief(projectRun(b)):brief(b)),pending:b.pending?.label,progressUrl,...this.control.summary(b.id),
        queue:this.leases.queue().find(q=>q.id===b.id),
        ...(b.smoke?{smoke:b.smoke}:{})};
    }
    if (x.op === 'report' || x.op === 'failures') {
      const dynamicRun = x.runId ? this.store.find<DynamicRunSummary>('drun', x.runId) : undefined;
      if (dynamicRun) {
        if (x.op === 'failures') {
          return {
            runId: dynamicRun.runId,
            mode: 'dynamic',
            results: dynamicRun.results.filter(r => r.status !== 'PASSED')
          };
        }
        const files = writeDynamicReport(dynamicRun);
        return { ...files, ...dynamicRun };
      }
      const b = this.current(x.runId,x.host);
      if (x.op === 'failures') {
        return {
          runId: b.id,
          issueId: b.issueId,
          diagnostic:b.diagnostic,
          message: b.message,
          results: b.results.filter(r => !['PASSED', 'SKIPPED'].includes(r.status)),
          events: b.events.slice(-6)
        };
      }
      const out=report(b);
      if(!x.host||x.detail)return out;
      return {html:out.html,json:out.json,...progressBrief(projectRun(b)),...(b.smoke?{smoke:b.smoke}:{})};
    }
    if (x.op === 'pause' || x.op === 'cancel') {
      const b = this.current(x.runId,x.host);
      if ((b!==this.active&&!this.smokes.has(b.id))||b.status!=='RUNNING')throw new Blocked('仅支持控制正在运行的任务');
      b.status = x.op === 'pause' ? 'PAUSING' : 'STOPPING';
      this.control.cancel(b.id);
      this.smokes.get(b.id)?.cancel.abort();
      this.persist(b);
      return brief(b);
    }
    if(x.op==='issue'&&x.issue?.kind==='list'&&!x.progress)return this.issues.handle(x.issue);
    const taskId=x.command?.action==='start'?x.command.planId:x.command?.taskId;
    // Serialize the short reservation only. Browser work starts after the
    // dispatch has been recorded, so concurrent start calls cannot double-run.
    if(!this.busy&&!this.active&&parallel&&!x.progress&&
       (laneResume||x.op==='task'&&taskId&&this.store.find('smoke-dispatch',taskId))){
      this.reserving++;
      const job=this.smokeQueue.then(()=>this.dispatch(x));
      this.smokeQueue=job.then(()=>{},()=>{});
      try{return await job}finally{this.reserving--}
    }
    if(!this.busy&&!this.active&&parallel&&!x.progress&&(planning||ownerLogin||
      x.command&&(x.command.action==='start'?this.store.find('task-plan',x.command.planId):this.store.find('task',x.command.taskId))))
      return this.dispatch(x);
    if (this.busy||this.active||this.smokes.size||this.reserving)throw new Blocked('执行器正在工作，请使用 status 查询');
    this.busy = true;
    try {
      if(x.progress){
        if(!['doctor','issue','db_assert'].includes(x.op)||x.observe)throw new Blocked('仅可在已有业务节点上报进度');
        this.observations.validate(x.progress,x.host);
      }
      let output:unknown;
      try {
        output=await this.dispatch(x);
      }catch(e){
        if(x.progress&&x.op==='db_assert'){
          const p=this.observations.append(x.progress,x.host,false,x.db&&'template' in x.db?x.db.template:'db');
          this.progress.publish(p);
        }
        throw e;
      }
      if(x.progress){
        const ok=x.op!=='db_assert'||!!(output as {passed:boolean}).passed;
        const p=this.observations.append(x.progress,x.host,ok,x.db&&'template' in x.db?x.db.template:undefined);
        this.progress.publish(p);
        return {...output as object,observation:{traceId:p.id,eventSeq:p.seq,status:p.status}};
      }
      return output;
    } finally {
      this.busy = false;
    }
  }

  private async dispatch(x: Input): Promise<unknown> {
    const role = x.role ?? 'drafter',
      page = () => required(x.page, 'page');
    if (x.op !== 'stop' && !isDeepStrictEqual(loadConfig(), this.config)) {
      throw new Blocked('配置已变更，请 stop 后重新 start');
    }
    switch (x.op) {
      case 'task':{
        const command=required(x.command,'command');
        const planId=command.action==='start'?command.planId:command.taskId;
        const smoke=this.store.find<SmokeDispatch>('smoke-dispatch',planId);
        if(smoke&&isPluginHost(x.host))return this.smokeCommand(planId,smoke,command,x.host);
        if(isPluginHost(x.host)&&command.action==='start'&&!this.store.find('task-plan',command.planId)){
          const previous=this.store.find<string>('pilot-dispatch',command.planId);
          if(!previous||previous==='manual')throw new Blocked('只接受本次清单或已标定的新样板计划；旧批次保留原确认方式');
          if(previous!=='available'){
            const batch=this.current(previous,x.host);
            return {runId:previous,status:batch.status,progressUrl:await this.progress.url(projectRun(batch))};
          }
          if(this.tasks.active)throw new Blocked('已有活动清单任务');
          return this.stage(await this.checkedPlan(this.store.get<Plan>('plan',command.planId),x.host),true);
        }
        return this.tasks.handle(command,x.host??'cli');
      }
      case 'issue':
        return this.issues.handle(required(x.issue,'issue'));
      case 'start':
        return { status: 'READY', version, site: this.config.browser.baseUrl, configPath };
      case 'doctor': {
        const { look, browser } = this.config;
        const credentials = x.host?undefined:credentialsSummary();
        const host=x.host??'cli';
        let observation;
        if(x.observe){
          const plan=this.store.get<Plan>('plan',x.observe.planId);
          if(plan.host!==host||plan.executionMode!=='native')throw new Blocked('请使用本宿主的原生计划');
          if(!plan.nativeRequested&&x.executionMode!=='native')throw new Blocked('旧计划须明确指定 executionMode:native 才能继续原生观察');
          const p=this.observations.create(plan);
          this.bindPlan(plan,p,'trace');
          observation={traceId:p.id,progressUrl:await this.progress.url(p)};
        }
        let lookScope: unknown;
        if (x.detail) {
          try {
            const client = await this.getLook();
            const s = await client.currentScope();
            lookScope = { projectId: s.project_id, appId: s.app_id, environment: s.environment, persistent: true };
          } catch {
            lookScope = await discoverScope(look.root, look.timeoutMs).catch(()=>({available:false}));
          }
        }
        return {
          ...this.buildInfo,
          host,observation,
          calibratedPages:isPluginHost(host)?Object.keys(this.config.calibrations??{}):undefined,
          executionModes:isPluginHost(host)?checklistExecution.options:['dedicated','native'],
          session:this.browser?.ready('drafter')??{open:false,pinned:false},
          activeRun:this.active?.id,
          activeTask:this.tasks.active,
          node: process.version,
          configPath,
          configured: existsSync(configPath),
          site: browser.baseUrl,
          profileDir: profileDir(this.config),
          organization: browser.orgName,
          ...(x.detail?readiness(this.config):{roles:Object.keys(browser.roles)}),
          credentials,
          browser: x.host?undefined:{ cliHeadless:true, autoLogin: existsSync(configPath) && credentials?.configured },
          modules: this.mapEngine.listModules(),
          lookInstalled: existsSync(path.join(look.root, 'scripts/start_mcp.mjs')),
          lookScope
        };
      }
      case 'review_candidates':return this.review(x);
      case 'login':{
        if(this.tasks.active||x.runId){
          const target=this.tasks.loginTarget(x.host??'cli',role,x.runId,x.planId);
          if(!target||x.headless!==false)throw new Blocked('请指定等待本人登录的分支及角色');
          const login=await target.driver.openTestBrowser(role,{headless:false,autoLogin:false});
          return {...login,runId:target.runId,progressUrl:(await this.tasks.status(target.id,x.host)).progressUrl};
        }
        const {driver}=this.laneSession(x.laneId,role);
        const open=()=>isPluginHost(x.host)
          ?driver.openTestBrowser(role,{headless:x.headless,autoLogin:x.manual?false:x.autoLogin})
          :driver.login(role,x.headless,x.manual);
        if(!x.planId){
          const result=await open();
          if(x.laneId&&isPluginHost(x.host)&&result.loggedIn)
            return {...result,session:await driver.session(role,true)};
          return result;
        }
        const taskId=this.store.find<string>('task-plan',x.planId);
        const owner=taskId??x.planId;
        const plan=await this.planStatus(x.planId,x.host);
        const batch=taskId?undefined:this.store.get<Plan>('plan',x.planId);
        const inScope=batch?batch.executionMode!=='native'&&batch.roles.includes(role):this.tasks.allowsPlanLogin(x.planId,role);
        if(!inScope||!['PLANNED','NEEDS_BATCH'].includes(plan.status))
          throw new Blocked('此计划不能为该角色单独打开专用窗口');
        return {...await this.preparing.run(owner,open),progressUrl:plan.progressUrl};
      }
      case 'view':
        return publishView(role, await this.driver.screenshot(role));
      case 'draft':
        await ensureSession(this.driver,'drafter',this.config.automation);
        return prepareChangeDraft(this.driver, newBatchName(randomUUID()), this.config);
      case 'session': {
        const sess = await this.laneSession(x.laneId,role).driver.session(role,!!x.laneId);
        if(x.laneId)return sess;
        if (this.lookClient && !this.lookClient.getOrgId()) {
          if (sess.orgId) this.lookClient.setOrgId(sess.orgId);
          else await this.lookClient.resolveOrgByName(sess.orgName).catch(() => {});
        }
        return sess;
      }
      case 'inspect':
        if(isPluginHost(x.host)){
          const component=required(x.component,'component');
          return {component,...(await this.driver.readForm(role,[component]))[component]};
        }
        return this.driver.inspect(role, required(x.component, 'component'));
      case 'discover':
        return this.inspect(page(),x.view,role,isPluginHost(x.host));
      case 'learn': {
        const out = await this.driver.learn(role, page(), required(x.mode, 'mode'));
        if (x.mode === 'stop') this.store.put('lesson', page() + '@' + role, out);
        return out;
      }

      // === v0.2 Four-Pillar Operations ===
      case 'build_map': {
        const look = await this.getLook();
        const runtimeSnapshots: Record<string, PageMeta> = {};
        if (x.includeRuntime) {
          try {
            const scan = await this.driver.discover(role);
            for (const frame of scan.frames) {
              for (const container of frame.pages) {
                if (!container) continue;
                const route = container.replace(/^pageContainer_/, '').split('--')[0];
                const components: PageMeta['components'] = {};
                for (const c of frame.controls) {
                  const keyName = c.key || c.address;
                  if (!keyName) continue;
                  components[keyName] = {
                    key: keyName,
                    label: keyName,
                    type: String(c.kind ?? 'unknown'),
                    events: []
                  };
                }
                runtimeSnapshots[route] = {
                  route,
                  title: route,
                  menuPath: [],
                  components,
                  actions: [],
                  source: 'runtime',
                  updatedAt: new Date().toISOString()
                };
              }
            }
          } catch { /* browser may not be open yet */ }
        }
        const built = await this.mapEngine.buildMap(look, {
          module: x.module ?? 'dms',
          routes: x.routes,
          graphQuery: x.graphQuery,
          runtimeSnapshots
        });
        return {
          module: built.map.module,
          name: built.map.name,
          discoveredRoutes: built.discoveredRoutes,
          pages:built.discoveredRoutes.map(route=>{
            const page=built.map.pages[route];
            return {route,menu:menuEntry(route,built.map.module),controls:Object.keys(page.components),
              actions:page.actions.map(a=>a.code)};
          }),
          totalPages: Object.keys(built.map.pages).length,
          totalNodes: Object.keys(built.map.nodes).length,
          warnings: built.warnings
        };
      }

      case 'query_map': {
        if(x.experience){
          const {planId,marker}=x.experience;
          const plan=this.store.get<Plan>('plan',planId);
          return this.experience.query(plan,marker?await this.getLook():undefined,marker);
        }
        return this.mapEngine.traceFlow({
          module: x.module ?? 'dms',
          targetNodeId: x.targetNodeId,
          actionCode: x.action,
          pageRoute: x.page
        });
      }

      case 'resolve_prerequisites': {
        const look = await this.lookForCheck(x);
        return this.mapEngine.resolvePrerequisites(look, {
          module: x.module ?? 'dms',
          targetNodeId: required(x.targetNodeId, 'targetNodeId'),
          vars: x.vars,
          forceCreateNodes: x.forceCreateNodes
        });
      }

      case 'run_dynamic': {
        const cases = required(x.cases, 'cases');
        let look: LookClient | undefined;
        try {
          let orgHint: string | undefined;
          try {
            orgHint = (await this.driver.session(role)).orgName;
          } catch { /* browser may open inside case or be DB-only */ }
          look = await this.getLook(orgHint);
        } catch {
          // Allow pure UI execution even if Look is temporarily unavailable
        }
        const summary = await runDynamicCases({
          cases,
          module: x.module,
          vars: x.vars,
          autoResolvePrerequisites: x.autoResolvePrerequisites,
          autoAnalyzeDefects: x.autoAnalyzeDefects,
          stopOnFailure: x.stopOnFailure,
          config: this.config,
          driver:this.driver.forLane(this.config),
          leases:this.leases,
          look,
          mapEngine: this.mapEngine
        });
        this.issues.recordDynamic(summary);
        this.store.put('drun', summary.runId, summary);
        const reportFiles = writeDynamicReport(summary);
        return {
          ...reportFiles,
          runId: summary.runId,
          batch: summary.batch,
          passed: summary.passed,
          durationMs: summary.durationMs,
          totals: summary.totals,
          prerequisitePlans: summary.prerequisitePlans.map(p => ({
            targetNodeId: p.targetNodeId,
            ready: p.ready,
            checks: p.checks.map(({ seederCase: _drop, ...rest }) => rest),
            blockers: p.blockers
          })),
          results: summary.results
        };
      }

      case 'db_assert': {
        if(x.candidate&&!x.progress)throw new Blocked('候选经验必须附带原生观察节点');
        const db=required(x.db,'db');
        if('template' in db&&isDmsTemplate(db)){
          const role=x.role??'drafter';
          const account=x.includeRuntime===false?this.config.browser.roles[role]?.identity:
            (await this.driver.session(role,true)).identity;
          if(!account||account==='@login'||(x.vars?.loginAccount&&x.vars.loginAccount!==account))
            throw new Blocked('命名核对需绑定专用账号；原生页签请先绑定清单任务，再用 test_task.check');
          assertAccountAllowed(this.config.automation,account,'核库');
          x.vars={...x.vars,loginAccount:account};
        }
        const look = await this.lookForCheck(x);
        const result=await look.assertDb(db,x.vars??{});
        let candidate;
        if(x.candidate&&x.progress&&result.passed){
          const planId=this.store.get<string>('trace-plan',x.progress.traceId);
          const plan=this.store.get<Plan>('plan',planId);
          try{
            candidate=await this.experience.record(look,plan,x.progress.traceId,x.candidate);
          }catch(e){
            // Failure to record a navigation hint cannot undo a verified assertion.
            candidate={saved:false,reason:checkedError(e)};
          }
        }
        if(!x.host||x.detail)return result;
        const {sampleRow:_sample,diffs,extracted,...compact}=result;
        return {...compact,candidate,diffs:diffs.filter(d=>!d.passed).slice(0,6),extracted:
          Object.fromEntries(Object.entries(extracted).filter(([k])=>!['dmsBaseline','rmsBaseline','rmsDetails'].includes(k)))};
      }

      case 'analyze_defect': {
        let telemetry;
        try {
          if (x.includeRuntime !== false) telemetry = this.driver.telemetry(role, Date.now() - 60000);
        } catch { /* browser may not be open */ }
        let look: LookClient | undefined;
        try {
          look = await this.getLook();
        } catch { /* best effort */ }
        const bmap = this.mapEngine.getMap(x.module ?? 'dms');
        return analyzeDefect({
          errorMessage: required(x.errorMessage, 'errorMessage'),
          stepComponent: x.component,
          pageRoute: x.page,
          declaredActions: x.actions,
          telemetry,
          businessMap: bmap,
          look
        });
      }

      case 'quick_browser': {
        if (x.snapshotOnly || !x.steps?.length) {
          return this.driver.quickSnapshot(role);
        }
        const summary = await runDynamicCases({
          cases: [
            {
              id: 'QUICK',
              title: '快速浏览器批量操作',
              role,
              module: x.module ?? 'dms',
              actions: x.actions ?? [],
              dependsOn: [],
              prerequisites: [],
              autoSeed: false,
              tags: ['quick'],
              steps: x.steps
            }
          ],
          vars: x.vars,
          autoResolvePrerequisites: false,
          autoAnalyzeDefects: x.autoAnalyzeDefects ?? false,
          config: this.config,
          driver:this.driver.forLane(this.config),
          leases:this.leases,
          mapEngine: this.mapEngine
        });
        if (!summary.passed) {
          this.issues.recordDynamic(summary);
          this.store.put('drun', summary.runId, summary);
          writeDynamicReport(summary);
        }
        const snap = await this.driver.quickSnapshot(role).catch(() => undefined);
        return {
          runId: summary.passed ? undefined : summary.runId,
          passed: summary.passed,
          durationMs: summary.durationMs,
          vars: summary.vars,
          result: summary.results[0],
          snapshot: snap
        };
      }

      // === Legacy v0.1 Operations (100% preserved) ===
      case 'import': {
        const source = required(x.source, 'review-spec');
        if (!path.isAbsolute(source)) throw new Blocked('导入需要绝对路径');
        if([x.checklist,x.manualCases].some(file=>file&&!path.isAbsolute(file)))throw new Blocked('清单与人工用例需要本机绝对路径');
        const bundle=x.checklist?await importAcceptance(source,x.checklist,x.manualCases):{rows:await importCases(source)};
        const data: ImportSet = { id: randomUUID(), ...bundle };
        const {rows,ledger}=data;
        this.store.put('import', data.id, data);
        const dir = path.join(home, 'imports');
        mkdirSync(dir, { recursive: true });
        const file = path.join(dir, data.id + '.json');
        writeFileSync(file, JSON.stringify(rows, null, 2));
        const linked=ledger?[...new Set(ledger.checklistText.match(/ISS-[A-F0-9]{8}\b/g)??[])]
          .map(issueId=>({issueId,state:this.store.find<{state:string}>('issue',issueId)?.state??'仅清单记录'})):undefined;
        return { importId: data.id, ...coverage(rows), file,
          ...(ledger?{requirements:ledger.requirements.length,items:ledger.items.length,
            rules:Object.keys(ledger.rules).length,baselines:Object.keys(ledger.baselines??{}),issues:linked}:{}) };
      }
      case 'plan': {
        this.prewarm();
        if(x.suite==='acceptance'){
          if(x.action||x.parameters||x.page||x.role)throw new Blocked('清单规划不接受固定套件动作、快测入口或样板参数');
          const proposed=await this.tasks.plan(required(x.importId,'importId'),{host:x.host??'cli',
            executionMode:x.executionMode,itemIds:x.itemIds,drafts:x.drafts,draftTests:x.draftTests,autoSeed:x.autoSeed,seedScope:x.seedScope},x.detail);
          const recipes=proposed.seed.recipes??await seedRequirements(this.config,x.host??'cli',proposed.seedTargets);
          return {...proposed,seed:{...proposed.seed,recipes}};
        }
        const p = await this.makePlan(x);
        const progressUrl=await this.progress.url(projectPlan(p));
        if(p.smoke)return {...(x.detail?p:planView(p)),planId:p.id,progressUrl,
          seed:p.smoke.seedPlan?{...seedPreview([p.smoke.seedPlan]),
            recipes:await seedRequirements(this.config,x.host??'cli',[p.smoke.seedPlan])}:undefined,
          next:p.gaps.length?'blocked':p.executionMode==='native'?'test_status.observe':isPluginHost(p.host)?'test_task.start':'run'};
        return {...planView(p),...(x.detail?{cases:p.cases}:{}),progressUrl};
      }
      case 'run': {
        if(x.planId&&(x.action||x.suite||x.importId||x.executionMode||x.parameters||x.page||x.role||x.autoSeed!==undefined||x.draftTests!==undefined))
          throw new Blocked('已有计划不可替换范围、参数或执行方式');
        const p = x.planId ? this.store.get<Plan>('plan', x.planId) : await this.makePlan(x);
        if(p.smoke&&this.store.get<SmokeDispatch>('smoke-dispatch',p.id).state!=='PLANNED')
          throw new Blocked('快测已分配执行器，不能重复登记');
        const dispatch=this.store.find<string>('pilot-dispatch',p.id);
        if(dispatch&&!['manual','available'].includes(dispatch))throw new Blocked('该样板已执行，不能另行登记');
        return this.stage(await this.checkedPlan(p,x.host));
      }
      case 'review': {
        const b = this.current(required(x.runId, 'run-id'),x.host);
        if (b.status !== 'AWAITING_CONFIRMATION') throw new Blocked('当前批次不在待确认状态');
        return displayScope(b);
      }
      case 'confirm': {
        const b = this.current(required(x.runId, 'run-id'),x.host);
        if (b.status !== 'AWAITING_CONFIRMATION' || x.confirm !== b.batch) throw new Blocked('批次未确认或已启动');
        return this.start(b,x.auditValue);
      }
      case 'resume':return this.resume(this.current(x.runId,x.host),x.auditValue);
      case 'rerun': {
        const b = this.current(x.runId,x.host);
        if(b.plan.smoke)throw new Blocked('请用原 action 或 page 重新规划一次快测');
        if(b.task)throw new Blocked('清单子批次只能从任务入口复测');
        const ids = b.results.filter(r => ['FAILED', 'BLOCKED', 'UNVERIFIED'].includes(r.status)).map(r => r.id);
        if (!ids.length) throw new Blocked('没有待复测用例');
        return this.stage(await this.makePlan(b.plan, ids));
      }
      case 'stop':
        this.progress.close();
        await this.browser?.close();
        await this.lookClient?.close().catch(() => {});
        this.health.close();
        this.store.close();
        return { status: 'STOPPED' };
      default:
        throw new Blocked('不支持的命令');
    }
  }
}
