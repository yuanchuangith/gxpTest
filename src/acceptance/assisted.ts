import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { Blocked, type UiStep } from '../types.js';
import { allowsSelfReview, assertAccountAllowed } from '../config.js';
import { textGroup } from '../adapters/batch.js';
import { render } from '../engine/model.js';
import type { ReceiptWatch } from '../browser/receipt.js';
import { attemptDir } from './results.js';
import { count,taskPage } from './task-page.js';
import type { BatchStep, Command } from './native.js';
import type { Runtime } from './dedicated.js';
import type { Current, TaskState } from './state.js';
import type { Assignment } from './planner.js';

type BoundCommand=Extract<Command,{action:'beforeWrite'|'check'|'receipt'}>;
type Write=Extract<BatchStep,{action:'write'}>;
type Callbacks={
  authorize:(command:BoundCommand)=>Promise<unknown>;
  progress:(phase:string)=>void;
};
const sameSet=(a:string[],b:string[])=>a.length===b.length&&a.every(id=>b.includes(id))&&new Set(a).size===a.length;

/** Only a task can supply the identity, write journal, directory, and publication scope. */
export function assisted(runtime:Runtime,t:TaskState,c:Current,job:Assignment,callbacks:Callbacks){
  const {config}=runtime;
  const context=c.context!,role=context.role;
  const bound={context,taskId:t.id,runId:c.runId};
  const page=taskPage(runtime,t,c,role);
  const {driver}=page;
  const dir=attemptDir(t,c.runId);
  mkdirSync(dir,{recursive:true});
  const read=(components:string[])=>driver.readForm(role,components);
  // Only ordinary form values may consume verified outputs. Keep object IDs,
  // approval members, guards, recipients and receipt assertions literal.
  const fieldValue=(value:string)=>c.seedValues?render(value,c.seedValues):value;
  const observe=(names:string[])=>page.locate(names.map(component=>({action:'capture',component})));
  let members:Awaited<ReturnType<typeof read>>={};
  async function matrix(steps:BatchStep[]){
    const names:string[]=[];
    const authorized=[context.identity,...Object.values(config.browser.roles).map(r=>r.identity),...config.recipients];
    for(const step of steps){
      if(step.action!=='selectMember')break;
      assertAccountAllowed(config.automation,step.value,'审批选人');
      if(!authorized.includes(step.value)||step.value.startsWith('@'))throw new Blocked('选择对象不在测试账号或接收范围');
      if(names.includes(step.component))throw new Blocked('同一个审批节点不能重复选人');
      names.push(step.component);
    }
    await observe(names);
    members=await read(names);
  }
  const available=()=>{
    if(t.status!=='RUNNING')throw new Blocked('任务已请求暂停或停止');
  };

  async function recover(existing?:ReceiptWatch){
    const pending=c.pending,proof=c.proof;
    if(!pending||!proof||pending.role!==role||pending.identity!==context.identity)
      throw new Blocked('没有可由本角色核对的原写入回执');
    const watch=existing??await driver.watchReceipt(role);
    const start=Date.now(),deadline=start+config.browser.timeoutMs;
    try{
      do{
        await watch.wait(driver.session(role));
        const [value,owner]=await watch.wait(Promise.all([driver.receiptValue(role,proof.component),
          driver.receiptValue(role,proof.objectComponent)]));
        if(value&&value!==proof.before&&owner===pending.objectId&&(!proof.expected||value===proof.expected)){
          if(value.length>160)throw new Blocked('回执不是单个业务字段');
          await callbacks.authorize({action:'receipt',...bound,checkpointId:pending.id,
            receiptId:pending.id+':'+proof.component,result:'committed',detail:proof.component+'：'+value});
          return {operation:pending.operation,objectId:pending.objectId,receipt:value};
        }
        if(Date.now()>=deadline)break;
        await watch.wait(delay(Math.min(80,Math.max(1,deadline-Date.now()))));
      }while(true);
      throw new Blocked('未取得同一单据的新回执，请核对原单，禁止重放');
    }finally{
      if(!existing)await watch.close();
      count(t,'waitMs',Date.now()-start);
    }
  }

  async function write(s:Write){
    if(!job.branch.writes.includes(s.operation))throw new Blocked('未授权的分支写入');
    if(c.id==='B2.switch')throw new Blocked('本分支由 runPlan 连续执行 T01–T04');
    if(c.receipts.some(r=>r.objectId===s.objectId&&r.control===s.component&&r.taskNumber===s.taskNumber))
      throw new Blocked('该对象已有对应回执，禁止重复点击');
    const guards=[...s.guards];
    const owner=guards.find(g=>g.value===s.objectId&&
      (config.browser.components[g.component]?.kind==='recordKey'||/(id|code|instance|recordKey)$/i.test(g.component)));
    if(!owner||s.receipt.component===s.receipt.objectComponent||guards.some(g=>g.component===s.receipt.component))
      throw new Blocked('需要本单唯一归属条件和独立的回执字段');
    await observe([owner.component]);
    if(await driver.receiptValue(role,owner.component)!==s.objectId)
      throw new Blocked('需核对当前页面上的只读业务键');
    if(s.effect==='approve'||s.effect==='return'){
      if(!/审批|办理|受控变更|发起至|退回|办结|同意|生效|培训|QA确认/.test(s.operation))
        throw new Blocked('本项业务操作不含审批授权');
      const flow=s.flow&&config.workflow[s.flow];
      const node=s.node&&flow&&Object.hasOwn(flow.nodes,s.node)&&flow.nodes[s.node];
      if(!node||!node.roles.includes(role)||!s.taskNumber||
          s.component!==(s.effect==='approve'?node.agree:node.sendBack))
        throw new Blocked('审批角色、节点或操作不在本次批准的流程内');
      if(context.identity===t.identities.drafter?.identity&&!allowsSelfReview(config.automation,context.identity))
        throw new Blocked('当前账号没有自审授权');
      if(!guards.some(g=>g.component==='taskInstance'&&g.value===s.objectId))
        throw new Blocked('审批必须绑定当前流程实例');
      if(await driver.receiptValue(role,'taskInstance')!==s.objectId)
        throw new Blocked('审批流程实例归属不符');
      guards.push({component:'taskId',value:s.taskNumber},{component:'taskAssignee',value:context.identity},
        {component:'taskNode',value:s.node!});
      const names=new Set<string>();
      for(const field of node.fields){
        if(field.action==='fill'||field.action==='select')names.add(field.component);
        else if(field.action==='assertValue'||field.action==='assertReadOnly'){
          await observe([field.component]);
          await driver.execute(role,{...field,guards});
        }
      }
      if(node.opinion)names.add(node.opinion);
      if(names.size){
        await observe([...names]);
        const fields=await read([...names]);
        for(const name of names){
          const field=fields[name];
          if(!field.required)continue;
          if(!field.value?.trim())throw new Blocked('请先填写必填审批字段：'+name);
          guards.push({component:name,value:field.value});
        }
      }
      if(node.preview)await driver.execute(role,{action:'preview',component:node.preview,guards});
      for(const component of node.readOnly)await driver.execute(role,{action:'assertReadOnly',component,guards});
    }else if(s.node||s.taskNumber)throw new Blocked('待办只能按审批流程处理');
    const recipients=config.recipientControls[s.component]??[];
    if(config.recipients.length&&s.recipients.some(id=>!config.recipients.includes(id)))
      throw new Blocked('接收对象超出批准范围');
    const actual:string[]=[];
    for(const component of recipients){
      const value=await driver.execute(role,{action:'capture',component});
      if(!value)throw new Blocked('没有取得实际接收对象');
      guards.push({component,value});
      actual.push(...value.split(/[,，;；]/).map(id=>id.trim()));
    }
    if(recipients.length&&!sameSet(s.recipients,[...new Set(actual)]))
      throw new Blocked('实际接收对象与本次授权不一致');
    await observe(guards.map(g=>g.component));
    const step:UiStep={action:'click',component:s.component,write:s.effect,guards};
    await page.writeTarget(step,s.objectId);
    const state=await read(guards.map(g=>g.component));
    if(guards.some(g=>state[g.component].value!==g.value))throw new Blocked('业务单据、待办或接收对象已变化');
    const before=await driver.receiptValue(role,s.receipt.component);
    if(before&&s.receipt.expected===before)throw new Blocked('回执已存在，不能重复提交');
    const signal=s.receipt.expected||!before?
      await driver.receiptSignal(role,s.receipt.component,s.receipt.expected??/\S/):undefined;
    available();
    c.proof={...s.receipt,before};
    try{
      await callbacks.authorize({action:'beforeWrite',...bound,operation:s.operation,objectId:s.objectId,
        control:s.component,effect:s.effect,flow:s.flow,recipients:s.recipients,taskNumber:s.taskNumber,node:s.node});
    }catch(error){if(!c.pending)delete c.proof;throw error}
    const watch=await driver.watchReceipt(role,step);
    try{
      await driver.execute(role,step,signal,watch);
      return await recover(watch);
    }finally{await watch.close()}
  }

  async function collect(entries:Extract<BatchStep,{action:'collectOptions'}>['entries']){
    if(c.id!=='B1.1.options')throw new Blocked('当前分支不是六入口核对');
    const seen=new Set(entries.map(e=>JSON.stringify([e.page,e.openForm,e.component])));
    if(seen.size!==6)throw new Blocked('六个入口不能共用同一页面、弹窗和控件');
    const saved=c.optionEntries??=[];
    for(const entry of entries){
      const prior=saved.find(e=>e.entry===entry.entry);
      if(prior){
        if(prior.page!==entry.page||prior.component!==entry.component||prior.openForm!==entry.openForm||
           prior.baselineCodes.join()!==entry.baselineCodes.join())throw new Blocked('已取证的入口或原筛选基线不一致');
        continue;
      }
      available();
      callbacks.progress('采集下拉 · '+entry.entry+' ('+saved.length+'/6)');
      await page.open(entry.page);
      const close=entry.openForm?await driver.openBlank(role,entry.openForm):undefined;
      try{
        await observe([entry.component]);
        const picture=entry.entry+'-'+randomUUID()+'.png';
        const rows=await driver.readChoices(role,entry.component,path.join(dir,picture));
        saved.push({...entry,options:rows.map(o=>[o.value,o.label]),disabled:rows.map(o=>o.disabled),picture});
        callbacks.progress('已采集 · '+entry.entry+' ('+saved.length+'/6)');
      }finally{await close?.()}
    }
    return {entries:saved};
  }

  async function execute(step:Exclude<BatchStep,{action:'finish'|'runPlan'}>):Promise<unknown>{
    available();
    if(c.pending&&!['recover','check','readForm','picture','discover'].includes(step.action))
      throw new Blocked('存在待核写入，仅可读取原单或 recover');
    switch(step.action){
      case 'open':await page.open(step.page);return {page:step.page};
      case 'discover':return page.discover(step.page);
      case 'readForm':await observe(step.components);return read(step.components);
      case 'fillBatch':{
        const names=Object.keys(step.values);
        const fields=names.map((component):UiStep=>({action:'fill',component,value:fieldValue(step.values[component])}));
        await page.locate(fields);
        const before=await read(names);
        const changed=fields.filter(f=>before[f.component].value!==f.value);
        for(let i=0;i<changed.length;){
          const group=textGroup(changed,i,page.components);
          if(!group.length)throw new Blocked('仅允许独立文本字段：'+changed[i].component);
          available();
          await driver.executeBatch(role,group);
          i+=group.length;
        }
        return {filled:changed.length,fields:await read(names)};
      }
      case 'selectMember':case 'select':{
        const {component}=step;
        await page.locate([step]);
        const member=step.action==='selectMember'||page.components[component]?.kind==='member';
        const value=member?step.value:fieldValue(step.value);
        if(step.action==='select'&&member)
          assertAccountAllowed(config.automation,value,'审批选人');
        const before=step.action==='selectMember'?members[component]:(await read([component]))[component];
        if(step.action==='selectMember'){
          if(before.value&&before.value!==value&&!/^(请选择|选择人员|请选择人员)$/.test(before.value)){
            const selected=before.value.match(/[（(]([^()（）]+)[）)](?:\s*\(主\))?$/)?.[1];
            if(selected!==value)throw new Blocked('审批矩阵已有其他选人，不覆盖：'+component);
            return {value:before.value,skipped:true};
          }
          if(before.value!==value)await driver.assertMemberControl(role,component);
        }
        if(before.value===value)return {value,skipped:true};
        await driver.execute(role,{...step,value});
        return (await read([component]))[component];
      }
      case 'readOptions':{
        await observe([step.component]);
        const picture=step.picture?'options-'+randomUUID()+'.png':undefined;
        return {rows:await driver.readChoices(role,step.component,picture&&path.join(dir,picture)),picture};
      }
      case 'picture':{
        const picture=randomUUID()+'.png';
        await driver.screenshot(role,path.join(dir,picture));return {picture};
      }
      case 'wait':{
        await observe([step.component]);
        const start=Date.now();
        try{await driver.execute(role,{action:step.value===undefined?'assertVisible':'assertValue',
          component:step.component,value:step.value===undefined?undefined:fieldValue(step.value)})}finally{count(t,'waitMs',Date.now()-start)}
        return {ready:true};
      }
      case 'check':return callbacks.authorize({...step,...bound});
      case 'write':return write(step);
      case 'recover':return recover();
      case 'collectOptions':return collect(step.entries);
    }
  }
  return {execute,matrix,learn:page.learn};
}
