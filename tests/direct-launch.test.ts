import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { loadConfig, root } from '../src/config.js';
import { planDirect } from '../src/engine/direct-launch.js';
import { confirmRow } from '../src/engine/detail-receipt.js';
import type { Batch, Driver, Look } from '../src/engine/model.js';
import { runBatch } from '../src/engine/runner.js';
import type { EditBinding } from '../src/engine/seed-contract.js';
import { directReceipt, readEditLaunch } from '../src/integrations/direct-launch.js';
import { buildCases, neededVars } from '../src/plans/index.js';
import { Blocked, type UiStep } from '../src/types.js';

const databases:DatabaseSync[]=[];
afterEach(()=>{for(const db of databases.splice(0))db.close()});
const config=()=>loadConfig(join(root,'config/environments.example.json'));

it('固定套件仅删除主单暂存依赖，保留两次独立拦截、正文预览、原退回任务和完整下游业务键',async()=>{
  const cfg=config();
  const cases=await buildCases({suite:'dms-full',imports:[]});
  for(const c of cases)planDirect(c,cfg);
  const ui=cases.flatMap(c=>c.steps).filter((s):s is UiStep=>s.action!=='workflow'&&s.action!=='db');
  expect(ui.filter(s=>s.receipt==='directLaunch').map(s=>s.saveAs)).toEqual([
    'changeNewInstance','newInstance','changeRevisionInstance','revisionInstance']);
  expect(ui.flatMap(s=>s.rejection?[s.rejection.check]:[])).toEqual(['newNotLaunched','dms.b6.directRejected']);
  expect(ui.filter(s=>s.action==='preview')).toHaveLength(2);
  expect(ui.filter(s=>s.receipt==='savedRow').map(s=>s.component)).toEqual(['saveChangeChild','saveChangeChild',
    'saveChangeDetail','saveChild','saveChild','saveChangeDetail','saveChild']);
  expect(ui.map(s=>s.component)).toContain('returnedOpen');
  expect(ui.filter(s=>/^(saveChange|saveNew|saveRevision|draftList|draftTable|draftOpen)$/.test(s.component))).toEqual([]);
  expect(neededVars(cases).filter(name=>/Id$|Code$|Instance$/.test(name))).toEqual([]);
  expect(cases.find(c=>c.id==='T15')!.steps.filter(s=>s.action==='click'&&s.write==='submit')).toMatchObject([
    {receipt:'directLaunch'},{guards:[{component:'recordId',value:'{{revisionRecordId}}'}]}]);
});

it.each(['new','revision'] as const)('%s 变更先有明细后产生主单，核实原关联、审批任务和本次标题',async flow=>{
  const {look,db,batch}=fixture(flow);
  const revision=flow==='revision',prefix=revision?'changeRevision':'changeNew';
  const title=batch.batch+(revision?'-修订':'-新增');
  const submit:UiStep={action:'click',write:'submit',component:'submitChange',guards:[{component:'changeTitle',value:title}],
    receipt:'directLaunch',flow:'change',saveAs:prefix+'Instance'};
  batch.plan.cases[0].steps=[{action:'fill',component:'changeFileCode',value:'UAT-{{batch}}-M'},submit];
  db.exec('DELETE FROM gxp_dms_flow_document_change; DELETE FROM act_hi_procinst');
  delete batch.vars[prefix+'RecordId'];delete batch.vars[prefix+'Instance'];delete batch.vars[prefix+'DetailId'];
  const receipt=await directReceipt(look,batch,'drafter',submit);
  expect(batch.vars).toMatchObject({[prefix+'DetailId']:'D',[prefix+'RecordId']:'C'});
  batch.pending={role:'drafter',label:'发起',control:submit.component,objectId:receipt.objectId};
  db.exec("INSERT INTO gxp_dms_flow_document_change VALUES ('C','CI','ORG','U',0,'inprocess','other');"+
    "INSERT INTO act_hi_procinst VALUES ('C','CI','ACTIVE'); INSERT INTO act_ru_task VALUES ('T','CI','QA')");
  expect(await receipt.signal.lookup()).toBe(false);
  db.prepare('UPDATE gxp_dms_flow_document_change SET change_reason=?').run(title);
  await receipt.confirm();
  expect(batch.vars[prefix+'Instance']).toBe('CI');
  await expect(directReceipt(look,batch,'drafter',submit)).rejects.toThrow('未唯一找到');
});

it('子行保存后必须在原编辑页重新读到指定行及其属性，不能只认旧的列表名称',async()=>{
  const {look,batch}=fixture();
  const key=batch.batch+'-子记录N';
  const step:UiStep={action:'click',component:'saveChild',write:'save',receipt:'savedRow',
    guards:[{component:'childName',value:key}]};
  batch.pending={role:'drafter',control:'saveChild',label:'保存',objectId:key};
  let actual='Y';
  const execute=vi.fn(async(role:string,s:UiStep)=>{
    expect(role).toBe('drafter');
    if(s.action==='assertValue'&&s.component==='childEdit'&&s.value!==actual)throw new Blocked('未保存');
  });
  const driver:Driver={execute,session:async role=>batch.sessions[role],readTasks:async()=>[],assertEdit:async()=>{},
    screenshot:async()=>{},executeBatch:async()=>{throw Error('unexpected')}};
  await expect(confirmRow(batch,'drafter',step,driver,look)).rejects.toThrow('未保存');
  expect(batch.receipts).toBeUndefined();
  expect(execute).toHaveBeenCalledWith('drafter',{action:'selectRow',component:'formList',value:key});
  actual='N';
  await confirmRow(batch,'drafter',step,driver,look);
  expect(batch.receipts).toMatchObject([{control:'saveChild',objectId:key}]);
});

function fixture(flow:'new'|'revision'='new'){
  const revision=flow==='revision';
  const db=new DatabaseSync(':memory:');
  databases.push(db);
  db.exec(`
    CREATE TABLE org_user(user_id,user_account);
    CREATE TABLE act_hi_procinst(BUSINESS_KEY_,PROC_INST_ID_,STATE_);
    CREATE TABLE act_ru_task(ID_,PROC_INST_ID_,ASSIGNEE_);
    CREATE TABLE gxp_dms_flow_document_change(id,incident,orgId,creatorId,isDeleted,flow_status,change_reason);
    CREATE TABLE gxp_dms_document_change_detailed(id,ref_id,orgId,creatorId,isDeleted,pre_review_type,
      is_form,doc_change_status,file_code,file_name,doc_id);
    CREATE TABLE gxp_dms_flow_new_document(id,orgId,isDeleted,creatorId,doc_change_detail_id,change_id,
      file_code,form_type,allow_extend_edit,incident);
    CREATE TABLE gxp_dms_flow_document_revision(id,orgId,isDeleted,creatorId,change_details_id,change_id,
      file_code,form_type,allow_extend_edit,incident,doc_id);
    INSERT INTO org_user VALUES ('U','maker'),('QA','qa');
    INSERT INTO gxp_dms_flow_document_change VALUES ('C','CI','ORG','U',0,'completed','CPMTEST-1-新增');
    INSERT INTO act_hi_procinst VALUES ('C','CI','COMPLETED');
    INSERT INTO gxp_dms_document_change_detailed VALUES
      ('D','C','ORG','U',0,'fileAddition','Y','pendingExecution','UAT-CPMTEST-1-M','CPMTEST-1-主记录',NULL);
  `);
  if(revision)db.exec("UPDATE gxp_dms_document_change_detailed SET pre_review_type='fileRevision',doc_id='doc'");
  const publish=()=>{
    db.exec(revision?
      "INSERT INTO gxp_dms_flow_document_revision VALUES ('R','ORG',0,'U','D','C','UAT-CPMTEST-1-M','pageRecord','N','I','doc')":
      "INSERT INTO gxp_dms_flow_new_document VALUES ('R','ORG',0,'U','D','C','UAT-CPMTEST-1-M','pageRecord','N','I')");
    db.exec("INSERT INTO act_hi_procinst VALUES ('R','I','ACTIVE');INSERT INTO act_ru_task VALUES ('T','I','QA');");
  };
  const look:Look={getOrgId:()=> 'ORG',verifyScope:async()=>{},verifyPublication:async()=>[],check:async name=>{
    expect(name).toBe(flow+'Launched');
    return {[flow+'ChildYId']:'Y',[flow+'ChildNId']:'N'};
  },readRaw:async(tool,args)=>{
    expect(tool).toBe('readonly_sql');
    const sql=String(args.sql).replace(/%\((\w+)\)s/g,':$1');
    expect(sql).not.toContain('CPMTEST-1');
    const rows=db.prepare(sql).all(args.params as Record<string,string>);
    return {truncated:false,row_count:rows.length,rows};
  }};
  const edit:EditBinding={stage:revision?'S05':'S02',page:revision?'documentreversion':'newdocument',
    component:'fileCode',role:'drafter',value:'UAT-CPMTEST-1-M',tabId:'editor'};
  const prefix=revision?'changeRevision':'changeNew';
  const values={newFileCode:edit.value,[prefix+'DetailId']:'D',[prefix+'RecordId']:'C',[prefix+'Instance']:'CI',newDocumentId:'doc'};
  const ctx={edit,flow,values,orgId:'ORG',loginAccount:'maker'};
  const cfg=config();
  cfg.look.orgId='ORG';
  cfg.automation={accountId:'maker',allowedAccounts:['maker','qa']};
  cfg.browser.timeoutMs=10;
  cfg.recipients=[];cfg.recipientControls={};
  const step:UiStep={action:'click',component:revision?'submitRevision':'submitNew',write:'submit',flow,
    guards:[{component:'fileCode',value:edit.value}],receipt:'directLaunch',saveAs:flow+'Instance'};
  const batch:Batch={
    id:'direct',batch:'CPMTEST-1',createdAt:'',updatedAt:'',config:cfg,caseIndex:0,stepIndex:0,edit,events:[],results:[],
    status:'RUNNING',tasks:{},publication:[],vars:{...values,batch:'CPMTEST-1',loginAccount:'maker'},
    sessions:{drafter:{identity:'maker',orgId:'ORG',orgName:'test'},qaReviewer:{identity:'qa',orgId:'ORG',orgName:'test'}},
    plan:{id:'P',suite:'dms-full',createdAt:'',roles:['drafter','qaReviewer'],actions:[],targets:[],gaps:[],needed:[],
      writes:[],cases:[{id:revision?'T15':'T09',title:'发起',role:'drafter',actions:[],steps:[step]}]}
  };
  return {db,publish,look,ctx,batch,step};
}

it.each(['new','revision'] as const)('%s 依据来源、起草人、机构、原版本锁定，同一主单、实例和唯一待办才可作为回执',async flow=>{
  const {look,ctx,db,publish,step,batch}=fixture(flow);
  await expect(readEditLaunch(look,{...ctx,loginAccount:'qa'},'before')).rejects.toThrow(Blocked);
  await expect(readEditLaunch(look,{...ctx,edit:{...ctx.edit,value:'other'}},'before')).rejects.toThrow(Blocked);
  expect(await readEditLaunch(look,ctx,'before')).toEqual({detailId:'D'});
  expect(await readEditLaunch(look,ctx,'after')).toBeUndefined();
  const receipt=await directReceipt(look,batch,'drafter',step);
  await expect(receipt.confirm()).rejects.toThrow('断点');
  batch.pending={control:step.component,label:'发起',role:'drafter',objectId:receipt.objectId};
  publish();
  expect(await receipt.signal.lookup()).toBe(true);
  await receipt.confirm();
  expect(batch.vars).toMatchObject({[flow+'RecordId']:'R',[flow+'Instance']:'I',[flow+'ChildYId']:'Y',[flow+'ChildNId']:'N'});
  await expect(readEditLaunch(look,ctx,'before')).rejects.toThrow(Blocked);
  expect(await readEditLaunch(look,ctx,'after')).toEqual({detailId:'D',recordId:'R',instanceId:'I',taskId:'T',assignee:'qa'});
  db.exec("INSERT INTO act_ru_task VALUES ('T2','I','QA')");
  await expect(readEditLaunch(look,ctx,'after')).rejects.toThrow('多个匹配');
});

it('子行保存前原表单被替换时，不发出写入也不留下虚假的待核回执',async()=>{
  const {look,batch}=fixture();
  batch.plan.cases[0].steps=[{action:'click',component:'saveChild',write:'save',receipt:'savedRow',
    guards:[{component:'childName',value:batch.batch+'-子记录N'}]}];
  let replaced=false;
  const execute=vi.fn(async()=>{throw Error('不应点击')});
  const driver:Driver={execute,session:async role=>batch.sessions[role],
    screenshot:async()=>{},readTasks:async()=>[],executeBatch:async()=>{throw Error('unexpected')},
    assertEdit:async()=>{if(replaced)throw new Blocked('原表单被替换')}};
  await runBatch(batch,driver,look,()=>{},tmpdir(),async()=>{replaced=true});
  expect(batch.status).toBe('BLOCKED');
  expect(batch.message).toContain('原表单被替换');
  expect(batch.pending).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
});

it.each(['lost','unknown','advanced','changed'] as const)('原编辑页丢失、选人后状态变化、发起不明或漏选却推进时不重放：%s',async mode=>{
  const {look,ctx,batch,publish,step}=fixture();
  if(mode==='advanced'){
    delete step.receipt;delete step.saveAs;
    step.rejection={component:'message',check:'newNotLaunched',contains:['漏选']};
  }
  const checkSubmit=vi.fn(async()=>{if(mode==='changed')publish()});
  const execute=vi.fn(async()=>{
    expect(batch.pending?.objectId).toBe('D');
    if(mode==='advanced')publish();
    return '漏选';
  });
  const driver:Driver={execute,checkSubmit,session:async role=>batch.sessions[role],
    screenshot:async()=>{},readTasks:async()=>[],executeBatch:async()=>{throw Error('unexpected')},
    assertEdit:async binding=>{expect(binding).toEqual(ctx.edit);if(mode==='lost')throw new Blocked('原编辑页丢失')}};
  const run=()=>runBatch(batch,driver,look,()=>{},tmpdir());
  await run();
  expect(batch.status).toBe('BLOCKED');
  if(mode==='lost'||mode==='changed')expect(batch.pending).toBeUndefined();
  else{
    expect(batch.pending?.control).toBe('submitNew');
    batch.status='RUNNING';await run();
    expect(batch.message).toContain('禁止原地重放');
  }
  expect(execute).toHaveBeenCalledTimes(mode==='lost'||mode==='changed'?0:1);
  expect(checkSubmit).toHaveBeenCalledTimes(mode==='unknown'||mode==='changed'?1:0);
});
