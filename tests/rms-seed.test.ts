import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { loadConfig, root } from '../src/config.js';
import type { LookClient } from '../src/integrations/index.js';
import { rmsSeedRecipe } from '../src/engine/rms-seed.js';
import type { SeedRead } from '../src/engine/seed-contract.js';
import { resolveStep, type Vars } from '../src/engine/model.js';
import { neededVars } from '../src/plans/index.js';

const batch='CPMTEST-20261227-AABBCCDD';
const databases:DatabaseSync[]=[];
afterEach(()=>{for(const db of databases.splice(0))db.close()});

function fixture(template=false){
  const db=new DatabaseSync(':memory:');
  databases.push(db);
  const config=loadConfig(join(root,'config/environments.example.json'));
  config.look.orgId='O';
  config.automation={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan']};
  const look={
    getOrgId:()=>config.look.orgId,
    async readRaw(tool:string,args:{sql:string;params:Vars}){
      expect(tool).toBe('readonly_sql');
      expect(args.sql).toMatch(/^SELECT /);
      expect(args.sql).not.toContain('yuan1');
      const sql=args.sql.replace(/%\((\w+)\)s/g,':$1');
      const rows=db.prepare(sql).all(args.params);
      return {truncated:false,rows,row_count:rows.length};
    }
  } as unknown as LookClient;
  const ctx:SeedRead={config,look,orgId:'O',loginAccount:'yuan1',batch,values:{},mode:'probe'};
  db.exec(`
    CREATE TABLE org_user(user_id,user_account);
    INSERT INTO org_user VALUES ('U','yuan1'),('V','yuan2');
    CREATE TABLE gxp_dms_document(id,orgId,creatorId,main_file_id,main_file_version,doc_type,file_code,file_version,file_status,
      isDeleted,form_type,allow_extend_edit,file_id,file_ver_id);
    INSERT INTO gxp_dms_document VALUES
      ('M','O','U',NULL,NULL,'mainDocument','UAT-${batch}-M','1','effective',0,'pageRecord','N','F0','V0'),
      ('DY','O','U','F0','1','recordDocument','UAT-${batch}-Y','1','effective',0,'pageRecord','Y','FY','VY'),
      ('DN','O','U','F0','1','recordDocument','UAT-${batch}-N','1','effective',0,'pageRecord','N','FN','VN');
    CREATE TABLE gxp_rms_template_record(id,org_id,doc_id,record_status,isDeleted,template_record_code,
      template_record_version,template_record_file_id,template_record_file_ver_id);
    CREATE TABLE gxp_rms_sys_combination_record(id,orgId,creatorId,form_name,isDeleted);
    CREATE TABLE gxp_rms_print_details(id,orgId,creatorId,ref_id,form_code,form_version,form_type,allow_extend_edit,
      document_id,file_id,form_ver_id,fixfileinfo,apply_copies,paper_size,print_range,remarks,total_pages,page_count,
      isDeleted,copy_from_id,select_type);
    CREATE TABLE gxp_rms_print_apply(id,orgId,creatorId,user_id,incident,process,flow_status,isDeleted);
    CREATE TABLE act_hi_procinst(BUSINESS_KEY_,PROC_INST_ID_,STATE_);
    CREATE TABLE act_hi_taskinst(PROC_INST_ID_,END_TIME_,DELETE_REASON_);
    CREATE TABLE gxp_rms_view_apply_infos(id,orgId,ref_id,user_id);
  `);
  if(template)db.exec(`
    UPDATE gxp_dms_document SET form_type='templateRecord' WHERE id='DY';
    INSERT INTO gxp_rms_template_record VALUES ('TY','O','DY','effective',0,'TR-Y','2','TF','TV');
  `);
  function addRows(parent:'A'|'G'){
    for(const [index,flag] of ['Y','N'].entries()){
      const y=flag==='Y',useTemplate=template&&y;
      const code=useTemplate?'TR-Y':'UAT-'+batch+'-'+flag;
      const file=y?parent+'F':'FN',version=y?parent+'V':'VN';
      db.prepare('INSERT INTO gxp_rms_print_details VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
        parent+flag,'O','U',parent,code,useTemplate?'2':'1',useTemplate?'templateRecord':'pageRecord',flag,
        'D'+flag,file,version,y?JSON.stringify([{id:file,verId:version}]):null,
        index+1,'dustfree','all',batch+' '+code+' 打印验证',2,2,0,null,useTemplate?'5':null);
    }
  }
  return {db,ctx,addRows};
}

it('S07 只读复用同机构、同起草人同主件的两条有效来源，拒绝歧义及跨机构',async()=>{
  const {db,ctx}=fixture();
  const recipe=await rmsSeedRecipe({stage:'S07'},ctx.config);
  expect(recipe.cases).toEqual([]);
  const pair=(await recipe.read(ctx))!;
  expect(pair).toMatchObject({rmsSourceYId:'DY',rmsSourceNId:'DN',rmsSourceYType:'pageRecord'});
  expect(recipe.outputs.every(name=>pair[name])).toBe(true);
  expect(await recipe.read({...ctx,loginAccount:'yuan2'})).toBeUndefined();
  await expect(recipe.read({...ctx,orgId:'X'})).rejects.toThrow('机构');
  const resumed:SeedRead={...ctx,mode:'verify',reused:true,values:pair,batch:'CPMTEST-20261227-OTHER'};
  expect(await recipe.read(resumed)).toEqual(pair);
  db.exec("UPDATE gxp_dms_document SET file_ver_id='OTHER' WHERE id='DY'");
  await expect(recipe.read(resumed)).rejects.toThrow('来源已变化');
  db.exec("INSERT INTO gxp_dms_document SELECT * FROM gxp_dms_document WHERE id='DN'");
  await expect(recipe.read(ctx)).rejects.toThrow('唯一');
});

it.each(['inspectionRecord','documentRecord','batchPackagingRecord'] as const)(
  'S07.%s 只复用同主件同类型的 Y/N，拒绝页记录替代和上游类型变化',async variant=>{
    const {db,ctx}=fixture();
    const recipe=await rmsSeedRecipe({stage:'S07',variant},ctx.config);
    expect(recipe.inputs).toEqual(expect.arrayContaining(['newChildYType','newChildNType']));
    expect(await recipe.read(ctx)).toBeUndefined();
    db.prepare("UPDATE gxp_dms_document SET form_type=? WHERE doc_type='recordDocument'").run(variant);
    const pair=(await recipe.read(ctx))!;
    expect(pair).toMatchObject({rmsSourceYId:'DY',rmsSourceYType:variant,rmsSourceNId:'DN',rmsSourceNType:variant});
    const page=await rmsSeedRecipe({stage:'S07'},ctx.config);
    expect(await page.read(ctx)).toBeUndefined();
    const values={newDocumentId:'M',newFileCode:'UAT-'+batch+'-M',newChildYDocumentId:'DY',
      newChildNDocumentId:'DN',newChildYType:variant,newChildNType:variant};
    const verify:SeedRead={...ctx,mode:'verify',values};
    expect(await recipe.read(verify)).toMatchObject(pair);
    await expect(recipe.read({...verify,values:{...values,newChildNType:'pageRecord'}})).rejects.toThrow('类型不符：N');
    db.exec("UPDATE gxp_dms_document SET main_file_version='2' WHERE id='DN'");
    await expect(recipe.read(verify)).rejects.toThrow('同一主件');
    db.exec("UPDATE gxp_dms_document SET main_file_version='1',form_type='pageRecord' WHERE id='DN'");
    await expect(recipe.read(verify)).rejects.toThrow('类型不符：N');
    await expect(recipe.read(ctx)).rejects.toThrow('类型不符：N');
  }
);

it('S07.template 与 S07.combo 必须保留正式模板行键及版本，不复用原件作 Y 副本',async()=>{
  const {db,ctx,addRows}=fixture(true);
  const sources=await rmsSeedRecipe({stage:'S07',variant:'template'},ctx.config);
  const pair=(await sources.read(ctx))!;
  expect(pair).toMatchObject({rmsSourceYType:'templateRecord',rmsSourceYDocumentId:'DY',rmsSourceYId:'TY',
    rmsSourceYCode:'TR-Y',rmsSourceYVersion:'2',rmsSourceYFileId:'TF',rmsSourceNType:'pageRecord'});
  const group=await rmsSeedRecipe({stage:'S07',variant:'combo'},ctx.config);
  expect(await group.read(ctx)).toBeUndefined();
  db.prepare("INSERT INTO gxp_rms_sys_combination_record VALUES('G','O','U',?,0)").run(batch+'-组合');
  addRows('G');
  const proof=(await group.read(ctx))!;
  expect(proof).toMatchObject({...pair,groupId:'G',groupName:batch+'-组合',rmsGroupYId:'GY',rmsGroupYFileId:'GF'});
  expect(group.outputs.every(name=>proof[name])).toBe(true);
  db.exec("UPDATE gxp_dms_document SET form_type='documentRecord' WHERE id='DN'");
  await expect(sources.read(ctx)).rejects.toThrow('类型不符：N');
  db.exec("UPDATE gxp_dms_document SET form_type='pageRecord' WHERE id='DN'");
  db.exec("UPDATE gxp_rms_print_details SET file_id='TF' WHERE id='GY'");
  await expect(group.read(ctx)).rejects.toThrow('独立副本');
  db.exec("UPDATE gxp_rms_template_record SET doc_id='other'");
  expect(await sources.read(ctx)).toBeUndefined();
});

it('S08 只保存两行并锁定主键；S09 原单发起、待核恢复及本人可见的办结明细',async()=>{
  const {db,ctx,addRows}=fixture(true);
  const group=await rmsSeedRecipe({stage:'S07',variant:'combo'},ctx.config);
  db.prepare("INSERT INTO gxp_rms_sys_combination_record VALUES('G','O','U',?,0)").run(batch+'-组合');
  addRows('G');
  const upstream=(await group.read(ctx))!;
  const draft=await rmsSeedRecipe({stage:'S08',variant:'combo'},ctx.config);
  const final=await rmsSeedRecipe({stage:'S09',variant:'combo'},ctx.config);
  const v:Vars={...upstream,loginAccount:'yuan1',batch,recordId:'A'};
  expect(await draft.read(ctx)).toBeUndefined();
  expect(await final.read(ctx)).toBeUndefined();
  expect(draft.cases[0].steps.some(s=>s.action==='workflow'||s.action==='click'&&s.write==='submit')).toBe(false);
  expect(final.cases[0].steps.at(-1)).toEqual({action:'workflow',flow:'recordApply',instance:'applyInstance'});
  expect(final.cases[0].steps.some(s=>s.action==='open')).toBe(false);
  expect(final.cases[0].steps).toContainEqual(expect.objectContaining({receipt:'recordLaunch',component:'submitRecordApply'}));
  expect(draft.edit).toBe('S08');
  expect(draft.cases[0].steps.filter(s=>s.action==='click'&&s.receipt==='savedRow')).toHaveLength(2);
  expect([...draft.cases[0].steps,...final.cases[0].steps].some(s=>s.action==='db'&&s.check==='rmsDraft')).toBe(false);
  await draft.check!(ctx.look,'rmsApplyEmpty',v);
  addRows('A');
  const proof={...ctx,mode:'verify' as const,values:v};
  expect(await draft.read(proof)).toMatchObject({recordId:'A',recordDetailYId:'AY',recordDetailNId:'AN'});
  await final.check!(ctx.look,'rmsUnsubmitted',v);
  db.exec("INSERT INTO act_hi_procinst VALUES('A','I','ACTIVE')");
  await expect(final.check!(ctx.look,'rmsUnsubmitted',v)).rejects.toThrow('重复发起');
  db.exec('DELETE FROM act_hi_procinst');
  db.exec("INSERT INTO gxp_rms_print_apply VALUES('A','O','U','U',NULL,NULL,NULL,0)");
  await expect(draft.check!(ctx.look,'rmsApplyEmpty',v)).rejects.toThrow('禁止重复');
  const selected=await draft.check!(ctx.look,'rmsSelected',v);
  expect(selected).toMatchObject({recordDetailYId:'AY',recordDetailNId:'AN',recordDetailYFileId:'AF'});
  Object.assign(v,selected);
  const actual=(await draft.read(proof))!;
  expect(draft.outputs.every(name=>actual[name])).toBe(true);
  db.exec("UPDATE gxp_rms_print_details SET file_id='GF' WHERE id='AY'");
  await expect(draft.read(proof)).rejects.toThrow('独立副本');
  db.exec("UPDATE gxp_rms_print_details SET file_id='AF' WHERE id='AY'");
  db.exec("UPDATE gxp_rms_print_apply SET incident='I',flow_status='inprocess'; INSERT INTO act_hi_procinst VALUES('A','I','ACTIVE')");
  await expect(draft.read(proof)).rejects.toThrow('重复发起');
  db.exec('CREATE TABLE act_ru_task(ID_,PROC_INST_ID_,ASSIGNEE_)');
  expect(await final.check!(ctx.look,'rmsLaunchSignal',v)).toBeUndefined();
  db.exec("INSERT INTO act_ru_task VALUES ('T','I','V')");
  expect(await final.check!(ctx.look,'rmsLaunchSignal',v)).toEqual({applyInstance:'I',taskId:'T',assignee:'yuan2'});
  expect(await final.check!(ctx.look,'rmsLaunched',v)).toMatchObject({recordInstance:'I',applyInstance:'I'});
  v.applyInstance='I';
  expect(await final.check!(ctx.look,'rmsSubmitted',v)).toMatchObject({recordInstance:'I',applyInstance:'I'});
  await expect(final.read(proof)).rejects.toThrow('流程回执');
  db.exec(`UPDATE gxp_rms_print_apply SET flow_status='completed'; UPDATE act_hi_procinst SET STATE_='COMPLETED';
    INSERT INTO gxp_rms_view_apply_infos VALUES('AY','O','A','U'),('AN','O','A','U')`);
  expect(await final.check!(ctx.look,'applyInstance',v)).toMatchObject({recordInstance:'I'});
  expect(await final.read(proof)).toMatchObject({recordId:'A',recordInstance:'I',applyInstance:'I'});
  db.exec("UPDATE gxp_rms_view_apply_infos SET user_id='V' WHERE id='AN'");
  await expect(final.read(proof)).rejects.toThrow('账号');
});

it('预检在任一写入前指出缺失控件；用上游实测版本取行而非固定默认值',async()=>{
  const {ctx}=fixture();
  ctx.config.browser.components.recordPaper={selector:'#my-paper'};
  const recipe=await rmsSeedRecipe({stage:'S08'},ctx.config);
  expect(recipe.gaps?.join()).toContain('addRecord.picker.dialog');
  expect(ctx.config.browser.components.recordPaper).toMatchObject({selector:'#my-paper',options:{dustfree:'灭菌纸'}});
  expect(ctx.config.browser.components.recordRange.options).toEqual({all:'全部'});
  expect(neededVars(recipe.cases,recipe.inputs)).toEqual([]);
  const row=recipe.cases[0].steps.find(s=>s.action==='pickRecord');
  if(row?.action!=='pickRecord')throw new Error('缺少选择');
  expect(resolveStep(row,{rmsSourceYCode:'CODE',rmsSourceYVersion:'2.1',recordId:'A'}))
    .toMatchObject({value:'CODE',version:'2.1',guards:[{component:'applyKey',value:'A'}]});
});

it('S09.template 仅复用本人可见的已办原申请，重启核原批次及绑定版本；不借草稿、复制件或多条候选',async()=>{
  const {db,ctx,addRows}=fixture(true);
  const recipe=await rmsSeedRecipe({stage:'S09',variant:'template'},ctx.config);
  addRows('A');
  const probe={...ctx,batch:'CPMTEST-20261227-0000FFFF'};
  db.exec(`INSERT INTO gxp_rms_print_apply VALUES('A','O','U','U','I','F','completed',0);
    INSERT INTO act_hi_procinst VALUES('A','I','COMPLETED');
    INSERT INTO act_hi_taskinst VALUES('I','2026-12-27','completed');
    INSERT INTO gxp_rms_view_apply_infos VALUES('AY','O','A','U'),('AN','O','A','U');`);
  const proof=(await recipe.read(probe))!;
  expect(proof).toMatchObject({recordId:'A',recordInstance:'I',recordSeedBatch:batch,
    recordDetailYId:'AY',recordDetailNId:'AN',rmsSourceYId:'TY',rmsSourceYDocumentId:'DY'});
  expect(recipe.outputs.every(name=>proof[name])).toBe(true);
  const resumed:SeedRead={...probe,mode:'verify',reused:true,values:proof};
  expect(await recipe.read(resumed)).toEqual(proof);
  expect(await recipe.read({...probe,loginAccount:'yuan2'})).toBeUndefined();
  db.exec("UPDATE gxp_rms_print_details SET copy_from_id='SOURCE' WHERE id='AY'");
  expect(await recipe.read(probe)).toBeUndefined();
  await expect(recipe.read(resumed)).rejects.toThrow('未唯一匹配');
  db.exec("UPDATE gxp_rms_print_details SET copy_from_id=NULL; UPDATE gxp_rms_template_record SET template_record_file_ver_id='changed'");
  await expect(recipe.read(resumed)).rejects.toThrow('来源已变化');
  db.exec("UPDATE gxp_rms_template_record SET template_record_file_ver_id='TV'; INSERT INTO gxp_rms_view_apply_infos VALUES('AY','O','A','U')");
  await expect(recipe.read(probe)).rejects.toThrow('未唯一匹配');
});
