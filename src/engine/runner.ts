import { isDeepStrictEqual } from 'node:util';
import { mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { diagnose, executionAborted, HangTimeout, heartbeat, watch, watchRole } from '../storage/diagnostics.js';
import { advance } from '../workflow/index.js';
import { approvalMatrix, dynamicApproval, dynamicReviewer, matrixPicks } from '../workflow/calibration.js';
import { editMembers, workflowEvidence } from '../workflow/evidence.js';
import { directReceipt } from '../integrations/direct-launch.js';
import { confirmRow } from './detail-receipt.js';
import { configuredPage, navigatePage } from '../browser/navigation.js';
import { approvalMember, assertAccountAllowed, checkedError, sampleSelfReview } from '../config.js';
import { AssertionFailure, Blocked, type Step, type UiStep } from '../types.js';
import { textGroup } from '../adapters/batch.js';
import { assessmentStorage, checkAssessment, checkLaunch, launchSignal } from './change-launch.js';
import { phaseOf, sampleChecks } from './sample-checks.js';
import { assign,resolveStep,type Batch,type Driver,type Look,type Vars,type Approval } from './model.js';
import type { PublicationWatch } from '../integrations/index.js';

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
  const directPlan=b.plan.cases.some(c=>c.steps.some(s=>s.action==='click'&&
    (s.receipt==='directLaunch'||s.rejection?.check==='newNotLaunched')));
  const opensNew=b.plan.cases.some(c=>c.id==='T06'&&c.steps.some(s=>s.action==='click'&&s.rejection?.check==='newNotLaunched'));
  const save=(critical=true)=>{
    if(executionAborted())return;
    heartbeat();b.updatedAt=new Date().toISOString();persist(critical);
  };
  const publication:PublicationWatch={
    pending:()=>!!b.pending,
    refreshed:event=>b.events.push({at:event.at,caseId:current()?.id??'setup',step:b.stepIndex+1,
      name:'Look 发布绑定刷新',role,ms:0,outcome:'ok',publicationRefreshed:event})
  };
  const health=(step?:Step)=>{
    const receipts=b.receipts?.length??0,rejections=b.rejections?.length??0,events=b.events.length;
    const origin=current()?.steps.slice(0,b.stepIndex+1).findLast(s=>s.action==='open');
    const control=step?.action==='workflow'?step.flow:step?.action==='db'?step.check:step?.component;
    const page=step?.action==='workflow'?step.flow:b.edit?.page??(origin?.action==='open'?origin.component:current()?.id);
    const write=step?.action==='workflow'||step?.action!=='db'&&!!step?.write;
    const target=step?.action==='workflow'?step.flow+':'+(step.returnAt?'return':step.stopAt?'stopAt:'+step.stopAt:'approve'):
      step?.action==='db'?'db:'+step.check:step?[step.action,step.component,step.rejection?.check??step.receipt??step.write??step.saveAs]
        .filter(Boolean).join(':'):undefined;
    const actor=role;
    const receipt=()=>{
      const proof=(b.receipts??[]).slice(receipts).find(r=>r.control===control&&r.role===actor);
      if(proof){
        const key=step?.action==='click'?(step.receipt==='changeLaunch'?'changeNewInstance':step.saveAs):undefined;
        return {businessKey:/^[\w.-]{1,96}$/.test(proof.objectId)?proof.objectId:undefined,
          receiptId:key?b.vars[key]:proof.at,result:'已核实本次业务回执'};
      }
      const rejected=(b.rejections??[]).slice(rejections).find(r=>r.verified&&r.caseId===current()?.id&&r.step===b.stepIndex+1);
      if(rejected)return {businessKey:b.vars.newFileCode,receiptId:rejected.at,result:'已核实本次拦截及未推进'};
      if(step?.action==='workflow'){
        const decision=b.events.slice(events).find(e=>e.outcome==='ok'&&
          e.name.startsWith(step.returnAt?'returnVerified:':'approveVerified:'));
        if(decision)return {businessKey:b.vars[step.instance],receiptId:decision.name.split(':')[1],result:step.returnAt?'退回已核实':'审批已核实'};
      }
    };
    return {orgId:b.sessions[role]?.orgId??b.config.look.orgId,taskId:b.task?.id,branchId:b.task?.branchId,
      page,control,target,write,receipt,pending:()=>!!b.pending,checkpointId:()=>b.pending?.taskId,
      verified:()=>!executionAborted()&&(!write||!!receipt())};
  };
  const scope=(action:string,step?:Step)=>({
    config:b.config,runId:b.id,dir,caseId:current()?.id??'setup',step:b.stepIndex+1,
    action,role,identity:b.sessions[role]?.identity,driver,publication,health:health(step),...(b.lane?{lane:b.lane}:{})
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
  let storage:Awaited<ReturnType<typeof assessmentStorage>>|undefined;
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
  const ui=async(as:string,s:UiStep,task?:Approval):Promise<void>=>{
    role=as;
    watchRole(role,b.sessions[role]?.identity);
    if(!running())throw new Blocked('批次暂停');
    const module=s.flow?(s.flow==='recordApply'?'rms':'dms'):undefined;
    const entry=s.action==='open'&&!s.write&&!s.guards?.length?configuredPage(b.config,s.component,module):undefined;
    if(entry?.path||entry?.direct&&entry.direct!==s.component){
      await navigatePage(driver,b.config,role,s.component,{module,mapped:()=>driver.execute(role,s),before:async()=>{
        if(!running())throw new Blocked('批次暂停');
        await bound(role);
      }});
      return;
    }
    await bound(role);
    const step=resolveStep(s,b.vars);
    const direct=step.receipt==='directLaunch'||step.rejection?.check==='newNotLaunched';
    const recordLaunch=step.receipt==='recordLaunch';
    if((direct||recordLaunch)&&!step.rejection&&!driver.checkSubmit)throw new Blocked('直发缺少专用表单校验能力，不发起');
    if(recordLaunch||direct&&step.component!=='submitChange'){
      const stage=recordLaunch?'S08':step.component==='submitRevision'?'S05':'S02';
      if(!driver.assertEdit||b.edit?.stage!==stage||b.edit.role!==role||
         b.edit.value!==b.vars[recordLaunch?'recordId':'newFileCode'])
        throw new Blocked('缺少同一账号的原编辑页和业务键，不暂存、不发起');
      await driver.assertEdit(b.edit);
    }
    if(step.action==='selectMember'){
      const actor=b.sessions[role];
      // The two shipped sample recipes address the whole approval matrix;
      // every actual workflow node is checked as a group before the first write.
      if(sample&&!step.flow&&!step.node&&s.value==='{{loginAccount}}'){
        if(role!=='drafter'||step.value!==actor.identity)throw new Blocked('样板审批人不是已核实的起草账号');
      }else step.value=approvalMember(b.config,role,actor.identity,step,actor.orgId);
      assertAccountAllowed(b.config.automation,step.value,'审批选人');
      if(step.value.startsWith('@')||![
        ...Object.values(b.sessions).map(session=>session.identity),
        ...Object.values(b.config.browser.roles).map(binding=>binding.identity),...b.config.recipients
      ].includes(step.value))throw new Blocked('选择对象不在测试账号或接收范围');
    }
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
    let deferredRows:number|undefined;
    let receipt:Awaited<ReturnType<typeof directReceipt>>|undefined;
    if(step.write){
      if((sample||b.task||direct||recordLaunch)&&step.write==='submit'){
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
      if(direct)receipt=await directReceipt(look,b,role,step);
      if(!task&&current().steps.some(s=>s.action==='click'&&s.receipt==='changeLaunch')){
        if(!driver.prepareChange)throw new Blocked('文件变更发起需要专用浏览器');
        if(step.receipt==='changeLaunch'){
          const checkpoint=b.matrixCheckpoint;
          if(checkpoint){
            if(!driver.assertEdit||b.edit?.stage!=='S01'||b.edit.value!==b.batch+'-新增'||
               b.stepIndex!==checkpoint.step||b.vars.changeNewRecordId!==checkpoint.recordId||
               b.vars.changeNewDetailId!==checkpoint.detailId||b.vars.changeNewInstance||storage!=='mainForm')
              throw new Blocked('审批选人断点与原变更或当前步骤不符，不发起');
            await driver.assertEdit(b.edit);
          }
          await checkLaunch(look,b,role,step,false);
          if(!storage||storage!==await assessmentStorage(look,b))
            throw new Blocked('本批评估保存方式已变化，保留明细，未发起');
          const rows=await driver.prepareChange(role,step,()=>{
            if(!running())throw new Blocked('评估前任务已中断');
            if(checkpoint)throw new Blocked('原页评估已变化，不重新填报');
            if(storage==='mainForm'||b.pending)return;
            b.pending={role,label:'保存变更评估',objectId:b.vars.changeNewRecordId,control:'changeAssessment'};
            save();
          });
          if(checkpoint&&rows!==checkpoint.assessmentRows)throw new Blocked('原页评估行数已变化，不发起');
          if(storage==='mainForm'&&rows){
            deferredRows=rows;
            emit('变更评估 · '+rows+' 项随主表提交',before);
          }else if(b.pending?.control==='changeAssessment'){
            await checkAssessment(look,b,role,step,rows??0);
            if(executionAborted())return;
            delete b.pending;
            save();
          }else throw new Blocked('未确认本批评估编辑状态，不发起');
        }else await driver.prepareChange(role,step);
      }
      if(step.write==='submit'&&!sample&&!step.rejection){
        // Bind the actual object and publication before opening any picker.
        // A negative submission or standalone form does not opt in.
        const steps=current().steps;
        const next=steps.slice(b.stepIndex+1).find(s=>s.action==='workflow'||s.action!=='db'&&s.write==='submit');
        if(next?.action==='workflow'){
          const previous=steps.slice(0,b.stepIndex);
          const prior=previous.slice(previous.findLastIndex(s=>s.action==='workflow')+1)
            .filter((s):s is UiStep=>s.action==='selectMember');
          const actor=b.sessions[role];
          const nodes=Object.values(b.config.workflow[next.flow]?.nodes??{});
          if(dynamicApproval(b.config,next)&&(!nodes.length||nodes.some(n=>n.matrix))&&!b.vars[next.instance]){
            const picks=matrixPicks(b.config,next,b.sessions,b.plan.roles,prior.map(s=>resolveStep(s,b.vars)));
            const reviewer=!picks.size&&dynamicReviewer(b.config);
            const partner=reviewer&&b.sessions[reviewer];
            if(role!=='drafter'||!driver.flowMembers)
              throw new Blocked('动态审批矩阵需要起草人的专用表单');
            if(!picks.size&&(!reviewer||!b.plan.roles.includes(reviewer)||!partner||
              partner.orgName!==actor.orgName||partner.orgId&&partner.orgId!==b.config.look.orgId))
              throw new Blocked('动态审批矩阵需要同机构的本泳道复核账号');
            const reviewers=partner?partner.identity:picks;
            const source=direct?undefined:workflowEvidence(b,next,look);
            const launch=step.receipt==='changeLaunch';
            if(source&&!step.guards.some(g=>launch?g.component==='changeTitle'&&g.value===b.batch+'-新增':g.value===source.recordId))
              throw new Blocked('审批矩阵未绑定本批原单');
            const members=source?await source.members(reviewers,launch):editMembers(b,next,reviewers);
            stage('填写审批矩阵');
            let since=Date.now();
            try{
              const selected=await driver.flowMembers(role,members,step.guards,(item,field)=>{
                if(!running())throw new Blocked('选人期间任务已中断，未发起');
                emit('审批矩阵：'+field+' → '+item.value+'（已回读）',since);
                save(false);
                since=Date.now();
              });
              step.guards.push(...selected);
            }catch(error){
              // This is still before the submit journal and dispatch. Bind
              // only the original S01 tab, never a fresh form or a saved draft.
              if(error instanceof Blocked&&running()&&launch&&deferredRows&&b.task&&!b.pending&&!b.edit&&
                 /^S01(?:\.|$)/.test(current().id)&&driver.bindEdit&&driver.assertEdit&&driver.releaseEdit){
                b.edit=await driver.bindEdit('S01',b.batch+'-新增');
                b.matrixCheckpoint={step:b.stepIndex,recordId:b.vars.changeNewRecordId,
                  detailId:b.vars.changeNewDetailId,assessmentRows:deferredRows};
                save();
              }
              throw error;
            }
            stage('发起前校验');
          }
          const picks=approvalMatrix(b.config,role,actor.identity,next.flow,prior,actor.orgId);
          for(const explicit of prior.filter(s=>s.flow===next.flow)){
            const value=approvalMember(b.config,role,actor.identity,resolveStep(explicit,b.vars),actor.orgId);
            step.guards.push({component:explicit.component,value});
          }
          for(const pick of picks){
            await ui(role,{...pick,guards:[...step.guards]});
            step.guards.push({component:pick.component,value:pick.value!});
          }
        }
      }
      if(step.write==='submit'||step.write==='approve'){
        const controls=b.config.recipientControls[step.component];
        for(const component of controls??[]){
          const actual=await driver.execute(role,{action:'capture',component});
          if(!actual?.trim()||b.config.recipients.length&&actual.split(/[,，;；]/).some(id=>!b.config.recipients.includes(id.trim())))
            throw new Blocked('接收对象超出本批白名单：'+component);
          if(actual)step.guards.push({component,value:actual});
        }
      }
      if(!running())throw new Blocked('执行已中断');
    }
    if(observe && (step.write||step.action==='select'||step.action==='selectMember'||step.action==='fill'||step.action==='capture'))
      await observe(role,[step]);
    if(step.write==='submit'&&!step.rejection&&driver.checkSubmit){
      if(!running())throw new Blocked('批次暂停');
      if(phase!=='发起前校验')stage('发起前校验');
      await driver.checkSubmit(role,step);
      if(receipt)await receipt.recheck();
      if(recordLaunch)await look.check('rmsUnsubmitted',b.vars);
      stage('发起并核对回执');
    }
    if(!running())throw new Blocked('批次暂停');
    if(step.write){
      // A dialog, upload or server check can outlive the original form.
      if(b.edit){
        if(role!==b.edit.role||!driver.assertEdit)throw new Blocked('不能复核本批原编辑页，停止写入');
        await driver.assertEdit(b.edit);
        if(!running())throw new Blocked('批次暂停');
      }
      b.pending={role,label,...task,...(b.task||direct||recordLaunch||step.receipt==='savedRow'?
        {objectId:receipt?.objectId??task?.instanceId??step.guards![0].value,control:step.component}:{}),
        ...(deferredRows?{objectId:b.vars.changeNewRecordId,assessmentRows:deferredRows}:{})};
      save();
    }
    let dispatched=false;
    try{
      if(current().id==='B1.1.request'&&step.action==='assertChoices'&&driver.readChoices){
        // Capture the expanded list, including failures, before the two
        // remaining read-only cleanup steps (cancel and verify hidden).
        mkdirSync(dir,{recursive:true});
        const file='choices-'+b.caseIndex+'-'+b.stepIndex+'-'+b.events.length+'.png';
        const values=await driver.readChoices(role,step.component,path.join(dir,file));
        if(executionAborted())return;
        (b.choices??=[]).push({caseId:current().id,component:step.component,values,picture:file});
        emit(label,before);
        save();
        return;
      }
      const flow=current().steps[b.stepIndex];
      let signal=sample?.signal(step,task);
      if(receipt&&!step.rejection)signal=receipt.signal;
      if(recordLaunch)signal={lookup:async()=>!!(await look.check('rmsLaunchSignal',b.vars))?.applyInstance};
      if(step.receipt==='changeLaunch')signal=launchSignal(look,b,as,step);
      if(task?.taskKey&&flow.action==='workflow'){
        const evidence=workflowEvidence(b,flow,look);
        signal={lookup:async()=>!!await evidence.receipt(task.taskId)};
      }
      const result=await driver.execute(role,step,signal);
      if(executionAborted())return;
      if(step.action==='capture'){
        if(!step.saveAs||!result)throw new Blocked('没有取得业务键 '+step.component);
        assign(b.vars,step.saveAs,result);
      }
      const editStage=b.editStage??(opensNew&&current().id==='T02'?'S02':directPlan&&current().id==='T12'?'S05':undefined);
      if(editStage&&!b.edit&&role==='drafter'&&(editStage==='S08'?step.action==='capture'&&step.component==='applyKey':
          step.action==='assertValue'&&step.component==='fileCode')){
        if(!driver.bindEdit)throw new Blocked('执行器无法绑定本批原编辑页，禁止重开');
        b.edit=await driver.bindEdit(editStage,b.vars[editStage==='S08'?'recordId':'newFileCode']);
        save();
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
          if(receipt)await receipt.confirm();
          else await look.check(check,b.vars);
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
      if(step.receipt==='savedRow'){
        await bound(as);
        await confirmRow(b,role,step,driver,look);
      }else if(step.receipt==='directLaunch'&&receipt){
        await bound(as);
        await receipt.confirm();
        if(step.flow!=='change'&&b.edit){
          await driver.releaseEdit?.(b.edit);
          delete b.edit;
        }
        emit('capture:'+step.saveAs,before);
      }else if(recordLaunch){
        await bound(as);
        const until=Date.now()+b.config.browser.timeoutMs;
        let active=await look.check('rmsLaunchSignal',b.vars);
        while(!active&&running()&&Date.now()<until){
          await delay(300);
          active=await look.check('rmsLaunchSignal',b.vars);
        }
        if(!active?.taskId||!Object.values(b.sessions).some(s=>s.identity===active.assignee&&
          (!s.orgId||s.orgId===b.config.look.orgId)))
          throw new Blocked('记录申请未取得本批唯一授权待办，保留断点');
        const keys=await look.check('rmsLaunched',b.vars);
        if(!keys?.applyInstance||keys.recordId!==b.vars.recordId||keys.recordInstance!==keys.applyInstance||
           keys.applyInstance!==active.applyInstance)
          throw new Blocked('未核实本批记录申请、明细和发起实例，不重放');
        for(const [name,value] of Object.entries(keys))assign(b.vars,name,value);
        (b.receipts??=[]).push({at:new Date().toISOString(),role,control:step.component,objectId:keys.recordId,
          detail:'Look · 原申请与两条明细 · 流程 '+keys.applyInstance+' · 待办 '+active.taskId});
        if(b.edit)await driver.releaseEdit?.(b.edit);
        delete b.edit;
        emit('capture:applyInstance',before);
      }else if(step.receipt==='changeLaunch'){
        await bound(as);
        await checkLaunch(look,b,role,step,true);
        if(deferredRows)await checkAssessment(look,b,role,step,deferredRows);
        if(b.edit?.stage==='S01'){
          await driver.releaseEdit!(b.edit);
          delete b.edit;
          delete b.matrixCheckpoint;
        }
        emit('capture:changeNewInstance',before);
      }else if(step.receipt){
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
    if(directPlan)assign(b.vars,'loginAccount',b.sessions.drafter.identity);
    if(b.edit){
      if(!driver.assertEdit)throw new Blocked('不能复核本批原编辑页，不重新打开或发起');
      await driver.assertEdit(b.edit);
    }
    if(sample){
      const actor=b.sessions.drafter,orgId=actor.orgId??b.config.look.orgId;
      const flow=b.plan.parameters!.scenario==='dms.reissue'?'reissue':'recordApply';
      if(!sampleSelfReview(b.config,actor.identity,flow,orgId))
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
      let assertionStep:number|undefined;
      try{
        // Check the actual seed adapter and site binding before opening a
        // form. A failed lookup here must not leave saved child documents.
        if(!b.pending&&c.steps.slice(b.stepIndex).some(s=>s.action==='click'&&s.receipt==='changeLaunch')){
          storage=await watch(scope('核对变更评估保存方式'),()=>assessmentStorage(look,b));
        }
        while(b.stepIndex<c.steps.length&&running()){
          const step=c.steps[b.stepIndex],since=Date.now();
          stage(phaseOf(step));
          const action=step.action==='workflow'?step.flow:step.action==='db'?step.check:step.component;
          await watch(scope(step.action+':'+action,step),async()=>{
            if(step.action==='workflow'){
              const names={change:['changeNewInstance','changeRevisionInstance'],new:['newInstance'],revision:['revisionInstance'],
                recordApply:['applyInstance'],reissue:['reissueInstance']};
              if(!names[step.flow].includes(step.instance))throw new Blocked('流程实例与流程类型不匹配');
              if(!sample)await look.check(step.instance,b.vars);
              await advance({driver,batch:b,step,save,interrupted:()=>!running(),ui,verifyTask:sample?.verifyTask,
                phase:name=>{if(name!==phase)stage(name)}},look);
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
        if(c.id==='B1.1.request'&&driver.readChoices){
          const step=c.steps.find(s=>s.action==='assertChoices');
          if(!step||step.action!=='assertChoices'||!step.choices?.length)throw new Blocked('缺少记录类型判定基线');
          assertionStep=c.steps.indexOf(step)+1;
          const actual=b.choices?.findLast(row=>row.caseId===c.id&&row.component===step.component)?.values;
          if(!actual?.length)throw new Blocked('未取得本次记录类型选项');
          if(actual.length!==step.choices.length||step.choices.some((e,i)=>e.value!==actual[i].value||
            e.label!==actual[i].label||e.disabled!==undefined&&e.disabled!==actual[i].disabled))
            throw new AssertionFailure('记录申请信息类型选项、名称或顺序不符：'+actual.map(o=>o.value+'='+o.label).join('，'));
        }
        b.results.push({id:c.id,title:c.title,status:'PASSED',step:b.stepIndex,
          durationMs:Date.now()-started+(prior?.durationMs??0),
          screenshot:c.steps.some(s=>s.action==='workflow'||s.action==='db')?await picture('key'):undefined});
      }catch(e){
        if(!running()&&!b.pending)break;
        const step=assertionStep??b.stepIndex+1;
        const diagnostic=await diagnose({...scope('用例执行'),step},e);
        b.diagnostic=diagnostic;
        const status=e instanceof HangTimeout?'BLOCKED':e instanceof AssertionFailure&&(sample||b.task)?'FAILED':b.pending?'UNVERIFIED':e instanceof AssertionFailure?'FAILED':e instanceof Blocked?'BLOCKED':'UNVERIFIED';
        b.message=checkedError(e);
        b.results.push({id:c.id,title:c.title,step,status,message:b.message,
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
