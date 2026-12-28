import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe,expect,it,vi } from 'vitest';
import { loadConfig,root } from '../src/config.js';
import { pairTypes,seedPath,type SeedGoal,type SeedRead } from '../src/engine/seed-contract.js';
import { dmsSeedRecipe } from '../src/engine/dms-seed.js';
import { readDmsSeed } from '../src/integrations/dms-seed.js';
import { LookClient } from '../src/integrations/index.js';
import { neededVars } from '../src/plans/index.js';
import type { Step } from '../src/types.js';

function config(){
  const cfg=loadConfig(path.join(root,'config/environments.example.json'));
  cfg.look.orgId='ORG';
  cfg.automation={allowedAccounts:['maker','qa'],accountId:'maker'};
  cfg.browser.roles.drafter.identity='maker';
  cfg.browser.roles.qaReviewer.identity='qa';
  for(const flow of ['new','revision'] as const)
    cfg.workflow[flow].nodes['QA审核']={roles:['qaReviewer'],fields:[],readOnly:[],agree:'agree',sendBack:'return'};
  return cfg;
}
const ui=(s:Step)=>s.action!=='workflow'&&s.action!=='db'?s.component:s.action;
const steps=async(goal:SeedGoal)=>(await dmsSeedRecipe(goal,config())).cases[0].steps;

describe('DMS 正向备样只执行当前阶段',()=>{
  it.each(pairTypes)('%s 只使用该类型自己的等级，变更、编辑、直发和正式版保持甲乙同类',async variant=>{
    const cfg=config(),key=variant+'Level';
    cfg.vars.pageLevel='P';
    expect((await dmsSeedRecipe({stage:'S01',variant},cfg)).gaps).toContain('缺少测试参数：'+key);
    cfg.vars[key]='{{pageLevel}}';
    expect((await dmsSeedRecipe({stage:'S02',variant},cfg)).gaps).toContain('缺少测试参数：'+key);
    cfg.vars[key]='I';
    const chain=seedPath({stage:'S04',variant});
    const recipes=await Promise.all(chain.map(goal=>dmsSeedRecipe(goal,cfg)));
    const available=new Set<string>();
    for(const recipe of recipes){
      expect(recipe.gaps??[]).toEqual([]);
      expect(recipe.inputs.filter(k=>!available.has(k))).toEqual([]);
      recipe.outputs.forEach(k=>available.add(k));
    }
    const [change,draft,qa,complete]=recipes.map(r=>r.cases[0].steps);
    for(const [steps,type,level] of [[change,'changeChildType','changeChildLevel'],[draft,'childType','childLevel'],
      [qa,'childType','childLevel']] as const){
      expect(steps.filter(s=>ui(s)===type)).toMatchObject([{value:variant},{value:variant}]);
      expect(steps.filter(s=>ui(s)===level)).toMatchObject([{value:'{{'+key+'}}'},{value:'{{'+key+'}}'}]);
    }
    expect(draft.find(s=>ui(s)==='RiskLevel')).toMatchObject({value:'{{pageLevel}}'});
    expect(qa.find(s=>ui(s)==='FormType')).toMatchObject({value:'pageRecord'});
    expect(qa.find(s=>ui(s)==='allow_extend_edit')).toMatchObject({value:'N'});
    expect(qa.filter(s=>ui(s)==='childEdit')).toMatchObject([{value:'Y'},{value:'N'}]);
    expect(recipes[1].edit).toBe('S02');
    expect(recipes[1].outputs).not.toContain('newRecordId');
    expect(draft.filter(s=>ui(s)==='saveChild')).toHaveLength(2);
    expect(draft.at(-1)).toMatchObject({action:'assertMessage',component:'formList'});
    expect(qa.at(-2)).toMatchObject({action:'click',component:'submitNew',receipt:'directLaunch',saveAs:'newInstance'});
    expect(complete.at(-1)).toEqual({action:'db',check:'seedPair.'+variant+'.effective'});
    expect(recipes[3].outputs).toEqual(expect.arrayContaining(['newChildYType','newChildNType']));
  });
  it.each<SeedGoal>([{stage:'S04',variant:'template'},{stage:'S03',variant:'resubmitted'},
    {stage:'S06'},{stage:'S06',variant:'resubmitted'}])('$stage.$variant 所有上游值先核实、再使用',async goal=>{
    const cfg=config(),available=new Set<string>();
    for(const stage of seedPath(goal)){
      const recipe=await dmsSeedRecipe(stage,cfg);
      expect(recipe.inputs.filter(k=>!available.has(k))).toEqual([]);
      expect(recipe.outputs).toContain(recipe.primary);
      const needed=neededVars(recipe.cases,recipe.inputs);
      expect(needed.filter(k=>!Object.hasOwn(cfg.vars,k))).toEqual([]);
      expect(needed).not.toContain('missingSelectionMessage');
      expect(needed).not.toContain('missingUpgradeMessage');
      recipe.outputs.forEach(k=>available.add(k));
    }
  });
  it('模板链只改变甲的类型；原页不提交，QA 阶段不重建原单，生效从原待办续办',async()=>{
    const change=await steps({stage:'S01',variant:'template'});
    expect(change.filter(s=>ui(s)==='changeChildType')).toMatchObject([{value:'templateRecord'},{value:'pageRecord'}]);
    const draft=await steps({stage:'S02',variant:'template'});
    expect(draft.filter(s=>ui(s)==='childType')).toMatchObject([{value:'templateRecord'},{value:'pageRecord'}]);
    expect(draft.some(s=>ui(s)==='submitNew'||ui(s)==='submitChange')).toBe(false);
    const qa=await steps({stage:'S03',variant:'template'});
    expect(qa[0]).toMatchObject({action:'assertValue',component:'fileCode',value:'{{newFileCode}}'});
    expect(qa.some(s=>s.action==='open')).toBe(false);
    expect(qa.at(-1)).toMatchObject({action:'workflow',stopAt:'qaReviewer',saveAs:'newQaTaskId'});
    const complete=await steps({stage:'S04',variant:'template'});
    expect(complete).toMatchObject([{action:'workflow',taskFrom:'newQaTaskId'},{action:'db',check:'seedTemplateEffective'}]);
  });
  it('修订变更与编辑分离，原页保留 N；仅 S06.qa 升乙并发起，不执行负例或重放退回',async()=>{
    const change=await steps({stage:'S05',variant:'change'});
    expect(change.some(s=>ui(s)==='documentreversion')).toBe(false);
    const draft=await steps({stage:'S05'});
    expect(draft.some(s=>s.action==='select'&&s.component==='childEdit'||s.action==='upload')).toBe(false);
    expect(draft.at(-1)).toMatchObject({action:'click',component:'closeChild'});
    expect((await dmsSeedRecipe({stage:'S05'},config())).edit).toBe('S05');
    const qa=await steps({stage:'S06',variant:'qa'});
    expect(qa.filter(s=>s.action==='select'&&s.component==='childEdit')).toMatchObject([{value:'Y'}]);
    expect(qa.filter(s=>ui(s)==='saveChild')).toHaveLength(1);
    expect(qa.map(ui).indexOf('childUpload')).toBeLessThan(qa.map(ui).indexOf('saveChild'));
    expect(qa.some(s=>s.action==='open')).toBe(false);
    expect(qa.at(-3)).toMatchObject({action:'preview',component:'previewMain'});
    expect(qa.at(-2)).toMatchObject({action:'click',receipt:'directLaunch',saveAs:'revisionInstance'});
    expect(qa.at(-1)).toMatchObject({stopAt:'qaReviewer',saveAs:'revisionQaTaskId'});
    expect(await steps({stage:'S06',variant:'returned'})).toMatchObject([{returnAt:'qaReviewer',taskFrom:'revisionQaTaskId'}]);
    const retry=await steps({stage:'S06',variant:'resubmitted'});
    expect(retry.find(s=>ui(s)==='submitRevision')).toMatchObject({guards:expect.arrayContaining([
      {component:'taskId',value:'{{revisionReturnedTaskId}}'},{component:'recordId',value:'{{revisionRecordId}}'}
    ])});
    expect(retry.at(-1)).toMatchObject({stopAt:'qaReviewer',saveAs:'revisionResubmittedTaskId'});
  });
  it('备样默认不暂存主单；原有断点仍按原草稿步骤重建清单，不迁成新单',async()=>{
    const cfg=config();
    for(const goal of seedPath({stage:'S06',variant:'qa'})){
      const direct=await dmsSeedRecipe(goal,cfg);
      for(const step of direct.cases[0].steps){
        expect(ui(step)).not.toMatch(/^(draftList|draftTable|draftOpen|saveChange|saveNew|saveRevision)$/);
        if(step.action==='db')expect(step.check).not.toMatch(/draft/i);
      }
    }
    const previous=await dmsSeedRecipe({stage:'S02'},cfg,true);
    expect(previous.edit).toBeUndefined();
    expect(previous.primary).toBe('newRecordId');
    expect(previous.cases[0].steps.map(ui)).toContain('draftOpen');
    const resumed=await dmsSeedRecipe({stage:'S03',variant:'qa'},cfg,true);
    expect(resumed.inputs).toContain('newRecordId');
    expect(resumed.cases[0].steps[0]).toMatchObject({action:'open',component:'draftList'});
  });
});

const batch='CPMTEST-20261227-00FFAABB';
function fixture(){
  const parent={change_id:'C',detail_id:'D',change_instance:'CI',file_code:'UAT-'+batch+'-M',file_name:batch+'-主记录',
    doc_id:null as string|null,record_id:'R',instance_id:'I'};
  const forms=['Y','N'].map(s=>({id:'F'+s,form_code:'UAT-'+batch+'-'+s,form_type:'pageRecord',
    allow_extend_edit:s,form_file_id:'file'+s,form_ver_id:'version'+s,delete_status:'normal',original_id:'original'+s,
    copy_ref_id:'source'+s,source_parent:'D',source_code:'UAT-'+batch+'-'+s,source_version:'previous'+s}));
  const pending={task_id:'Q',node:'QA审核',assignee:'qa',ended:null as string|null,reason:null as string|null};
  const tasks=[pending];
  const sources=[parent];
  const readRaw=vi.fn(async(tool:string,args:Record<string,unknown>)=>{
    expect(tool).toBe('readonly_sql');
    const sql=String(args.sql);
    expect(sql.trim()).toMatch(/^SELECT/);
    const rows=sql.includes('FROM gxp_dms_flow_document_change')?sources:sql.includes('FROM gxp_dms_form')?forms:tasks;
    return {truncated:false,row_count:rows.length,rows};
  });
  const check=vi.fn();
  const ctx:SeedRead={orgId:'ORG',batch,loginAccount:'maker',mode:'verify',config:config(),
    look:{getOrgId:()=> 'ORG',readRaw,check} as unknown as SeedRead['look'],values:{newRecordId:'R'}};
  return {ctx,parent,sources,forms,tasks,pending,readRaw,check};
}

describe('DMS 只读回执和业务键',()=>{
  it('实际执行变更、草稿、QA 及退回查询；其他起草人和被占用的来源不匹配',async()=>{
    const {ctx}=fixture();
    const db=new DatabaseSync(':memory:');
    try{
      db.exec(`
        CREATE TABLE org_user(user_id,user_account);
        CREATE TABLE act_hi_procinst(BUSINESS_KEY_,PROC_INST_ID_,STATE_);
        CREATE TABLE act_hi_taskinst(ID_,NAME_,ASSIGNEE_,PROC_INST_ID_,END_TIME_,DELETE_REASON_,TASK_DEF_KEY_);
        CREATE TABLE gxp_dms_flow_document_change(id,incident,orgId,creatorId,isDeleted,flow_status);
        CREATE TABLE gxp_dms_document_change_detailed(id,ref_id,orgId,isDeleted,pre_review_type,
          is_form,doc_change_status,file_code,file_name,doc_id);
        CREATE TABLE gxp_dms_flow_new_document(id,orgId,isDeleted,creatorId,doc_change_detail_id,
          change_id,file_code,form_type,allow_extend_edit,incident,flow_status,audit_matrix);
        CREATE TABLE gxp_dms_form(id,ref_id,orgId,isDeleted,form_type,form_code,
          allow_extend_edit,copy_ref_id,form_file_id,form_ver_id,delete_status);
        INSERT INTO org_user VALUES ('U','maker'),('QA','qa');
        INSERT INTO gxp_dms_flow_document_change VALUES ('C','CI','ORG','U',0,'completed');
        INSERT INTO act_hi_procinst VALUES ('C','CI','COMPLETED');
        INSERT INTO gxp_dms_document_change_detailed VALUES
          ('D','C','ORG',0,'fileAddition','Y','pendingExecution','UAT-CPMTEST-20261227-00FFAABB-M','CPMTEST-20261227-00FFAABB-主记录',NULL);
        INSERT INTO gxp_dms_form VALUES
          ('Y','D','ORG',0,'pageRecord','UAT-CPMTEST-20261227-00FFAABB-Y',NULL,NULL,NULL,NULL,'normal'),
          ('N','D','ORG',0,'pageRecord','UAT-CPMTEST-20261227-00FFAABB-N',NULL,NULL,NULL,NULL,'normal');
      `);
      ctx.look.readRaw=async(tool,args)=>{
        expect(tool).toBe('readonly_sql');
        const sql=String(args.sql).replace(/%\((\w+)\)s/g,':$1');
        const rows=db.prepare(sql).all(args.params as Record<string,string>);
        return {truncated:false,row_count:rows.length,rows};
      };
      ctx.mode='probe';ctx.values={};
      await expect(readDmsSeed({stage:'S01',variant:'template'},ctx)).resolves.toBeUndefined();
      const start=await readDmsSeed({stage:'S01'},ctx);
      expect(start).toMatchObject({changeNewRecordId:'C',changeNewDetailId:'D'});
      const edit=await dmsSeedRecipe({stage:'S02'},ctx.config);
      expect(await edit.read(ctx)).toBeUndefined();
      const observed=await edit.read({...ctx,mode:'verify',values:start!});
      expect(observed).toMatchObject({newChildYCode:'UAT-'+batch+'-Y',newChildNCode:'UAT-'+batch+'-N',newChildYType:'pageRecord'});
      expect(observed).not.toHaveProperty('newRecordId');
      await expect(readDmsSeed({stage:'S01'},{...ctx,loginAccount:'qa'})).resolves.toBeUndefined();
      db.exec(`
        INSERT INTO gxp_dms_flow_new_document VALUES
          ('F','ORG',0,'U','D','C','UAT-CPMTEST-20261227-00FFAABB-M','pageRecord','N',NULL,'draft',NULL);
        INSERT INTO gxp_dms_form VALUES
          ('FY','F','ORG',0,'pageRecord','UAT-CPMTEST-20261227-00FFAABB-Y','Y','Y','fileY','verY','normal'),
          ('FN','F','ORG',0,'pageRecord','UAT-CPMTEST-20261227-00FFAABB-N','N','N','fileN','verN','normal');
      `);
      await expect(readDmsSeed({stage:'S01'},ctx)).resolves.toBeUndefined();
      ctx.mode='verify';ctx.values={...start,newRecordId:'F'};
      const draft=await readDmsSeed({stage:'S02'},ctx);
      expect(draft).toMatchObject({newChildYId:'FY',newChildNId:'FN'});
      ctx.config.vars.inspectionRecordLevel='I';
      const pair=()=>readDmsSeed({stage:'S02',variant:'inspectionRecord'},ctx);
      db.exec("ALTER TABLE gxp_dms_form ADD COLUMN risk_level TEXT; UPDATE gxp_dms_form SET form_type='inspectionRecord',risk_level='I'");
      await expect(pair()).resolves.toMatchObject({newChildYType:'inspectionRecord',newChildNType:'inspectionRecord'});
      db.exec("UPDATE gxp_dms_form SET risk_level='P' WHERE id='N'");
      await expect(pair()).rejects.toThrow('等级不符');
      db.exec("UPDATE gxp_dms_form SET risk_level='I'; UPDATE gxp_dms_form SET form_type='pageRecord' WHERE id='FN'");
      await expect(pair()).rejects.toThrow('记录类型');
      db.exec("UPDATE gxp_dms_form SET form_type='pageRecord'");
      db.exec(`
        UPDATE gxp_dms_flow_new_document SET flow_status='inprocess',incident='FI' WHERE id='F';
        INSERT INTO act_hi_procinst VALUES ('F','FI','ACTIVE');
        INSERT INTO act_hi_taskinst VALUES ('Q','QA审核','QA','FI',NULL,NULL,'task-Q');
      `);
      ctx.values={...draft,newInstance:'FI',newQaTaskId:'Q'};
      await expect(readDmsSeed({stage:'S03',variant:'qa'},ctx)).resolves.toMatchObject({newQaTaskId:'Q'});
      ctx.config.workflow.new.nodes={};
      db.exec("UPDATE act_hi_taskinst SET NAME_='{multilingual}node'");
      const update=db.prepare('UPDATE gxp_dms_flow_new_document SET audit_matrix=?');
      const setRole=(varName:string)=>update.run(JSON.stringify({matrixes:{'task-Q':[{id:'qa',varName}]}}));
      setRole('QAConfirm');
      await expect(readDmsSeed({stage:'S03',variant:'qa'},ctx)).rejects.toThrow('当前待办不属于');
      setRole('QAreview');
      await expect(readDmsSeed({stage:'S03',variant:'qa'},ctx)).resolves.toMatchObject({newQaTaskId:'Q'});
      db.exec(`
        UPDATE act_hi_taskinst SET END_TIME_='now',DELETE_REASON_='completed' WHERE ID_='Q';
        INSERT INTO act_hi_taskinst VALUES ('B','起草','U','FI',NULL,NULL,'task-B');
      `);
      await expect(readDmsSeed({stage:'S03',variant:'returned'},ctx)).resolves.toMatchObject({newReturnedTaskId:'B'});
    }finally{db.close()}
  });
  it.each(pairTypes)('%s 办结核对主件、甲乙类型和实际版本；乙退化为页记录不能通过',async variant=>{
    const cfg=config();
    const look=new LookClient(cfg.look);
    const vars={newRecordId:'R',newInstance:'I',newFileCode:'M',changeNewRecordId:'C',changeNewDetailId:'D',
      newChildYId:'Y',newChildNId:'N',newChildYCode:'childY',newChildNCode:'childN'};
    let nType:string=variant;
    Object.assign(look,{currentScope:async()=>({}),rows:{async one(table:string,keys:Record<string,string>){
      if(table==='new')return {file_code:'M',form_type:'pageRecord',allow_extend_edit:'N',
        doc_change_detail_id:'D',change_id:'C',incident:'I',flow_status:'completed'};
      expect(table).toBe('document');
      const side=keys.data_source_id,main=side==='R';
      expect(keys.doc_type).toBe(main?'mainDocument':'recordDocument');
      return {id:'document-'+side,file_id:'file-'+side,file_ver_id:'version-'+side,file_version:'1.0',
        file_status:'effective',incident:'I',file_code:main?'M':'child'+side,
        form_type:main?'pageRecord':side==='Y'?variant:nType,allow_extend_edit:main?'N':side,
        main_file_id:'file-R',main_file_version:'1.0'};
    }}});
    const check=()=>look.check('seedPair.'+variant+'.effective',vars);
    await expect(check()).resolves.toMatchObject({newChildYDocumentId:'document-Y',newChildNFileVerId:'version-N'});
    await expect(look.check('newEffective',vars)).rejects.toThrow('form_type');
    nType='pageRecord';
    await expect(check()).rejects.toThrow('form_type');
  });
  it('仅无匹配可返回空；重复来源、异批和被替换的主键必须阻断',async()=>{
    const {ctx,parent,sources}=fixture();
    const run=()=>readDmsSeed({stage:'S02'},ctx);
    parent.record_id='other';
    await expect(run()).rejects.toThrow('原单主键');
    parent.record_id='R';
    ctx.batch='CPMTEST-20261227-12345678';
    await expect(run()).rejects.toThrow('不属于本批次');
    ctx.mode='probe';
    sources.push(parent);
    await expect(run()).rejects.toThrow('唯一');
    sources.length=0;
    await expect(run()).resolves.toBeUndefined();
  });
  it('核对确认后的机构和账号、来源复制链、原始开关值及绑定版本',async()=>{
    const {ctx,forms,readRaw}=fixture();
    const run=()=>readDmsSeed({stage:'S02'},ctx);
    await expect(run()).resolves.toMatchObject({newRecordId:'R',newChildYId:'FY',newChildNId:'FN',newChildYType:'pageRecord'});
    expect(readRaw.mock.calls[0][1].params).toMatchObject({account:'maker',orgId:'ORG',recordId:'R'});
    forms[1].source_parent='other';
    await expect(run()).rejects.toThrow('来源');
    forms[1].source_parent='D';
    forms[0].form_type='templateRecord';
    await expect(run()).rejects.toThrow('类型');
    await expect(readDmsSeed({stage:'S02',variant:'template'},ctx)).resolves.toMatchObject({newChildYType:'templateRecord'});
    forms[1].form_ver_id=forms[0].form_ver_id;
    await expect(readDmsSeed({stage:'S02',variant:'template'},ctx)).rejects.toThrow('独立');
  });
  it('审批与退回只沿原实例继续，核实 QA、起草人和重提后的新任务',async()=>{
    const {ctx,pending,tasks}=fixture();
    ctx.values.newQaTaskId='Q';
    const qa=()=>readDmsSeed({stage:'S03',variant:'qa'},ctx);
    await expect(qa()).resolves.toMatchObject({newInstance:'I',newQaTaskId:'Q'});
    pending.node='QA确认';
    await expect(qa()).rejects.toThrow('授权账号或节点');
    Object.assign(pending,{node:'QA审核',ended:'now',reason:'completed'});
    tasks.push({task_id:'BACK',node:'起草',assignee:'maker',ended:null,reason:null});
    const returned=await readDmsSeed({stage:'S03',variant:'returned'},ctx);
    expect(returned?.newReturnedTaskId).toBe('BACK');
    ctx.values=returned!;
    Object.assign(tasks[1],{ended:'later',reason:'completed'});
    tasks.push({task_id:'NEXT',node:'QA审核',assignee:'qa',ended:null,reason:null});
    await expect(readDmsSeed({stage:'S03',variant:'resubmitted'},ctx)).resolves
      .toMatchObject({newQaTaskId:'Q',newReturnedTaskId:'BACK',newResubmittedTaskId:'NEXT'});
    pending.reason='cancelled';
    await expect(readDmsSeed({stage:'S03',variant:'resubmitted'},ctx)).rejects.toThrow('原 QA');
  });
  it('修订暂存 Y/N 复制链必须独立，发起时乙不能冒用原版本',async()=>{
    const {ctx,parent,forms,check}=fixture();
    parent.doc_id='old';
    ctx.values={revisionRecordId:'R'};
    check.mockResolvedValue({b4ChildYId:'FY',b4ChildNId:'FN'});
    await expect(readDmsSeed({stage:'S05'},ctx)).resolves.toMatchObject({revisionChildNId:'FN',newChildNId:'originalN'});
    forms[1].allow_extend_edit='Y';
    forms[1].form_ver_id='previousN';
    await expect(readDmsSeed({stage:'S06',variant:'qa'},ctx)).rejects.toThrow('本行独立工作版本');
  });
});
