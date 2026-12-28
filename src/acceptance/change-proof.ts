import { Blocked, type UiStep } from '../types.js';
import type { BrowserDriver } from '../browser/index.js';
import type { Batch, Look } from '../engine/model.js';
import { verifyDms } from './dms.js';
import type { Branch } from './contract.js';
import type { WriteSignal } from '../adapters/business.js';

/** T01 reuses the suite's operations. Do not advance past a click on the
 * strength of that click alone: each transition has its own independent proof. */
export async function changeWrite(driver:BrowserDriver,look:Look,b:Batch,role:string,step:UiStep){
  const objectId=b.pending?.objectId;
  if(!objectId||b.pending?.control!==step.component)throw new Blocked('未登记当前变更写入断点');
  const before=async(component:string)=>driver.marker(role,component);
  const assert=(test:UiStep)=>driver.execute(role,test);
  const id=step.component;
  let proof:()=>Promise<string>;
  let signal:WriteSignal|undefined;
  if(id==='addChangeDetail'||id==='addChangeChild'){
    const field=id==='addChangeDetail'?'changeType':'changeChildName';
    signal=await driver.changeDialog(role,field);
    proof=async()=>{
      await assert({action:'assertVisible',component:field});
      if(field==='changeChildName')await assert({action:'assertEmpty',component:field});
      return '已打开本次明细 · '+field;
    };
  }else if(id==='saveChangeChild'||id==='saveChangeDetail'){
    const child=id==='saveChangeChild';
    const component=child?'changeFormList':'changeDetailList';
    const name=child?objectId:b.batch+'-主记录';
    if((await before(component))?.includes(name))throw new Blocked('当前列表已有同名明细，禁止重复保存');
    signal=await driver.receiptSignal(role,component,name);
    proof=async()=>{
      await assert({action:'assertMessage',component,value:name});
      return component+' · '+name;
    };
  }else if(id==='saveChange'||id==='submitChange'){
    const component=id==='saveChange'?'changeRecordId':'submittedInstance';
    const prior=await before(component);
    signal=async()=>{
      const value=await before(component);
      return !!value&&value!==prior;
    };
    proof=async()=>{
      const value=await assert({action:'capture',component});
      if(!value||value===prior)throw new Blocked('未取得新的变更回执：'+component);
      if(id==='submitChange'){
        await look.check('changeNewInstance',{...b.vars,changeNewInstance:value});
      }
      return component+' · '+value;
    };
  }else throw new Blocked('变更写入没有对应的回执规则：'+id);
  if(b.status!=='RUNNING')throw new Blocked('任务已暂停，未派发写入');
  await driver.execute(role,step,signal);
  const start=Date.now();
  const detail=await proof();
  (b.metrics??={}).waitMs=(b.metrics.waitMs??0)+Date.now()-start;
  // The runner records savedRow only after its independent readback.
  if(step.receipt!=='savedRow')(b.receipts??=[]).push({role,objectId,control:id,detail,at:new Date().toISOString()});
}

export async function recordSwitch(driver:BrowserDriver,b:Batch,branch:Branch,role:string,step:UiStep){
  if(step.component!=='allow_extend_edit'||!['assertEmpty','assertValue'].includes(step.action))return;
  const type=await driver.execute(role,{component:'FormType',action:'capture'});
  const field=await driver.inspect(role,'allow_extend_edit');
  if(!type||field.value===undefined)throw new Blocked('没有取得开关原码和类型');
  const flag=field.valueKind==='label'&&field.value?
    await driver.execute(role,{component:'allow_extend_edit',action:'capture'}):field.value;
  if(typeof flag!=='string')throw new Blocked('开关状态不明确');
  const states=b.switchStates??=[];
  states.push({type,flag,visible:field.visible});
  if(states.length===5)verifyDms(branch,{selection:b.vars.changeNewDetailId,states});
}
