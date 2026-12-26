import { isDeepStrictEqual } from 'node:util';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { diagnose, executionAborted, HangTimeout, heartbeat, watch, watchRole } from '../storage/diagnostics.js';
import { advance } from '../workflow/index.js';
import { checkedError } from '../config.js';
import { AssertionFailure, Blocked, type UiStep } from '../types.js';
import { textGroup } from '../adapters/batch.js';
import { phaseOf, sampleChecks } from './sample-checks.js';
import { assign,resolveStep,type Batch,type Driver,type Look,type Vars,type Approval } from './model.js';

export function makeVars(batch:string,runId:string,vars:Vars){
  const result:Vars={batch,runId};
  for(const [name,value] of Object.entries(vars)){
    if(!value) continue;
    if(/(?:RecordId|Instance|DocumentId|TaskId|DetailId)$/i.test(name))throw new Blocked('禁止预置业务标识：'+name);
    assign(result,name,value.replaceAll('{{batch}}',batch).replaceAll('{{runId}}',runId));
  }
  return result;
}
export async function runBatch(b:Batch,driver:Driver,look:Look,persist:(critical?:boolean)=>void,dir:string,
  observe?:(role:string,steps:UiStep[])=>Promise<void>,parentRunning?:()=>boolean){
  const running=()=>{
    if(executionAborted())return false;
    if(b.status==='RUNNING'&&parentRunning&&!parentRunning())b.status='STOPPING';
    return b.status==='RUNNING';
  };
  async function refreshRelease(){
    await look.verifyScope();
    b.publication=await look.verifyPublication(b.plan.actions,'current_published');
    return true;
  }
  let role='drafter',started=Date.now();
  b.startedAt??=new Date().toISOString();
  const metrics=b.metrics??={};
  const add=(key:string,ms:number)=>{metrics[key]=(metrics[key]??0)+ms};
  let phaseStart=Date.now(),phase='';
  let formStart=0;
  function finishPhase(){
    if(phase)add('phase:'+phase,Date.now()-phaseStart);
    phaseStart=Date.now();
  }
  const current=()=>b.plan.cases[b.caseIndex];
  const save=(critical=true)=>{
    if(executionAborted())return;
    heartbeat();b.updatedAt=new Date().toISOString();persist(critical);
  };
  const scope=(action:string)=>({
    config:b.config,runId:b.id,dir,caseId:current()?.id??'setup',step:b.stepIndex+1,
    action,role,identity:b.sessions[role]?.identity,driver,...(b.lane?{lane:b.lane}:{})
  });
  const stage=(name:string)=>{
    if(name==='打开申请页')formStart=Date.now();
    if(name==='发起并核对回执'&&formStart){add('formMs',Date.now()-formStart);formStart=0}
    if(name!==phase){finishPhase();b.phase=phase=name}
    b.stepStartedAt=new Date().toISOString();save(false);
  };
  const emit=(name:string,since:number,outcome='ok')=>{
    if(!name.startsWith('workflow:'))add(name.startsWith('db:')?'lookMs':'browserMs',Date.now()-since);
    b.events.push({at:new Date().toISOString(),caseId:current()?.id??'setup',step:b.stepIndex+1,
      name,role,ms:Date.now()-since,outcome});
  };
  const sample=b.plan.parameters?sampleChecks(b,look,emit):undefined;
  async function picture(label:string){
    if(b.task&&current()?.steps.every(s=>s.action==='db'))return;
    const file=label+'-'+b.caseIndex+'-'+b.stepIndex+'-'+b.events.length+'.png';
    try{
      mkdirSync(dir,{recursive:true});
      await driver.screenshot(role,path.join(dir,file));
      return file;
    }catch{return undefined}
  }
  const bound=async(as:string)=>{
    if(!isDeepStrictEqual(await driver.session(as),b.sessions[as]))throw new Blocked('当前身份或机构与本批确认信息不一致');
  };
  const ui=async(as:string,s:UiStep,task?:Approval)=>{
    role=as;
    watchRole(role,b.sessions[role]?.identity);
    if(!running())throw new Blocked('批次暂停');
    if(s.action==='open' && b.config.navigation[s.component]?.length){
      const path=b.config.navigation[s.component];
      for(const nav of path){
        if(!running())throw new Blocked('批次暂停');
        await bound(role);
        await driver.execute(role,nav);
      }
      return;
    }
    await bound(role);
    const step=resolveStep(s,b.vars);
    if(step.handoff){
      if(step.action!=='wait'||step.write||b.pending||!driver.requestHuman)
        throw new Blocked('仅无待核写入的专用等待步骤可请求人工接管');
      stage('等待本人操作 · '+step.component);
      const start=Date.now();
      await driver.requestHuman(role);
      add('manualMs',Date.now()-start);
      if(!running())throw new Blocked('人工接管期间批次已中断');
      // Handback only restores input ownership. Rebind the original identity
      // and still run the actual wait/assertion below on the resulting page.
      await bound(role);
      stage(phaseOf(step));
    }
    const label=s.action+':'+(s.saveAs||s.component);
    let before=Date.now();
    if(step.write){
      if((sample||b.task)&&step.write==='submit'){
        if(sample){
          const marker=b.config.calibrations![b.plan.parameters!.scenario].marker;
          await driver.execute(role,{action:'assertVisible',component:marker});
        }
        const verifyStart=Date.now();
        await refreshRelease();
        const checkMs=Date.now()-verifyStart;
        add('lookMs',checkMs);before+=checkMs;
      }
      if(sample&&step.receipt==='objects'){
        if(!b.vars.dmsBaseline||!step.ordinal)throw new Blocked('缺少有效对象基线');
        step.recordName=JSON.parse(b.vars.dmsBaseline)[step.ordinal-1].name;
      }
      if(!step.guards?.length)throw new Blocked('未声明目标归属条件：'+step.component);
      if(!task&&!step.guards.some(g=>g.value.includes(b.batch)||
        Object.keys(b.vars).some(name=>!Object.hasOwn(b.config.vars,name)&&b.vars[name]===g.value&&
          /(?:id|code|instance)$/i.test(name)&&name!=='runId')))
        throw new Blocked('写操作没有本批业务键：'+step.component);
      if(step.write==='submit'||step.write==='approve'){
        const controls=b.config.recipientControls[step.component];
        for(const component of controls??[]){
          const actual=await driver.execute(role,{action:'capture',component});
          if(b.task&&(!actual||b.config.recipients.length&&actual.split(/[,，;；]/).some(id=>!b.config.recipients.includes(id.trim()))))
            throw new Blocked('接收对象超出本批白名单：'+component);
          if(actual)step.guards.push({component,value:actual});
        }
      }
      if(!running())throw new Blocked('执行已中断');
    }
    if(observe && (step.write||step.action==='select'||step.action==='fill'||step.action==='capture'))
      await observe(role,[step]);
    if(!running())throw new Blocked('批次暂停');
    if(step.write){
      b.pending={role,label,...task,...(b.task?{objectId:task?.instanceId??step.guards![0].value,control:step.component}:{})};
      save();
    }
    let dispatched=false;
    try{
      const result=await driver.execute(role,step);
      if(executionAborted())return;
      if(step.action==='capture'){
        if(!step.saveAs||!result)throw new Blocked('没有取得业务键 '+step.component);
        assign(b.vars,step.saveAs,result);
      }
      if(step.action==='assertChoices'){
        const file=await picture('choices');
        if(!result||!file)throw new Blocked('缺少选项全量记录或截图');
        (b.choices??=[]).push({caseId:current().id,component:step.component,values:JSON.parse(result),picture:file});
      }
      emit(label,before);
      dispatched=true;
      if(step.rejection){
        const {check,contains}=step.rejection;
        const record={at:new Date().toISOString(),caseId:current().id,step:b.stepIndex+1,check,
          message:checkedError(result||''),picture:await picture('rejection'),verified:false};
        (b.rejections??=[]).push(record);
        save();
        const since=Date.now();
        // A toast alone is not a receipt. A failed read leaves the write quarantined.
        try{
          await bound(as);
          await look.check(check,b.vars);
          emit('db:'+check,since);
        }catch(error){
          emit('db:'+check,since,'unverified');
          throw error;
        }
        if(!record.message)throw new Blocked('未取得本次发起的新提示，保留原单');
        if(executionAborted())return;
        delete b.pending;
        if(!record.message.includes(contains[0])) throw new Blocked('其他校验先拦截：'+record.message);
        if(!contains.every(text=>record.message.includes(text)))
          throw new AssertionFailure('拦截未指向指定的记录名称及编号：'+record.message);
        if(!record.picture)throw new Blocked('缺少本次拦截截图');
        record.verified=true;
        (b.evidence??=[]).push({at:record.at,check,passed:true,values:{step:record.step}});
      }
      if(step.receipt){
        if(!sample)throw new Blocked('未绑定样板断言');
        await sample.receipt(step);
      }
      if(step.write&&!task&&!executionAborted())delete b.pending;
    } catch(e) {
      if(!dispatched)emit(label,before,'interrupted');
      throw e;
    }
  };

  try {
    if(b.pending&&!b.pending.taskId)throw new Blocked('上次写入结果不明：'+b.pending.label+'。禁止原地重放，请人工核对单据');
    if(b.plan.executionMode==='native')throw new Blocked('原生观察记录禁止进入专用执行器');
    stage('核对身份和版本');
    save();
    for(const as of b.plan.roles){
      role=as;
      await watch(scope('核对身份'),async()=>{
        if(!isDeepStrictEqual(await driver.session(role,true),b.sessions[role]))throw new Blocked('登录状态发生变化：'+role);
      });
    }
    if(sample){
      if(!b.config.automation?.allowSelfReview || b.sessions.drafter.identity!==b.config.automation.accountId)
        throw new Blocked('自审身份不符');
      assign(b.vars,'loginAccount',b.sessions.drafter.identity);
    }
    const checkStart=Date.now();
    await watch(scope('核对发布版'),refreshRelease);
    add('lookMs',Date.now()-checkStart);
    for(;current()&&running();){
      const c=current();
      started=Date.now();role=c.role;
      const prior=b.results.find(r=>r.id===c.id);
      b.results=b.results.filter(r=>r.id!==c.id);
      if(c.dependsOn?.some(id=>!b.results.some(r=>r.id===id&&r.status==='PASSED'))){
        b.results.push({id:c.id,title:c.title,status:'SKIPPED',step:0,durationMs:0,message:'前置场景未通过'});
        b.caseIndex++;b.stepIndex=0;save();continue;
      }
      try{
        while(b.stepIndex<c.steps.length&&running()){
          const step=c.steps[b.stepIndex],since=Date.now();
          stage(phaseOf(step));
          const action=step.action==='workflow'?step.flow:step.action==='db'?step.check:step.component;
          await watch(scope(step.action+':'+action),async()=>{
            if(step.action==='workflow'){
              const names={change:['changeNewInstance','changeRevisionInstance'],new:['newInstance'],revision:['revisionInstance'],
                recordApply:['applyInstance'],reissue:['reissueInstance']};
              if(!names[step.flow].includes(step.instance))throw new Blocked('流程实例与流程类型不匹配');
              if(!sample)await look.check(step.instance,b.vars);
              await advance({driver,batch:b,step,save,interrupted:()=>!running(),ui,verifyTask:sample?.verifyTask,
                phase:name=>{if(name!==phase)stage(name)}});
              if(!running())return;
              emit('workflow:'+step.flow,since);
            } else if(step.action==='db'){
              if(sample)await sample.database(step.check);
              else{
                const vars=await look.check(step.check,b.vars);
                if(executionAborted())return;
                for(const [name,value] of Object.entries(vars??{}))assign(b.vars,name,value);
                if(b.task)(b.evidence??=[]).push({at:new Date().toISOString(),check:step.check,passed:true,
                  values:{bindings:Object.keys(vars??{}).length}});
                emit('db:'+step.check,since);
              }
            } else if(step.action==='fill'){
              const group=textGroup(c.steps,b.stepIndex,b.config.browser.components).map(s=>resolveStep(s,b.vars));
              if(!group.length)await ui(c.role,step);
              else {
                await bound(c.role);
                await observe?.(c.role,group);
                if(!running())throw new Blocked('批次暂停');
                const {count}=await driver.executeBatch(c.role,group);
                if(executionAborted())return;
                if(count!==group.length)throw new Blocked('表单字段未完整写入');
                emit('fill:'+group.map(s=>s.component).join(','),since);
                b.stepIndex+=count-1;
              }
            } else await ui(c.role,step);
          });
          if(executionAborted())return;
          if(step.action==='workflow'&&!running())break;
          b.stepIndex++;
          save(step.action==='workflow'||step.action!=='db'&&!!(step.write||step.receipt));
        }
        if(b.stepIndex<c.steps.length)break;
        b.results.push({id:c.id,title:c.title,status:'PASSED',step:b.stepIndex,
          durationMs:Date.now()-started+(prior?.durationMs??0),
          screenshot:c.steps.some(s=>s.action==='workflow'||s.action==='db')?await picture('key'):undefined});
      }catch(e){
        if(!running()&&!b.pending)break;
        const diagnostic=await diagnose(scope('用例执行'),e);
        b.diagnostic=diagnostic;
        const status=e instanceof HangTimeout?'BLOCKED':e instanceof AssertionFailure&&(sample||b.task)?'FAILED':b.pending?'UNVERIFIED':e instanceof AssertionFailure?'FAILED':e instanceof Blocked?'BLOCKED':'UNVERIFIED';
        b.message=checkedError(e);
        b.results.push({id:c.id,title:c.title,step:b.stepIndex+1,status,message:b.message,
          diagnostic,screenshot:e instanceof HangTimeout?undefined:await picture('issue'),durationMs:Date.now()-started});
        if(status!=='FAILED'||b.pending){b.status='BLOCKED';save();return}
      }
      b.caseIndex++;b.stepIndex=0;save();
    }
    // The last task can be a Look read with no subsequent browser call.
    // Do not revoke the operator's lease just because that read completed.
    if(running())await driver.waitForHandback?.();
    b.status=b.status==='STOPPING'?'STOPPED':b.status==='PAUSING'?'PAUSED':'FINISHED';
  }catch(e){
    if(executionAborted())return;
    b.status='BLOCKED';b.message=checkedError(e);
    b.diagnostic=await diagnose(scope('初始化批次'),e);
  }finally{
    finishPhase();
    metrics.elapsedMs=Date.now()-Date.parse(b.startedAt);
    if(b.status==='FINISHED')b.phase='验收结束';
    save();
  }
}
