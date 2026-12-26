import { isDeepStrictEqual } from 'node:util';
import { Blocked, type UiStep } from '../types.js';
import { allowsSelfReview, type Settings } from '../config.js';
import type { BrowserDriver } from '../browser/index.js';
import { ensureSession } from '../browser/login.js';
import { auditRoles } from '../adapters/business.js';
import { isPluginHost } from '../plans/scenario.js';
import type { LookClient } from '../integrations/index.js';
import type { Store } from '../storage/index.js';
import type { IssueLog } from '../storage/issues.js';
import { createBatch } from '../engine/batch.js';
import { assign, type Batch, type Driver, type Identity } from '../engine/model.js';
import { runBatch } from '../engine/runner.js';
import { folder, report } from '../reports/index.js';
import { component, Learning, type Discovery, type LearningScope } from '../map/learning.js';
import type { BusinessMapEngine } from '../map/resolver.js';
import { publications, sameSession } from './native.js';
import { reusable, type Outcome } from './results.js';
import type { Assignment, Source } from './planner.js';
import type { Current, TaskState } from './state.js';
import { adaptivePlan, availableChoice, navigation } from './calibration.js';
import { changeWrite, recordSwitch } from './change-proof.js';

export type Runtime = {
  config:Settings; store:Store; issues:IssueLog;
  browser:()=>BrowserDriver; look:()=>Promise<LookClient>; maps?:BusinessMapEngine;
};
export function learningScope(config:Settings,t:TaskState,c:Current,mode:string,role:string):LearningScope {
  return {environment:t.environment,origin:new URL(config.browser.baseUrl).origin,
    projectId:config.look.projectId,appId:config.look.appId,orgId:c.context!.orgId,
    role,host:t.host,mode,branchId:c.id,runId:c.runId,publications:c.pins!,
    receipts:c.receipts.filter(r=>r.control&&r.role===role).map(r=>({control:r.control!,objectId:r.objectId}))};
}

export async function dedicated(runtime:Runtime,t:TaskState,c:Current,job:Assignment,data:Source,
                                save:(batch:Batch)=>void):Promise<Outcome|undefined>{
  const adaptive=job.mode==='assisted'&&c.planStarted&&isPluginHost(t.host);
  if(!job.plan||(!adaptive&&job.mode!=='dedicated')||job.plan.executionMode!=='dedicated'||job.plan.host!==t.host)
    throw new Blocked('仅当前宿主的专用计划可交给本机执行器');
  const {store,config,issues}=runtime;
  const driver=runtime.browser(), look=await runtime.look();
  const previous=store.find<Batch>('run',c.runId);
  if(previous && (previous.task?.id!==t.id||previous.task.branchId!==c.id))throw new Blocked('批次不属于本任务');
  const sessions:Record<string,Identity>={};
  const connect=async (role:string)=>{
    if(sessions[role])return;
    const actual=await ensureSession(driver,role,config.automation);
    const orgId=actual.orgId??await look.resolveOrgByName(actual.orgName);
    const ctx={origin:new URL(config.browser.baseUrl).origin,role,...actual,orgId};
    sameSession(t,ctx,config);
    t.identities[role]=ctx;
    sessions[role]=actual;
    if(!previous)await driver.assertClean(role);
  };
  await connect(job.branch.role);
  c.context=t.identities[job.branch.role];
  look.setOrgId(c.context.orgId);
  c.pins=await publications(look,job,data,c.pins);
  if(!previous){
    const reused=reusable(store,t,job,c,data);
    if(reused)return reused;
  }
  const cfg=structuredClone(config);
  cfg.look.orgId=c.context.orgId;
  const prepared=adaptive?await adaptivePlan(cfg,job,data):job.plan;
  let plan=previous?.plan??prepared;
  let source:string|undefined;
  if(job.samplePlan&&!previous){
    const result=await look.check('dms.a4.probe',{loginAccount:c.context.identity});
    source=result?.a4SourceDetailId;
    if(source){
      const owner=store.find<string>('claimed-source',source);
      if(owner&&owner!==c.runId)throw new Blocked('该待执行明细已由其他批次认领，先核查原草稿');
      plan=job.samplePlan;
    }
  }
  if(plan.gaps.length)throw new Blocked(plan.gaps.join('；'));
  for(const role of plan.roles)await connect(role);
  if(adaptive&&job.branch.id==='B2.switch'&&Object.values(cfg.workflow.change.nodes)
      .some(node=>node.roles.some(r=>sessions[r]?.identity===sessions.drafter.identity))&&
      !allowsSelfReview(cfg.automation,sessions.drafter.identity))
    throw new Blocked('变更审批与申请账号相同，缺少本机构的自审授权');
  if(previous && !isDeepStrictEqual(sessions,previous.sessions))throw new Blocked('恢复前的账号或机构与原批次不同');
  const learner=new Learning(store);
  const components=cfg.browser.components;
  const scope=(role:string)=>learningScope(config,t,c,job.mode,role);
  if(previous && !isDeepStrictEqual(cfg,previous.config))throw new Blocked('原批次标定已变化，不能原地继续');
  if(['loginAccount','a4SourceDetailId','newFileCode','a4DraftState'].some(name=>cfg.vars[name]))
    throw new Blocked('不能预置任务执行器绑定的业务键');
  if(source)store.put('claimed-source',source,c.runId);
  const batch=previous??createBatch(plan,cfg,sessions,c.pins,{id:t.id,branchId:c.id},c.runId);
  assign(batch.vars,'loginAccount',c.context.identity);
  if(source)assign(batch.vars,'a4SourceDetailId',source);
  if(!['FINISHED','STOPPED'].includes(batch.status)){
    if(batch.pending&&!batch.pending.taskId)throw new Blocked('已有待核写入：'+batch.pending.label+'，禁止重放');
    if(t.status!=='RUNNING')return;
    batch.status='RUNNING';
    delete batch.message;
    const audits=auditRoles(sessions,cfg.automation);
    const count=(key:string,n=1)=>{(batch.metrics??={})[key]=(batch.metrics[key]??0)+n};
    for(const audit of audits.values())audit.onConfirmed=n=>count('auditCount',n);
    const standard=driver.forTask(components,audits);
    const views=new Map<string,BrowserDriver>();
    const controls=new Map<string,typeof components>();
    const paths=new Map<string,ReturnType<typeof navigation>>();
    const learned=new Map<string,Set<string>>();
    const change=c.id==='B2.switch';
    for(const role of plan.roles){
      const local={...components};
      const names=new Set<string>();
      for(const [name,binding] of Object.entries(learner.bindings(scope(role)))){
        const existing=components[name];
        if(existing?.selector||existing?.scope||existing?.frame)continue;
        local[name]={...binding,...existing};
        names.add(name);
      }
      learned.set(role,names);
      controls.set(role,local);
      const view=driver.forTask(local,audits);
      views.set(role,view);
      if(adaptive)paths.set(role,navigation(store,scope(role),view,local,()=>count('mappingHits')));
    }
    const view=(role:string)=>views.get(role)??standard;
    const browser:Driver={
      session:(role,fresh)=>view(role).session(role,fresh),
      screenshot:(role,file)=>view(role).screenshot(role,file),
      readTasks:(role,key)=>paths.get(role)?.read(key)??view(role).readTasks(role,key),
      executeBatch:async(role,steps,options)=>{
        if(adaptive)count('batchSteps',steps.length);
        const result=await view(role).executeBatch(role,steps,options);
        for(const step of steps)if(learned.get(role)?.has(step.component))count('mappingHits');
        return result;
      },
      execute:async(role,step)=>{
        if(adaptive)count('batchSteps');
        if(adaptive&&step.action==='open'&&!cfg.browser.pages[step.component])
          return paths.get(role)!.open(step.component);
        if(change&&step.write&&!batch.pending?.taskId)
          return changeWrite(view(role),look,batch,role,step);
        if(change&&adaptive)await availableChoice(view(role),role,step);
        try{
          const result=await view(role).execute(role,step);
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
          return view(role).execute(role,step);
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
    await runBatch(batch,browser,look,()=>save(batch),folder(batch),learn);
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
  issues.recordBatch(batch);
  save(batch);
  const result=report(batch);
  const problem=batch.results.find(r=>r.status!=='PASSED'&&r.status!=='SKIPPED');
  const status=result.passed?'PASSED':problem?.status??(batch.pending?'UNVERIFIED':'BLOCKED');
  return {status,message:result.passed?'专用执行完成，已核对页面与业务回执':problem?.message??batch.message??'未完成全部步骤',
    file:result.json,issueId:problem?.issueId??batch.issueId,pending:batch.pending?.label};
}
