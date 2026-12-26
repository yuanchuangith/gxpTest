import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { AssertionFailure, Blocked } from '../types.js';
import { checkedError } from '../config.js';
import { allowedDualSignAccounts } from '../adapters/business.js';
import { ensureSession, LoginRequired } from '../browser/login.js';
import type { Batch, ImportSet } from '../engine/model.js';
import { importAcceptance, type Ledger } from '../importer/acceptance.js';
import { Learning } from '../map/learning.js';
import { projectRun, type ProgressHub } from '../daemon/progress.js';
import { isPluginHost, type Host } from '../plans/scenario.js';
import { buildChecklist, checkAssertions, planSummary, type Assignment, type ChecklistPlan, type Request, type Source } from './planner.js';
import { initialState, overview, projection, taskReport, type TaskState, type Current, type Row, type Context } from './state.js';
import { attemptDir, flushChanges, record, reusable, saveEvidence, summaryResult, verifyPictures, type Outcome } from './results.js';
import { dedicated, learningScope, type Runtime } from './dedicated.js';
import { beginWrite, publications, sameSession, taskRoles, verifyCheck, type Command } from './native.js';
import { prepareRmsWordSample, RmsUnverified, runRmsDevice, rmsDeviceGuide, verifyRms } from './rms.js';
import { verifyA4Receipt, verifyDms } from './dms.js';
import { rmsDeviceReceipt } from '../adapters/rms-device.js';
import { assisted } from './assisted.js';
import { count } from './task-page.js';

type Session = {task:TaskState; plan:ChecklistPlan; data:Source};
const now=()=>new Date().toISOString();
async function timed<T>(t:TaskState,key:string,action:()=>Promise<T>){
  const start=Date.now();
  try{return await action()}finally{t.metrics[key]=(t.metrics[key]??0)+Date.now()-start}
}

function source(data:ImportSet):Source {
  if(!data.ledger)throw new Blocked('请用进度文件、测试清单及人工用例进行批量导入');
  return {...data,ledger:data.ledger};
}

function compatible(plan:ChecklistPlan,latest:ChecklistPlan){
  const definitions=(p:ChecklistPlan)=>p.jobs.map(j=>({
    branch:j.branch,assertions:j.assertions,itemIds:j.itemIds,aliasAssertions:j.aliasAssertions,mode:j.mode,
    ...(j.mode==='native'?{}:{cases:j.plan?.cases,roles:j.plan?.roles}),gaps:j.gaps
  }));
  return isDeepStrictEqual(JSON.parse(JSON.stringify(definitions(plan))),JSON.parse(JSON.stringify(definitions(latest))));
}

function activeJob(s:Session) {
  const c=s.task.current;
  const job=s.plan.jobs.find(j=>j.branch.id===c?.id);
  if(!c||!job)throw new Blocked('当前没有可领取的分支');
  return {c,job};
}
function startRow(t:TaskState,row:Row) {
  const runId=randomUUID();
  t.current={id:row.id,runId,receipts:[]};
  row.attempts.push({id:runId,mode:row.mode,started:now()});
  t.phase=row.title;
  delete t.message;
  t.lines.push({at:now(),caseId:row.id,name:'开始 · '+row.title,ok:true});
  return t.current;
}

export class Tasks {
  private current?:Session;
  private child?:Batch;
  private processing=false;
  private readonly learning:Learning;
  constructor(private runtime:Runtime,private progress:ProgressHub){
    this.learning=new Learning(runtime.store);
    const ref=runtime.store.find<string>('active-task','owner');
    if(!ref)return;
    const t=runtime.store.get<TaskState>('task',ref);
    if(['RUNNING','NEEDS_NATIVE','NEEDS_BATCH','PAUSING','STOPPING'].includes(t.status)){
      t.interrupted=['RUNNING','NEEDS_NATIVE','NEEDS_BATCH'].includes(t.status);
      t.status=t.status==='STOPPING'?'STOPPED':'PAUSED';
      if(t.current)t.current.recovery=true;
      t.phase=t.interrupted?'执行器已重启，续接时核对原单回执':'已按原请求暂停或停止';
      this.persist(t);
    }
  }
  get active(){return this.current?.task.id}
  get executing(){return this.processing}
  private get(id:string,host?:Host) {
    const t=this.current?.task.id===id?this.current.task:this.runtime.store.get<TaskState>('task',id);
    if(host && t.host!==host)throw new Blocked('测试任务属于其他宿主');
    return t;
  }
  private persist(t:TaskState){
    t.updated=now();t.seq++;
    if(t.started)t.metrics.elapsedMs=Date.parse(t.ended??t.updated)-Date.parse(t.started);
    this.runtime.store.put('task',t.id,t);
    this.progress.publish(projection(t));
  }
  private release(t:TaskState){
    if(t.status==='FINISHED'||t.status==='STOPPED')t.ended=now();
    this.persist(t);
    this.runtime.store.put('active-task','owner','');
    this.current=undefined;
    this.child=undefined;
    taskReport(t);
  }

  async plan(importId:string,request:Request,detail=false){
    const start=Date.now();
    const {store,config}=this.runtime;
    const data=source(store.get<ImportSet>('import',importId));
    const p=await buildChecklist(config,data,request);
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
    return {...overview(t),progressUrl,...(detail?{results:t.rows,coverage:t.coverage}:{})};
  }
  report(id:string,host?:Host){return taskReport(this.get(id,host))}

  private async restore(t:TaskState):Promise<Session>{
    const {store,config}=this.runtime;
    const plan=store.get<ChecklistPlan>('checklist-plan',t.planId);
    const data=source(store.get<ImportSet>('import',plan.importId));
    data.ledger=store.find<Ledger>('task-ledger',t.id)??data.ledger;
    const {source:file,checklist,manual}=data.ledger;
    const current=await importAcceptance(file,checklist,manual);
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
      const updated=await buildChecklist(config,fresh,scopedRequest,native);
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

  private async show(s:Session) {
    const t=s.task;
    const result=await this.status(t.id,t.host);
    if(!['NEEDS_NATIVE','NEEDS_BATCH'].includes(t.status)||!t.current)return result;
    const {c,job}=activeJob(s);
    const b=job.branch;
    const {config}=this.runtime;
    const scope={origin:new URL(config.browser.baseUrl).origin,role:b.role,projectId:config.look.projectId,
      appId:config.look.appId,orgName:config.browser.orgName,recipients:config.recipients,
      roles:taskRoles(job,config),auditOnly:'1',dualSignAccounts:allowedDualSignAccounts(config.automation)};
    if(job.mode==='assisted'){
      return {...result,scope,branch:b.id,title:b.title,role:c.pending?.role??c.context?.role??b.role,
        next:c.pending?'recover':'batch',checkpoint:c.pending,
        receipts:c.receipts.map(r=>({operation:r.operation,objectId:r.objectId,result:r.result,detail:r.detail})),
        collected:c.optionEntries?.map(e=>e.entry),procedure:b.procedure,writes:b.writes,
        expect:b.expect,facts:b.facts,assertions:job.assertions,calibration:job.calibration,
        itemIds:job.itemIds,aliasAssertions:job.aliasAssertions,dir:attemptDir(t,c.runId),
        planSteps:job.plan?.cases.map(test=>test.id),fallbackAllowed:!c.context&&!c.planStarted};
    }
    if(!c.context||c.recovery)return {...result,scope,branch:b.id,title:b.title,next:'bind',
      reason:'先核实原生页签完整登录身份与机构；只读确认后领取本分支操作'};
    const dir=attemptDir(t,c.runId);
    mkdirSync(dir,{recursive:true});
    const pending=c.pending??c.device;
    return {...result,scope,branch:b.id,title:b.title,original:b.original,traceId:c.runId,dir,role:c.context.role,
      next:pending?'核对原回执，禁止重放':'按本分支步骤执行；写入前 beforeWrite，逐次 receipt，最后 finish',
      checkpoint:c.pending,receipts:c.receipts.map(r=>({operation:r.operation,objectId:r.objectId,result:r.result})),
      procedure:pending?undefined:b.procedure,writes:pending?undefined:b.writes,expect:b.expect,
      facts:b.facts,assertions:job.assertions,itemIds:job.itemIds,aliasAssertions:job.aliasAssertions,
      picture:Object.values(b.facts).some(v=>/picture|取证位置/.test(v))?'保存至 dir，picture 传独立 PNG/JPEG 文件名':undefined,
      device:rmsDeviceGuide(b),deviceRecovery:c.deviceInput,sampleFile:c.sampleFile,
      bindings:this.learning.list(learningScope(config,t,c,'native',c.context.role))};
  }

  private async complete(s:Session,outcome:Outcome) {
    const t=s.task;
    const {c,job}=activeJob(s);
    if(job.mode==='native')t.metrics.nativeMs=(t.metrics.nativeMs??0)+Date.now()-
      Date.parse(t.rows.find(r=>r.id===c.id)!.attempts.at(-1)!.started);
    record(this.runtime.store,this.runtime.issues,t,job,c,s.data,outcome);
    delete t.current;
    this.child=undefined;
    this.persist(t);
    s.data.ledger=await flushChanges(this.runtime.store,t,s.data.ledger);
    this.persist(t);
  }

  private checkpoint(t:TaskState,b:Batch) {
    this.child=b;
    const row=t.rows.find(r=>r.id===t.current?.id)!;
    const attempt=row.attempts.at(-1)!;
    attempt.caseId=b.plan.cases[b.caseIndex]?.id;
    attempt.step=b.plan.cases.slice(0,b.caseIndex).reduce((n,c)=>n+c.steps.length,0)+b.stepIndex;
    attempt.total=b.plan.cases.reduce((n,c)=>n+c.steps.length,0);
    attempt.pending=b.pending?.label;
    const measured=t.current!.childMetrics??={};
    for(const [key,value] of Object.entries(b.metrics??{})){
      if(key==='elapsedMs')continue;
      count(t,key,value-(measured[key]??0));
      measured[key]=value;
    }
    t.phase=b.phase??row.title;
    b.updatedAt=now();b.eventSeq=(b.eventSeq??0)+1;
    this.runtime.store.put('run',b.id,b);
    const p=projectRun(b);
    this.progress.publish(p);
    const last=p.lines.at(-1);
    if(last && t.lines.at(-1)?.at!==last.at)t.lines.push({...last,caseId:row.id});
    for(const e of p.evidence)if(!t.evidence.some(v=>v.at===e.at&&v.check===e.check))t.evidence.push(e);
    this.persist(t);
  }

  private fixed(row:Row){
    return !!row.issueId&&this.runtime.store.find<{state:string}>('issue',row.issueId)?.state==='FIXED';
  }

  private queueRecovered(s:Session,restored:string[]=[],manual=false){
    const {task:t,plan}=s;
    let count=0;
    for(const row of t.rows){
      if(row.mode==='report'||(row.mode!=='native'&&row.attempts.at(-1)?.pending)||
          !['BLOCKED','FAILED','UNVERIFIED'].includes(row.status))continue;
      const b=plan.jobs.find(j=>j.branch.id===row.id)!.branch;
      if(b.hold)continue;
      const dependencyRecovered=b.requires?.length&&row.reason?.startsWith('前置分支未通过')&&
        b.requires.every(id=>t.rows.find(r=>r.id===id)?.status==='PASSED');
      if(!(this.fixed(row)||dependencyRecovered||restored.includes(row.id)||
          (manual&&!restored.length&&['BLOCKED','UNVERIFIED'].includes(row.status))))continue;
      row.status='PENDING';delete row.reason;delete row.byItem;count++;
      t.lines.push({at:now(),caseId:row.id,name:'修复或前置恢复，安排一次独立复测',ok:true});
    }
    if(count)for(const r of t.rows)if(r.mode==='report')r.status='PENDING';
    return count;
  }

  private async advance(s:Session){
    const t=s.task;
    while(t.status==='RUNNING'){
      const row=t.current?t.rows.find(r=>r.id===t.current!.id):t.rows.find(r=>r.status==='PENDING');
      if((!row||row.mode==='report')&&this.queueRecovered(s))continue;
      if(!row){
        t.status='FINISHED';t.phase='验收已结束';
        this.release(t);return;
      }
      const first=!t.current;
      const c=t.current??startRow(t,row);
      const {job}=activeJob(s);
      const dep=job.branch.requires?.find(id=>t.rows.find(r=>r.id===id)?.status!=='PASSED');
      if(dep){await this.complete(s,{status:'BLOCKED',message:'前置分支未通过：'+dep});continue}
      if(job.mode==='report'){
        await this.complete(s,summaryResult(row.itemId,t.rows,t.writeError));
        continue;
      }
      if(job.mode==='native'){
        if(first&&isPluginHost(t.host)&&!s.plan.request.executionMode)count(t,'fallbackCount');
        t.status='NEEDS_NATIVE';t.phase='原生 · '+row.title;
        this.persist(t);return;
      }
      if(job.mode==='assisted'&&!c.planStarted){
        t.status='NEEDS_BATCH';t.phase=c.pending?'核对原回执 · '+c.pending.operation:'本机批处理 · '+row.title;
        this.persist(t);return;
      }
      this.persist(t);
      this.processing=true;
      setImmediate(()=>void this.work(s,job,c).catch(error=>{
        this.processing=false;t.status='BLOCKED';t.phase='专用执行中断';t.message=checkedError(error);
        this.release(t);
      }));
      return;
    }
    if(t.status==='STOPPING'||t.status==='PAUSING'){
      t.status=t.status==='STOPPING'?'STOPPED':'PAUSED';
      t.phase=t.status==='STOPPED'?'任务已停止':'任务已暂停';
      this.release(t);
    }
  }

  private async work(s:Session,job:Assignment,c:Current) {
    const t=s.task;
    let result:Outcome|undefined;
    try{
      result=await timed(t,'dedicatedMs',()=>dedicated(this.runtime,t,c,job,s.data,b=>this.checkpoint(t,b)));
    }catch(e){
      if(e instanceof LoginRequired&&t.status==='RUNNING'){
        this.processing=false;t.status='PAUSED';t.phase='等待本人登录';t.message=e.message;
        c.loginSince=Date.now();this.release(t);return;
      }
      const run=this.runtime.store.find<Batch>('run',c.runId);
      result={status:run?.pending?'UNVERIFIED':'BLOCKED',message:checkedError(e),pending:run?.pending?.label};
    }
    if(result)await this.complete(s,result);
    this.processing=false;
    await this.advance(s);
  }

  private async begin(t:TaskState,action:'start'|'retry'|'resume',restored:string[]=[],automatic=false){
    if(this.active)throw new Blocked('已有活动任务：'+this.active);
    if(action==='start'&&t.status!=='PLANNED')return this.status(t.id,t.host);
    if(action==='resume'&&!['PAUSED','BLOCKED'].includes(t.status))throw new Blocked('当前任务没有可续接的断点');
    if(action==='retry'&&t.status!=='FINISHED')throw new Blocked('请等待当前任务结束后复测');
    if(t.current?.context)sameSession(t,t.current.context,this.runtime.config);
    const s=await this.restore(t);
    if(action==='retry'){
      if(!this.queueRecovered(s,restored,true)){
        if(automatic)return this.status(t.id,t.host);
        throw new Blocked('没有已修复或前置已恢复且可安全复测的分支');
      }
    }
    if(!t.rows.some(r=>r.status==='PENDING'&&r.mode!=='report'))throw new Blocked('当前范围没有可执行的业务分支');
    if(t.current)t.current.recovery=true;
    if(t.current?.loginSince){
      count(t,'manualMs',Date.now()-t.current.loginSince);
      delete t.current.loginSince;delete t.message;
    }
    delete t.interrupted;
    delete t.ended;
    this.runtime.store.put('active-task','owner',t.id);
    this.current=s;
    t.started??=now();
    t.status='RUNNING';
    this.persist(t);
    try{
      s.data.ledger=await flushChanges(this.runtime.store,t,s.data.ledger);
      await this.advance(s);
      return this.show(s);
    }catch(e){
      t.status='BLOCKED';t.message=checkedError(e);this.release(t);throw e;
    }
  }

  private async bind(s:Session,x:Extract<Command,{action:'bind'}>,continuing=false){
    const {c,job}=activeJob(s);
    const t=s.task;
    const {config,store}=this.runtime;
    if(!taskRoles(job,config).includes(x.context.role)||
       (c.pending&&c.pending.role!==x.context.role)||(!c.context&&x.context.role!==job.branch.role))
      throw new Blocked('当前分支需要角色：'+(c.pending?.role??job.branch.role));
    sameSession(t,x.context,config);
    c.pins=await timed(t,'lookMs',async()=>{
      const look=await this.runtime.look();
      if(!continuing&&await look.resolveOrgByName(x.context.orgName)!==x.context.orgId)
        throw new Blocked('原生页签机构与 Look 核验不一致');
      look.setOrgId(x.context.orgId);
      return publications(look,job,s.data,c.pins);
    });
    t.identities[x.context.role]=x.context;
    c.context=x.context;
    if(!c.recovery&&!c.pending&&!c.receipts.length&&x.context.role===job.branch.role){
      const prior=reusable(store,t,job,c,s.data);
      if(prior){
        await this.complete(s,prior);
        t.status='RUNNING';
        await this.advance(s);
        return this.show(s);
      }
    }
    delete c.recovery;
    if(c.id==='E5.1.word'){
      const dir=attemptDir(t,c.runId);
      mkdirSync(dir,{recursive:true});
      c.sampleFile=await prepareRmsWordSample(dir);
    }
    t.phase=(job.mode==='assisted'?'本机批处理 · ':'原生执行 · ')+job.branch.title;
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

  private async interactive(s:Session,x:Exclude<Extract<Command,{runId:string}>,{action:'batch'|'fallback'}>){
    const {c,job}=activeJob(s);
    const t=s.task;
    if(x.runId!==c.runId)throw new Blocked('执行段已结束或与当前分支不一致');
    if(x.action==='bind')return this.bind(s,x);
    if(x.action==='blocked'){
      const pending=c.pending?.operation??c.device;
      if(c.pending&&c.context){
        this.runtime.store.put('pending-write',JSON.stringify([
          this.runtime.config.look.projectId,this.runtime.config.look.appId,c.context.orgId,c.pending.objectId
        ]),null);
      }
      await this.complete(s,{status:pending?'UNVERIFIED':'BLOCKED',message:checkedError(x.reason),pending});
      t.status='RUNNING';
      await this.advance(s);
      return this.show(s);
    }
    if(!c.context||c.recovery||!isDeepStrictEqual(c.context,x.context))
      throw new Blocked('原生操作前需核对当前页签的账号与机构');
    sameSession(t,x.context,this.runtime.config);
    if((x.action==='beforeWrite'||x.action==='finish')&&x.previous){
      // Persist the previous receipt first. Failure of the next operation can
      // never take the caller back to a write that already has a receipt.
      await this.interactive(s,{action:'receipt',taskId:t.id,runId:c.runId,context:x.context,...x.previous});
    }
    const {config}=this.runtime;
    const look=await this.runtime.look();
    look.setOrgId(c.context.orgId);
    const objectKey=(id:string)=>JSON.stringify([config.look.projectId,config.look.appId,x.context.orgId,id]);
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
        if(this.runtime.store.find('pending-write',objectKey(x.objectId)))
          throw new Blocked('此业务对象仍有待核写入，禁止重放');
      }
      c.pins=pins;
      if(c.id==='A4.children'&&x.operation.includes('预期拦截')){
        const previous=c.receipts.filter(r=>r.operation===x.operation).length;
        if(previous>=2||!x.a4SourceDetailId)throw new Blocked('A4 需要两次不同的拦截及同一变更来源');
        if(!previous){
          const vars={loginAccount:c.context.identity,newRecordId:x.objectId,a4SourceDetailId:x.a4SourceDetailId};
          Object.assign(vars,await look.check('dms.a4.nativeSource',vars));
          c.a4={...vars,...await look.check('dms.a4.bothBlank',vars)};
        }else{
          if(!c.a4 || c.a4.newRecordId!==x.objectId || c.a4.a4SourceDetailId!==x.a4SourceDetailId)
            throw new Blocked('第二次发起必须仍为原草稿及原变更明细');
          await look.check('dms.a4.onlySecond',c.a4);
        }
      }
      const checkpoint=beginWrite(t,c,job,config,x);
      this.runtime.store.put('pending-write',objectKey(x.objectId),{taskId:t.id,runId:c.runId,checkpointId:checkpoint.id});
      t.phase='待核回执 · '+x.operation;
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
      if(c.id==='A4.children'&&pending.operation.includes('预期拦截')){
        const second=c.receipts.some(r=>r.operation===pending.operation);
        const side=second?'a4Second':'a4First';
        if(!c.a4||x.result!=='rejected'||!x.detail.includes('选择是否允许扩展编辑')||
          !x.detail.includes(c.a4[side+'Name'])||!x.detail.includes(c.a4[side+'Code']))
          throw new Blocked('A4 当前提示未定位到指定漏选行，禁止继续发起');
        await look.check(second?'dms.a4.secondRejected':'dms.a4.bothRejected',c.a4);
      }
      c.receipts.push({...pending,receiptId:x.receiptId,result:x.result,detail:checkedError(x.detail)});
      t.lines.push({at:now(),caseId:c.id,name:pending.operation+' · '+(x.result==='committed'?'已核实':'已拦截'),ok:true});
      t.phase=job.branch.title;
      delete c.pending;
      delete c.proof;
      this.persist(t);
      this.runtime.store.put('pending-write',objectKey(pending.objectId),null);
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
    if(job.branch.writes.length&&!c.receipts.length)throw new Blocked('本分支缺少测试操作及回执');
    if(c.id==='A4.children'&&c.receipts.filter(r=>r.operation.includes('预期拦截')).length!==2)
      throw new Blocked('未取得两次独立的拦截证据');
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
      if(c.checks?.some(check=>!check.passed))throw new AssertionFailure('同一业务对象的只读核验未通过');
      if(job.branch.itemId.startsWith('E'))await verifyRms(job.branch,x.facts,dir);
      else verifyDms(job.branch,x.facts);
      verifyPictures(x.facts,dir);
      if(c.id==='A4.children')verifyA4Receipt(x.facts,c.a4!);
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
    outcome.file=saveEvidence(t,c,job,outcome,x.facts);
    if(outcome.status==='PASSED'&&x.discoveries?.length){
      const scope=learningScope(config,t,c,'native',c.context.role);
      try{
        const result=await this.learning.learn(scope,x.discoveries,look);
        t.lines.push({at:now(),caseId:c.id,name:'登记 '+result.registered.length+' 个定位，冲突 '+result.conflicts.length+' 个',ok:!result.conflicts.length});
      }catch{t.lines.push({at:now(),caseId:c.id,name:'控件未能独立复验，保留本次业务结果',ok:false})}
    }
    await this.complete(s,outcome);
    t.status='RUNNING';
    await this.advance(s);
    const next=job.mode==='native'?await this.continueNative(s,x.context):await this.show(s);
    return {...next,last:{branch:c.id,outcome:outcome.status,message:outcome.message}};
  }

  private async batch(s:Session,x:Extract<Command,{action:'batch'}>){
    const t=s.task,{c,job}=activeJob(s);
    const {config}=this.runtime;
    const {role,steps}=x;
    if(!taskRoles(job,config).includes(role)||(!c.context&&role!==job.branch.role)||
      (c.pending&&role!==c.pending.role))throw new Blocked('当前分支未授权这个角色');
    if(steps.some((v,i)=>(v.action==='finish'||v.action==='collectOptions')&&i!==steps.length-1))
      throw new Blocked('finish 或六入口采集必须是本组最后一步');
    if(steps.some(v=>v.action==='runPlan')){
      if(steps.length!==1||!job.plan||role!==job.branch.role||c.pending||c.receipts.length||c.planStarted)
        throw new Blocked('只能单独启动本分支尚未写入的预编排路径');
      c.planStarted=true;
      count(t,'batchCalls');
      t.status='RUNNING';t.phase='准备本机用例 · '+job.branch.title;
      await this.advance(s);
      return this.show(s);
    }
    if(c.planStarted)throw new Blocked('此分支已经交给本机用例执行器');
    if(c.id==='B1.1.options'&&steps.some(v=>v.action==='finish'))
      throw new Blocked('六入口选项须由 collectOptions 实测后提交');
    const start=Date.now();
    const driver=this.runtime.browser();
    const attempt=t.rows.find(r=>r.id===c.id)!.attempts.at(-1)!;
    const results:Array<{action:string;ms:number;result:unknown}>=[];
    const progress=(phase:string)=>{t.phase=phase;this.persist(t)};
    const interrupted=()=>t.status==='STOPPING'||t.status==='PAUSING';
    const first=!c.context;
    count(t,'batchCalls');
    delete t.message;
    t.status='RUNNING';
    this.processing=true;
    progress('核对专用会话 · '+role);
    try{
      const actual=await ensureSession(driver,role,config.automation);
      const orgId=actual.orgId??t.identities[role]?.orgId??
        await (await this.runtime.look()).resolveOrgByName(actual.orgName);
      const context={...actual,origin:new URL(config.browser.baseUrl).origin,role,orgId};
      sameSession(t,context,config);
      if(c.loginSince){count(t,'manualMs',Date.now()-c.loginSince);delete c.loginSince}
      if(first)await driver.assertClean(role);
      if(interrupted())throw new Blocked('任务已请求暂停或停止');
      if(first||c.recovery||!isDeepStrictEqual(context,c.context)){
        const next=await this.bind(s,{action:'bind',taskId:t.id,runId:c.runId,context});
        if(t.current!==c){
          if(t.status!=='RUNNING')this.processing=false;
          return next;
        }
      }
      // A client may have missed the response to an entire group. Reject the
      // duplicate before even its first navigation or form edit.
      for(const step of steps){
        if(step.action==='write'&&c.receipts.some(r=>r.control===step.component&&r.objectId===step.objectId&&r.taskNumber===step.taskNumber))
          throw new Blocked('该组已有对应回执，禁止重复执行');
      }
      const executor=assisted(this.runtime,t,c,job,{progress,authorize:cmd=>this.interactive(s,cmd)});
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
          if(step.action==='selectMember'&&steps[index-1]?.action!=='selectMember')
            await executor.matrix(steps.slice(index));
          const result=await executor.execute(step);
          const ms=Date.now()-before;
          results.push({action:step.action,ms,result});
          attempt.step++;
          if(step.action==='collectOptions'){
            finish={action:'finish',taskId:t.id,runId:c.runId,context,
              facts:{entries:c.optionEntries},summary:'已采集六入口的原码、排序、禁用态和截图'};
          }
        }finally{
          if(step.action!=='check')count(t,'browserMs',Math.max(0,Date.now()-before-((t.metrics.lookMs??0)-look)));
          this.persist(t);
        }
      }
      try{await executor.learn()}
      catch{t.lines.push({at:now(),caseId:c.id,name:'定位未能独立复验，保留本次业务回执',ok:false})}
      if(finish&&!interrupted()){
        await driver.session(role,true);
        this.processing=false;
        const next=await this.interactive(s,finish);
        return {...next,results,durationMs:Date.now()-start};
      }
    }catch(error){
      if(t.current!==c)throw error;
      if(error instanceof LoginRequired)c.loginSince??=Date.now();
      t.message=error instanceof Blocked||error instanceof AssertionFailure?checkedError(error):
        '本组操作中断，请核对专用窗口和任务状态';
      t.lines.push({at:now(),caseId:c.id,name:t.message,ok:false});
    }finally{
      if(t.current===c)this.processing=false;
    }
    const error=t.message;
    if(interrupted())await this.advance(s);
    else{
      t.status='NEEDS_BATCH';
      progress(c.pending?'核对原回执 · '+c.pending.operation:error?'操作组中断':'等待下一操作组');
    }
    return {...await this.show(s),results,durationMs:Date.now()-start,
      ...(error?{error,failedStep:results.length+1}:{})};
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
      if(this.current?.task.id===id)return this.show(this.current);
      if(t.status==='PAUSED'&&t.interrupted)return this.begin(t,'resume');
      if(t.status==='FINISHED'&&t.rows.some(r=>r.mode!=='report'&&
          r.status!=='PASSED'&&this.fixed(r))){
        return this.begin(t,'retry',[],true);
      }
      return this.status(id,host);
    }
    if(x.action==='start'){
      if(this.current?.task.id===id)return this.show(this.current);
      return this.begin(t,x.action);
    }
    if(x.action==='resume'||x.action==='retry')return this.begin(t,x.action,x.action==='retry'?x.restored:undefined);
    const s=this.current;
    if(!s||s.task.id!==id)throw new Blocked('指定任务不是当前活动任务');
    if(x.action==='pause'||x.action==='cancel'){
      t.status=x.action==='pause'?'PAUSING':'STOPPING';
      if(this.child&&this.child.status==='RUNNING')this.child.status=t.status;
      this.persist(t);
      if(!this.processing)await this.advance(s);
      return this.status(id,host);
    }
    if(!('runId' in x))throw new Blocked('缺少原生执行段编号');
    const {job,c}=activeJob(s);
    if(x.runId!==c.runId)throw new Blocked('执行段已结束或与当前分支不一致');
    if(job.mode==='assisted'&&isPluginHost(host)&&t.status==='NEEDS_BATCH'){
      if(x.action==='batch')return this.batch(s,x);
      if(x.action==='fallback'){
        if(c.context||c.planStarted||c.pending)throw new Blocked('分支已绑定专用窗口，不得切换浏览器');
        const row=t.rows.find(r=>r.id===c.id)!;
        job.mode=row.mode=row.attempts.at(-1)!.mode='native';
        this.runtime.store.put('checklist-plan',s.plan.id,s.plan);
        count(t,'fallbackCount');
        t.lines.push({at:now(),caseId:c.id,name:'转原生 · '+checkedError(x.reason),ok:true});
        t.status='NEEDS_NATIVE';t.phase='原生 · '+job.branch.title;this.persist(t);
        return this.show(s);
      }
      if(x.action==='blocked'&&!c.pending)return this.interactive(s,x);
      throw new Blocked('专用窗口的身份和回执由任务执行器核对，请使用 batch');
    }
    if(job.mode!=='native'||t.status!=='NEEDS_NATIVE'||x.action==='batch'||x.action==='fallback')
      throw new Blocked('当前分支不接受此执行方式');
    return this.interactive(s,x);
  }
}
