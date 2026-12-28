import { AssertionFailure, Blocked, type Step, type UiStep } from '../types.js';
import { assign, type Approval, type Batch, type Look } from './model.js';
import type { SampleCheck } from '../integrations/samples.js';

export function phaseOf(s:Step) {
  if(s.action==='workflow')return '核对流程';
  if(s.action==='db')return s.check.endsWith('Baseline')?'检查样本基线':'办结核数';
  if(s.action==='open')return '打开申请页';
  if(s.action==='assertVisible')return '核对页面标识';
  if(s.action==='selectMember')return '填写审批矩阵';
  if(s.action==='pickRecord')return '选入业务对象';
  if(s.receipt==='submitted'||s.saveAs?.endsWith('Instance'))return '发起并核对回执';
  if(/distribution/i.test(s.component))return '保存分发单位';
  if(/record(Grid|Range|Purpose|Copies|Paper)|saveRecord/.test(s.component))return '编辑申请明细';
  return '填写基础字段';
}

export function sampleChecks(b:Batch,look:Look,emit:(name:string,since:number,outcome?:string)=>void) {
  const p=b.plan.parameters!;
  const instance=p.scenario==='dms.reissue'?'reissueInstance':'applyInstance';
  async function check(spec:SampleCheck) {
    const since=Date.now();
    const event='db:'+spec.template;
    const values:Record<string,number>={};
    let passed=false;
    try {
      if(!b.vars.sourceId || !b.vars.loginAccount || !look.assertDb)throw new Blocked('本批业务键、身份或 Look 断言缺失');
      const result=await look.assertDb(spec,b.vars,true);
      if(!result.passed)throw new AssertionFailure(spec.template+' 未通过');
      for(const [k,v] of Object.entries(result.extracted)){
        if(['dmsBaseline','rmsBaseline','rmsDetails'].includes(k))assign(b.vars,k,v);
        else if(k==='incident')assign(b.vars,instance,v);
        else if(/^\d+$/.test(v))values[k]=Number(v);
      }
      if(spec.template==='workflowReceipt'&&!result.extracted.incident)throw new Blocked('未取得流程实例回执');
      passed=true;
    }finally{
      (b.evidence??=[]).push({check:spec.template,at:new Date().toISOString(),passed,values});
      emit(event,since,passed?'ok':'interrupted');
    }
  }
  const base=()=>({sourceId:b.vars.sourceId,parameters:p});
  const workflowSpec=(stage:'submitted'|'task'|'completed',task?:Approval):SampleCheck=>({
    template:'workflowReceipt',stage,scenario:p.scenario,sourceId:b.vars.sourceId,
    account:b.vars.loginAccount,incident:b.vars[instance],taskId:task?.taskId,node:task?.node
  });
  async function database(key:string) {
    try{
      if(key==='reissueBaseline')return await check({template:'reissueInput',...base(),objectCount:0,inputCount:0});
      if(key==='recordBaseline')return await check({template:'recordApplyDetails',...base(),baseline:true});
    }catch(e){
      if(e instanceof AssertionFailure)throw new Blocked('样本前置不满足：'+e.message);
      throw e;
    }
    await check(workflowSpec('completed'));
    if(key==='reissueSettlement')return check({template:key,...base()});
    if(key==='recordApplyPages')return check({template:key,...base(),saved:3,batch:b.batch});
    throw new Blocked('未知样板核库步骤');
  }
  function receiptSpec(step:UiStep):SampleCheck {
    if(step.receipt==='submitted')return workflowSpec('submitted');
    if(step.receipt==='combination')return {template:'recordApplyDetails',...base()};
    if(!step.ordinal)throw new Blocked('缺少本批明细序号');
    if(step.receipt==='detail')return {template:'recordApplyPages',...base(),saved:step.ordinal,batch:b.batch};
    if(p.scenario!=='dms.reissue')throw new Blocked('回执不匹配');
    const adding=step.receipt==='objects';
    return {template:'reissueInput',...base(),objectCount:adding?step.ordinal:p.objects.length,
      inputCount:adding?0:step.ordinal};
  }
  function signal(step:UiStep,task?:Approval){
    if(!look.assertDb||step.action!=='click'||!step.write||(!task&&!step.receipt))return;
    const spec=task?workflowSpec('task',task):receiptSpec(step);
    const vars={...b.vars};
    return {lookup:async()=>{
      // A pending row can fail the assertion until the transaction commits.
      // Only check() records the final assertion and updates batch variables.
      try{return (await look.assertDb!(spec,vars,true)).passed}
      catch(error){if(error instanceof AssertionFailure)return false;throw error}
    }};
  }
  return {database,signal,receipt:(step:UiStep)=>check(receiptSpec(step)),verifyTask:(task:Approval)=>check(workflowSpec('task',task))};
}
