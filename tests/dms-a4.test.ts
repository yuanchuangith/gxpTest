import { expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AssertionFailure, Blocked, caseSchema, type UiStep } from '../src/types.js';
import { BrowserDriver } from '../src/browser/index.js';
import { runBatch } from '../src/engine/runner.js';
import type { Batch, Driver, Look } from '../src/engine/model.js';
import { Records, type Values } from '../src/integrations/records.js';
import { DmsChecks } from '../src/integrations/dms.js';
import { LookClient } from '../src/integrations/index.js';
import { isDmsTemplate, verificationSchema } from '../src/integrations/template-record.js';
import type { Reader } from '../src/integrations/transport.js';
import { checkDmsAcceptance, dmsBindings } from '../src/integrations/dms-acceptance.js';
import { dmsSteps } from '../src/acceptance/dms-steps.js';
import { taskCommand, verifyCheck } from '../src/acceptance/native.js';
import type { Current } from '../src/acceptance/state.js';
import { neededVars } from '../src/plans/index.js';
import { calibrated, rms } from './pilot-fixtures.js';

function fixture() {
  const db=new DatabaseSync(':memory:');
  db.exec([
    'CREATE TABLE org_user(user_id,user_account)',
    "INSERT INTO org_user VALUES('actor','qaPilot')",
    'CREATE TABLE gxp_dms_flow_document_change(id,orgId,creatorId,incident,flow_status,isDeleted)',
    "INSERT INTO gxp_dms_flow_document_change VALUES('change','O','actor','100','completed',0)",
    'CREATE TABLE gxp_dms_document_change_detailed(id,ref_id,orgId,isDeleted,doc_change_status,pre_review_type,is_form,file_code,doc_id)',
    "INSERT INTO gxp_dms_document_change_detailed VALUES('detail','change','O',0,'pendingExecution','fileAddition','Y','UAT-OFF-M',NULL)",
    'CREATE TABLE gxp_dms_flow_new_document(id,orgId,creatorId,change_id,doc_change_detail_id,flow_status,incident,isDeleted,file_code,is_form,form_type,risk_level,allow_extend_edit)',
    'CREATE TABLE gxp_dms_form(id,ref_id,orgId,isDeleted,form_code,form_name,new_form_name,form_type,risk_level,delete_status,allow_extend_edit,copy_ref_id,creationTime,form_file_id,form_ver_id)',
    "INSERT INTO gxp_dms_form VALUES('1','detail','O',0,'UAT-A','甲',NULL,'pageRecord','A','normal',NULL,NULL,1,NULL,NULL),('2','detail','O',0,'UAT-B','乙',NULL,'pageRecord','A','normal',NULL,NULL,2,NULL,NULL)",
    'CREATE TABLE act_hi_procinst(BUSINESS_KEY_)'
  ].join(';'));
  const scope={project_id:'project',app_id:'app',environment:'test',database_scope:'a'.repeat(64),activation_id:'test',profile_revision:'one'};
  const reader:Reader={async read(tool,args,shape) {
    if (tool==='search_pages') return shape.parse({evidence_binding:scope,matches:[{application_id:'app',route:'newdocument'}]});
    if (tool==='readonly_sql') {
      const sql=String(args.sql).replace(/%\((\w+)\)s/g,':$1');
      return shape.parse({rows:db.prepare(sql).all(args.params as Values),truncated:false});
    }
    const table=String(args.table);
    expect(['gxp_dms_form','gxp_dms_document','gxp_dms_flow_document_revision']).toContain(table);
    const fields=db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(v=>String(v.name));
    if (tool==='describe_table') return shape.parse({table,columns:fields.map(Field=>({Field})),truncated:false});
    expect(tool).toBe('get_records');
    expect(args.expected_binding).toEqual(scope);
    const filters=args.filters as {field:string;operator:string;value:string|number}[];
    expect(filters[0]).toEqual({field:'orgId',value:'O',operator:'eq'});
    expect(filters.at(-1)).toEqual({field:'isDeleted',value:0,operator:'eq'});
    if (!args.record_identity) expect(filters.map(f=>f.field)).toEqual(['orgId','ref_id','isDeleted']);
    const sql=table==='gxp_dms_form'?'SELECT * FROM gxp_dms_form ORDER BY creationTime ASC':
      table==='gxp_dms_document'?'SELECT * FROM gxp_dms_document':'SELECT * FROM gxp_dms_flow_document_revision';
    const rows=db.prepare(sql).all().filter(r=>filters.every(f=>f.operator==='eq'&&r[f.field]===f.value))
      .map(row=>Object.fromEntries((args.columns as string[]).map(k=>[k,row[k]])));
    return shape.parse({rows,row_count:rows.length,truncated:false,evidence_binding:{...scope,table},
      record_identity_status:{status:rows.length===1?'single_match_with_additional_filters':'other'}});
  }};
  const saveDraft=()=>{
    db.exec("INSERT INTO gxp_dms_flow_new_document VALUES('draft','O','actor','change','detail','draft',NULL,0,'UAT-OFF-M',1,'documentRecord','B','N');"+
      "INSERT INTO gxp_dms_form SELECT 'd'||id,'draft',orgId,0,form_code,form_name,NULL,form_type,risk_level,'normal',NULL,id,creationTime,'file'||id,'version'||id FROM gxp_dms_form WHERE ref_id='detail'");
  };
  const rows=new Records(reader,scope,'O');
  const vars:Values={loginAccount:'qaPilot',newRecordId:'draft',a4SourceDetailId:'detail'};
  const check=async (name:string,values=vars)=>checkDmsAcceptance(rows,'dms.a4.'+name,values);
  const apply=async(name:string)=>Object.assign(vars,await check(name));
  return {db,saveDraft,rows,vars,check,apply,reader,scope};
}

function revisionFixture() {
  const {db,rows,reader,scope}=fixture();
  db.exec([
    "UPDATE gxp_dms_document_change_detailed SET pre_review_type='fileRevision',doc_id='old'",
    'ALTER TABLE gxp_dms_form ADD COLUMN form_version',
    "UPDATE gxp_dms_form SET allow_extend_edit=CASE id WHEN '1' THEN 'Y' ELSE 'N' END,copy_ref_id='o'||id,form_file_id='file'||id,form_ver_id='content'||id,form_version='1.0'",
    "INSERT INTO gxp_dms_form SELECT 'o'||id,'prior',orgId,0,form_code,form_name,NULL,form_type,risk_level,delete_status,allow_extend_edit,NULL,creationTime,form_file_id,form_ver_id,form_version FROM gxp_dms_form WHERE ref_id='detail'",
    "INSERT INTO gxp_dms_form SELECT 'd'||id,'rev',orgId,0,form_code,form_name,NULL,form_type,risk_level,delete_status,allow_extend_edit,id,creationTime,form_file_id,form_ver_id,form_version FROM gxp_dms_form WHERE ref_id='detail'",
    'CREATE TABLE gxp_dms_flow_document_revision(id,orgId,creatorId,incident,flow_status,isDeleted,change_id,change_details_id,doc_id,file_code,form_type,allow_extend_edit)',
    "INSERT INTO gxp_dms_flow_document_revision VALUES('rev','O','actor',NULL,'draft',0,'change','detail','old','UAT-OFF-M','pageRecord','N')",
    'CREATE TABLE gxp_dms_document(id,orgId,isDeleted,data_source_id,doc_type,incident,file_status,file_code,file_version,file_id,file_ver_id,form_type,allow_extend_edit,main_file_id,main_file_version)',
    "INSERT INTO gxp_dms_document VALUES('old','O',0,'prior','mainDocument','800','effective','UAT-OFF-M','2.0','main','content0','pageRecord','N',NULL,NULL)",
    "INSERT INTO gxp_dms_document SELECT 'doc'||id,'O',0,id,'recordDocument','800','effective',form_code,form_version,form_file_id,form_ver_id,form_type,allow_extend_edit,'main','1.0' FROM gxp_dms_form WHERE ref_id='prior'",
    "UPDATE gxp_dms_form SET form_version='0.1' WHERE ref_id='prior'"
  ].join(';'));
  const vars:Values={loginAccount:'qaPilot',b4FileCode:'UAT-OFF-M',b5FileCode:'UAT-OFF-M',b7FileCode:'UAT-OFF-M'};
  const upgrade=()=>db.exec("UPDATE gxp_dms_form SET allow_extend_edit='Y',form_ver_id='upgrade2',form_version='2.0' WHERE id='d2'");
  const release=()=>db.exec([
    "UPDATE gxp_dms_flow_document_revision SET incident='900',flow_status='completed'",
    "UPDATE gxp_dms_document SET file_status='obsolete' WHERE id IN ('old','doco2')",
    "INSERT INTO gxp_dms_document VALUES('new','O',0,'rev','mainDocument','900','effective','UAT-OFF-M','3.0','main','upgrade0','pageRecord','N',NULL,NULL)",
    "INSERT INTO gxp_dms_document VALUES('new2','O',0,'d2','recordDocument','900','effective','UAT-B','2.0','file2','upgrade2','pageRecord','Y','main','3.0')"
  ].join(';'));
  const check=async(name:string)=>checkDmsAcceptance(rows,name,vars);
  return {db,vars,check,rows,upgrade,release,reader,scope};
}

it('B4/B5/B7 缺编号时仅用唯一隔离来源，返回实际编号；B5 不得在重开后再找一份',async()=>{
  const {db,rows,upgrade,release}=revisionFixture();
  const who={loginAccount:'qaPilot'};
  const check=(name:string,vars:Values=who)=>checkDmsAcceptance(rows,name,vars);
  try {
    const b4=await check('dms.b4.lineage');
    expect(b4).toMatchObject({b4FileCode:'UAT-OFF-M',revisionRecordId:'rev'});
    expect(Object.keys(b4!).sort()).toEqual([...dmsBindings['dms.b4.lineage']].sort());
    await expect(check('dms.b4.lineage',{loginAccount:'other'})).rejects.toThrow('未找到');
    await expect(check('dms.b7.originals')).rejects.toThrow('未找到');
    db.exec("BEGIN;UPDATE gxp_dms_form SET allow_extend_edit='N' WHERE id='d1'");
    await expect(check('dms.b4.lineage')).rejects.toThrow(AssertionFailure);
    db.exec('ROLLBACK');
    upgrade();
    const b5=await check('dms.b5.reopen');
    expect(b5).toMatchObject({b5FileCode:'UAT-OFF-M',revisionRecordId:'rev',b5SourceId:'o2'});
    await expect(check('dms.b5.unchanged')).rejects.toThrow(Blocked);
    await check('dms.b5.unchanged',{...who,...b5});
    db.exec("BEGIN;UPDATE gxp_dms_flow_document_revision SET id='substitute'");
    await expect(check('dms.b5.unchanged',{...who,...b5})).rejects.toThrow('原草稿已被替换');
    db.exec('ROLLBACK');
    release();
    await expect(check('dms.b5.reopen')).rejects.toThrow('未找到');
    const b7=await check('dms.b7.originals');
    expect(b7).toMatchObject({b7FileCode:'UAT-OFF-M',revisionInstance:'900'});
    db.exec("UPDATE gxp_dms_document SET allow_extend_edit='N' WHERE id='new2'");
    const observed=await check('dms.b7.originals');
    await expect(new DmsChecks(rows,{...who,...observed}).effective('revision')).rejects.toThrow(AssertionFailure);
  } finally {db.close()}
});

it('候选按来源结构区分；重复时即使另一候选结果错误也不按成功值、时间或位置选取',async()=>{
  const {db,rows,upgrade,release}=revisionFixture();
  const who={loginAccount:'qaPilot'};
  const check=(name:string,vars:Values=who)=>checkDmsAcceptance(rows,name,vars);
  try {
    db.exec([
      "INSERT INTO gxp_dms_document SELECT 'other-old',orgId,0,'other-prior',doc_type,incident,file_status,'UAT-OTHER',file_version,'other-main',file_ver_id,form_type,allow_extend_edit,NULL,NULL FROM gxp_dms_document WHERE id='old'",
      "INSERT INTO gxp_dms_document_change_detailed VALUES('other-detail','change','O',0,'pendingExecution','fileRevision','Y','UAT-OTHER','other-old')",
      "INSERT INTO gxp_dms_flow_document_revision VALUES('other','O','actor',NULL,'draft',0,'change','other-detail','other-old','UAT-OTHER','pageRecord','Y')"
    ].join(';'));
    expect(await check('dms.b4.lineage')).toMatchObject({revisionRecordId:'rev'});
    db.exec("INSERT INTO gxp_dms_form SELECT 'other-'||id,'other-detail',orgId,0,form_code,form_name,new_form_name,form_type,risk_level,delete_status,allow_extend_edit,copy_ref_id,creationTime,form_file_id,form_ver_id,form_version FROM gxp_dms_form WHERE ref_id='detail'");
    await expect(check('dms.b4.lineage')).rejects.toThrow('多个候选');
    expect(await check('dms.b4.lineage',{...who,b4FileCode:'UAT-OFF-M'})).toMatchObject({revisionRecordId:'rev'});
    await expect(check('dms.b4.lineage',{...who,b4FileCode:'UAT-UNKNOWN'})).rejects.toThrow('未找到');
    await expect(check('dms.b4.lineage',{...who,b4FileCode:'OFF-M'})).rejects.toThrow(Blocked);
    upgrade();
    await expect(check('dms.b5.reopen')).rejects.toThrow('多个候选');
    expect(await check('dms.b5.reopen',{...who,b5FileCode:'UAT-OFF-M'})).toMatchObject({revisionRecordId:'rev'});
    release();
    await expect(check('dms.b7.originals')).rejects.toThrow('多个候选');
    expect(await check('dms.b7.originals',{...who,b7FileCode:'UAT-OFF-M'})).toMatchObject({revisionRecordId:'rev'});
  } finally {db.close()}
});

it('修订有其他在途、已发起历史或查询截断时，不得把当前行当作唯一孤立样本',async()=>{
  const {db,rows,reader,scope}=revisionFixture();
  const who={loginAccount:'qaPilot'};
  try {
    db.exec("INSERT INTO gxp_dms_flow_document_revision VALUES('other','O','other-actor','901','inprocess',0,'change','other-detail','old','UAT-OFF-M','pageRecord','Y')");
    await expect(checkDmsAcceptance(rows,'dms.b4.lineage',who)).rejects.toThrow('其他在途');
    db.exec("UPDATE gxp_dms_flow_document_revision SET isDeleted=1 WHERE id='other'");
    for (const step of ['readonly_sql','forms','document']) {
      const partial:Reader={async read(tool,args,shape) {
        const result=await reader.read(tool,args,shape);
        const point=tool==='get_records'?(args.record_identity?'document':'forms'):tool;
        return point===step?shape.parse({...result,truncated:true}):result;
      }};
      await expect(checkDmsAcceptance(new Records(partial,scope,'O'),'dms.b4.lineage',who)).rejects.toThrow('截断');
    }
    db.exec("INSERT INTO act_hi_procinst VALUES('rev')");
    await expect(checkDmsAcceptance(rows,'dms.b5.reopen',who)).rejects.toThrow('未找到');
  } finally {db.close()}
});

function offlineLook(reader:Reader) {
  const client=new LookClient({root:'offline',timeoutMs:1000,orgId:'O',projectId:'project',appId:'app',checks:{}});
  Object.assign(client,{reader:{read:reader.read,isConnected:()=>true,close:async()=>{}}});
  return client;
}

it('DMS 命名断言只收固定阶段和业务键，不接受外传 SQL、变量或伪基线',()=>{
  const first={template:'dmsA4Draft',fileCode:'UAT-OFF-M',draftId:'draft',sourceDetailId:'detail',stage:'bothBlank'};
  const second={...first,stage:'onlySecond'};
  for (const bad of [second,{...second,baselineId:'forged'},{...first,baselineId:'extra'},
    {...first,baseline:{}},{...first,sql:'SELECT 1'},{...first,fileCode:'UAT-{{input}}'},
    {...first,sourceDetailId:'{{id}}'},{...first,loginAccount:'other'},{...first,stage:'passed'},
    {template:'dmsB5Reopen',fileCode:'not-owned'},{template:'dmsB4Lineage',fileCode:'UAT-M',vars:{}}])
    expect(verificationSchema.safeParse(bad).success).toBe(false);
  for (const db of [first,{template:'dmsB4Lineage',fileCode:'UAT-M'},{template:'dmsB5Reopen',fileCode:'UAT-M'}]) {
    const parsed=verificationSchema.parse(db);
    expect('template' in parsed&&isDmsTemplate(parsed)).toBe(true);
  }
});

it('dmsA4Draft 绑定两次真实读取；外部与任务、其他账号、机构、草稿和新会话不能共享基线',async()=>{
  const {db,saveDraft,reader}=fixture();
  const client=offlineLook(reader);
  const who={orgId:'O',loginAccount:'qaPilot'};
  const first={template:'dmsA4Draft',fileCode:'UAT-OFF-M',draftId:'draft',sourceDetailId:'detail',stage:'bothBlank'} as const;
  try {
    saveDraft();
    for (const invalid of [{orgId:'O'},{...who,orgId:'other'},{...who,loginAccount:'other'},{...who,a4FirstId:'injected'}])
      await expect(client.assertDb(first,invalid)).rejects.toThrow(Blocked);
    await expect(client.assertDb({...first,fileCode:'UAT-OTHER'},who)).rejects.toThrow(Blocked);
    const a=await client.assertDb(verificationSchema.parse(first),who);
    expect(a).toMatchObject({passed:true,rowCount:3,extracted:{a4FirstSourceId:'1',a4SecondId:'d2',newRecordId:'draft'}});
    const second={...first,stage:'onlySecond',baselineId:a.extracted.baselineId} as const;
    db.exec("UPDATE gxp_dms_form SET allow_extend_edit='Y' WHERE id='d1'");
    await expect(client.assertDb(second,who,false,'task')).rejects.toThrow(Blocked);
    for (const changed of [{draftId:'other'},{sourceDetailId:'other'},{fileCode:'UAT-OTHER'}])
      await expect(client.assertDb({...second,...changed},who)).rejects.toThrow(Blocked);
    await expect(client.assertDb(second,{...who,loginAccount:'other'})).rejects.toThrow(Blocked);
    const b=await client.assertDb(verificationSchema.parse(second),who);
    expect(b).toMatchObject({name:'dmsA4Draft',passed:true,extracted:{a4FirstVersionId:'version1',a4SecondVersionId:'version2'}});
    for (const change of ["UPDATE gxp_dms_form SET form_ver_id='other' WHERE id='d1'",
      "UPDATE gxp_dms_form SET allow_extend_edit='N' WHERE id='d2'","INSERT INTO act_hi_procinst VALUES('draft')"]) {
      db.exec('BEGIN;'+change);
      await expect(client.assertDb(second,who)).rejects.toThrow(AssertionFailure);
      db.exec('ROLLBACK');
    }
    await client.close();
    await expect(client.assertDb(second,who)).rejects.toThrow(Blocked);
  } finally {await client.close();db.close()}
});

it('test_task.check 锁定分支、对象和 runId，数据库观察本身不登记任何拦截回执',async()=>{
  const {db,saveDraft,reader}=fixture();
  const client=offlineLook(reader);
  const t:Current={id:'A4.children',runId:randomUUID(),receipts:[]};
  const context={role:'drafter',identity:'qaPilot',orgId:'O',orgName:'测试机构',origin:'http://localhost'};
  const first={template:'dmsA4Draft',fileCode:'UAT-OFF-M',draftId:'draft',sourceDetailId:'detail',stage:'bothBlank'};
  const taskId=randomUUID();
  const check=(current:Current,db:unknown,objectId='draft')=>{
    const input=taskCommand.parse({action:'check',taskId,runId:current.runId,objectId,db,context});
    if(input.action!=='check') throw Error('wrong action');
    return verifyCheck(client,current,input);
  };
  try {
    saveDraft();
    await expect(check(t,first,'detail')).rejects.toThrow(Blocked);
    await expect(check({...t,id:'A4.main'},first)).rejects.toThrow(Blocked);
    const r=await check(t,first);
    if (!('extracted' in r)) throw Error('未返回原生观察基线');
    const next={...first,stage:'onlySecond',baselineId:r.extracted.baselineId};
    db.exec("UPDATE gxp_dms_form SET allow_extend_edit='Y' WHERE id='d1'");
    await expect(check({...t,runId:randomUUID()},next)).rejects.toThrow(Blocked);
    expect(await check(t,next)).toMatchObject({objectId:'draft',passed:true});
    expect(t.checks).toHaveLength(2);
    expect(t.receipts).toEqual([]);
    expect(t.a4).toBeUndefined();
  } finally {await client.close();db.close()}
});

it('dmsB4Lineage 与 dmsB5Reopen 分别要求未改值及 N→Y 草稿，按登录账号与主编号唯一核对',async()=>{
  const {db,reader,upgrade,release}=revisionFixture();
  const client=offlineLook(reader);
  const who={orgId:'O',loginAccount:'qaPilot'};
  const first={template:'dmsB4Lineage',fileCode:'UAT-OFF-M'} as const;
  const second={template:'dmsB5Reopen',fileCode:'UAT-OFF-M'} as const;
  try {
    expect((await client.assertDb(first,who)).extracted).toMatchObject({revisionRecordId:'rev',b4ChildYId:'d1',b4ChildNId:'d2'});
    await expect(client.assertDb(second,who)).rejects.toThrow(Blocked);
    upgrade();
    expect((await client.assertDb(second,who)).extracted).toMatchObject({b5ChildId:'d2',b5SourceId:'o2',b5CurrentVersionId:'upgrade2'});
    await expect(client.assertDb(second,{...who,loginAccount:'other'})).rejects.toThrow(Blocked);
    await expect(client.assertDb(first,who)).rejects.toThrow(AssertionFailure);
    release();
    await expect(client.assertDb(second,who)).rejects.toThrow(Blocked);
  } finally {await client.close();db.close()}
});

it('B4：只从指定起草账号和测试编号读取，交叉复制或两段中任一段改值均判失败',async()=>{
  const {db,check,vars}=revisionFixture();
  try {
    const result=await check('dms.b4.lineage');
    expect(result).toEqual({revisionRecordId:'rev',b4FileCode:'UAT-OFF-M',changeRevisionDetailId:'detail',b4ChildYId:'d1',b4ChildNId:'d2'});
    vars.loginAccount='other';
    await expect(check('dms.b4.lineage')).rejects.toThrow(Blocked);
    vars.loginAccount='qaPilot';
    for (const change of ["copy_ref_id='1' WHERE id='d2'","form_name='错名' WHERE id='2'",
      "form_ver_id='content2' WHERE id='d1'","allow_extend_edit='N' WHERE id='1'"]) {
      db.exec('BEGIN;UPDATE gxp_dms_form SET '+change);
      await expect(check('dms.b4.lineage')).rejects.toThrow(AssertionFailure);
      db.exec('ROLLBACK');
    }
    db.exec("INSERT INTO act_hi_procinst VALUES('rev')");
    await expect(check('dms.b4.lineage')).rejects.toThrow(Blocked);
  } finally {db.close()}
});

it('B5：重开仅核同源草稿，当前版本、同级行和乙的选择均不得改变',async()=>{
  const {db,check,upgrade,vars}=revisionFixture();
  try {
    await expect(check('dms.b5.reopen')).rejects.toThrow(Blocked);
    upgrade();
    const before=await check('dms.b5.reopen');
    expect(Object.keys(before!).sort()).toEqual([...dmsBindings['dms.b5.reopen']].sort());
    Object.assign(vars,before);
    expect(vars).toMatchObject({revisionRecordId:'rev',newChildNCode:'UAT-B',b5SourceId:'o2',b5SiblingSourceId:'o1'});
    await check('dms.b5.unchanged');
    for (const change of ["id='other' WHERE id='d1'","form_ver_id='other' WHERE id='d2'","allow_extend_edit='N' WHERE id='d2'"]) {
      db.exec('BEGIN;UPDATE gxp_dms_form SET '+change);
      await expect(check('dms.b5.unchanged')).rejects.toThrow(AssertionFailure);
      db.exec('ROLLBACK');
    }
  } finally {db.close()}
});

it('B7：从同一修订的原件与保留甲独立取值，再接 T16；待生效不能通过，错版需失败',async()=>{
  const {db,check,upgrade,vars,release,rows}=revisionFixture();
  try {
    upgrade();
    await expect(check('dms.b7.originals')).rejects.toThrow(Blocked);
    release();
    const originals=await check('dms.b7.originals');
    expect(Object.keys(originals!).sort()).toEqual([...dmsBindings['dms.b7.originals']].sort());
    Object.assign(vars,originals);
    const effective=()=>new DmsChecks(rows,vars).effective('revision');
    expect(await effective()).toMatchObject({revisionVersion:'3.0',revisionChildYVersion:'1.0',revisionChildNVersion:'2.0'});
    db.exec("BEGIN;UPDATE gxp_dms_document SET file_id='file1' WHERE id='new2'");
    await expect(effective()).rejects.toThrow(AssertionFailure);
    db.exec('ROLLBACK');
    db.exec("UPDATE gxp_dms_document SET file_status='pendingEffective' WHERE id='new2'");
    await expect(effective()).rejects.toThrow(Blocked);
    db.exec("UPDATE gxp_dms_document SET file_status='effective',file_ver_id='content2' WHERE id='new2'");
    await expect(effective()).rejects.toThrow(AssertionFailure);
  } finally {db.close()}
});

it('只派发 T01 和 T02 前置；两次反例都有草稿核库和各自独立回执',async()=>{
  const cases=caseSchema.array().parse((await dmsSteps(true))['A4.children']);
  expect(cases.map(c=>c.id)).toEqual(['T01','A4.source','T02','A4.children']);
  expect(neededVars(cases).sort()).toEqual(['childNFile','childYFile','fileCodeStrategy','fileType','mainFile','newType']);
  expect(neededVars(cases.slice(1)).sort()).toEqual(['childNFile','childYFile','mainFile']);
  const steps=cases.at(-1)!.steps;
  expect(steps.filter(s=>s.action==='select'&&s.component==='childEdit')).toEqual([{action:'select',component:'childEdit',value:'Y'}]);
  expect(steps.flatMap(s=>s.action==='db'?[s.check]:s.action==='click'&&s.rejection?[s.rejection.check]:[]))
    .toEqual(['dms.a4.bothBlank','dms.a4.bothRejected','dms.a4.onlySecond','dms.a4.secondRejected']);
  expect(steps.filter(s=>s.action==='click'&&s.write==='submit')).toHaveLength(2);
  expect(steps.some(s=>s.action==='workflow')).toBe(false);
});

it('探测限本账号、唯一未用的待执行明细，原生绑定只接受本人的同一份独占草稿',async()=>{
  const {db,check,apply,vars,saveDraft}=fixture();
  try {
    expect(await check('probe',{loginAccount:'other'})).toEqual({});
    expect(await check('probe')).toEqual({a4SourceDetailId:'detail'});
    await expect(check('nativeSource')).rejects.toThrow(Blocked);
    db.exec("UPDATE gxp_dms_form SET allow_extend_edit='N' WHERE id='2'");
    expect(await check('probe')).toEqual({});
    db.exec("UPDATE gxp_dms_form SET allow_extend_edit=NULL WHERE id='2'");
    await apply('source');
    expect(vars).toMatchObject({a4FirstName:'甲',a4SecondCode:'UAT-B',newFileCode:'UAT-OFF-M'});
    const dedicated=await check('source',{...vars,a4SourceDetailId:'',batch:'OFF'});
    expect(Object.keys(dedicated!).sort()).toEqual([...dmsBindings['dms.a4.source']].sort());
    await check('directFirstRejected');
    await check('directSecondRejected');
    await expect(check('directSecondRejected',{...vars,a4SecondSourceId:'other'})).rejects.toThrow('来源或行身份');
    saveDraft();
    await expect(check('directFirstRejected')).rejects.toThrow(Blocked);
    expect(await check('probe')).toEqual({});
    await expect(check('source')).rejects.toThrow(Blocked);
    await expect(check('nativeSource',{...vars,newRecordId:'another'})).rejects.toThrow(Blocked);
    expect(await check('nativeSource')).toEqual(dedicated);
    db.exec("UPDATE gxp_dms_flow_new_document SET creatorId='other'");
    await expect(check('nativeSource')).rejects.toThrow(Blocked);
    db.exec("UPDATE gxp_dms_flow_new_document SET creatorId='actor'; INSERT INTO gxp_dms_flow_new_document SELECT 'another',orgId,creatorId,change_id,doc_change_detail_id,flow_status,incident,isDeleted,file_code,is_form,form_type,risk_level,allow_extend_edit FROM gxp_dms_flow_new_document");
    await expect(check('nativeSource')).rejects.toThrow(Blocked);
  } finally {db.close()}
});

it('错误默认否、串行、换附件、产生流程实例均不能凭页面提示通过',async()=>{
  const {db,check,apply,saveDraft}=fixture();
  try {
    await apply('source');saveDraft();await apply('bothBlank');
    for (const change of [
      "UPDATE gxp_dms_form SET allow_extend_edit='N' WHERE id='d2'",
      "UPDATE gxp_dms_form SET copy_ref_id='2' WHERE id='d1'",
      "UPDATE gxp_dms_form SET form_ver_id='version3' WHERE id='d1'",
      "UPDATE gxp_dms_flow_new_document SET risk_level='A'",
      "INSERT INTO act_hi_procinst VALUES('draft')"
    ]) {
      db.exec('BEGIN;'+change);
      await expect(check('bothRejected')).rejects.toThrow(AssertionFailure);
      db.exec('ROLLBACK');
    }
    db.exec("UPDATE gxp_dms_form SET allow_extend_edit='Y' WHERE id='d2'");
    await expect(check('onlySecond')).rejects.toThrow(AssertionFailure);
  } finally {db.close()}
});

function batch():Batch {
  const cfg=calibrated(rms);
  cfg.recipientControls.submitNew=['receiver'];
  const at=new Date().toISOString();
  return {id:'offline',task:{id:'task',branchId:'A4.children'},batch:'OFF',config:cfg,plan:{
    id:'plan',createdAt:at,host:'codex',executionMode:'dedicated',suite:'acceptance',
    roles:['drafter'],actions:['aI0sWVQt'],cases:[],needed:[],gaps:[],targets:[],writes:['submit:submitNew']},
    status:'RUNNING',events:[],caseIndex:0,stepIndex:0,vars:{batch:'OFF',a4SourceDetailId:'detail',loginAccount:'qaPilot'},
    sessions:{drafter:{identity:'qaPilot',orgName:'测试机构'}},tasks:{},results:[],createdAt:at,updatedAt:at,publication:[]};
}

it.each(['断联','误发','错行','重名'] as const)('A4 %s：停在第一次点击，待核写入不可重放',async(mode)=>{
  const {db,saveDraft,apply,vars,rows}=fixture();
  try {
    await apply('source');saveDraft();await apply('bothBlank');
    const b=batch();
    Object.assign(b.vars,vars);
    // Pre-upgrade child plans may still contain the original Write target.
    b.plan.targets=[{action_code:'aI0sWVQt',expected_saved:{draft_design_id:'old'}}];
    const c=(await dmsSteps(true))['A4.children'].at(-1)!;
    b.plan.cases=[{...c,dependsOn:[],steps:c.steps.filter(s=>s.action==='click'&&s.rejection)}];
    let clicks=0;
    const driver:Driver={session:async()=>b.sessions.drafter,readTasks:async()=>[],screenshot:async()=>undefined,
      executeBatch:async()=>{throw Error('unexpected')},execute:async(_role,step)=>{
        if(step.component==='receiver')return 'qaPilot';
        clicks++;
        if (mode==='误发') db.exec("INSERT INTO act_hi_procinst VALUES('draft')");
        if (mode==='重名') return '文件重名';
        return (mode==='错行'?'乙（UAT-B）':'甲（UAT-A）')+'选择是否允许扩展编辑';
      }};
    const sources:unknown[]=[];
    const look:Look={async verifyPublication(_actions,source){sources.push(source);return []},async verifyScope(){},async check(name,data){
      if (mode==='断联') throw new Blocked('回执断联');
      return checkDmsAcceptance(rows,name,data);
    }};
    const run=()=>runBatch(b,driver,look,()=>{},tmpdir());
    await run();
    expect(sources).toEqual(['current_published','current_published']);
    expect(clicks).toBe(1);
    expect(b.results[0].status).toBe(mode==='断联'?'UNVERIFIED':mode==='重名'?'BLOCKED':'FAILED');
    if (mode==='断联'||mode==='误发') {
      expect(b.pending?.label).toBe('click:submitNew');
      b.status='RUNNING';await run();
      expect(b.message).toContain('禁止原地重放');
      expect(clicks).toBe(1);
    }
  } finally {db.close()}
});

it.each([false,true])('临时 Chrome 两轮拦截和 SQLite 回执；拒收旧提示及行号错位（草稿专项 %s）',async draftTests=>{
  const {db,rows,saveDraft}=fixture();
  const tmp=mkdtempSync(join(tmpdir(),'cpm-a4-'));
  const saves:string[]=[],submits:string[]=[];
  const page=[
    '<meta charset="utf-8"><span id="user">qaPilot</span><span id="org">测试机构</span>',
    '<input id="receiver" value="qaPilot"><input id="recordId" value="draft"><input id="fileCode" value="UAT-OFF-M">',
    '<select id="DocChangeDetailId"><option>UAT-OFF-M</option></select><input id="IsForm" value="1">',
    '<select id="FormType"><option>documentRecord</option></select><input id="RiskLevel" value="B">',
    '<select id="allow_extend_edit"><option></option><option>N</option></select>',
    '<div id="mainUpload"><input type=file onchange="upload(this)"><span></span></div>',
    '<table id="formList"><tbody><tr onclick="index=0"><td>UAT-A</td><td>甲</td></tr><tr onclick="index=1"><td>UAT-B</td><td>乙</td></tr></tbody></table>',
    '<button id="editChild" onclick="openChild()">编辑</button><section id="editor" hidden>',
    '<input id="childCode"><input id="childName"><input id="childType" value="pageRecord"><input id="childLevel" value="A">',
    '<select id="childEdit"><option></option><option>Y</option><option>N</option></select>',
    '<div id="childUpload"><input type=file onchange="upload(this)"><span></span></div>',
    '<button id="saveChild" onclick="flags[index]=childEdit.value;editor.hidden=true">保存</button></section>',
    '<button id="saveNew" onclick="save()">暂存</button><span id="saved" hidden>已暂存</span>',
    '<button id="submitNew" onclick="reject()">发起</button><p id="validationMessage">请为记录文件“甲”（UAT-A）选择是否允许扩展编辑。</p>',
    '<script>let index=0,flags=["",""],names=["甲","乙"],codes=["UAT-A","UAT-B"];',
    'function upload(input){input.nextElementSibling.textContent=input.files[0].name;input.nextElementSibling.className="ant-upload-list-item-done"}',
    'function openChild(){editor.hidden=false;childCode.value=codes[index];childName.value=names[index];childEdit.value=flags[index];childUpload.querySelector("span").textContent=""}',
    'async function send(url){await fetch(url,{method:"POST",body:JSON.stringify(flags)})}',
    'async function save(){saved.hidden=true;await send("/save");saved.hidden=false}',
    'async function reject(){if(location.pathname!=="/new")return;await send("/submit");let j=flags.indexOf("");',
    'validationMessage.textContent="请为记录文件“"+names[j]+"”（"+codes[j]+"）选择是否允许扩展编辑。"}',
    'if(location.pathname==="/new")validationMessage.textContent="";</script>'
  ].join('');
  const server=createServer(async(req,res)=>{
    if(req.method!=='POST') {
      res.setHeader('Content-Type','text/html; charset=utf-8');res.end(page);return;
    }
    let body='';
    for await (const chunk of req) body+=chunk;
    const flags=JSON.parse(body) as string[];
    if (req.url==='/save') {
      if(!saves.length) saveDraft();
      saves.push(body);
      flags.forEach((v,i)=>db.prepare('UPDATE gxp_dms_form SET allow_extend_edit=? WHERE id=?').run(v||null,'d'+(i+1)));
    } else if(req.url==='/submit') submits.push(body);
    res.end('ok');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const b=batch();
  const cases=(await dmsSteps(draftTests))['A4.children'].slice(1);
  cases[0].dependsOn=[];
  b.plan.cases=cases;
  Object.assign(b.vars,{mainFile:'main.txt',childYFile:'first.txt',childNFile:'second.txt'});
  for (const name of ['main.txt','first.txt','second.txt']) writeFileSync(join(tmp,name),name);
  const components:Batch['config']['browser']['components']={};
  for (const c of cases) for (const step of c.steps) {
    if ('component' in step) components[step.component]={selector:'#'+step.component};
  }
  if(draftTests)components.saveNew.readySelector='#saved';
  components.recordId={selector:'#recordId'};
  components.validationMessage={selector:'#validationMessage'};
  components.receiver={selector:'#receiver'};
  const driver=new BrowserDriver({...b.config.browser,headless:true,channel:'chrome',timeoutMs:1000,baseUrl:origin,components,
    allowedOrigins:[origin],identitySelector:'#user',orgSelector:'#org',orgIdSelector:undefined,orgHoverSelector:undefined,
    orgName:'测试机构',pageSelector:undefined,pages:{newdocument:'/new'},profileDir:join(tmp,'profile'),fixtureDir:tmp},{autoLogin:false});
  try {
    await driver.login('drafter',true,true);
    b.sessions.drafter=await driver.session('drafter');
    const unchanged:UiStep={action:'click',component:'submitNew',write:'submit',guards:[{component:'recordId',value:'draft'}],
      rejection:{component:'validationMessage',contains:['选择是否允许扩展编辑'],check:'dms.a4.bothRejected'}};
    expect(await driver.execute('drafter',unchanged)).toBe('');
    await expect(driver.execute('drafter',{action:'selectRow',component:'formList',value:'UAT-B',ordinal:1})).rejects.toThrow('业务键与页面行号不符');
    const look:Look={async verifyPublication(){return []},async verifyScope(){},async check(name,vars){
      return checkDmsAcceptance(rows,name,vars);
    }};
    const checkpoints:string[]=[];
    await runBatch(b,driver,look,()=>{if(b.pending)checkpoints.push(b.pending.label)},tmp);
    expect(b.results.map(r=>r.status),b.message+' / '+JSON.stringify(b.results)).toEqual(['PASSED','PASSED','PASSED']);
    expect(submits).toEqual(['["",""]','["Y",""]']);
    expect(saves).toEqual(draftTests?submits:[]);
    if(!draftTests)expect(b.vars.newRecordId).toBeUndefined();
    expect(checkpoints).toContain('click:submitNew');
    expect(b.pending).toBeUndefined();
    expect(b.rejections?.map(r=>r.verified)).toEqual([true,true]);
    expect(b.rejections?.[0].message).toContain('甲”（UAT-A）');
    expect(b.rejections?.[1].message).toContain('乙”（UAT-B）');
    for (const r of b.rejections!) expect(existsSync(join(tmp,r.picture!))).toBe(true);
    expect(b.rejections![0].picture).not.toEqual(b.rejections![1].picture);
  } finally {
    await driver.close();server.close();db.close();rmSync(tmp,{recursive:true,force:true});
  }
},30000);

it('B1.1 读取完整选项并取消；错码、错名或额外尾项失败，屏幕只有名称时阻塞',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'cpm-b1-'));
  const options=[
    ['batchProductionRecord','批生产记录'],['inspectionRecord','检验记录'],['batchPackagingRecord','批包装记录'],
    ['documentRecord','成册记录'],['pageRecord','页记录'],['templateRecord','模板记录'],['template','模板'],['labeling','标识']
  ];
  const correct=options.map(([code,name])=>'<option value="'+code+'">'+name+'</option>').join('');
  const noCode=correct.replace(' value="templateRecord"','');
  const server=createServer((_req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8');res.end([
      '<span id=user>qaPilot</span><span id=org>测试机构</span>',
      '<button id=recordInfoAdd onclick="formPanel.hidden=false">新增</button><div id=formPanel hidden>',
      '<select id=recordApplicationType>'+correct+'</select>',
      '<button id=recordInfoCancel onclick="formPanel.hidden=true">取消</button></div>',
      '<select id=badCode>'+correct.replace('value="labeling"','value="wrong"')+'</select>',
      '<select id=badName>'+correct.replace('标识','附录')+'</select>',
      '<select id=extra>'+correct+'<option value="mixed">混合</option></select>',
      '<select id=missing>'+noCode+'</select><select id=calibrated>'+noCode+'</select>'
    ].join(''));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const b=batch();
  b.task!.branchId='B1.1.request';
  const cases=caseSchema.array().parse((await dmsSteps())['B1.1.request']);
  b.plan.cases=cases;b.plan.writes=[];
  const components:Batch['config']['browser']['components']={};
  for (const k of ['recordInfoAdd','recordApplicationType','recordInfoCancel','badCode','badName','extra','missing','calibrated'])
    components[k]={selector:'#'+k};
  components.calibrated.options=Object.fromEntries(options);
  const driver=new BrowserDriver({...b.config.browser,headless:true,channel:'chrome',timeoutMs:850,baseUrl:origin,components,
    allowedOrigins:[origin],identitySelector:'#user',orgSelector:'#org',orgIdSelector:undefined,orgHoverSelector:undefined,
    orgName:'测试机构',pageSelector:undefined,pages:{recordApplicationInfo:'/request'},profileDir:join(tmp,'profile'),fixtureDir:tmp},{autoLogin:false});
  try {
    await driver.login('drafter',true,true);
    b.sessions.drafter=await driver.session('drafter');
    const look:Look={async verifyPublication(){return []},async verifyScope(){},async check(){throw Error('未授权数据库写入')}};
    await runBatch(b,driver,look,()=>{},tmp);
    expect(b.results[0]?.status,b.message).toBe('PASSED');
    expect(b.choices).toHaveLength(1);
    expect(b.choices![0].values).toEqual(options.map(([value,label])=>({value,label,disabled:false})));
    expect(existsSync(join(tmp,b.choices![0].picture))).toBe(true);
    const step=cases[0].steps.find(s=>s.action==='assertChoices') as UiStep;
    for (const component of ['badCode','badName','extra'])
      await expect(driver.execute('drafter',{...step,component})).rejects.toThrow(AssertionFailure);
    for (const component of ['missing','calibrated'])
      await expect(driver.execute('drafter',{...step,component})).rejects.toThrow(Blocked);
  } finally {
    await driver.close();server.close();rmSync(tmp,{recursive:true,force:true});
  }
},30000);
