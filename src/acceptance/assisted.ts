import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { Blocked, type UiStep } from '../types.js';
import { accountKey, approvalMember, assertAccountAllowed, canSelfReview } from '../config.js';
import { textGroup } from '../adapters/batch.js';
import { alreadySelected } from '../adapters/business.js';
import { render } from '../engine/model.js';
import { approvalMatrix, fixedOpinion } from '../workflow/calibration.js';
import type { ReceiptWatch } from '../browser/receipt.js';
import { attemptDir } from './results.js';
import { count,taskPage } from './task-page.js';
import { recordRequestControls } from './calibration.js';
import { duplicateWrite, isDraftControl, mayFillMatrix, type BatchStep, type Command } from './native.js';
import { afterDb, beforeDb } from './db-receipt.js';
import { activeEdit, currentAttempt } from './state.js';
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
  const targets=new Map<string,string>();
  const selected=new Map<string,string>();
  const explicit=new Set<string>();
  async function matrix(steps:BatchStep[]){
    targets.clear();
    selected.clear();
    const authorized=[context.identity,...Object.values(config.browser.roles).map(r=>r.identity),...config.recipients];
    for(const step of steps){
      if(step.action!=='selectMember')break;
      const value=approvalMember(config,role,context.identity,step,context.orgId);
      assertAccountAllowed(config.automation,value,'审批选人');
      if(!authorized.includes(value)||value.startsWith('@'))throw new Blocked('选择对象不在测试账号或接收范围');
      if(targets.has(step.component))throw new Blocked('同一个审批节点不能重复选人');
      targets.set(step.component,value);
    }
    const names=[...targets.keys()];
    await observe(names);
    const members=await read(names);
    for(const [component,id] of targets){
      const current=members[component].value;
      if(current&&alreadySelected(current,id,component))selected.set(component,current);
    }
  }
  const available=()=>{
    if(t.status!=='RUNNING')throw new Blocked('任务已请求暂停或停止');
  };

  function editor(){
    const edit=activeEdit(t,c);
    return edit&&c.seedValues?{edit,values:c.seedValues}:undefined;
  }

  async function verifyPrefill(objectId:string){
    const key=JSON.stringify([config.look.projectId,config.look.appId,context.orgId,objectId]);
    if(runtime.store.find('pending-write',key))throw new Blocked('此业务对象仍有待核写入，禁止重放');
    const pins=c.pins;
    if(!pins?.length)throw new Blocked('未绑定当前发布动作，禁止自动填写审批字段');
    const look=await runtime.look();
    await look.verifyScope();
    const current=await look.verifyPublication(pins.map(p=>p.code),'current_published');
    if(!isDeepStrictEqual(current,pins))throw new Blocked('当前发布动作已变化，禁止自动填写审批字段');
    available();
  }

  async function recover(existing?:ReceiptWatch){
    const pending=c.pending,proof=c.proof;
    if(!pending||!proof||pending.role!==role||pending.identity!==context.identity)
      throw new Blocked('没有可由本角色核对的原写入回执');
    const watch=existing??await driver.watchReceipt(role);
    const start=Date.now(),deadline=start+config.browser.timeoutMs;
    try{
      do{
        await watch.wait(driver.session(role));
        if(proof.mode==='db'){
          const look=await runtime.look();
          const observed=await watch.wait(afterDb(look,context,pending,proof,editor()));
          if(observed){
            if(proof.before.status==='editing'){
              const source=editor();
              if(!source)throw new Blocked('未取得原编辑页绑定，保留断点');
              if(proof.expected==='rejected'){
                if(!proof.rejected)throw new Blocked('缺少本次拦截证据，禁止再次提交');
                await driver.assertEdit(source.edit);
                await look.check('dms.b6.directRejected',{...source.values,loginAccount:context.identity});
              }else{
                if(!observed.assignee||!observed.instance||!observed.taskId)throw new Blocked('缺少原流程的目标待办');
                assertAccountAllowed(config.automation,observed.assignee,'本单待办');
                const accounts=Object.values(config.browser.roles).map(r=>accountKey(r.identity));
                if(!accounts.includes(accountKey(observed.assignee)))throw new Blocked('发起后待办不在本泳道');
                const flow=pending.flow!;
                const check=flow==='new'?'newLaunched':proof.correction?'revisionCorrectedLaunched':'revisionOriginalLaunched';
                const keys=await watch.wait(look.check(check,{...source.values,loginAccount:context.identity,
                  ...(proof.correction?{correctedFileVerId:proof.correction.to}:{}),
                  batch:source.edit.value.slice(4,-2),[flow+'RecordId']:observed.targetId!,[flow+'Instance']:observed.instance}));
                if(!keys?.[flow+'ChildYId']||!keys[flow+'ChildNId']||keys[flow+'ChildYId']===keys[flow+'ChildNId'])
                  throw new Blocked('发起后未核实本批甲乙明细，保留原回执');
                if(proof.correction)observed.otherVersion=keys.revisionChildYFileVerId;
              }
            }
            const launched=proof.before.status==='editing'&&observed.instance&&activeEdit(t,c);
            proof.after=observed;
            await callbacks.authorize({action:'receipt',...bound,checkpointId:pending.id,receiptId:pending.id+':db',
              result:proof.expected==='rejected'?'rejected':'committed',
              detail:proof.rejected?.notice??'Look：'+proof.before.status+' → '+observed.status+'，主键 '+observed.targetId});
            if(launched)await driver.releaseEdit(launched);
            return {operation:pending.operation,objectId:pending.objectId,receipt:observed,...proof.rejected};
          }
          if(Date.now()>=deadline)break;
          await watch.wait(delay(Math.min(250,Math.max(1,deadline-Date.now()))));
          continue;
        }
        const [value,owner]:[string|undefined,string|undefined]=await watch.wait(Promise.all([driver.receiptValue(role,proof.component),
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

  async function checkpoint(s:Write,proof:NonNullable<Current['proof']>){
    available();
    c.proof=proof;
    try{
      await callbacks.authorize({action:'beforeWrite',...bound,operation:s.operation,objectId:s.objectId,
        control:s.component,effect:s.effect,flow:s.flow,recipients:s.recipients,taskNumber:s.taskNumber,node:s.node});
    }catch(error){if(!c.pending)delete c.proof;throw error}
  }

  async function write(s:Write){
    if(!job.branch.writes.includes(s.operation))throw new Blocked('未授权的分支写入');
    if(t.draftTests===false&&(isDraftControl(s.component)||s.receipt.mode==='db'&&s.receipt.expected==='draft'))
      throw new Blocked('未要求草稿专项，不能写入主单草稿');
    if(c.id==='B2.switch')throw new Blocked('本分支由 runPlan 连续执行 '+(job.seedTarget?.chain?'T02–T04':'T01–T04'));
    const fillMatrix=mayFillMatrix(job.branch,{...s,control:s.component});
    if(duplicateWrite(c,s))
      throw new Blocked('该对象已有对应回执，禁止重复点击');
    const source=editor();
    const rejection=s.receipt.mode==='db'&&s.receipt.expected==='rejected';
    if(activeEdit(t,c)&&!source)throw new Blocked('编辑页缺少已核实的来源参数，不能继续写入');
    if(source){
      const {edit}=source;
      if(role!==edit.role)throw new Blocked('原编辑页不可换号');
      await driver.assertEdit(edit);
      if(s.effect==='submit'){
        const expected=edit.stage==='S02'?'new':'revision';
        if(edit.stage==='S08'||c.id.startsWith('C3.')||s.flow!==expected||s.objectId!==edit.value||
          s.receipt.mode!=='db'||!s.guards.some(g=>g.component===edit.component&&g.value===edit.value))
          throw new Blocked('原编辑页不允许此次发起，须绑定原业务键和独立核库回执');
        if(!rejection&&!t.seedScope?.stages.includes(expected==='new'?'S03':'S06'))
          throw new Blocked('仅授权编辑阶段，不能发起流程');
        if(c.id==='B6.child'){
          const prior=c.receipts.find(r=>r.operation==='尝试提交'&&r.objectId===s.objectId);
          if(!prior&&!rejection||prior&&(prior.result!=='rejected'||!prior.database?.rejected||rejection||
             s.operation!=='更新目标正文并复验'))
            throw new Blocked('B6 必须先观察本行升版拦截并核实流程未推进，再更新目标复验');
        }
      }
    }
    if(s.receipt.mode==='db'&&!config.isolated)throw new Blocked('核库回执仅适用于隔离测试环境');
    if(s.effect==='copy'){
      if(!s.sourceIds?.length||role!==job.branch.role||!c.pins?.some(p=>p.code==='Bk9ry46I')||
         !['E4.1.copy','E4.2.mixed'].includes(c.id)||s.operation!==job.branch.writes[0])
        throw new Blocked('仅可按原申请人和已选明细进行本次复制，空选或无合法样本不派发');
      const watch=await driver.watchReceipt(role);
      try{
        await driver.recordCopy(role,s.sourceIds,async()=>{
          const proof=await beforeDb(await runtime.look(),context,c.id,s);
          await checkpoint(s,proof);
        });
        return await recover(watch);
      }finally{await watch.close()}
    }
    if(job.branch.itemId==='E4.1'||job.branch.itemId==='E4.2')
      throw new Blocked('申请记录复制只能通过已核实的复制入口，不允许发起或改写');
    const dom=s.receipt.mode==='db'?undefined:s.receipt;
    const guards=[...s.guards];
    const defaults:UiStep[]=[];
    const owner=guards.find(g=>g.value===s.objectId&&
      (config.browser.components[g.component]?.kind==='recordKey'||/(id|code|instance|recordKey)$/i.test(g.component)));
    if(!owner||dom&&(dom.component===dom.objectComponent||guards.some(g=>g.component===dom.component)))
      throw new Blocked('需要本单唯一归属条件和独立的回执字段');
    await observe([owner.component]);
    if(await driver.receiptValue(role,owner.component)!==s.objectId)
      throw new Blocked('需核对当前页面上的只读业务键');
    if(s.effect==='approve'||s.effect==='return'){
      if(!/审批|办理|受控变更|发起至|退回|办结|同意|生效|培训|QA确认/.test(s.operation))
        throw new Blocked('本项业务操作不含审批授权');
      const flow=s.flow&&config.workflow[s.flow];
      const node=s.node&&flow&&Object.hasOwn(flow.nodes,s.node)&&flow.nodes[s.node];
      if(!flow||!node||!node.roles.includes(role)||!s.taskNumber||
          s.component!==(s.effect==='approve'?node.agree:node.sendBack))
        throw new Blocked('审批角色、节点或操作不在本次批准的流程内');
      const returning=s.effect==='return';
      const expected=returning?flow.returnResult||'退回':flow.approveResult||'同意';
      const opposite=returning?flow.approveResult||'同意':flow.returnResult||'退回';
      if(expected===opposite||(dom?dom.expected!==expected||dom.objectComponent!=='taskInstance'||
          dom.component===node.opinion||node.fields.some(f=>f.component===dom.component):
          returning||s.receipt.expected!=='approved'))
        throw new Blocked('审批须核对同一实例的独立操作结果：'+expected);
      const maker=(c.identities??t.identities).drafter?.identity??config.browser.roles.drafter?.identity;
      if((role==='drafter'||maker&&accountKey(context.identity)===accountKey(maker))&&
          !canSelfReview(config,role,context.identity,s.flow!,s.node!,context.orgId))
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
          if(field.value?.trim()){
            if(field.required||name===node.opinion)guards.push({component:name,value:field.value});
            continue;
          }
          const configured=node.fields.find(f=>f.component===name&&(f.action==='select'||f.action==='fill'));
          const value=configured?.value?.trim()|| (name===node.opinion?fixedOpinion(returning):undefined);
          if(value&&!value.includes('{{'))defaults.push({action:configured?.action??'fill',component:name,value});
          else if(field.required)throw new Blocked('请先填写必填审批字段：'+name);
        }
      }
      if(node.preview)await driver.execute(role,{action:'preview',component:node.preview,guards});
      for(const component of node.readOnly)await driver.execute(role,{action:'assertReadOnly',component,guards});
    }else if(s.node||s.taskNumber)throw new Blocked('待办只能按审批流程处理');
    const picks=role==='drafter'&&s.flow&&fillMatrix
      ?approvalMatrix(config,role,context.identity,s.flow,config.extraFields[s.component]??[],context.orgId)
        .filter(p=>!explicit.has(p.component)&&!guards.some(g=>g.component===p.component)):[];
    const recipients=config.recipientControls[s.component]??[];
    if(config.recipients.length&&s.recipients.some(id=>!config.recipients.includes(id)))
      throw new Blocked('接收对象超出批准范围');
    const actual:string[]=[];
    for(const component of recipients){
      const pick=picks.find(p=>p.component===component);
      if(pick){actual.push(pick.value!);continue}
      const value=await driver.execute(role,{action:'capture',component});
      if(!value)throw new Blocked('没有取得实际接收对象');
      guards.push({component,value});
      actual.push(...value.split(/[,，;；]/).map(id=>id.trim()));
    }
    if(recipients.length&&!sameSet(s.recipients,[...new Set(actual)]))
      throw new Blocked('实际接收对象与本次授权不一致');
    if(dom&&[...guards,...picks,...defaults].some(f=>f.component===dom.component))
      throw new Blocked('目标保护字段或审批输入不能用作写入回执');
    await observe(guards.map(g=>g.component));
    const step:UiStep={action:'click',component:s.component,write:s.effect,guards};
    await page.writeTarget(step,s.objectId);
    const state=await read(guards.map(g=>g.component));
    if(guards.some(g=>state[g.component].value!==g.value))throw new Blocked('业务单据、待办或接收对象已变化');
    const before=dom?await driver.receiptValue(role,dom.component):undefined;
    if(before&&dom?.expected===before)throw new Blocked('回执已存在，不能重复提交');
    const database=!dom?await beforeDb(await runtime.look(),context,c.id,s,source):undefined;
    if(database?.correction&&await driver.receiptValue(role,'childFileVerId')!==database.correction.to)
      throw new Blocked('无法独立核实乙行的新版本，不再提交');
    if(source&&step.write==='submit'&&!rejection){
      await driver.execute(role,{action:'preview',component:'previewMain',guards});
      await driver.assertEdit(source.edit);
    }
    if(picks.length||defaults.length)await verifyPrefill(s.objectId);
    if(picks.length){
      await page.locate(picks);
      const fields=await read(picks.map(p=>p.component));
      const empty=new Set<string>();
      // Inspect every slot before opening even the first picker.
      for(const pick of picks){
        await driver.assertMemberControl(role,pick.component);
        if(!alreadySelected(fields[pick.component].value??'',pick.value!,pick.component))empty.add(pick.component);
      }
      for(const pick of picks){
        available();
        if(empty.has(pick.component))await driver.execute(role,{...pick,guards:[...guards]});
        const value=(await read([pick.component]))[pick.component].value;
        if(!value||!alreadySelected(value,pick.value!,pick.component))throw new Blocked('审批选人回读不符：'+pick.component);
        guards.push({component:pick.component,value});
      }
    }
    for(const field of defaults){
      available();
      await driver.execute(role,{...field,guards:[...guards]});
      await driver.execute(role,{...field,action:'assertValue',guards:[...guards]});
      guards.push({component:field.component,value:field.value!});
    }
    if(picks.length||defaults.length){
      const changed=dom?await driver.receiptValue(role,dom.component)!==before:
        !isDeepStrictEqual(database,await beforeDb(await runtime.look(),context,c.id,s,source));
      if(changed)throw new Blocked('填写期间回执已变化，禁止发起');
    }
    if(rejection){
      const target=source?.values.newChildNCode;
      if(!source||!target||!database||c.id!=='B6.child'||step.component!=='submitRevision'||step.write!=='submit')
        throw new Blocked('未锁定 B6 乙行的预期升版拦截');
      await driver.assertEdit(source.edit);
      step.rejection={component:'validationMessage',contains:[target],check:'dms.b6.directRejected'};
      await checkpoint(s,database);
      const notice=await driver.execute(role,step);
      if(!notice||!notice.includes(target)||!/升版|更新|版本/.test(notice))
        throw new Blocked('未取得本次指向乙行的升版提示，先核查原单，禁止重发');
      const picture='rejected-'+randomUUID()+'.png';
      await driver.screenshot(role,path.join(dir,picture));
      database.rejected={notice,picture};
      return recover();
    }
    if(step.write==='submit')await driver.checkSubmit(role,step);
    if(source&&step.write==='submit'){
      await driver.assertEdit(source.edit);
      if(!isDeepStrictEqual(database,await beforeDb(await runtime.look(),context,c.id,s,source)))
        throw new Blocked('原编辑页来源变化，不发起');
    }
    await checkpoint(s,database??{...dom!,before});
    const pending=c.pending;
    const signal=dom?async()=>{
      const value=await driver.receiptValue(role,dom.component);
      return !!value&&value!==before&&(!dom.expected||value===dom.expected);
    }:database&&pending?{lookup:async()=>!!await afterDb(await runtime.look(),context,pending,database,source)}:undefined;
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
    const edit=activeEdit(t,c);
    if(t.draftTests===false&&('page' in step&&isDraftControl(step.page)||step.action==='click'&&isDraftControl(step.label)))
      throw new Blocked('未要求草稿专项，不进入草稿列表或暂存主单');
    if(edit&&(step.action==='open'||step.action==='click'||step.action==='discover')&&step.page!==edit.page)
      throw new Blocked('只能继续当前原编辑页：'+edit.page+'，不能换页或重新建单');
    switch(step.action){
      case 'open':
        if(edit){
          await driver.assertEdit(edit);
          return {page:step.page,retained:true};
        }
        await page.open(step.page);
        c.page=step.page;
        return {page:step.page};
      case 'inspectCopy':{
        if(role!==job.branch.role||!['E4.1','E4.2'].includes(job.branch.itemId))
          throw new Blocked('只在申请记录复制用例核对入口');
        const picture='copy-entry-'+randomUUID()+'.png';
        return {...await driver.inspectRecordCopy(role,path.join(dir,picture)),picture};
      }
      case 'discover':{
        const meta=await page.discover(step.page);
        c.page=step.page;
        return meta;
      }
      case 'click':{
        await driver.ordinaryButton(role,step.page,step.label);
        return {page:step.page,label:step.label};
      }
      case 'readForm':await observe(step.components);return read(step.components);
      case 'fillBatch':{
        const names=Object.keys(step.values);
        for(const k of names)explicit.add(k);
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
        explicit.add(component);
        await page.locate([step]);
        let value:string;
        if(step.action==='selectMember'){
          if(selected.has(component))return {value:selected.get(component),skipped:true};
          value=targets.get(component)!;
          await driver.assertMemberControl(role,component);
        }else{
          const member=page.components[component]?.kind==='member';
          value=member?step.value:fieldValue(step.value);
          if(member)assertAccountAllowed(config.automation,value,'审批选人');
          if((await read([component]))[component].value===value)return {value,skipped:true};
        }
        await driver.execute(role,{...step,value});
        return (await read([component]))[component];
      }
      case 'readOptions':{
        const application=['B1.1.request','B1.4.templates'].includes(c.id)&&step.component==='form_type_id';
        if(step.openForm){
          if(!application||step.openForm!=='recordInfoAdd'||!runtime.maps)
            throw new Blocked('仅允许在记录申请信息列表打开本次空白新增，读取记录类型');
          recordRequestControls(page.components,runtime.maps);
        }
        const evidence=application&&(!!step.openForm||await driver.retainOpenPicker(role,'jilushenqingxinxixinzeng'));
        const picture=step.picture||evidence?'options-'+randomUUID()+'.png':undefined;
        const close=step.openForm?await driver.openBlank(role,step.openForm):undefined;
        try{
          if(!close)await observe([step.component]);
          const rows=await driver.readChoices(role,step.component,picture&&path.join(dir,picture));
          if(evidence&&picture)c.applicationTypes={rows,picture};
          return {rows,picture};
        }finally{await close?.()}
      }
      case 'picture':{
        const picture=randomUUID()+'.png';
        await driver.screenshot(role,path.join(dir,picture));return {picture};
      }
      case 'wait':{
        if(step.optional){
          if(/id$|code$|task|approv|review|status|owner|instance|receipt|audit|account|guard|result|recipient|allow_extend_edit|formtype|risklevel/i.test(step.component)||
             page.components[step.component]?.kind==='recordKey'||
             Object.values(config.recipientControls).some(fields=>fields.includes(step.component)))
            throw new Blocked('身份、业务键、审批、权限及回执检查不能降级为告警');
          await observe([step.component]);
          const start=Date.now(),deadline=start+config.browser.timeoutMs;
          try{
            do{
              available();
              await driver.session(role);
              const value=await driver.marker(role,step.component);
              if(value!==undefined&&(step.value===undefined||value===fieldValue(step.value)))return {ready:true};
              if(Date.now()>=deadline)break;
              await delay(Math.min(100,Math.max(1,deadline-Date.now())));
            }while(true);
          }finally{count(t,'waitMs',Date.now()-start)}
          const at=new Date().toISOString(),message='辅助只读观察未匹配：'+step.component;
          (currentAttempt(t,c)!.warnings??=[]).push({at,component:step.component,message});
          t.lines.push({at,caseId:c.id,name:message,ok:false});
          count(t,'observationWarnings');
          return {ready:false,warning:message};
        }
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
