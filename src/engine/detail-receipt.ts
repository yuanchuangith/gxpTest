import { Blocked, type UiStep } from '../types.js';
import { directReceipt } from '../integrations/direct-launch.js';
import { assign, resolveStep, type Batch, type Driver, type Look } from './model.js';

/** Keep the click pending through a separate read of the exact saved row.
 * In particular, an existing row name or a signature is not proof of a
 * changed value on a child which already appeared in the list. */
export async function confirmRow(b:Batch,role:string,step:UiStep,driver:Driver,look:Look){
  const control=step.component,guard=step.guards?.[0],key=guard?.value;
  if(!key||!guard||role!=='drafter'||b.pending?.control!==control||b.pending.objectId!==key)
    throw new Blocked('未锁定本批明细和保存断点');
  let objectId=key,detail:string;
  if(control==='saveRecord'){
    if(!b.edit||b.edit.stage!=='S08'||guard.component!=='recordDetailKey'||!driver.assertEdit)
      throw new Blocked('缺少原申请及待核明细');
    await driver.assertEdit(b.edit);
    const side=key===b.vars.recordDetailYId?'Y':key===b.vars.recordDetailNId?'N':undefined;
    if(!side)throw new Blocked('申请明细键与原申请不符');
    const values=await look.check(side==='Y'?'rmsSavedY':'rmsUnsubmitted',b.vars);
    if(!values||values['recordDetail'+side+'Id']!==key)throw new Blocked('未核实本次保存的打印明细');
    for(const [name,value] of Object.entries(values))assign(b.vars,name,value);
    detail='Look · 原申请明细 '+side+' 与打印设置';
  }else if(control==='saveChild'){
    const edit=b.edit;
    const revision=edit?.stage==='S05';
    const field=revision?'childCode':'childName';
    const expected=revision&&key===b.vars.newChildNCode?'Y':
      !revision&&key===b.batch+'-子记录Y'?'Y':!revision&&key===b.batch+'-子记录N'?'N':undefined;
    if(!edit||edit.stage==='S08'||!driver.assertEdit||guard.component!==field||!expected)
      throw new Blocked('缺少本批甲乙明细的唯一原页绑定');
    await driver.execute(role,{action:'assertHidden',component:'childEdit'});
    await driver.assertEdit(edit);
    await driver.execute(role,{action:'selectRow',component:revision?'revisionFormList':'formList',value:key});
    await driver.execute(role,{action:'click',component:'editChild'});
    await driver.execute(role,{action:'assertValue',component:field,value:key});
    await driver.execute(role,{action:'assertValue',component:'childEdit',value:expected});
    await driver.execute(role,{action:'click',component:'closeChild'});
    detail='原页回读 · 本行限制编辑 '+expected;
  }else if(control==='saveChangeChild'){
    if(guard.component!=='changeChildName'||![b.batch+'-子记录Y',b.batch+'-子记录N'].includes(key))
      throw new Blocked('变更子行名称不属于本批');
    await driver.execute(role,{action:'assertMessage',component:'changeFormList',value:key});
    detail='原变更明细 · 本批新增子记录';
  }else if(control==='saveChangeDetail'){
    const submit=b.plan.cases[b.caseIndex].steps.slice(b.stepIndex+1).find(s=>s.action==='click'&&s.receipt==='directLaunch');
    if(submit?.action!=='click'||submit.flow!=='change')throw new Blocked('变更明细缺少原批次来源');
    await directReceipt(look,b,role,resolveStep(submit,b.vars));
    objectId=submit.saveAs==='changeNewInstance'?b.vars.changeNewDetailId:b.vars.changeRevisionDetailId;
    detail='Look · 已核实变更明细及原单关联键';
  }else throw new Blocked('未登记的明细保存回执：'+control);
  (b.receipts??=[]).push({role,control,objectId,detail,at:new Date().toISOString()});
}
