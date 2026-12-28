import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { AssertionFailure, Blocked } from '../types.js';
import { accountKey, checkedError, laneConfig, lanesFor, recipientScope, sameExecutionSettings, selfReviewNodes, type Settings } from '../config.js';
import { AccountLeasePool } from '../browser/pool.js';
import type { BrowserDriver } from '../browser/index.js';
import { diagnose, executionAborted, heartbeat, HangTimeout, watch, type DiagnosticScope } from '../storage/diagnostics.js';
import { reportHealth } from '../storage/health-events.js';
import { allowedDualSignAccounts } from '../adapters/business.js';
import { ensureSession, LoginRequired } from '../browser/login.js';
import type { Batch, ImportSet } from '../engine/model.js';
import { changeRestart } from '../engine/seed-chain.js';
import { importAcceptance, type Ledger } from '../importer/acceptance.js';
import { Learning } from '../map/learning.js';
import { projectRun, type ProgressHub } from '../daemon/progress.js';
import { isPluginHost, type Host } from '../plans/scenario.js';
import { buildChecklist, checkAssertions, planSummary, requiresNativeConsent, type Assignment, type ChecklistPlan, type Request, type Source } from './planner.js';
import { activeEdit, bindRole, currentAttempt, initialState, matrixEdit, overview, projection, taskReport, type TaskState, type Current, type Row, type Context } from './state.js';
import { attemptDir, flushChanges, record, recordBlocked, reusable, saveEvidence, summaryResult, verifyPictures, type Outcome } from './results.js';
import { activity, applicationEntry, breakdown, cause, recovered, upstream, type Dependency } from './causes.js';
import { dedicated, learningScope, prepareBranch, type Runtime } from './dedicated.js';
import { beginWrite, duplicateWrite, publications, sameSession, taskRoles, verifyCheck, type Command } from './native.js';
import { prepareRmsWordSample, RmsUnverified, runRmsDevice, rmsDeviceGuide, verifyRms } from './rms.js';
import { a4DraftAttempt, verifyA4Receipt, verifyDms } from './dms.js';
import { rmsDeviceReceipt } from '../adapters/rms-device.js';
import { assisted } from './assisted.js';
import { count } from './task-page.js';
import { affectedBranches, isSerial, nextSlot, readOnlyJob, requiredAccounts, resumeLane, runDag, SharedSamples, type Slot } from './scheduler.js';

type Session = {task:TaskState; plan:ChecklistPlan; data:Source;runtime?:Runtime;cursor?:Current;nativeConsent?:boolean};
type Worker = {controller:AbortController;accounts:string[];release?:()=>void;releaseReader?:()=>Promise<void>;runtime?:Runtime;child?:Batch};
type Group = Extract<Command,{action:'batch'|'blocked'}>;
type AssistedLane={
  session:Session; busy:boolean; finish:(outcome?:Outcome)=>void; facts?:Record<string,unknown>;
  committed:Promise<{error:unknown}|undefined>; acknowledge:(failure?:{error:unknown})=>void;
};
type BatchReply={value:object}|{error:unknown};
type DeferredBatch={runId:string;reply:Promise<BatchReply>;reading?:boolean};
const now=()=>new Date().toISOString();

type WriteTarget={objectId:string;taskNumber?:string};
function writeKeys(config:Settings,orgId:string,target:WriteTarget){
  // Preserve the original persistent object journal key. A task number is
  // independently unique even if two branches use different object keys.
  const scope=[config.look.projectId,config.look.appId,orgId];
  const keys=[JSON.stringify([...scope,target.objectId])];
  if(target.taskNumber)keys.push(JSON.stringify([...scope,'task',target.taskNumber]));
  return keys;
}
function leaseKeys(config:Settings,keys:string[]){
  const origin=new URL(config.browser.baseUrl).origin;
  return keys.map(key=>JSON.stringify([config.environment,origin,key]));
}

function scopedRuntime(parent:Runtime,t:TaskState,lane?:Current):Runtime{
  let look:ReturnType<Runtime['look']>|undefined;
  return {...parent,look:()=>look??=parent.look().then(client=>client.fork({
    pending:()=>{
      const c=lane??t.current;
      return !!(c?.pending||c?.device||currentAttempt(t,c)?.pending);
    },
    refreshed:event=>{
      const c=lane??t.current;
      const attempt=currentAttempt(t,c);
      if(!c||!attempt)return;
      attempt.publicationRefreshed=event;
      count(t,'publicationRefreshes');
      t.lines.push({at:event.at,caseId:c.id,name:'已刷新 Look 发布绑定并复核',ok:true});
    }
  }))
    .catch(error=>{look=undefined;throw error})};
}
async function timed<T>(t:TaskState,key:string,action:()=>Promise<T>){
  const start=Date.now();
  try{return await action()}finally{t.metrics[key]=(t.metrics[key]??0)+Date.now()-start}
}

function source(data:ImportSet):Source {
  if(!data.ledger)throw new Blocked('请用进度文件、测试清单及人工用例进行批量导入');
  return {...data,ledger:data.ledger};
}

function compatible(plan:ChecklistPlan,latest:ChecklistPlan,scopeOnly=false){
  const definitions=(p:ChecklistPlan)=>p.jobs.map(j=>({
    branch:j.branch,assertions:j.assertions,itemIds:j.itemIds,aliasAssertions:j.aliasAssertions,
    ...(scopeOnly?{}:{mode:j.mode,gaps:j.gaps,...(j.mode==='native'?{}:{cases:j.plan?.cases,roles:j.plan?.roles,
      seedTarget:j.seedTarget,seedInputs:j.seedInputs,seedRoles:j.seedRoles})})
  }));
  return isDeepStrictEqual(JSON.parse(JSON.stringify(definitions(plan))),JSON.parse(JSON.stringify(definitions(latest))));
}

function activeJob(s:Session) {
  const c=s.cursor??s.task.current;
  const job=s.plan.jobs.find(j=>j.branch.id===c?.id);
  if(!c||!job)throw new Blocked('当前没有可领取的分支');
  return {c,job};
}

// Older versions recorded a second blocked attempt when the first journal
// refused to run. Count that as a no-op only if all cumulative work is equal.
export function restoredChange(row:Row,restored:string[]){
  const [first]=row.attempts;
  if(!restored.includes(row.id)||row.blockedBy||row.status!=='BLOCKED'||
      !first?.seed?.journalId||row.attempts.length!==(row.retried?2:1))return false;
  const expected={...first.seed,blocked:undefined};
  return row.attempts.every(a=>a.mode===row.mode&&a.lane===first.lane&&a.ended&&a.outcome==='BLOCKED'&&
    !a.restartJournal&&!a.pending&&!a.seedPending&&!a.reused&&!a.caseId&&a.step===undefined&&a.total===undefined&&
    !a.observed&&!a.openedEntry&&!a.missedEntry&&!a.approvals&&!a.publicationRefreshed&&
    a.seed?.status==='BLOCKED'&&a.seed.blocked?.nodeId==='S01'&&
    isDeepStrictEqual({...a.seed,blocked:undefined},expected));
}

function startRow(t:TaskState,row:Row,slot?:Slot) {
  const runId=randomUUID();
  const current:Current={id:row.id,runId,receipts:[]};
  if(slot){
    current.lane=slot.lane;current.accounts=slot.accounts;current.sharedProof=slot.sharedProof;
    (t.running??=[]).push(current);
  }else t.current=current;
  row.attempts.push({id:runId,mode:row.mode,started:now(),lane:slot?.lane.id,restartJournal:row.restartJournal});
  delete row.restartJournal;
  delete row.carried;
  t.phase=row.title;
  delete t.message;
  t.lines.push({at:now(),caseId:row.id,name:(slot?slot.lane.id+' · ':'')+'开始 · '+row.title,ok:true});
  return current;
}

export class Tasks {
  private current?:Session;
  private readonly workers=new Map<string,Worker>();
  private readonly assistedLanes=new Map<string,AssistedLane>();
  private readonly deferred=new Map<string,DeferredBatch>();
  private readonly leases:AccountLeasePool;
  private window?:{start:number;prior:number};
  private processing=false;
  private serializing=false;
  private readonly learning:Learning;
  private get runtime(){return this.current?.runtime??this.base}
  constructor(private base:Runtime,private progress:ProgressHub,recoverId?:string,private onEnd?:(task:TaskState)=>void){
    const runtime=base;
    this.leases=runtime.leases??new AccountLeasePool(runtime.config.automation);
    this.learning=new Learning(runtime.store);
    if(!recoverId)return;
    const t=runtime.store.get<TaskState>('task',recoverId);
    if(['RUNNING','NEEDS_NATIVE','NEEDS_BATCH','PAUSING','STOPPING'].includes(t.status)){
      this.suspendLanes(t);
      if(this.holdSeed(t)){this.end(t);return}
      t.interrupted=['RUNNING','NEEDS_NATIVE','NEEDS_BATCH'].includes(t.status);
      t.status=t.status==='STOPPING'?'STOPPED':'PAUSED';
      if(t.current)t.current.recovery=true;
      t.phase=t.interrupted?'执行器已重启，续接时核对原单回执':'已按原请求暂停或停止';
      this.persist(t);
    }
  }
  get active(){return this.current?.task.id}
  get executing(){return this.processing||this.serializing}
  get hasDeferred(){return this.deferred.size>0}
  get pendingRole(){
    const t=this.current?.task;
    return [...this.workers.values()].find(w=>w.child?.pending)?.child?.pending?.role??
      t?.current?.pending?.role??(t&&currentAttempt(t)?.seedPending?.role)??
      t?.running?.map(c=>c.pending?.role??currentAttempt(t,c)?.seedPending?.role).find(Boolean);
  }
  pending(role:string){
    const t=this.current?.task;
    return !!t&&(t.current?[t.current]:t.running??[]).some(c=>
      c.pending?.role===role||currentAttempt(t,c)?.seedPending?.role===role||this.workers.get(c.runId)?.child?.pending?.role===role);
  }
  liveRun(id:string,identity:string):string|undefined{
    const s=this.current;
    if(!s||s.task.id!==id||!['RUNNING','NEEDS_BATCH'].includes(s.task.status))return;
    const t=s.task,account=accountKey(identity);
    for(const c of t.current?[t.current]:t.running??[]){
      if(c.lane&&!c.active)continue;
      const worker=this.workers.get(c.runId),attempt=currentAttempt(t,c);
      if(!worker?.release||!worker.accounts.includes(account)||!attempt||
        (attempt.mode!=='dedicated'&&attempt.mode!=='assisted'))continue;
      const bindings=c.identities??t.identities;
      if(c.boundRoles?.some(role=>accountKey(bindings[role]?.identity??'')===account))return c.runId;
    }
  }
  canShow(id:string,identity:string){return !!this.liveRun(id,identity)}
  // Monitoring a branch before login grants neither a stream nor control.
  monitorScope(runId?:string){
    const t=this.current?.task;
    if(!t)return;
    const branch=runId?(t.current?[t.current]:t.running??[]).find(c=>c.runId===runId):t.current;
    if(!branch||runId&&!this.workers.has(runId))return;
    return {id:t.id,branch:branch.id,lane:branch.lane?.id};
  }
  allowsPlanLogin(planId:string,role:string){
    const {store,config}=this.runtime;
    const plan=store.get<ChecklistPlan>('checklist-plan',planId);
    if(plan.seedSettings?!sameExecutionSettings(config,plan.seedSettings):!!plan.request.seedScope)return false;
    return plan.jobs.some(job=>!job.gaps.length&&!job.branch.hold&&(
      job.seedRoles?.includes(role)||(job.mode==='dedicated'
        ?job.branch.role===role||job.plan?.roles.includes(role)
        :job.mode==='assisted'&&taskRoles(job,config).includes(role))));
  }
  loginTarget(host:Host,role:string,runId?:string){
    const s=this.current;
    if(!s||s.task.host!==host)return;
    const t=s.task;
    const matches=(t.current?[t.current]:t.running??[]).filter(c=>
      (runId===undefined||runId===c.runId)&&c.loginRole===role&&
      (c.lane?!!c.dispatchId&&t.status==='RUNNING':t.status==='NEEDS_BATCH'&&!this.processing)&&
      !c.pending&&!c.device&&!currentAttempt(t,c)?.seedPending&&!this.workers.get(c.runId)?.child?.pending&&
      !this.deferred.has(c.runId)&&!this.runtime.control?.has(c.runId));
    if(matches.length!==1)return;
    const c=matches[0],runtime=this.workers.get(c.runId)?.runtime;
    if(runtime)return {driver:runtime.browser(),runId:c.runId,config:runtime.config};
  }
  canOpenLogin(host:Host,role:string,runId?:string){
    return !!this.loginTarget(host,role,runId);
  }
  private get(id:string,host?:Host) {
    const t=this.current?.task.id===id?this.current.task:this.runtime.store.get<TaskState>('task',id);
    if(host && t.host!==host)throw new Blocked('测试任务属于其他宿主');
    return t;
  }
  private persist(t:TaskState,critical=true){
    t.updated=now();t.seq++;
    if(this.window){
      t.metrics.parallelMs=this.window.prior+Date.now()-this.window.start;
      t.metrics.activeLanes=t.running?.filter(c=>c.active).length??0;
      t.metrics.speedup=t.metrics.parallelMs?(t.metrics.sumBranchMs??0)/t.metrics.parallelMs:0;
    }
    if(t.started)t.metrics.elapsedMs=Date.parse(t.ended??t.updated)-Date.parse(t.started);
    if(critical)this.runtime.store.put('task',t.id,t);
    else this.runtime.store.progress('task',t.id,t);
    this.progress.publish(projection(t));
  }
  private suspendLanes(t:TaskState){
    if(!t.running)return;
    for(const c of t.running){c.active=false;c.recovery=true;delete c.boundRoles;delete c.dispatchId}
    t.metrics.activeLanes=0;
  }
  private interrupt(t:TaskState,status:'PAUSING'|'STOPPING'){
    t.status=status;
    for(const [runId,worker] of this.workers){
      this.runtime.control?.cancel(runId);
      if(!worker.release)worker.controller.abort();
      if(worker.child?.status==='RUNNING')worker.child.status=status;
      const lane=this.assistedLanes.get(runId);
      if(lane){
        delete lane.session.cursor!.dispatchId;
        if(!lane.busy)lane.finish();
      }
    }
    this.persist(t);
  }
  private async free(runId:string){
    const worker=this.workers.get(runId);
    if(!worker)return;
    const control=this.runtime.control;
    // A read-only final step can finish while the owner is still looking
    // at the page. Keep the binding and lease until the owner returns it.
    const status=this.current?.task.status;
    if((status==='RUNNING'||status==='NEEDS_BATCH')&&control?.has(runId))await control.drain(runId);
    this.workers.delete(runId);
    worker.controller.abort();
    control?.cancel(runId);
    try{
      if(control)await control.drain(runId);
      await worker.releaseReader?.();
    }
    finally{worker.release?.()}
  }
  private async release(t:TaskState){
    await Promise.all([...this.workers.keys()].map(runId=>this.free(runId)));
    this.end(t);
  }
  private end(t:TaskState){
    if(t.status==='FINISHED'||t.status==='STOPPED')t.ended=now();
    this.suspendLanes(t);
    this.persist(t);
    this.current=undefined;
    taskReport(t);
    this.onEnd?.(t);
  }

  private holdSeed(t:TaskState){
    const pending=currentAttempt(t)?.seedPending??t.running?.map(c=>currentAttempt(t,c)?.seedPending).find(Boolean);
    const waiting=(t.current?[t.current]:t.running??[]).filter(c=>c.matrixWaiting);
    if(!pending&&(!waiting.length||t.status==='STOPPING'||t.status==='PAUSING'))return false;
    this.processing=false;
    t.status='BLOCKED';
    t.phase=pending?'备样待核 · '+pending.label:'审批选人 · 原页待续';
    t.message=pending?'备样存在待核写入，先核对原批次，不得重放':
      waiting.map(c=>[c.lane?.id,c.id,c.message].filter(Boolean).join(' · ')).join('；')+
      '。保留原编辑页，排除选人问题后用原任务 resume，不重建明细。';
    delete t.interrupted;
    return true;
  }

  private waitForMatrix(t:TaskState,c:Current,error:unknown){
    const edit=matrixEdit(t,c);
    if(!edit)return false;
    c.page=edit.page;
    c.message=checkedError(error);
    c.phase='审批选人 · 原页待续';
    c.matrixWaiting=true;
    delete c.dispatchId;
    this.persist(t);
    return true;
  }

  async plan(importId:string,request:Request,detail=false){
    const start=Date.now();
    const {store,config}=this.runtime;
    const data=source(store.get<ImportSet>('import',importId));
    const p=await buildChecklist(config,data,request,undefined,this.runtime.maps);
    const label=path.basename(data.ledger.checklist,'.md').replace(/-测试全程清单$/,'');
    const t=initialState(p,config.environment,label);
    t.metrics.planningMs=Date.now()-start;
    store.put('checklist-plan',p.id,p);
    store.put('task-plan',p.id,t.id);
    store.put('task',t.id,t);
    return {...planSummary(p,detail),taskId:t.id,status:t.status,progressUrl:await this.progress.url(projection(t))};
  }
  async status(id:string,host?:Host,detail=false,waitFor?:'settled'|'submitted'){
    let t=this.get(id,host);
    const progressUrl=await this.progress.url(projection(t));
    if(waitFor){
      await this.progress.waitFor(id,waitFor);
      t=this.get(id,host);
    }
    const summary=this.runtime.control?.summary(id);
    const view=overview(t);
    // The first worker in the queue may not own the tab awaiting input.
    if(summary?.handoffs?.length===1&&t.running?.length){
      const runId=this.liveRun(id,summary.handoffs[0].account);
      const owner=t.running.find(c=>c.runId===runId);
      if(owner)Object.assign(view,{current:owner.id,runId,mode:currentAttempt(t,owner)?.mode,phase:owner.phase??t.phase});
    }
    const readyBatches=this.readyBatches(t);
    const deferredRunIds=[...this.deferred.keys()];
    return {...view,progressUrl,...summary,...(readyBatches?{readyBatches}:{}),
      ...(deferredRunIds.length?{deferredRunIds}:{}),...(detail?{results:t.rows,coverage:t.coverage}:{})};
  }
  report(id:string,host?:Host){return taskReport(this.get(id,host))}
  failures(id:string,host?:Host){
    const t=this.get(id,host);
    const failures=t.rows.filter(r=>['FAILED','BLOCKED','UNVERIFIED'].includes(r.status)).map(r=>{
      const a=r.attempts.at(-1);
      return {id:r.id,title:r.title,status:r.status,runId:a?.id,issueId:r.issueId,
        message:r.reason,evidence:a?.evidence,diagnostic:a?.diagnostic,cause:cause(r),activity:activity(r),blockedBy:r.blockedBy};
    });
    return {taskId:t.id,status:t.status,failures,diagnostics:overview(t).diagnostics,...breakdown(t.rows)};
  }
  linkedIssues(id:string,host?:Host){
    return this.get(id,host).rows.flatMap(row=>row.attempts.flatMap(a=>a.issueId?
      [{issueId:a.issueId,runId:a.id,diagnostic:a.diagnostic}]:[]));
  }

  private diagnostic(t:TaskState,c:Current,action:string,driver?:BrowserDriver,config=this.runtime.config):DiagnosticScope{
    const attempt=currentAttempt(t,c)!;
    const role=c.context?.role??t.recipes?.[c.id]?.role;
    return {config,runId:c.runId,caseId:c.id,step:attempt.step??0,action,driver,leases:this.leases,
      lane:c.lane?.id,role,identity:c.context?.identity??(role&&config.browser.roles[role]?.identity),
      dir:attemptDir(t,c.runId),health:{taskId:t.id,branchId:c.id,orgId:c.context?.orgId,page:c.page,
        pending:()=>!!(c.pending||attempt.pending||attempt.seedPending),checkpointId:()=>c.pending?.id},
      onDiagnostic:ref=>{
        attempt.diagnostic=ref;
        if(this.current?.task===t)this.persist(t);
      }};
  }

  /** A manual batch owns its lease between calls. Dedicated workers release
   * in their own finally, including on a timeout before the first UI step. */
  private async reserve(t:TaskState,c:Current,job:Assignment){
    const existing=this.workers.get(c.runId)?.runtime;
    if(existing)return existing;
    const parent=this.runtime;
    const config=c.lane?laneConfig(parent.config,c.lane):parent.config;
    const ids=c.accounts??requiredAccounts(job,config);
    if(c.lane){
      const policy=config.automation!;
      policy.allowedAccounts=policy.allowedAccounts!.filter(a=>ids.includes(accountKey(a)));
      policy.dualSignAccounts=policy.dualSignAccounts!.filter(a=>ids.includes(accountKey(a)));
    }
    const worker:Worker={controller:new AbortController(),accounts:ids};
    if(c.recovery)worker.child=parent.store.find<Batch>('run',c.runId);
    this.workers.set(c.runId,worker);
    try{
      const orgId=c.context?.orgId??t.scope?.orgId??config.look.orgId;
      const targets=c.pending?[...c.receipts,c.pending]:c.receipts;
      const keys=leaseKeys(config,targets.flatMap(target=>writeKeys(config,orgId,target)));
      // Queue time belongs to the global scheduler, not a browser step.
      worker.release=await this.leases.acquire(ids,t.id+':'+c.id,worker.controller.signal,{exclusive:isSerial(job),keys});
      worker.controller.signal.throwIfAborted();
      const runtime=c.lane?scopedRuntime(parent,t,c):{...parent};
      runtime.config=config;
      if(job.mode!=='native'){
        const readOnly=readOnlyJob(job);
        const driver=parent.browser().forLane(config,role=>worker.child?.pending?.role===role||
          currentAttempt(t,c)?.seedPending?.role===role||c.pending?.role===role||activeEdit(t,c)?.role===role,c.runId,readOnly);
        if(readOnly)worker.releaseReader=driver.releaseReader?.bind(driver);
        runtime.browser=()=>driver;
      }
      worker.runtime=runtime;
      return runtime;
    }catch(error){await this.free(c.runId);throw error}
  }

  private async restore(t:TaskState):Promise<Session>{
    const {store,config}=this.runtime;
    const plan=store.get<ChecklistPlan>('checklist-plan',t.planId);
    const snapshot=plan.seedSettings;
    if(t.environment!==config.environment||!isDeepStrictEqual(t.seedScope,plan.request.seedScope)||
        (t.draftTests===true)!==(plan.request.draftTests===true)||
        (snapshot?!sameExecutionSettings(config,snapshot):!!t.seedScope))
      throw new Blocked('备样授权或执行配置与原计划不一致；有断点时先恢复原配置，否则请重新规划');
    for(const c of t.current?[t.current]:t.running??[]){
      const job=plan.jobs.find(j=>j.branch.id===c.id);
      if(!job)throw new Blocked('原泳道分支不存在');
      if(c.lane)resumeLane(t,config,job,c);
      if(snapshot){
        const before=c.lane?laneConfig(snapshot,c.lane):snapshot;
        const next=c.lane?laneConfig(config,c.lane):config;
        const roles=new Set([job.branch.role,...c.boundRoles??[]]);
        if(c.pending)roles.add(c.pending.role);
        if(!sameExecutionSettings(next,before,roles))throw new Blocked('已启动分支的账号绑定发生变化，不能换号恢复');
      }
    }
    const data=source(store.get<ImportSet>('import',plan.importId));
    data.ledger=store.find<Ledger>('task-ledger',t.id)??data.ledger;
    const {source:file,checklist,manual}=data.ledger;
    const current=await importAcceptance(file,checklist,manual);
    if(snapshot&&!isDeepStrictEqual(snapshot,config)){
      // Recompile the original scope, not the edited ledger. A checkpoint
      // keeps its plan and write targets; unstarted branches take new defaults.
      const pending=new Map(t.rows.filter(r=>!r.attempts.length&&r.status!=='SKIPPED').map(r=>[r.id,r]));
      const native=new Set(plan.jobs.filter(j=>j.mode==='native').map(j=>j.branch.id));
      const fresh=await buildChecklist(recipientScope(config,snapshot),{...data,ledger:{...data.ledger,items:plan.items}},
        plan.request,native,this.runtime.maps);
      if(!compatible(plan,fresh,true))throw new Blocked('原清单的操作范围已变化，请重新规划');
      for(const [i,job] of fresh.jobs.entries()){
        const row=pending.get(job.branch.id);
        if(!row)continue;
        if(row.status==='BLOCKED'&&!plan.jobs[i].gaps.length)continue;
        plan.jobs[i]=job;
        row.mode=job.mode;row.routeReason=job.routeReason;row.blockedBy=job.blockedBy;
        if(t.status!=='FINISHED'){
          row.status=job.gaps.length?'BLOCKED':'PENDING';
          row.reason=job.gaps.join('；')||undefined;
        }
        if(t.recipes?.[row.id])t.recipes[row.id].calibration=job.calibration;
      }
      plan.seedSettings=fresh.seedSettings;
      plan.seedRecipes=fresh.seedRecipes;
      plan.parallelWarning=fresh.parallelWarning;
      t.traceability=plan.traceability=fresh.traceability;
      store.put('checklist-plan',plan.id,plan);
      t.lines.push({at:now(),caseId:'plan',name:'按当前标定更新尚未执行的分支，保留原断点',ok:true});
      this.persist(t);
    }
    // Only compare action row definitions; manual edits to checklist or rules text never block resume.
    const definitions=(rows:ImportSet['rows'])=>rows.map(({publicationTargets,...row})=>row);
    const before=definitions(data.rows);
    const after=definitions(JSON.parse(JSON.stringify(current.rows)));
    const rowsChanged=!isDeepStrictEqual(after,before);
    if(rowsChanged){
      const fresh={...current,id:randomUUID()};
      const scopedRequest={...plan.request,itemIds:plan.request.itemIds??plan.items.map(i=>i.id)};
      // Old native tasks and explicit fallbacks stay on the original browser after a refresh.
      const native=new Set(plan.jobs.filter(j=>j.mode==='native').map(j=>j.branch.id));
      const scoped=plan.seedSettings?recipientScope(config,plan.seedSettings):config;
      const updated=await buildChecklist(scoped,fresh,scopedRequest,native,t.autoSeed===undefined?undefined:this.runtime.maps);
      if(!compatible(plan,updated))throw new Blocked('交接动作或分支结构已变化，请重新规划');
      const changes=plan.coverage.actions.filter(a=>!isDeepStrictEqual(
        before.filter(r=>r.action===a),after.filter(r=>r.action===a)));
      const affected=updated.jobs.filter(j=>[...j.branch.actions,...j.branch.cases?.flatMap(c=>c.actions)??[]]
        .some(a=>changes.includes(a)));
      store.put('import',fresh.id,fresh);
      store.put('checklist-plan',updated.id,updated);
      store.put('task-plan',updated.id,t.id);
      store.put('task-ledger',t.id,current.ledger);
      t.planId=updated.id;t.coverage=updated.coverage;t.traceability=updated.traceability;
      t.lines.push({at:now(),caseId:'plan',name:'更新指定交接的用例来源：'+affected.length+' 个分支',ok:true});
      this.persist(t);
      return {task:t,plan:updated,data:fresh};
    }
    data.ledger=current.ledger;
    store.put('task-ledger',t.id,current.ledger);
    return {task:t,plan,data};
  }

  private scope(t:TaskState,c:Current,job:Assignment,config:Settings){
    const b=job.branch;
    const role=c.context?.role??b.role;
    const orgId=c.context?.orgId??t.scope?.orgId??config.look.orgId;
    return {origin:new URL(config.browser.baseUrl).origin,role,projectId:config.look.projectId,orgId,
      selfReviewNodes:selfReviewNodes(config,role,c.context?.identity??config.browser.roles[role]?.identity,orgId),
      appId:config.look.appId,orgName:config.browser.orgName,recipients:config.recipients,
      roles:taskRoles(job,config),auditOnly:'1',dualSignAccounts:allowedDualSignAccounts(config.automation)};
  }

  private groupDetails(s:Session){
    const t=s.task,{c,job}=activeJob(s),b=job.branch;
    const scope=this.scope(t,c,job,(s.runtime??this.runtime).config);
    const edit=activeEdit(t,c);
    const reader=this.workers.get(c.runId)?.runtime?.browser().usesReader?.(b.role);
    return {runId:c.runId,branch:b.id,title:b.title,scope,routeReason:job.routeReason,
        ...(reader?{readOnlyTab:true}:{}),
        role:c.pending?.role??c.loginRole??c.context?.role??b.role,
        ...(c.lane?{lane:c.lane.id,accounts:c.accounts,dispatchId:c.dispatchId,message:c.message}:{}),
        next:c.pending?'recover':'batch',checkpoint:c.pending,seedTarget:job.seedTarget,seedValues:c.seedValues,
        ...(edit?{editing:{stage:edit.stage,page:edit.page,role:edit.role,component:edit.component,value:edit.value,
          instruction:'继续本批原编辑页，不重新导航或暂存主单。页面已丢失时停下核查，不能换单。'}}:{}),
        omittedDraftChecks:b.omittedDraftChecks,
        receipts:c.receipts.map(r=>({operation:r.operation,objectId:r.objectId,result:r.result,detail:r.detail})),
        collected:c.optionEntries?.map(e=>e.entry),procedure:b.procedure,writes:b.writes,submissions:b.submissions,
        expect:b.expect,facts:b.facts,assertions:job.assertions,calibration:job.calibration,
        itemIds:job.itemIds,aliasAssertions:job.aliasAssertions,dir:attemptDir(t,c.runId),
        planSteps:job.plan?.cases.map(test=>test.id),fallbackAllowed:false,
        ...(c.loginRole?{loginRole:c.loginRole}:{}),
        ...(c.verificationBlocked?{verificationBlocked:true}:{})};
  }

  private readyBatches(t:TaskState){
    if(!t.running||t!==this.current?.task||t.status!=='RUNNING')return;
    return t.running.flatMap(c=>{
      const lane=this.assistedLanes.get(c.runId);
      if(!lane||!c.active||!c.dispatchId||this.deferred.has(c.runId)||this.runtime.control?.has(c.runId))return [];
      return [this.groupDetails(lane.session)];
    });
  }

  private async show(s:Session,runId?:string) {
    const t=s.task;
    const result=await this.status(t.id,t.host);
    if(runId&&result.readyBatches){
      const ready=result.readyBatches.find(b=>b.runId===runId);
      const owner=t.running?.find(c=>c.runId===runId);
      return {...result,readyBatches:ready?[ready]:[],runId,current:owner?.id,
        mode:owner&&currentAttempt(t,owner)?.mode,phase:owner?.phase??t.phase,
        ...(this.runtime.control?.has(runId)?{next:'await_user'}:{})};
    }
    if(result.handoffs?.length&&!result.readyBatches?.length)return {...result,next:'await_user'};
    if(!['NEEDS_NATIVE','NEEDS_BATCH'].includes(t.status)||!t.current)return result;
    const active=this.current?.task===t?this.current:s;
    const {c,job}=activeJob(active);
    if(job.mode==='assisted')return {...result,...this.groupDetails(active)};
    const b=job.branch,{config}=this.runtime;
    const scope=this.scope(t,c,job,config);
    if(!c.context||c.recovery)return {...result,scope,branch:b.id,title:b.title,next:'bind',
      reason:'先核实原生页签完整登录身份与机构；只读确认后领取本分支操作'};
    const dir=attemptDir(t,c.runId);
    mkdirSync(dir,{recursive:true});
    const pending=c.pending??c.device;
    return {...result,scope,branch:b.id,title:b.title,original:b.original,traceId:c.runId,dir,role:c.context.role,
      next:pending?'核对原回执，禁止重放':'按本分支步骤执行；写入前 beforeWrite，逐次 receipt，最后 finish',
      checkpoint:c.pending,receipts:c.receipts.map(r=>({operation:r.operation,objectId:r.objectId,result:r.result})),
      procedure:pending?undefined:b.procedure,writes:pending?undefined:b.writes,
      submissions:pending?undefined:b.submissions,expect:b.expect,
      facts:b.facts,assertions:job.assertions,itemIds:job.itemIds,aliasAssertions:job.aliasAssertions,
      picture:Object.values(b.facts).some(v=>/picture|取证位置/.test(v))?'保存至 dir，picture 传独立 PNG/JPEG 文件名':undefined,
      device:rmsDeviceGuide(b),deviceRecovery:c.deviceInput,sampleFile:c.sampleFile,
      bindings:this.learning.list(learningScope(config,t,c,'native',c.context.role))};
  }

  private async complete(s:Session,outcome:Outcome,c=s.cursor??s.task.current!,facts?:Record<string,unknown>) {
    if(s.cursor){
      // The host submitted observations, not a second ledger writer. Await
      // the same serialized commit used by dedicated workers.
      const lane=this.assistedLanes.get(c.runId);
      if(!lane||lane.session!==s)throw new Blocked('原泳道已结束，不能追加结果');
      lane.facts=facts;
      lane.finish(outcome);
      const failure=await lane.committed;
      if(failure)throw failure.error;
      return;
    }
    const t=s.task;
    const job=s.plan.jobs.find(j=>j.branch.id===c.id)!;
    const attempt=currentAttempt(t,c)!;
    if(['FAILED','BLOCKED','UNVERIFIED'].includes(outcome.status)&&!attempt.diagnostic&&job.mode!=='report'){
      const config=c.lane?laneConfig(this.runtime.config,c.lane):this.runtime.config;
      attempt.diagnostic=await diagnose(this.diagnostic(t,c,c.phase??'分支结束',undefined,config),outcome.message);
    }
    await this.free(c.runId);
    if(job.mode==='native')t.metrics.nativeMs=(t.metrics.nativeMs??0)+Date.now()-
      Date.parse(t.rows.find(r=>r.id===c.id)!.attempts.at(-1)!.started);
    if(facts)outcome.file=saveEvidence(t,c,job,outcome,facts);
    record(this.runtime.store,this.runtime.issues,t,job,c,s.data,outcome);
    this.runtime.samples?.observe(t,job,c,this.runtime.config);
    if(t.current===c)delete t.current;
    if(t.running)t.running=t.running.filter(active=>active!==c);
    this.persist(t);
    s.data.ledger=await flushChanges(this.runtime.store,t,s.data.ledger);
    this.persist(t);
  }

  private checkpoint(t:TaskState,c:Current,b:Batch,critical=true) {
    const worker=this.workers.get(c.runId);
    if(!worker)throw new Blocked('原泳道已结束，不能追加回执');
    heartbeat();
    worker.child=b;
    const row=t.rows.find(r=>r.id===c.id)!;
    const attempt=row.attempts.at(-1)!;
    attempt.caseId=b.plan.cases[b.caseIndex]?.id;
    attempt.approvals={
      agreed:b.events.filter(e=>e.outcome==='ok'&&e.name.startsWith('approveVerified:')).length,
      returned:b.events.filter(e=>e.outcome==='ok'&&e.name.startsWith('returnVerified:')).length
    };
    attempt.step=b.plan.cases.slice(0,b.caseIndex).reduce((n,c)=>n+c.steps.length,0)+b.stepIndex;
    attempt.total=b.plan.cases.reduce((n,c)=>n+c.steps.length,0);
    attempt.pending=b.pending?.label;
    if(b.diagnostic)attempt.diagnostic=b.diagnostic;
    const measured=c.childMetrics??={};
    for(const [key,value] of Object.entries(b.metrics??{})){
      if(key==='elapsedMs')continue;
      count(t,key,value-(measured[key]??0));
      measured[key]=value;
    }
    t.phase=c.phase=b.phase??row.title;
    b.updatedAt=now();b.eventSeq=(b.eventSeq??0)+1;
    if(critical)this.runtime.store.put('run',b.id,b);
    else this.runtime.store.progress('run',b.id,b);
    const p=projectRun(b);
    this.progress.publish(p);
    // Timestamps can collide across lanes, or within one grouped UI step.
    for(const line of p.lines.slice(c.childEvents??0))t.lines.push({...line,caseId:row.id});
    t.evidence.push(...p.evidence.slice(c.childChecks??0));
    c.childEvents=p.lines.length;
    c.childChecks=p.evidence.length;
    this.persist(t,critical);
  }

  private fixed(row:Row){
    return !!row.issueId&&this.runtime.store.find<{state:string}>('issue',row.issueId)?.state==='FIXED';
  }

  private queueRecovered(s:Session,restored:string[]=[]){
    const {task:t,plan}=s;
    let count=0;
    for(const row of t.rows){
      const prior=row.attempts.at(-1);
      if(row.mode==='report'||prior?.pending||prior?.seedPending||prior?.seed?.edit||
        !['BLOCKED','FAILED','UNVERIFIED'].includes(row.status))continue;
      const {branch:b,gaps,seedTarget}=plan.jobs.find(j=>j.branch.id===row.id)!;
      if(b.hold||b.original||b.noRetry||gaps.length)continue;
      const restart=seedTarget?.chain&&prior?.seed?.journalId&&prior.seed.status==='BLOCKED'
        ?changeRestart(this.runtime.store,t.id,seedTarget.chain,prior.seed):undefined;
      if(restart===false||restart&&!restoredChange(row,restored)||
          !restart&&(row.retried||row.attempts.length>1))continue;
      const ready=(b.requires??[]).every(id=>t.rows.find(r=>r.id===id)?.status==='PASSED');
      if(!ready)continue;
      if(row.blockedBy){
        if(!recovered(row.blockedBy,t.rows))continue;
      }else{
        if(restored.length&&!restored.includes(row.id))continue;
        if(!this.fixed(row)&&!(row.status!=='FAILED'&&restored.includes(row.id)))continue;
        if(restart){
          const lanes=lanesFor(this.runtime.config);
          if(prior?.lane?!lanes.some(lane=>lane.id===prior.lane):lanes.length)
            throw new Blocked('原变更起草泳道不可用，不能换号重开空表');
          row.restartJournal=prior!.seed!.journalId;
        }
        row.retried=true;
      }
      row.status='PENDING';delete row.reason;delete row.byItem;delete row.blockedBy;count++;
      t.lines.push({at:now(),caseId:row.id,name:prior?'修复或前置恢复，安排一次独立复测':'前置已恢复，安排首次执行',ok:true});
    }
    if(count)for(const r of t.rows)if(r.mode==='report')r.status='PENDING';
    return count;
  }

  private queueAffected(s:Session,actionCodes:string[]){
    const {task:t,plan}=s;
    const affected=affectedBranches(plan,t.rows,actionCodes);
    const selected:string[]=[];
    for(const row of t.rows){
      const job=plan.jobs.find(j=>j.branch.id===row.id)!;
      if(row.mode==='report')continue;
      const prior=row.attempts.at(-1);
      if(!affected.has(row.id)){
        if(row.status==='PASSED'&&prior?.evidence)row.carried=prior.id;
        continue;
      }
      if(prior?.pending||prior?.seedPending||prior?.seed?.edit&&row.status!=='PASSED'||job.branch.noRetry||job.branch.original||job.branch.hold||job.gaps.length||row.status==='SKIPPED')continue;
      row.status='PENDING';delete row.reason;delete row.byItem;delete row.carried;delete row.blockedBy;
      selected.push(row.id);
    }
    if(selected.length){
      for(const r of t.rows)if(r.mode==='report')r.status='PENDING';
      t.lines.push({at:now(),caseId:'plan',name:'按动作增量复测 · '+selected.join('、'),ok:true});
    }
    return selected.length;
  }

  private cascade(t:TaskState,row:Row,blockedBy:Dependency){
    row.status='BLOCKED';row.blockedBy=blockedBy;
    row.reason='前置分支未通过：'+blockedBy.branchId;
    recordBlocked(t,row);
    this.persist(t);
  }

  private async advance(s:Session){
    const t=s.task;
    while(t.status==='RUNNING'){
      if(!t.current&&nextSlot(t,s.plan,this.runtime.config,this.runtime.samples,this.leases)){
        this.launch(s,()=>this.parallel(s));
        // Yield just one turn to publish immediately available batches. A
        // contested account must not keep start() waiting for another task.
        if(s.plan.jobs.some(j=>j.mode==='assisted'))await new Promise<void>(resolve=>setImmediate(resolve));
        return;
      }
      const row=t.current?t.rows.find(r=>r.id===t.current!.id):t.rows.find(r=>r.status==='PENDING');
      if((!row||row.mode==='report')&&this.queueRecovered(s))continue;
      if(!row){
        if(t.pendingChanges.length&&!t.writeError)s.data.ledger=await flushChanges(this.runtime.store,t,s.data.ledger);
        t.status='FINISHED';t.phase='验收已结束';
        await this.release(t);return;
      }
      const first=!t.current;
      const job=s.plan.jobs.find(j=>j.branch.id===row.id)!;
      if(!s.nativeConsent&&requiresNativeConsent(s.plan,job)){
        if(t.current){
          t.status='BLOCKED';t.phase=t.message='原原生断点需明确指定后在原浏览器续接';
          await this.release(t);
          return;
        }
        row.status='BLOCKED';row.reason='未明确指定原生浏览器，请按专用路径重新规划';
        recordBlocked(t,row);
        continue;
      }
      if(first){
        const blocked=upstream(job,t.rows,this.runtime.samples?.dependency(t,job,row,this.runtime.config));
        if(blocked){
          this.cascade(t,row,blocked);
          continue;
        }
      }
      const c=t.current??startRow(t,row);
      if(job.mode==='report'){
        await this.complete(s,summaryResult(row.itemId,t.rows,t.writeError));
        continue;
      }
      if(job.mode==='native'||job.mode==='assisted'&&!c.planStarted){
        const reservation=this.reserve(t,c,job);
        if(this.leases.snapshot().waiting.some(w=>w.owner===t.id+':'+c.id)){
          c.phase=t.phase='等待账号租约';
          this.persist(t);
          const queued=reservation.then(()=>undefined,error=>({error}));
          this.launch(s,async()=>{
            const failed=await queued;
            if(failed&&t.status==='RUNNING')await this.complete(s,{status:'BLOCKED',message:checkedError(failed.error)});
          });
          return;
        }
        this.processing=true;
        try{await reservation}
        catch(error){
          if(t.status==='RUNNING')await this.complete(s,{status:'BLOCKED',message:checkedError(error)});
          continue;
        }finally{this.processing=false}
        if(t.status!=='RUNNING')continue;
      }
      if(job.mode==='native'){
        t.status='NEEDS_NATIVE';t.phase='原生 · '+row.title;
        this.persist(t);return;
      }
      if(job.mode==='assisted'&&!c.planStarted){
        if(job.seedTarget?.chain&&!c.seedValues&&(first||c.recovery)){
          // Preparation is part of the authorized task. Bind and verify the
          // seed now, before the host composes a group that needs its keys.
          t.phase='准备分支样本 · '+row.title;
          this.persist(t);
          this.launch(s,async()=>{
            await this.executeGroup(s,{action:'batch',taskId:t.id,runId:c.runId,role:job.branch.role,steps:[]});
          },false);
          return;
        }
        t.status='NEEDS_BATCH';t.phase=c.pending?'核对原回执 · '+c.pending.operation:'本机批处理 · '+row.title;
        this.persist(t);return;
      }
      this.persist(t);
      this.launch(s,async()=>{
        const result=await this.work(s,job,c);
        if(result)await this.complete(s,result,c);
      });
      return;
    }
    if(t.status==='STOPPING'||t.status==='PAUSING'){
      t.status=t.status==='STOPPING'?'STOPPED':'PAUSED';
      t.phase=t.status==='STOPPED'?'任务已停止':
        t.current?.loginSince||t.running?.some(c=>c.loginSince)?'等待本人登录':'任务已暂停';
      await this.release(t);
    }
  }

  private launch(s:Session,execute:()=>Promise<void>,advance=true){
    this.processing=true;
    setImmediate(async()=>{
      try{
        if(!advance&&s.task.status!=='RUNNING'){
          this.processing=false;
          await this.advance(s);
          return;
        }
        await execute();
        if(!advance)return; // The assisted group already settled or advanced.
        this.processing=false;
        if(this.holdSeed(s.task))await this.release(s.task);
        else await this.advance(s);
      }catch(error){
        this.processing=false;
        s.task.status='BLOCKED';s.task.phase='专用执行中断';s.task.message=checkedError(error);
        await this.release(s.task);
      }
    });
  }

  private async parallel(s:Session){
    const t=s.task;
    this.window={start:Date.now(),prior:t.metrics.parallelMs??0};
    try{
      await runDag(t,s.plan,this.runtime.config,{
        samples:this.runtime.samples,leases:this.leases,
        cascade:(row,dep)=>this.cascade(t,row,dep),
        stop:()=>this.interrupt(t,'PAUSING'),
        start:slot=>{
          const c=slot.resume??startRow(t,slot.row,slot);
          if(c.preparing&&c.seedValues)c.prepared=true;
          c.accounts=slot.accounts;
          delete c.boundRoles;
          c.active=true;c.preparing=slot.preparing;c.phase='等待账号租约';
          this.persist(t);
          return c;
        },
        run:async({job,current,blocked})=>{
          if(blocked)return {status:'BLOCKED',message:blocked};
          if(job.mode==='assisted'&&!current.planStarted)return this.hostLane(s,job,current);
          return this.work(s,job,current);
        },
        finish:async({current},outcome)=>{
          current.active=false;
          const lane=this.assistedLanes.get(current.runId);
          try{
            if(outcome)await this.complete(s,outcome,current,lane?.facts);
            else await this.free(current.runId);
            lane?.acknowledge();
          }catch(error){
            lane?.acknowledge({error});
            throw error;
          }finally{
            this.assistedLanes.delete(current.runId);
          }
        }
      });
    }finally{
      this.persist(t);
      this.window=undefined;
    }
  }

  /** One gate per assisted attempt. The worker keeps its scoped driver and
   * lease between groups; only the coordinator consumes its final result. */
  private async hostLane(s:Session,job:Assignment,c:Current):Promise<Outcome|undefined>{
    const t=s.task;
    let runtime:Runtime;
    try{runtime=await this.reserve(t,c,job)}
    catch(error){
      if(t.status==='RUNNING')return {status:'BLOCKED',message:checkedError(error)};
      return;
    }
    if(t.status!=='RUNNING')return;
    let finish!:AssistedLane['finish'],acknowledge!:AssistedLane['acknowledge'];
    const done=new Promise<Outcome|undefined>(resolve=>{finish=resolve});
    const committed=new Promise<{error:unknown}|undefined>(resolve=>{acknowledge=resolve});
    const lane:AssistedLane={session:{...s,cursor:c,runtime},busy:false,finish,committed,acknowledge};
    this.assistedLanes.set(c.runId,lane);
    const unsubscribe=runtime.control?.onHold(c.runId,()=>{
      // A person may have changed the page since the last offer. A stale
      // group must not take effect merely because control was returned.
      if(c.dispatchId){c.dispatchId=randomUUID();this.persist(t)}
    });
    if((job.seedTarget?.chain||c.preparing)&&!c.seedValues){
      // This internal group is authorized by the original plan. Its only
      // purpose is binding and verifying the exact seed before host input.
      const seed:Group={action:'batch',taskId:t.id,runId:c.runId,role:job.branch.role,steps:[]};
      void this.dispatch(lane,seed,true).catch(error=>lane.finish({status:'BLOCKED',message:checkedError(error)}));
    }else this.offer(lane);
    const outcome=await done;
    unsubscribe?.();
    if(c.planStarted&&t.status==='RUNNING')return this.work(s,job,c);
    // Drain any held page here, outside the single ledger consumer.
    await this.free(c.runId);
    return outcome;
  }

  private offer(lane:AssistedLane){
    const {task:t,cursor}=lane.session,c=cursor!;
    if(t.status!=='RUNNING'||c.planStarted){lane.finish();return}
    c.dispatchId=randomUUID();
    c.phase=c.pending?'核对原回执 · '+c.pending.operation:c.message?'操作组中断':'等待下一操作组';
    this.persist(t);
  }

  private async dispatch(lane:AssistedLane,x:Group,prepare=false){
    const s=lane.session,c=s.cursor!;
    if(lane.busy||!prepare&&(!c.dispatchId||x.dispatchId!==c.dispatchId))
      throw new Blocked('操作组已领取或已过期，请用 next 查看原分支的最新 dispatchId，不要重放');
    // Consume synchronously, before login, navigation or any other await.
    lane.busy=true;
    delete c.dispatchId;
    this.persist(s.task);
    let result;
    try{
      result=x.action==='batch'?await this.batch(s,x):await this.interactive(s,x);
    }finally{
      lane.busy=false;
      if(this.assistedLanes.get(c.runId)===lane){
        if(c.matrixWaiting||prepare&&c.preparing&&c.seedValues)lane.finish();
        else this.offer(lane);
      }
    }
    return {...result,...await this.show(s),runId:c.runId,branch:c.id,lane:c.lane?.id};
  }

  private async work(s:Session,job:Assignment,c:Current):Promise<Outcome|undefined>{
    const t=s.task;
    let started:number|undefined;
    try{
      const runtime=await this.reserve(t,c,job);
      if(t.status!=='RUNNING')return;
      started=Date.now();
      c.phase='核对专用会话 · '+job.branch.role;
      const scope=this.diagnostic(t,c,'专用执行',runtime.browser(),runtime.config);
      return await watch(scope,signal=>dedicated({...runtime,signal},t,c,job,s.data,(b,critical)=>{
        signal.throwIfAborted();
        this.checkpoint(t,c,b,critical);
      },()=>{signal.throwIfAborted();heartbeat();this.persist(t)}));
    }catch(e){
      if(currentAttempt(t,c)?.seedPending){
        if(t.status==='RUNNING')this.interrupt(t,'PAUSING');
        return;
      }
      if(this.waitForMatrix(t,c,e))return;
      if(e instanceof LoginRequired&&t.status==='RUNNING'){
        t.message=e.message;c.loginSince=Date.now();this.interrupt(t,'PAUSING');return;
      }
      const run=this.runtime.store.find<Batch>('run',c.runId);
      if(t.status!=='RUNNING'&&!run?.pending)return;
      return {status:run?.pending&&!(e instanceof HangTimeout)?'UNVERIFIED':'BLOCKED',
        message:checkedError(e),pending:run?.pending?.label};
    }finally{
      if(started!==undefined){
        const duration=Date.now()-started;
        const attempt=currentAttempt(t,c)!;
        attempt.durationMs=(attempt.durationMs??0)+duration;
        count(t,'dedicatedMs',duration);
        if(c.lane)count(t,'sumBranchMs',duration);
      }
      await this.free(c.runId);
    }
  }

  private async begin(t:TaskState,action:'start'|'retry'|'resume',restored:string[]=[],automatic=false,actionCodes?:string[],executionMode?:'native'){
    if(this.active)throw new Blocked('已有活动任务：'+this.active);
    if(this.hasDeferred)throw new Blocked('交接前的操作组尚未领取结果，请先用 test_task.next 读取，不要重放');
    if(action==='start'&&t.status!=='PLANNED')return this.status(t.id,t.host);
    const unresolved=(t.current?[t.current]:t.running??[]).some(c=>{
      const pending=currentAttempt(t,c)?.seedPending;
      return pending&&!(action==='resume'&&t.seedScope&&pending.taskId);
    });
    if(unresolved)
      throw new Blocked('备样存在待核写入，禁止重放');
    if(action==='resume'&&!['PAUSED','BLOCKED'].includes(t.status))throw new Blocked('当前任务没有可续接的断点');
    if(action==='retry'&&t.status!=='FINISHED')throw new Blocked('请等待当前任务结束后复测');
    if(t.current?.context)sameSession(t,t.current.context,this.runtime.config);
    const s=await this.restore(t);
    if(action==='start'&&t.draftTests===undefined&&s.plan.jobs.some(j=>
      j.branch.id==='B5.reopen'||j.branch.writes.some(w=>/草稿|修订暂存|选入并暂存/.test(w))||
      j.plan?.cases.some(test=>test.steps.some(step=>step.action==='click'&&['saveChange','saveNew','saveRevision'].includes(step.component)))))
      throw new Blocked('旧计划包含主单暂存或重开，开始前请按当前范围重新规划；已有断点继续按原单核查');
    s.nativeConsent=executionMode==='native';
    if(s.nativeConsent&&t.current&&currentAttempt(t)?.mode==='native')delete t.message;
    if(action==='retry'){
      if(actionCodes&&restored.length)throw new Blocked('按动作复测时不能另行指定恢复分支');
      const selected=actionCodes?this.queueAffected(s,actionCodes):this.queueRecovered(s,restored);
      if(!selected){
        if(automatic)return this.status(t.id,t.host);
        throw new Blocked('没有已修复或前置已恢复且可安全复测的分支');
      }
    }
    if(action==='start')for(const row of t.rows)if(row.status==='BLOCKED')recordBlocked(t,row);
    if(!t.rows.some(r=>r.mode!=='report'&&['PENDING','BLOCKED'].includes(r.status)))throw new Blocked('当前范围没有可执行的业务分支');
    for(const c of t.current?[t.current]:t.running??[]){
      c.recovery=true;
      if(c.matrixWaiting){delete c.matrixWaiting;delete c.message;delete t.message}
      delete c.boundRoles;
      if(c.loginSince){
        count(t,'manualMs',Date.now()-c.loginSince);
        delete c.loginSince;delete c.loginRole;delete t.message;
      }
    }
    delete t.interrupted;
    delete t.ended;
    s.runtime=scopedRuntime(this.base,t);
    if(s.plan.seedSettings)s.runtime.config=recipientScope(this.base.config,s.plan.seedSettings);
    // Never carry a failed probe across a retry, restart or recalibration.
    // Single-lane tasks share failures, not previously read map rows.
    s.runtime.samples=new SharedSamples(lanesFor(this.base.config).length?this.base.maps:undefined);
    this.current=s;
    t.started??=now();
    t.status='RUNNING';
    this.persist(t);
    try{
      s.data.ledger=await flushChanges(this.runtime.store,t,s.data.ledger);
      await this.advance(s);
      return this.show(s);
    }catch(e){
      t.status='BLOCKED';t.message=checkedError(e);await this.release(t);throw e;
    }
  }

  private async afterCommit(s:Session){
    if(s.cursor)return;
    const t=s.task;
    if(t.status==='NEEDS_BATCH'||t.status==='NEEDS_NATIVE')t.status='RUNNING';
    await this.advance(s);
  }

  private async bind(s:Session,x:Extract<Command,{action:'bind'}>,continuing=false){
    const {c,job}=activeJob(s);
    const t=s.task;
    const runtime=s.runtime??this.runtime,{config,store}=runtime;
    if(!taskRoles(job,config).includes(x.context.role)||
       (c.pending&&c.pending.role!==x.context.role)||(!c.context&&x.context.role!==job.branch.role))
      throw new Blocked('当前分支需要角色：'+(c.pending?.role??job.branch.role));
    sameSession(t,x.context,config,c);
    c.pins=await timed(t,'lookMs',async()=>{
      const look=await runtime.look();
      if(!continuing&&await look.resolveOrgByName(x.context.orgName)!==x.context.orgId)
        throw new Blocked('原生页签机构与 Look 核验不一致');
      look.setOrgId(x.context.orgId);
      return publications(look,job,s.data,c.pins);
    });
    // Another lane may have pinned the organization during publication checks.
    sameSession(t,x.context,config,c);
    bindRole(t,x.context,c);
    c.context=x.context;
    if(!c.recovery&&!c.pending&&!c.receipts.length&&x.context.role===job.branch.role){
      const prior=reusable(store,t,job,c,s.data);
      if(prior){
        await this.complete(s,prior);
        await this.afterCommit(s);
        return this.show(s);
      }
    }
    delete c.recovery;
    if(c.id==='E5.1.word'){
      const dir=attemptDir(t,c.runId);
      mkdirSync(dir,{recursive:true});
      c.sampleFile=await prepareRmsWordSample(dir);
    }
    t.phase=c.phase=(job.mode==='assisted'?'本机批处理 · ':'原生执行 · ')+job.branch.title;
    this.persist(t);
    return this.show(s);
  }

  // The last observed context may carry into the next segment, never across
  // roles, an interruption or a pending receipt. Publication pins are new.
  private async continueNative(s:Session,context:Context){
    const t=s.task;
    if(t.status==='NEEDS_NATIVE'&&t.current&&!t.current.context&&activeJob(s).job.branch.role===context.role){
      try{
        return await this.bind(s,{action:'bind',taskId:t.id,runId:t.current.runId,context},true);
      }catch(error){
        t.message=checkedError(error);this.persist(t);
      }
    }
    return this.show(s);
  }

  private async interactive(s:Session,x:Exclude<Extract<Command,{runId:string}>,{action:'batch'|'fallback'|'handoff'}>){
    const {c,job}=activeJob(s);
    const t=s.task;
    if(x.runId!==c.runId)throw new Blocked('执行段已结束或与当前分支不一致');
    if(x.action==='bind')return this.bind(s,x);
    if(x.action==='blocked'){
      const pending=c.pending?.operation??c.device;
      // Ending a branch is not a receipt. Keep the object lock until the
      // original outcome is reconciled; another plan must not replay it.
      await this.complete(s,{status:pending?'UNVERIFIED':'BLOCKED',message:checkedError(x.reason),pending});
      await this.afterCommit(s);
      return this.show(s);
    }
    if(!c.context||c.recovery||!isDeepStrictEqual(c.context,x.context))
      throw new Blocked('原生操作前需核对当前页签的账号与机构');
    const runtime=s.runtime??this.runtime,{config,store}=runtime;
    sameSession(t,x.context,config,c);
    if((x.action==='beforeWrite'||x.action==='finish')&&x.previous){
      // Persist the previous receipt first. Failure of the next operation can
      // never take the caller back to a write that already has a receipt.
      await this.interactive(s,{action:'receipt',taskId:t.id,runId:c.runId,context:x.context,...x.previous});
    }
    const look=await runtime.look();
    look.setOrgId(c.context.orgId);
    if(x.action==='discover'){
      const pins=c.pins!.filter(p=>!x.actionCode||p.code===x.actionCode);
      if(!pins.length)throw new Blocked('所查动作不属于当前分支');
      const page=await timed(t,'lookMs',()=>look.discover(x.page,pins.map(p=>p.code)));
      const actions=page.actions.filter(a=>pins.some(p=>p.code===a.code&&p.designId===a.designId&&p.refId===a.refId));
      if(!actions.length)throw new Blocked('页面没有匹配当前分支的已核实发布动作');
      this.persist(t);
      return {page:x.page,partial:page.partial,actions:actions.map(a=>({
        code:a.code,name:a.name,partial:a.partial||a.components.length>60,
        controls:a.components.filter(v=>!/password|credential|token|cookie|secret|签名|密码|验证码/i.test(v.key+' '+v.label))
          .slice(0,60).map(v=>({key:v.key,label:v.label,type:v.type,event:v.event}))
      }))};
    }
    if(x.action==='check'){
      const result=await timed(t,'lookMs',()=>verifyCheck(look,c,x));
      if(executionAborted())throw new Blocked('原操作组已中止');
      t.evidence.push({at:result.at,check:result.name,passed:result.passed,values:{rows:result.rows}});
      this.persist(t);
      return result;
    }
    if(x.action==='beforeWrite'){
      if(c.pending||c.device)throw new Blocked('存在待核写入，禁止重放');
      const pins=await timed(t,'lookMs',()=>publications(look,job,s.data,c.pins));
      if(job.mode==='assisted'){
        if(t.status!=='RUNNING')throw new Blocked('已请求暂停或停止，未派发写入');
        if(!isDeepStrictEqual(pins,c.pins))throw new Blocked('当前发布动作已变化，需要重新定位');
      }
      c.pins=pins;
      if(c.id==='A4.children'&&x.operation===a4DraftAttempt.operation){
        const previous=c.receipts.filter(r=>r.operation===x.operation).length;
        if(previous>=2||!x.a4SourceDetailId)throw new Blocked('A4 需要两次不同的拦截及同一变更来源');
        if(job.branch.omittedDraftChecks){
          if(!previous){
            const vars={loginAccount:c.context.identity,a4SourceDetailId:x.a4SourceDetailId};
            const source=await look.check('dms.a4.source',vars);
            if(!source||source.newFileCode!==x.objectId||source.changeNewDetailId!==x.a4SourceDetailId)
              throw new Blocked('A4 原编辑页与本批未使用的变更明细不符');
            c.a4={...vars,...source};
          }else{
            if(!c.a4||c.a4.newFileCode!==x.objectId||c.a4.a4SourceDetailId!==x.a4SourceDetailId)
              throw new Blocked('第二次拦截必须仍为原编辑页及原变更明细');
            await look.check('dms.a4.directFirstRejected',c.a4);
          }
        }else if(!previous){
          const vars={loginAccount:c.context.identity,newRecordId:x.objectId,a4SourceDetailId:x.a4SourceDetailId};
          Object.assign(vars,await look.check('dms.a4.nativeSource',vars));
          c.a4={...vars,...await look.check('dms.a4.bothBlank',vars)};
        }else{
          if(!c.a4 || c.a4.newRecordId!==x.objectId || c.a4.a4SourceDetailId!==x.a4SourceDetailId)
            throw new Blocked('第二次发起必须仍为原草稿及原变更明细');
          await look.check('dms.a4.onlySecond',c.a4);
        }
      }
      // No await between the final lock check and reservation. A second
      // tab may address the same workflow task via a different object id.
      if(executionAborted()||t.status!==(job.mode==='assisted'?'RUNNING':'NEEDS_NATIVE'))
        throw new Blocked('已请求暂停或停止，未派发写入');
      const keys=writeKeys(config,x.context.orgId,x);
      if(keys.some(key=>store.find('pending-write',key)))throw new Blocked('此业务对象仍有待核写入，禁止重放');
      const checkpoint=beginWrite(t,c,job,config,x,()=>this.leases.claim(t.id+':'+c.id,leaseKeys(config,keys)));
      for(const key of keys)store.put('pending-write',key,{taskId:t.id,runId:c.runId,checkpointId:checkpoint.id});
      t.phase=c.phase='待核回执 · '+x.operation;
      this.persist(t);
      return {runId:c.runId,checkpointId:checkpoint.id,operation:x.operation,objectId:x.objectId};
    }
    if(x.action==='receipt'){
      const pending=c.pending;
      if(c.device)throw new Blocked('先核实本机操作的原始回执，不得重复编辑或打印');
      if(!pending||pending.id!==x.checkpointId||c.receipts.some(r=>r.receiptId===x.receiptId))
        throw new Blocked('回执与当前写入不符或已经处理');
      if(pending.expectedPrint&&x.result==='committed'&&!c.deviceResults?.some(d=>d.checkpointId===pending.id))
        throw new Blocked('本机 PDF 设备尚无已核实的回执');
      if(c.id==='A4.children'&&pending.operation===a4DraftAttempt.operation){
        const second=c.receipts.some(r=>r.operation===pending.operation);
        const side=second?'a4Second':'a4First';
        if(!c.a4||x.result!=='rejected'||!x.detail.includes('选择是否允许扩展编辑')||
          !x.detail.includes(c.a4[side+'Name'])||!x.detail.includes(c.a4[side+'Code']))
          throw new Blocked('A4 当前提示未定位到指定漏选行，禁止继续发起');
        const check=job.branch.omittedDraftChecks?(second?'dms.a4.directSecondRejected':'dms.a4.directFirstRejected')
          :(second?'dms.a4.secondRejected':'dms.a4.bothRejected');
        await look.check(check,c.a4);
      }
      if(executionAborted()||c.pending!==pending)throw new Blocked('原操作组已中止，先核对原回执');
      const database=c.proof?.mode==='db'?c.proof:undefined;
      if(database&&(!database.after||database.after.status!==database.expected||
        x.result!==(database.expected==='rejected'?'rejected':'committed')||
        database.expected==='rejected'&&(!database.rejected||c.id!=='B6.child'||pending.operation!=='尝试提交')))
        throw new Blocked('须按原断点核实独立数据库回执，不能手工覆盖');
      c.receipts.push({...pending,receiptId:x.receiptId,result:x.result,detail:checkedError(x.detail),
        ...(database?{database}:{})});
      if(x.result==='committed'&&(pending.effect==='approve'||pending.effect==='return')){
        const decisions=currentAttempt(t,c)!.approvals??={agreed:0,returned:0};
        decisions[pending.effect==='approve'?'agreed':'returned']++;
      }
      t.lines.push({at:now(),caseId:c.id,name:pending.operation+' · '+(x.result==='committed'?'已核实':'已拦截'),ok:true});
      t.phase=c.phase=job.branch.title;
      delete c.pending;
      delete c.proof;
      this.persist(t);
      for(const key of writeKeys(config,x.context.orgId,pending)){
        const lock=store.find<{checkpointId:string}>('pending-write',key);
        if(lock?.checkpointId===pending.id)store.put('pending-write',key,null);
      }
      reportHealth(config.environment,{kind:'reconciled',runId:c.runId,checkpointId:pending.id,
        receiptId:x.receiptId,result:x.result});
      return {runId:c.runId,receipts:c.receipts.length};
    }
    const dir=attemptDir(t,c.runId);
    if(x.action==='device'){
      if(!rmsDeviceGuide(job.branch)||!c.pending||c.pending.objectId!==x.input.detailId||
         c.pending.operation!==job.branch.writes.at(-1)||c.deviceResults?.some(d=>d.checkpointId===c.pending!.id))
        throw new Blocked('必须先登记当前申请明细的测试设备操作，待核设备不能重放');
      if(x.input.op==='pdf'&&(!c.pending.expectedPrint||!isDeepStrictEqual(c.pending.expectedPrint,x.input.expected)))
        throw new Blocked('打印请求与写前冻结的业务基线不符');
      c.pins=await timed(t,'lookMs',()=>publications(look,job,s.data,c.pins));
      const recovery=!!c.device;
      if(recovery&&!isDeepStrictEqual(c.deviceInput,x.input))throw new Blocked('本机断点只能读取同一明细和版本的原回执');
      c.device=x.input.op==='word'?'测试 Word 回写':'打印生成 PDF';
      c.deviceInput=x.input;
      t.phase=c.device;
      this.persist(t);
      const result=await timed(t,'deviceMs',async()=>recovery
        ?{...x.input,...await rmsDeviceReceipt(job.branch,x.input,dir)}
        :runRmsDevice(job.branch,x.input,dir));
      (c.deviceResults??=[]).push({...result,checkpointId:c.pending.id});
      delete c.device;
      delete c.deviceInput;
      this.persist(t);
      return result;
    }
    if(c.pending||c.device)throw new Blocked('仍有待核回执；先查原业务对象，不得重放');
    if(c.context.role!==job.branch.role)throw new Blocked('请恢复本分支主角色后提交观测');
    if(job.mode==='assisted'&&['B1.1.request','B1.4.templates'].includes(c.id)&&!c.applicationTypes)
      throw new Blocked('请先用 readOptions 读取记录申请信息新增页的记录类型并留图');
    if(job.branch.writes.length&&!c.receipts.length)throw new Blocked('本分支缺少测试操作及回执');
    if(c.id==='A4.children'&&c.receipts.filter(r=>r.operation===a4DraftAttempt.operation).length!==2)
      throw new Blocked('未取得两次独立的拦截证据');
    const edit=currentAttempt(t,c)?.seed?.edit;
    if(edit&&c.id==='B6.child'){
      const attempts=c.receipts.filter(r=>r.effect==='submit'&&r.objectId===edit.value&&r.flow==='revision');
      const [first,second]=attempts;
      const update=second?.database?.correction;
      if(attempts.length!==2||first.result!=='rejected'||!first.database?.rejected||
         second.result!=='committed'||!second.database?.after?.instance||!update||
         x.facts.code!==update.code||x.facts.old!==update.from||x.facts.updated!==update.to||
         x.facts.otherBefore!==c.seedValues?.newChildYFileVerId||x.facts.otherAfter!==second.database.after.otherVersion||
         x.facts.notice!==first.database.rejected.notice)
        throw new Blocked('B6 需同一乙行首次拦截、原流程未推进及本行更新后的直发回执');
    }
    if(edit&&c.id.startsWith('C4.')&&activeEdit(t,c))throw new Blocked('尚未取得原编辑页的发起回执');
    if(job.branch.omittedDraftChecks&&['B5.main','B5.child'].includes(c.id)&&
      !c.receipts.some(r=>r.effect==='return'&&r.flow==='revision'&&r.taskNumber&&r.result==='committed'))
      throw new Blocked('需原修订任务的实际退回回执，不能用换源或草稿代替');
    if(c.id==='B8.attribute'&&x.facts.id&&!c.receipts.some(r=>r.objectId===x.facts.id&&r.result==='committed'))
      throw new Blocked('属性变更核对需要同一正式行的业务回执');
    if(rmsDeviceGuide(job.branch)){
      const word=c.id==='E5.1.word';
      const source=(word?x.facts.initial:x.facts.apply) as {detailId?:string}|undefined;
      const writes=c.receipts.filter(r=>r.operation===job.branch.writes.at(-1));
      const devices=c.deviceResults??[];
      const count=word?2:1;
      if(writes.length!==count||writes.some(r=>r.result!=='committed'||r.objectId!==source?.detailId)||
          (word&&x.facts.editor==='online'?devices.length!==0:
            devices.length!==count||devices.some((d,i)=>d.checkpointId!==writes[i].id||
              d.detailId!==source?.detailId||(word&&d.step!==i+1))))
        throw new Blocked('设备与业务回执必须逐次对应本次申请明细和实际编辑方式');
    }
    c.pins=await timed(t,'lookMs',()=>publications(look,job,s.data,c.pins));
    let outcome:Outcome={status:'PASSED',message:checkedError(x.summary)};
    try{
      if(c.id==='B1.1.request'&&c.applicationTypes){
        x.facts.choices=c.applicationTypes.rows.map(({value,label})=>({value,label}));
        x.facts.picture=c.applicationTypes.picture;
      }
      if(c.id==='B1.4.templates'&&c.applicationTypes){
        // This independent P-04 requirement can fail without the template
        // samples. Only the full rule below may award a pass.
        verifyPictures(c.applicationTypes,dir);
        x.facts.applicationTypes=c.applicationTypes;
        const required=[['templateRecord','模板记录'],['labeling','标识']];
        const mismatches=required.flatMap(([value,name])=>{
          const rows=c.applicationTypes!.rows.filter(r=>r.value===value);
          if(rows.length!==1)return [name+'（'+value+'）未唯一显示'];
          if(rows[0].label!==name)return [value+' 名称不符'];
          return rows[0].disabled?[]:[name+'（'+value+'）未禁用'];
        });
        if(mismatches.length)throw new AssertionFailure('记录申请信息新增：'+mismatches.join('、'));
        x.facts.disabled=c.applicationTypes.rows.filter(r=>r.disabled).map(r=>r.value);
      }
      if(c.checks?.some(check=>!check.passed))throw new AssertionFailure('同一业务对象的只读核验未通过');
      if(job.branch.itemId.startsWith('E'))await verifyRms(job.branch,x.facts,dir);
      else verifyDms(job.branch,x.facts);
      verifyPictures(x.facts,dir);
      if(c.id==='A4.children')verifyA4Receipt(x.facts,c.a4!,!!job.branch.omittedDraftChecks);
      const failures:string[]=[];
      for(const id of job.itemIds??[job.branch.itemId]){
        const tests=id===job.branch.itemId?job.assertions:job.aliasAssertions?.[id]??[];
        try{
          checkAssertions(tests,x.facts);
          if(job.itemIds)(outcome.byItem??={})[id]='PASSED';
        }catch(error){
          if(!(error instanceof AssertionFailure))throw error;
          (outcome.byItem??={})[id]='FAILED';
          failures.push(id+'：'+checkedError(error));
        }
      }
      if(failures.length){outcome.status='FAILED';outcome.message=failures.join('；')}
    }catch(e){
      if(e instanceof RmsUnverified)outcome={status:'UNVERIFIED',message:checkedError(e)};
      else if(e instanceof AssertionFailure)outcome={status:'FAILED',message:checkedError(e)};
      else if(e instanceof Blocked&&Object.keys(x.facts).length>0)outcome={status:'UNVERIFIED',message:checkedError(e)};
      else throw e; // Incomplete observations can be supplemented, without another write.
    }
    if(outcome.status==='PASSED'&&x.discoveries?.length){
      const scope=learningScope(config,t,c,'native',c.context.role);
      try{
        const result=await this.learning.learn(scope,x.discoveries,look);
        t.lines.push({at:now(),caseId:c.id,name:'登记 '+result.registered.length+' 个定位，冲突 '+result.conflicts.length+' 个',ok:!result.conflicts.length});
      }catch{t.lines.push({at:now(),caseId:c.id,name:'控件未能独立复验，保留本次业务结果',ok:false})}
    }
    await this.complete(s,outcome,c,x.facts);
    await this.afterCommit(s);
    const next=job.mode==='native'?await this.continueNative(s,x.context):await this.show(s);
    return {...next,last:{branch:c.id,outcome:outcome.status,message:outcome.message}};
  }

  private async batch(s:Session,x:Extract<Command,{action:'batch'}>){
    const t=s.task,{c,job}=activeJob(s);
    const {config}=s.runtime??this.runtime;
    const {role,steps}=x;
    if(!taskRoles(job,config).includes(role)||(!c.context&&role!==job.branch.role)||
      (c.pending&&role!==c.pending.role))throw new Blocked('当前分支未授权这个角色');
    if(this.workers.get(c.runId)?.runtime?.browser().usesReader?.(role)&&steps.some(step=>
      step.action==='readOptions'?!!step.openForm:
      !['open','discover','click','readForm','picture','wait','check','finish'].includes(step.action)))
      throw new Blocked('当前是独立只读标签，只能查看和核对，不打开新表单、不填报或写入');
    if(steps.some((v,i)=>(v.action==='finish'||v.action==='collectOptions')&&i!==steps.length-1))
      throw new Blocked('finish 或六入口采集必须是本组最后一步');
    if(steps.some(v=>v.action==='runPlan')){
      if(steps.length!==1||!job.plan||role!==job.branch.role||c.pending||c.receipts.length||c.planStarted)
        throw new Blocked('只能单独启动本分支尚未写入的预编排路径');
      c.planStarted=true;
      count(t,'batchCalls');
      t.phase=c.phase='准备本机用例 · '+job.branch.title;
      if(!s.cursor){
        t.status='RUNNING';
        await this.advance(s);
      }
      return this.show(s);
    }
    if(c.planStarted)throw new Blocked('此分支已经交给本机用例执行器');
    if(c.id==='B1.1.options'&&steps.some(v=>v.action==='finish'))
      throw new Blocked('六入口选项须由 collectOptions 实测后提交');
    const work=this.executeGroup(s,x);
    if(s.cursor||!this.runtime.control)return work;
    // Keep both success and failure in memory if the caller leaves for a
    // human turn. No second execution, and no unhandled rejection meanwhile.
    const reply=work.then(value=>({value}),error=>({error}));
    return this.deliver(t,{runId:c.runId,reply});
  }

  /** Race only delivery to the host, never the underlying UI work. Another
   * hold during collection can yield the same pending reply again. */
  private async deliver(t:TaskState,batch:DeferredBatch){
    if(batch.reading)return this.status(t.id,t.host);
    const control=this.runtime.control!;
    batch.reading=true;
    let unsubscribe:()=>void;
    const held=new Promise<{hold:ReturnType<typeof control.summary>}>(resolve=>{
      unsubscribe=control.onHold(batch.runId,()=>resolve({hold:control.summary(t.id)}));
    });
    try{
      const result=await Promise.race([batch.reply,held]);
      if('hold' in result){
        this.deferred.set(batch.runId,batch);
        return {...result.hold,...await this.status(t.id,t.host),runId:batch.runId,next:'await_user'};
      }
      const deferred=this.deferred.delete(batch.runId);
      if('error' in result)throw result.error;
      if(deferred){
        // The saved reply was built while this run (and possibly other
        // lanes) was still held. Return its results with current ownership.
        const current=await this.status(t.id,t.host);
        const reply:Record<string,unknown>={...result.value,...current,deferredRunIds:current.deferredRunIds??[]};
        if(t.running)reply.runId=batch.runId;
        if(!current.handoffs?.length){
          delete reply.handoffs;delete reply.notice;
          if(reply.next==='await_user')delete reply.next;
        }
        return reply;
      }
      return result.value;
    }finally{
      unsubscribe!();
      batch.reading=false;
    }
  }

  private async executeGroup(s:Session,x:Extract<Command,{action:'batch'}>){
    const t=s.task,{c,job}=activeJob(s);
    const {role,steps}=x;
    const start=Date.now();
    if(!s.cursor){
      delete t.message;
      t.status='RUNNING';
      this.processing=true;
    }
    const runtime=await this.reserve(t,c,job);
    const {config}=runtime;
    const driver=runtime.browser();
    const scope=(action:string)=>({...this.diagnostic(t,c,action,driver,config),role,
      identity:c.context?.role===role?c.context.identity:config.browser.roles[role]?.identity});
    const attempt=t.rows.find(r=>r.id===c.id)!.attempts.at(-1)!;
    const results:Array<{action:string;ms:number;result:unknown}>=[];
    const progress=(phase:string)=>{t.phase=c.phase=phase;this.persist(t,false)};
    const interrupted=()=>t.status==='STOPPING'||t.status==='PAUSING';
    const active=()=>s.cursor?this.assistedLanes.get(c.runId)?.session===s:t.current===c;
    const first=!c.context;
    let sessionVerified=false;
    if(steps.length)count(t,'batchCalls');
    delete c.message;
    progress('核对专用会话 · '+role);
    try{
      const original=matrixEdit(t,c)??activeEdit(t,c);
      const actual=await watch(scope('核对专用会话'),async()=>{
        if(!original)return ensureSession(driver,role,config.automation);
        if(role!==original.role||!driver.hasBoundTab(role))
          throw new Blocked('原编辑页绑定已丢失，不能换号、重登或重开表单');
        return driver.session(role,true);
      });
      const orgId=actual.orgId??(c.identities??t.identities)[role]?.orgId??
        await (await runtime.look()).resolveOrgByName(actual.orgName);
      const context={...actual,origin:new URL(config.browser.baseUrl).origin,role,orgId};
      sameSession(t,context,config,c);
      sessionVerified=true;
      delete c.verificationBlocked;
      if(c.loginSince){count(t,'manualMs',Date.now()-c.loginSince);delete c.loginSince;delete c.loginRole}
      if(first&&!original)await driver.assertClean(role);
      if(interrupted())throw new Blocked('任务已请求暂停或停止');
      if(first||c.recovery||!isDeepStrictEqual(context,c.context)){
        const next=await this.bind(s,{action:'bind',taskId:t.id,runId:c.runId,context});
        if(!active()){
          if(!s.cursor&&t.status!=='RUNNING')this.processing=false;
          return next;
        }
      }
      if(job.seedTarget&&!c.seedValues){
        await watch(scope('准备前置数据'),async signal=>{
          const look=await runtime.look();
          signal.throwIfAborted();
          await prepareBranch({...runtime,signal},t,c,job,look,()=>{heartbeat();this.persist(t)});
        });
      }
      const edit=activeEdit(t,c);
      if(edit&&!c.pending)await watch(scope('核对原编辑页'),()=>driver.assertEdit(edit));
      // A client may have missed the response to an entire group. Reject the
      // duplicate before even its first navigation or form edit.
      for(const step of steps){
        if(step.action==='write'&&duplicateWrite(c,step))
          throw new Blocked('该组已有对应回执，禁止重复执行');
      }
      const executor=assisted(runtime,t,c,job,{progress,authorize:cmd=>{
        if(executionAborted()||!active())throw new Blocked('原操作组已中止');
        return this.interactive(s,cmd);
      }});
      attempt.step??=0;
      attempt.total=attempt.step+steps.filter(step=>step.action!=='finish').length;
      let finish:Extract<Command,{action:'finish'}>|undefined;
      for(const [index,step] of steps.entries()){
        if(interrupted())break;
        const before=Date.now(),look=t.metrics.lookMs??0;
        progress('本机 · '+step.action+('component' in step?' · '+step.component:''));
        if(step.action==='runPlan')throw new Blocked('预编排路径不可混入动态组');
        if(step.action==='finish'){
          finish={...step,context,taskId:t.id,runId:c.runId};
          break;
        }
        count(t,'batchSteps');
        try{
          attempt.observed=true;
          const op=scope(c.phase!);
          const write=step.action==='write'?step:undefined;
          const control='component' in step?step.component:step.action==='click'?step.label:undefined;
          const page='page' in step?step.page:c.page;
          const receiptStart=c.receipts.length;
          const target=write?[write.operation,write.effect,write.flow,write.receipt.mode==='db'?write.receipt.expected:write.receipt.component]
            :[step.action,control,step.action==='wait'&&step.value!==undefined?'回读':undefined];
          let verified=false;
          op.health={...op.health,page,control,write:!!write,target:[c.id,...target].filter(Boolean).join(' · '),
            attemptId:[c.runId,t.metrics.batchCalls,index].join(':'),verified:()=>verified,
            receipt:()=>{
              const r=c.receipts[receiptStart];
              if(r&&write&&r.control===write.component&&r.objectId===write.objectId)
                return {businessKey:r.database?.after?.targetId??r.objectId,receiptId:r.database?.after?.instance??r.receiptId,result:r.result};
            }};
          const result=await watch(op,async signal=>{
            if(step.action==='selectMember'&&steps[index-1]?.action!=='selectMember')
              await executor.matrix(steps.slice(index));
            signal.throwIfAborted();
            const output=await executor.execute(step);
            const r=c.receipts[receiptStart];
            if(write)verified=!!r&&r.result==='committed'&&r.control===write.component&&r.objectId===write.objectId&&
              (write.effect!=='submit'||!!r.database?.after?.instance);
            else verified=!['picture','recover','check','click'].includes(step.action)&&
              !(step.action==='wait'&&step.optional)&&!(step.action==='open'&&edit)&&
              !(output&&typeof output==='object'&&'skipped' in output&&output.skipped);
            return output;
          });
          const ms=Date.now()-before;
          if(role===job.branch.role&&step.action==='open'&&applicationEntry(step.page)){
            attempt.openedEntry=true;
            delete attempt.missedEntry;
          }
          results.push({action:step.action,ms,result});
          attempt.step++;
          if(step.action==='collectOptions'){
            finish={action:'finish',taskId:t.id,runId:c.runId,context,
              facts:{entries:c.optionEntries},summary:'已采集六入口的原码、排序、禁用态和截图'};
          }
        }catch(error){
          if(step.action==='open'&&role===job.branch.role&&applicationEntry(step.page)&&
             !c.pending&&!c.receipts.length&&error instanceof Blocked&&/菜单|页面范围|入口|页面容器/.test(error.message))
            attempt.missedEntry=true;
          throw error;
        }finally{
          if(step.action!=='check')count(t,'browserMs',Math.max(0,Date.now()-before-((t.metrics.lookMs??0)-look)));
          this.persist(t,step.action==='write'||step.action==='recover'||!!c.pending);
        }
      }
      try{await executor.learn()}
      catch{t.lines.push({at:now(),caseId:c.id,name:'定位未能独立复验，保留本次业务回执',ok:false})}
      if(finish&&!interrupted()){
        await driver.session(role,true);
        if(!s.cursor)this.processing=false;
        const next=await this.interactive(s,finish);
        return {...next,results,durationMs:Date.now()-start};
      }
    }catch(error){
      if(!active())throw error;
      if(s.cursor&&attempt.seedPending){
        if(!interrupted())this.interrupt(t,'PAUSING');
        return this.status(t.id,t.host);
      }
      if(!interrupted()&&this.waitForMatrix(t,c,error)){
        if(!s.cursor){this.holdSeed(t);await this.release(t)}
        return this.status(t.id,t.host);
      }
      if(!s.cursor&&this.holdSeed(t)){await this.release(t);return this.status(t.id,t.host)}
      if(!interrupted()&&(error instanceof HangTimeout||attempt.seed?.blocked&&!c.seedValues)){
        if(!s.cursor)this.processing=false;
        const reason=checkedError(error);
        await this.complete(s,{status:'BLOCKED',message:reason,pending:c.pending?.operation});
        if(!s.cursor)await this.advance(s);
        return {...await this.show(s),error:reason,results,durationMs:Date.now()-start};
      }
      if(error instanceof LoginRequired){
        c.loginSince??=Date.now();c.loginRole=error.role??role;
      }else if(!sessionVerified){
        // A failed organization or identity check is not a login prompt.
        // Keep the original tab locked to this branch without authorizing a new one.
        c.verificationBlocked=true;
        delete c.loginSince;delete c.loginRole;
      }
      c.message=error instanceof Blocked||error instanceof AssertionFailure?checkedError(error):
        '本组操作中断，请核对专用窗口和任务状态';
      if(!s.cursor)t.message=c.message;
      t.lines.push({at:now(),caseId:c.id,name:c.message,ok:false});
    }finally{
      if(active()){
        if(runtime.control?.has(c.runId))await runtime.control.drain(c.runId);
        if(!s.cursor)this.processing=false;
        else count(t,'sumBranchMs',Date.now()-start);
      }
    }
    const error=c.message;
    if(interrupted()){
      if(!s.cursor)await this.advance(s);
    }
    else{
      if(!s.cursor)t.status='NEEDS_BATCH';
      t.phase=c.phase=c.pending?'核对原回执 · '+c.pending.operation:error?'操作组中断':'等待下一操作组';
      this.persist(t);
    }
    return {...await this.show(s),results,durationMs:Date.now()-start,
      ...(error?{error,failedStep:results.length+1}:{})};
  }

  continuation(t:TaskState,x:Extract<Command,{action:'next'}>):'resume'|'retry'|undefined{
    if(t.status==='PAUSED'&&t.interrupted||t.status==='BLOCKED'&&t.current&&x.executionMode==='native'&&currentAttempt(t)?.mode==='native')
      return 'resume';
    if(t.status==='FINISHED'&&t.rows.some(r=>r.mode!=='report'&&r.status!=='PASSED'&&this.fixed(r)))return 'retry';
  }

  private async serialCommand(s:Session,action:()=>Promise<object>){
    if(this.serializing)throw new Blocked('当前分支仍在处理上一操作，请等原组结果');
    this.serializing=true;
    try{return await action()}
    finally{
      this.serializing=false;
      if(this.current===s&&!this.processing&&['STOPPING','PAUSING'].includes(s.task.status))await this.advance(s);
    }
  }

  async handle(x:Command,host:Host) {
    const id=x.action==='start'?this.runtime.store.get<string>('task-plan',x.planId):x.taskId;
    const t=this.get(id,host);
    if(x.action==='metrics'){
      const measured=t.measuredSegments??=[];
      if(!measured.includes(x.segment)){
        for(const [key,value] of Object.entries(x.usage)){
          if(value!==undefined)t.metrics[key]=(t.metrics[key]??0)+value;
        }
        measured.push(x.segment);
        this.persist(t);
        if(['FINISHED','STOPPED'].includes(t.status))taskReport(t);
      }
      return overview(t);
    }
    if(x.action==='next'){
      const deferred=x.runId?this.deferred.get(x.runId):!t.running?this.deferred.values().next().value:undefined;
      if(deferred&&!this.runtime.control?.has(deferred.runId))return this.deliver(t,deferred);
      if(x.runId&&!deferred&&t.current?.runId!==x.runId&&!t.running?.some(c=>c.runId===x.runId))
        throw new Blocked('执行段已结束或与当前分支不一致');
      if(this.current?.task.id===id){
        if(x.executionMode==='native')this.current.nativeConsent=true;
        return this.show(this.current,x.runId);
      }
      if(this.hasDeferred)return this.status(id,host);
      const action=this.continuation(t,x);
      if(action)return this.begin(t,action,[],action==='retry',undefined,x.executionMode);
      return this.status(id,host);
    }
    if(x.action==='start'){
      if(this.current?.task.id===id)return this.show(this.current);
      return this.begin(t,x.action);
    }
    if(x.action==='resume'||x.action==='retry')return this.begin(t,x.action,x.action==='retry'?x.restored:undefined,
      false,x.action==='retry'?x.actionCodes:undefined,x.executionMode);
    const s=this.current;
    if(!s||s.task.id!==id)throw new Blocked('指定任务不是当前活动任务');
    if(x.action==='pause'||x.action==='cancel'){
      this.interrupt(t,x.action==='pause'?'PAUSING':'STOPPING');
      if(!this.executing)await this.advance(s);
      return this.status(id,host);
    }
    const control=this.runtime.control;
    if(x.action==='handoff'){
      const c=t.current?.runId===x.runId?t.current:t.running?.find(c=>c.runId===x.runId);
      if(!control||!c?.boundRoles?.includes(x.role))throw new Blocked('只能交接本分支已核实的专用页面');
      const ctx=(c.identities??t.identities)[x.role];
      if(!ctx||this.liveRun(id,ctx.identity)!==c.runId)throw new Blocked('本分支未持有该账号的活动标签');
      const attempt=currentAttempt(t,c);
      if(c.pending||c.device||attempt?.seedPending||attempt?.pending||this.workers.get(c.runId)?.child?.pending)
        throw new Blocked('写入结果尚未核实，先核对原回执，不能交接页面');
      const identity=accountKey(ctx.identity);
      if(!control.has(c.runId,identity))await control.offer(c.runId,identity);
      return this.show(s);
    }
    if(!('runId' in x))throw new Blocked('缺少原生执行段编号');
    if(this.deferred.has(x.runId))throw new Blocked('交接前的操作组尚未领取结果，请先用 test_task.next 读取，不要重放');
    const lane=this.assistedLanes.get(x.runId);
    const {job,c}=activeJob(lane?.session??s);
    if(x.runId!==c.runId)throw new Blocked('执行段已结束或与当前分支不一致');
    if(job.mode==='assisted'&&isPluginHost(host)&&(lane?t.status==='RUNNING':t.status==='NEEDS_BATCH')){
      if(control?.has(c.runId))throw new Blocked('人工正在接管本分支，请本人在看板归还后再继续');
      if(x.action==='fallback'){
        if(c.loginRole||c.verificationBlocked)throw new Blocked('登录或身份核验未完成，请处理原专用会话，不转原生浏览器');
        if(c.context||c.planStarted||c.pending)throw new Blocked('分支已绑定专用窗口，不得切换浏览器');
        throw new Blocked('已绑定或未明确指定，不转原生；请按原计划执行');
      }
      if(x.action==='batch'||x.action==='blocked'&&!c.pending){
        if(!lane)return this.serialCommand(s,()=>x.action==='batch'?this.batch(s,x):this.interactive(s,x));
        const work=this.dispatch(lane,x);
        if(!control)return work;
        const reply=work.then(value=>({value}),error=>({error}));
        return this.deliver(t,{runId:c.runId,reply});
      }
      throw new Blocked('专用窗口的身份和回执由任务执行器核对，请使用 batch');
    }
    if(job.mode!=='native'||t.status!=='NEEDS_NATIVE'||x.action==='batch'||x.action==='fallback')
      throw new Blocked('当前分支不接受此执行方式');
    return this.serialCommand(s,()=>this.interactive(s,x));
  }
}
