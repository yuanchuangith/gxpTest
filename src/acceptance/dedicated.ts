import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { Blocked, type UiStep } from '../types.js';
import type { Settings } from '../config.js';
import type { BrowserDriver } from '../browser/index.js';
import type { TabControl } from '../browser/control.js';
import type { AccountLeasePool } from '../browser/pool.js';
import { ensureSession } from '../browser/login.js';
import { auditRoles } from '../adapters/business.js';
import { isPluginHost } from '../plans/scenario.js';
import type { LookClient } from '../integrations/index.js';
import type { Store } from '../storage/index.js';
import type { IssueLog } from '../storage/issues.js';
import { createBatch, resumeSettings } from '../engine/batch.js';
import { assign, type Batch, type Driver, type Identity } from '../engine/model.js';
import { runBatch } from '../engine/runner.js';
import { chainTarget, ensurePrerequisites, seedTarget, type SeedContext } from '../engine/seeder.js';
import { calibrateWorkflow, discoverWorkflow, reuseWorkflowResults } from '../workflow/calibration.js';
import { discoverParameters } from '../workflow/parameters.js';
import { seedGoal, switchSeedInputs } from './seed-goals.js';
import { canReview, type SharedSamples } from './scheduler.js';
import { folder, report } from '../reports/index.js';
import { component, Learning, type Discovery, type LearningScope } from '../map/learning.js';
import type { BusinessMapEngine } from '../map/resolver.js';
import { publications, sameSession } from './native.js';
import { attemptDir, reusable, type Outcome } from './results.js';
import type { Assignment, Source } from './planner.js';
import { bindRole, currentAttempt, matrixEdit, seedCheckpoint, type Current, type TaskState } from './state.js';
import { adaptivePlan, availableChoice, navigation, recordRequestControls } from './calibration.js';
import { changeWrite, recordSwitch } from './change-proof.js';
import { changeControls } from '../browser/change.js';
import { hasChangeLaunch } from '../engine/change-launch.js';

export type Runtime = {
  config:Settings; store:Store; issues:IssueLog;
  browser:()=>BrowserDriver; look:()=>Promise<LookClient>; maps?:BusinessMapEngine;
  leases?:AccountLeasePool; samples?:SharedSamples; signal?:AbortSignal; control?:TabControl;
};
export function learningScope(config:Settings,t:TaskState,c:Current,mode:string,role:string):LearningScope {
  return {environment:t.environment,origin:new URL(config.browser.baseUrl).origin,
    projectId:config.look.projectId,appId:config.look.appId,orgId:c.context!.orgId,
    role,identity:(c.identities??t.identities)[role]?.identity,host:t.host,mode,branchId:c.id,runId:c.runId,publications:c.pins!,
    receipts:c.receipts.filter(r=>r.control&&r.role===role).map(r=>({control:r.control!,objectId:r.objectId}))};
}

/** One preparation per branch, after account, publication and reuse checks.
 * The parent task owns the write journal across attempts and restarts. */
export async function prepareBranch(runtime:Runtime,t:TaskState,c:Current,job:Assignment,
                                    look:LookClient,persist:()=>void){
  const target=job.seedTarget;
  if(!target||c.seedValues)return;
  const attempt=currentAttempt(t,c)!;
  const original=matrixEdit(t,c);
  const continuing=!!(target.chain&&(attempt.seedPending?.taskId||original));
  if(attempt.seedPending&&!continuing||c.pending||c.receipts.length)throw new Blocked('已有业务回执，不能重新备样');
  if(attempt.seed?.blocked&&!continuing)throw new Blocked('前置 '+attempt.seed.blocked.nodeId+'：'+attempt.seed.blocked.reason);
  const {maps,config,store}=runtime;
  const ctx=c.context;
  if(!ctx||!maps||ctx.role!==job.branch.role||!isPluginHost(t.host)||
     (job.mode!=='dedicated'&&job.mode!=='assisted')||target.autoSeed&&!t.autoSeed)
    throw new Blocked('备样需要本分支绑定的专用角色与原计划授权');
  const goal=t.seedScope&&seedGoal(job.branch);
  const expected=t.seedScope
    ? goal&&chainTarget(job.branch.id,goal,t.seedScope)
    : !target.chain&&seedTarget(maps,target.module,target.targetNodeId,target.autoSeed);
  if(c.id!==job.branch.id||target.chain&&c.sharedProof||!isDeepStrictEqual(target,expected))
    throw new Blocked('前置数据或备样操作已变化，请重新规划');
  sameSession(t,ctx,config,c);
  look.setOrgId(ctx.orgId);
  const seed:SeedContext={
    target:c.sharedProof?{...target,autoSeed:false}:target,
    maps,store,driver:runtime.browser(),look,host:t.host,runId:t.id,
    dir:path.resolve(attemptDir(t,c.runId),'seed'),role:ctx.role,session:ctx,prefix:c.lane?.prefix,
    restartJournal:attempt.restartJournal,matrixEdit:original,
    config:{...config,look:{...config.look,orgId:ctx.orgId}},running:()=>t.status==='RUNNING'&&!runtime.signal?.aborted,
    bind(role,identity){
      runtime.signal?.throwIfAborted();
      const bound={...identity,role,origin:ctx.origin,orgId:identity.orgId??ctx.orgId};
      sameSession(t,bound,config,c);
      bindRole(t,bound,c);
    },
    update(summary,pending){
      runtime.signal?.throwIfAborted();
      seedCheckpoint(t,summary,pending,c);persist();
    }
  };
  const result=await (runtime.samples?.prepare(seed)??ensurePrerequisites(seed));
  runtime.signal?.throwIfAborted();
  if(target.chain&&result.summary.status!=='READY')
    throw new Blocked(result.summary.blocked?.reason??'未取得指定阶段的唯一备样回执');
  if(c.sharedProof&&(result.summary.status!=='READY'||!isDeepStrictEqual(result.values,c.sharedProof)))
    throw new Blocked('共享前置与已核实的业务键不一致，不能换样或在单账号泳道造数');
  // A read-only probe can miss: keep the original sample path, never pass
  // partial ancestor keys off as a verified target.
  const stage=target.chain?.goal.stage;
  if(stage==='S02'||stage==='S05'||stage==='S08'){
    const edit=result.summary.edit;
    if(!edit||edit.stage!==stage||ctx.role!==edit.role||edit.value!==result.values[stage==='S08'?'recordId':'newFileCode'])
      throw new Blocked('备样未绑定本批起草人的原编辑页与业务键，保留断点，不换单');
    c.page=edit.page;
  }
  c.seedValues=result.summary.status==='READY'?result.values:{};
  persist();
}

export async function dedicated(runtime:Runtime,t:TaskState,c:Current,job:Assignment,data:Source,
                                save:(batch:Batch,critical?:boolean)=>void,persist:()=>void):Promise<Outcome|undefined>{
  const adaptive=job.mode==='assisted'&&c.planStarted&&isPluginHost(t.host);
  if(!job.plan||(!adaptive&&job.mode!=='dedicated')||job.plan.executionMode!=='dedicated'||job.plan.host!==t.host)
    throw new Blocked('仅当前宿主的专用计划可交给本机执行器');
  const {store,config,issues}=runtime;
  const driver=runtime.browser(), look=await runtime.look();
  runtime.signal?.throwIfAborted();
  const previous=store.find<Batch>('run',c.runId);
  if(previous && (previous.task?.id!==t.id||previous.task.branchId!==c.id))throw new Blocked('批次不属于本任务');
  const sessions:Record<string,Identity>={};
  const original=matrixEdit(t,c);
  const connect=async (role:string)=>{
    if(sessions[role])return;
    if(original?.role===role&&!driver.hasBoundTab(role))
      throw new Blocked('原审批选人页已丢失，不换号、重登或另建变更');
    const actual=await ensureSession(driver,role,config.automation);
    const orgId=actual.orgId??await look.resolveOrgByName(actual.orgName);
    const ctx={origin:new URL(config.browser.baseUrl).origin,role,...actual,orgId};
    if(original?.role===role)await driver.assertEdit(original);
    else if(!previous)await driver.assertClean(role);
    runtime.signal?.throwIfAborted();
    sameSession(t,ctx,config,c);
    bindRole(t,ctx,c);
    sessions[role]=actual;
  };
  await connect(job.branch.role);
  c.context=(c.identities??t.identities)[job.branch.role];
  look.setOrgId(c.context.orgId);
  c.pins=await publications(look,job,data,c.pins);
  runtime.signal?.throwIfAborted();
  if(!previous&&!original){
    const reused=reusable(store,t,job,c,data);
    if(reused)return reused;
  }
  const cfg=structuredClone(config);
  cfg.look.orgId=c.context.orgId;
  const seededSwitch=job.branch.id==='B2.switch'&&!!t.seedScope;
  if(seededSwitch&&!previous&&(job.seedTarget?.chain?.goal.stage!=='S01'||
      !isDeepStrictEqual(job.seedInputs,switchSeedInputs)||job.plan.cases.some(test=>test.id==='T01')))
    throw new Blocked('B2 开关校验需要经授权的 S01 来源和已核实的明细、文件编号');
  if(previous)for(const {name,value} of previous.plan.parameterEvidence??[])cfg.vars[name]=value;
  if(adaptive&&job.branch.id==='B2.switch'&&!seededSwitch){
    calibrateWorkflow(cfg);
    if(previous)reuseWorkflowResults(cfg,previous.config);
    else if(!cfg.workflow.change.approveResult)
      await discoverWorkflow(cfg,'change',look,driver,sessions.drafter);
  }
  let plan=previous?.plan??(adaptive?await adaptivePlan(cfg,job,data):structuredClone(job.plan));
  let source:string|undefined;
  if(job.samplePlan&&!previous){
    const result=await look.check('dms.a4.probe',{loginAccount:c.context.identity});
    source=result?.a4SourceDetailId;
    if(source){
      const owner=store.find<string>('claimed-source',source);
      if(owner&&owner!==c.runId)throw new Blocked('该待执行明细已由其他批次认领，先核查原草稿');
      plan=structuredClone(job.samplePlan);
    }
  }
  // Select the reusable source before looking up any T01-only parameters.
  // Older stored plans may predate the authorization gap.
  const create=c.id==='A4.children'&&plan.cases.slice(previous?.caseIndex??0).some(test=>test.id==='T01');
  if(create&&(!t.autoSeed||t.seedScope)){
    plan.gaps=[...new Set([...plan.gaps,'未授权新建 T01 变更，仅可复用现有来源'])];
  }else if(!previous)plan.gaps=await discoverParameters(cfg,plan.gaps,look,plan,hasChangeLaunch(plan));
  if(plan.gaps.length)throw new Blocked((create&&!previous?'未找到当前账号可复用的 A4 待执行变更；':'')+plan.gaps.join('；'));
  for(const role of plan.roles)await connect(role);
  if(!canReview(plan,cfg,sessions))
    throw new Blocked('审批与申请账号相同，缺少本机构的自审授权');
  if(previous && !isDeepStrictEqual(sessions,previous.sessions))throw new Blocked('恢复前的账号或机构与原批次不同');
  const learner=new Learning(store);
  const components=cfg.browser.components;
  const scope=(role:string)=>learningScope(config,t,c,job.mode,role);
  if(previous)resumeSettings(previous,cfg);
  if(['loginAccount','a4SourceDetailId','newFileCode','a4DraftState'].some(name=>cfg.vars[name])||
      seededSwitch&&cfg.vars.changeNewDetailId)
    throw new Blocked('不能预置任务执行器绑定的业务键');
  runtime.signal?.throwIfAborted();
  if(source){
    const owner=store.find<string>('claimed-source',source);
    if(owner&&owner!==c.runId)throw new Blocked('该待执行明细已由其他批次认领，先核查原草稿');
    store.put('claimed-source',source,c.runId);
  }
  const batch=previous??createBatch(plan,cfg,sessions,c.pins,{id:t.id,branchId:c.id},c.runId,c.lane?.prefix);
  if(c.lane){batch.lane=c.lane.id;batch.prefix=c.lane.prefix}
  assign(batch.vars,'loginAccount',c.context.identity);
  if(source)assign(batch.vars,'a4SourceDetailId',source);
  if(!previous&&job.seedTarget){
    await prepareBranch(runtime,t,c,job,look,persist);
    const missing=job.seedInputs?.filter(name=>!c.seedValues![name])??[];
    if(missing.length)throw new Blocked('前置未提供测试参数：'+missing.join('、'));
    const keys=seededSwitch?switchSeedInputs:Object.keys(c.seedValues!);
    for(const key of keys)assign(batch.vars,key,c.seedValues![key]);
    const seed=currentAttempt(t,c)?.seed;
    if(seed?.parameterEvidence?.length||seed?.warnings?.length)
      batch.seedParameters={parameterEvidence:seed.parameterEvidence,warnings:seed.warnings};
    if(c.preparing)return;
  }
  if(!['FINISHED','STOPPED'].includes(batch.status)){
    if(batch.pending&&!batch.pending.taskId)throw new Blocked('已有待核写入：'+batch.pending.label+'，禁止重放');
    if(t.status!=='RUNNING')return;
    batch.status='RUNNING';
    delete batch.message;
    const audits=auditRoles(sessions,cfg.automation);
    const count=(key:string,n=1)=>{(batch.metrics??={})[key]=(batch.metrics[key]??0)+n};
    for(const audit of audits.values()){
      audit.running=()=>t.status==='RUNNING'&&batch.status==='RUNNING'&&!runtime.signal?.aborted;
      audit.onConfirmed=n=>count('auditCount',n);
    }
    const standard=driver.forTask(components,audits);
    const views=new Map<string,BrowserDriver>();
    const controls=new Map<string,typeof components>();
    const paths=new Map<string,ReturnType<typeof navigation>>();
    const learned=new Map<string,Set<string>>();
    const change=c.id==='B2.switch';
    for(const role of plan.roles){
      const local=role==='drafter'&&hasChangeLaunch(plan)?changeControls(components):{...components};
      const names=new Set<string>();
      for(const [name,binding] of Object.entries(learner.bindings(scope(role)))){
        const existing=components[name];
        if(existing?.selector||existing?.scope||existing?.frame)continue;
        local[name]={...binding,...existing};
        names.add(name);
      }
      learned.set(role,names);
      if(adaptive&&c.id==='B1.1.request'&&runtime.maps)recordRequestControls(local,runtime.maps);
      controls.set(role,local);
      const view=driver.forTask(local,audits);
      views.set(role,view);
      if(adaptive)paths.set(role,navigation(store,scope(role),view,local,()=>count('mappingHits')));
    }
    const view=(role:string)=>views.get(role)??standard;
    const browser:Driver={
      assertClean:role=>driver.assertClean(role),
      waitForHandback:driver.waitForHandback?.bind(driver),
      abortLane:()=>driver.abortLane(),
      requestHuman:role=>driver.requestHuman(role),
      diagnosticPage:(role,file)=>driver.diagnosticPage(role,file),
      session:(role,fresh)=>view(role).session(role,fresh),
      screenshot:(role,file)=>view(role).screenshot(role,file),
      readChoices:(role,key,file)=>view(role).readChoices(role,key,file),
      readTasks:(role,key,search)=>paths.get(role)?.read(key,search)??view(role).readTasks(role,key,search),
      flowMembers:(role,...args)=>view(role).flowMembers(role,...args),
      checkSubmit:(role,step)=>view(role).checkSubmit(role,step),
      bindEdit:(stage,value)=>view('drafter').bindEdit(stage,value),
      assertEdit:edit=>view(edit.role).assertEdit(edit),
      releaseEdit:edit=>view(edit.role).releaseEdit(edit),
      flowTask:(role,target)=>view(role).flowTask(role,target),
      prepareChange:(role,step,before)=>view(role).prepareChange(role,step,before),
      executeBatch:async(role,steps,options)=>{
        if(adaptive)count('batchSteps',steps.length);
        const result=await view(role).executeBatch(role,steps,options);
        for(const step of steps)if(learned.get(role)?.has(step.component))count('mappingHits');
        return result;
      },
      execute:async(role,step,signal)=>{
        if(adaptive)count('batchSteps');
        if(adaptive&&step.action==='open'&&!step.write&&!step.guards?.length&&!cfg.browser.pages[step.component])
          return paths.get(role)!.open(step.component,step.flow);
        if(change&&step.write&&!batch.pending?.taskId&&step.receipt!=='changeLaunch'&&step.receipt!=='directLaunch')
          return changeWrite(view(role),look,batch,role,step);
        if(change&&adaptive&&controls.get(role)?.[step.component]?.kind!=='changeChoice')
          await availableChoice(view(role),role,step);
        try{
          const result=await view(role).execute(role,step,signal);
          if(learned.get(role)?.has(step.component))count('mappingHits');
          if(change)await recordSwitch(view(role),batch,job.branch,role,step);
          return result;
        }
        catch(error){
          if(!learned.get(role)?.has(step.component)||!(error instanceof Blocked)||
             !/未定位|未找到|不唯一/.test(error.message))throw error;
          learner.invalidate(scope(role),step.component);
          learned.get(role)!.delete(step.component);
          const local=controls.get(role)!;
          local[step.component]=components[step.component]??{};
          // A stale read may be retried once. Never replay even an unlabelled click.
          if(step.write||!['capture','assertVisible','assertValue','assertText','assertChoices'].includes(step.action))
            throw error;
          const observed=await standard.discoverLearning(role,[step]);
          if(observed.length!==1||observed[0].control!==step.component)throw error;
          discovered.set(role,[...discovered.get(role)??[],...observed]);
          local[step.component]={...local[step.component],...component(observed[0])};
          return view(role).execute(role,step,signal);
        }
      }
    };
    const discovered=new Map<string,Discovery[]>(),seen=new Set<string>();
    const learn=async(role:string,steps:UiStep[])=>{
      const candidates=steps.filter(s=>!seen.has(role+':'+s.component)&&!components[s.component]?.selector);
      if(!candidates.length||!view(role).discoverLearning)return;
      const found=await view(role).discoverLearning(role,candidates).catch(()=>[]);
      for(const d of found){
        seen.add(role+':'+d.control);
        const local=controls.get(role)!;
        if(!local[d.control]?.selector&&!local[d.control]?.scope&&!local[d.control]?.frame)
          local[d.control]={...local[d.control],...component(d)};
      }
      if(found.length)discovered.set(role,[...discovered.get(role)??[],...found]);
    };
    save(batch);
    await runBatch(batch,browser,look,critical=>save(batch,critical),folder(batch),learn,()=>!runtime.signal?.aborted);
    runtime.signal?.throwIfAborted();
    if(batch.results.length===plan.cases.length&&batch.results.every(r=>r.status==='PASSED')){
      if(change&&batch.switchStates?.length!==5)throw new Blocked('缺少 B2 五次实际开关读数');
      for(const path of paths.values())path.save();
      for(const [role,observations] of discovered){
        const s=scope(role);
        for(const receipt of batch.receipts??[])if(receipt.role===role)
          s.receipts!.push({control:receipt.control,objectId:receipt.objectId});
        // Only normalized server receipts, never the proposed locator itself, validate a write binding.
        for(const test of plan.cases)for(const step of test.steps){
          if(step.action!=='click'||!step.rejection||test.role!==role||
             !batch.rejections?.some(r=>r.verified&&r.check===step.rejection?.check))continue;
          const id=batch.vars.newRecordId;
          if(id)s.receipts!.push({control:step.component,objectId:id});
        }
        try{await learner.learn(s,observations,look)}
        catch{t.message='业务回执已保存，本次控件未能独立复验'}
      }
    }
  }
  if(batch.status==='PAUSED')return;
  runtime.signal?.throwIfAborted();
  issues.recordBatch(batch);
  save(batch);
  const result=report(batch);
  const problem=batch.results.find(r=>r.status!=='PASSED'&&r.status!=='SKIPPED');
  const status=result.passed?'PASSED':problem?.status??(batch.pending?'UNVERIFIED':'BLOCKED');
  return {status,message:result.passed?'专用执行完成，已核对页面与业务回执':problem?.message??batch.message??'未完成全部步骤',
    file:result.json,issueId:problem?.issueId??batch.issueId,pending:batch.pending?.label};
}
