import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { afterEach, expect, it } from 'vitest';
import { chooseMembers, emptyControls, openApproval, type MatrixMember } from '../src/browser/flow.js';
import { loadConfig, root, selfReviewNodes } from '../src/config.js';
import type { Batch, Driver, Look } from '../src/engine/model.js';
import { runBatch } from '../src/engine/runner.js';
import { Blocked, type FlowStep, type UiStep } from '../src/types.js';
import { editMembers, workflowEvidence } from '../src/workflow/evidence.js';
import { matrixPicks } from '../src/workflow/calibration.js';

const dbs:DatabaseSync[]=[];
afterEach(()=>{for(const db of dbs.splice(0))db.close()});

// Run the actual Look SQL against a small local schema, including the
// business-key and actor joins. The UI dispatch mutates only this fixture.
function scenario(flow:'change'|'new'='change'){
  const db=new DatabaseSync(':memory:');
  dbs.push(db);
  const cfg=loadConfig(path.join(root,'config/environments.example.json'));
  cfg.look.orgId='O';
  cfg.automation={allowSelfReview:true,accountId:'yuan1',allowedAccounts:['yuan3','yuan4'],dualSignAccounts:['yuan3','yuan4']};
  cfg.browser.roles.drafter.identity='yuan3';
  cfg.browser.roles.departmentReviewer.identity=cfg.browser.roles.qaReviewer.identity='yuan4';
  cfg.workflow[flow].timeoutMs=500;
  cfg.recipients=[];cfg.recipientControls={};
  const actor=(identity:string)=>({orgId:'O',orgName:'test',identity});
  const instance=flow==='change'?'changeNewInstance':'newInstance';
  const step:FlowStep={action:'workflow',flow,instance};
  const batch:Batch={
    batch:'CPMTEST-1',id:'R',task:{id:'T',branchId:'seed'},caseIndex:0,stepIndex:0,createdAt:'',updatedAt:'',
    config:cfg,status:'RUNNING',tasks:{},publication:[],results:[],vars:{[instance]:'I',[instance.replace('Instance','RecordId')]:'R'},
    sessions:{drafter:actor('yuan3'),departmentReviewer:actor('yuan4'),qaReviewer:actor('yuan4')},
    events:[{name:'capture:'+instance,role:'drafter',outcome:'ok',step:1,caseId:'S01',ms:1,at:''}],
    plan:{id:'P',suite:'acceptance',createdAt:'',actions:[],writes:[],needed:[],gaps:[],targets:[],
      roles:['drafter','departmentReviewer','qaReviewer'],cases:[{id:'S01',title:'DMS',role:'drafter',actions:[],steps:[step]}]}
  };
  db.exec(`
    CREATE TABLE org_user(user_id,user_account);
    CREATE TABLE act_hi_procinst(BUSINESS_KEY_,PROC_INST_ID_,STATE_,END_TIME_);
    CREATE TABLE act_ru_task(ID_,NAME_,TASK_DEF_KEY_,ASSIGNEE_,PROC_INST_ID_);
    CREATE TABLE act_hi_taskinst(ID_,NAME_,TASK_DEF_KEY_,ASSIGNEE_,PROC_INST_ID_,END_TIME_,DELETE_REASON_);
    CREATE TABLE cpm_ext_task_state(task_id,orgId,incident,task_user_id,isDeleted,state,operation_name);
    CREATE TABLE gxp_dms_flow_document_change(id,orgId,creatorId,isDeleted,incident,flow_status,audit_matrix);
    CREATE VIEW gxp_dms_flow_new_document AS SELECT * FROM gxp_dms_flow_document_change;
    INSERT INTO org_user VALUES ('D','yuan3'),('A','yuan4'),('X','yuan2');
    INSERT INTO gxp_dms_flow_document_change VALUES ('R','O','D',0,'I','inprocess',NULL);
    INSERT INTO act_hi_procinst VALUES ('R','I','ACTIVE',NULL);
    INSERT INTO act_ru_task VALUES ('T1','{multilingual}审核','key1','A','I');
  `);
  function matrix(varName:string,id='A'){
    db.prepare('UPDATE gxp_dms_flow_document_change SET audit_matrix=?')
      .run(JSON.stringify({matrixes:{key1:[{id:'picker',varName,required:true}]},controlValue:{picker:[{id}]}}));
  }
  matrix(flow==='new'?'QAreview':'Reviewer');
  const look:Look={
    check:async()=>{},verifyScope:async()=>{},verifyPublication:async()=>[],getOrgId:()=>cfg.look.orgId,
    async readRaw(tool,args){
      expect(tool).toBe('readonly_sql');
      const sql=String(args.sql).replace(/%\((\w+)\)s/g,':$1');
      const rows=db.prepare(sql).all(args.params as Record<string,string>);
      return {rows,row_count:rows.length,truncated:false};
    }
  };
  const writes:UiStep[]=[];
  const flags={interrupt:false,changeOnOpen:false};
  const driver:Driver={
    readTasks:async()=>{throw Error('动态审批不使用未标定的监控表')},
    session:async role=>batch.sessions[role],screenshot:async()=>{},executeBatch:async()=>{throw Error('unexpected')},
    async execute(role,action){
      if(action.action==='open'&&flags.changeOnOpen)db.exec("UPDATE act_ru_task SET ASSIGNEE_='X'");
      if(!action.write)return;
      expect(batch.pending).toMatchObject({taskId:'T1',taskKey:'key1',instanceId:'I',role});
      writes.push(action);
      db.exec(`
        INSERT INTO act_hi_taskinst SELECT *,'ended','completed' FROM act_ru_task;
        DELETE FROM act_ru_task;
        INSERT INTO cpm_ext_task_state SELECT ID_,'O','I',ASSIGNEE_,0,'150','ProcessDesigner.approve' FROM act_hi_taskinst;
        UPDATE act_hi_procinst SET STATE_='COMPLETED';
      `);
      if(flags.interrupt)throw new Blocked('写后断开');
    }
  };
  const run=async()=>{batch.status='RUNNING';await runBatch(batch,driver,look,()=>{},tmpdir())};
  return {db,batch,step,look,writes,flags,run,matrix,driver};
}

function calibrateChange(batch:Batch){
  const slot=(varName:string,controlIds:string[],roles=['drafter','departmentReviewer'])=>({
    roles,agree:'agree',sendBack:'sendBack',readOnly:[],fields:[],matrix:{orgId:'O',varName,controlIds}
  });
  batch.config.workflow.change.nodes={
    key1:slot('Reviewer',['picker']),key2:slot('Approver',['r']),
    key3:slot('QA',['qa-one','qa-two'],['drafter','qaReviewer']),
    key4:slot('CompanyDocManager',['approval']),key5:slot('approver1',['extra'],['departmentReviewer'])
  };
}

function useW1(batch:Batch,db:DatabaseSync){
  batch.config.automation={allowSelfReview:true,accountId:'yuan1',allowedAccounts:['yuan1','yuan2']};
  for(const [role,session] of Object.entries(batch.sessions)){
    session.identity=batch.config.browser.roles[role].identity=role==='drafter'?'yuan1':'yuan2';
  }
  db.exec("UPDATE org_user SET user_account='yuan1' WHERE user_id='D'; UPDATE act_ru_task SET ASSIGNEE_='D'");
}

it.each(['mainForm','self','independent','editAfterSave','missingReceipt','conflict','invalidForm','failedPicker',
  'resumePicker','lostPicker','changedAssessment','existingMain'] as const)(
  '变更评估 %s：绑定两条子记录，严格按发布的保存时机核实，未核实不重放',async(mode)=>{
  const {db,batch,step,run,driver,matrix,writes,look}=scenario();
  db.exec(`
    DELETE FROM gxp_dms_flow_document_change;
    ALTER TABLE gxp_dms_flow_document_change ADD COLUMN change_reason;
    CREATE TABLE gxp_dms_document_change_detailed(id,ref_id,orgId,creatorId,isDeleted,
      responsibler_id,file_code,file_name,file_code_strategy_id,file_type_id,pre_review_type,is_form);
    CREATE TABLE gxp_dms_form(orgId,ref_id,isDeleted,form_code);
    CREATE TABLE gxp_dms_change_assessment_detailed(orgId,creatorId,change_doc_id,change_evaluation_id,
      serial_no,evaluation_item,evaluation_result,remarks,isDeleted);
    CREATE TABLE gxp_dms_sys_check_item(id,orgId,group_id,isDeleted);
    INSERT INTO gxp_dms_sys_check_item VALUES ('a','O','G',0),('b','O','G',0),('old','O','G',1);
    INSERT INTO gxp_dms_change_assessment_detailed VALUES
      ('O','D','R','a',1,'A','','',0),('O','D','R','b',2,'B','','',0),('O','D','R','old',2,'B','','',0);
    INSERT INTO gxp_dms_document_change_detailed
      VALUES ('D1','R','O','D',0,'D','UAT-CPMTEST-1-M','CPMTEST-1-主记录','manual','qa','fileAddition','Y');
    INSERT INTO gxp_dms_form VALUES ('O','D1',0,'UAT-CPMTEST-1-Y'),('O','D1',0,'UAT-CPMTEST-1-N');
  `);
  if(mode==='self'){useW1(batch,db);calibrateChange(batch)}
  batch.vars={batch:batch.batch,loginAccount:batch.sessions.drafter.identity,fileCodeStrategy:'manual',fileType:'qa'};
  batch.events=[];
  batch.plan.cases[0].steps=[
    {action:'fill',component:'changeFileCode',value:'UAT-{{batch}}-M'},
    {action:'click',component:'submitChange',write:'submit',receipt:'changeLaunch',
      guards:[{component:'changeTitle',value:'{{batch}}-新增'}]},step
  ];
  batch.stepIndex=1;
  const approve=driver.execute;
  const separate=mode==='independent'||mode==='editAfterSave';
  batch.config.browser.timeoutMs=30;
  const {appId,projectId}=batch.config.look;
  look.currentScope=async()=>({app_id:appId,project_id:projectId,site_out_id:'site',
    environment:'development',activation_id:'dev',profile_revision:'profile',database_scope:'db'});
  const read=look.readRaw!;
  look.readRaw=async(tool,args)=>{
    if(!String(args.sql).includes('inbiz_appsite'))return read(tool,args);
    expect(args.params).toEqual({app:appId,site:'site'});
    const table={widget:'["EditableTable"]',model:'["gxp_dms_change_assessment_detailed"]',
      link_field:'["change_doc_id"]',save_mode:JSON.stringify([separate?mode:'mainForm'])};
    return {truncated:false,rows:[{...table,active_page:1,dev_page:0},
      {...table,active_page:0,dev_page:1,save_mode:mode==='conflict'?'["independent"]':table.save_mode}]};
  };
  const saveRows=()=>db.exec("UPDATE gxp_dms_change_assessment_detailed SET evaluation_result='N',remarks='test' WHERE change_evaluation_id<>'old'");
  let submitted=0,edited=0,pickerCalls=0,released=0;
  const resume=['resumePicker','lostPicker','changedAssessment','existingMain'].includes(mode);
  if(resume){
    driver.bindEdit=async(stage,value)=>({stage,value,role:'drafter',component:'changeTitle',
      page:'wenjianbiangengliucheng',tabId:'original'});
    driver.assertEdit=async edit=>{
      expect(edit.tabId).toBe('original');
      if(mode==='lostPicker')throw new Blocked('原编辑页已重载');
    };
    driver.releaseEdit=async()=>{released++};
  }
  driver.prepareChange=async(_,__,before)=>{
    if(resume&&edited)return mode==='changedAssessment'?3:2;
    await before!();
    edited++;
    expect(batch.pending?.control).toBe(separate?'changeAssessment':undefined);
    if(separate)saveRows();
    return 2;
  };
  driver.flowMembers=async(_,members,guards,progress)=>{
    pickerCalls++;
    expect(batch.vars.changeNewRecordId).toBe('R');
    if(mode==='self')expect(members.map(m=>m.account)).toEqual(['yuan1','yuan1','yuan1','yuan2','yuan1']);
    else expect(members.every(m=>m.account==='yuan4')).toBe(true);
    expect(guards).toHaveLength(1);
    return members.filter(m=>m.varName!=='approver1').map(m=>{
      if((mode==='failedPicker'||resume&&pickerCalls===1)&&m.varName==='QA')throw new Blocked('QA：未回显唯一完整复核账号');
      const guard={component:'matrix.'+m.id,value:m.account};
      progress!(guard,m.displayName!);
      return guard;
    });
  };
  driver.checkSubmit=async(_,action)=>{
    expect(action.guards).toHaveLength(5);
    expect(batch.pending).toBeUndefined();
    if(mode==='invalidForm')throw new Blocked('发起前校验未通过：请填写变更原因');
  };
  driver.execute=async(role,action)=>{
    if(action.write!=='submit')return approve(role,action);
    submitted++;
    expect(batch.pending?.control).toBe('submitChange');
    if(!separate)expect(batch.pending).toMatchObject({objectId:'R',assessmentRows:2});
    expect(action.guards).toHaveLength(5);
    db.exec("INSERT INTO gxp_dms_flow_document_change VALUES ('R','O','D',0,'I','inprocess',NULL,'CPMTEST-1-新增')");
    if(mode==='mainForm'||mode==='self'||resume)saveRows();
    matrix('Reviewer',mode==='self'?'D':'A');
  };
  await run();
  if(resume){
    expect(batch.status,batch.message).toBe('BLOCKED');
    expect(batch.pending).toBeUndefined();
    expect(batch.matrixCheckpoint).toEqual({step:1,recordId:'R',detailId:'D1',assessmentRows:2});
    expect(batch.edit).toMatchObject({tabId:'original',stage:'S01',value:'CPMTEST-1-新增'});
    if(mode==='existingMain')db.exec("INSERT INTO gxp_dms_flow_document_change VALUES ('R','O','D',0,NULL,'draft',NULL,'CPMTEST-1-新增')");
    await run();
    if(mode!=='resumePicker'){
      expect(batch.status).toBe('BLOCKED');
      expect([submitted,edited,pickerCalls,released,writes.length]).toEqual([0,1,1,0,0]);
      return;
    }
    expect([submitted,edited,pickerCalls,released],batch.message).toEqual([1,1,2,1]);
    expect(batch.edit).toBeUndefined();
    expect(batch.matrixCheckpoint).toBeUndefined();
  }
  if(mode==='invalidForm'||mode==='failedPicker'){
    expect(batch.message).toContain(mode==='invalidForm'?'请填写变更原因':'QA：未回显');
    expect([submitted,edited,writes.length]).toEqual([0,1,0]);
    expect(batch.pending).toBeUndefined();
    expect(batch.events.some(e=>e.name.includes('部门审核')&&e.name.includes('yuan4（已回读）'))).toBe(true);
    expect(batch.events.some(e=>e.name.includes('QA审核'))).toBe(mode==='invalidForm');
    return;
  }
  if(mode==='conflict'){
    expect([submitted,edited,writes.length]).toEqual([0,0,0]);
    expect(batch.message).toContain('保存方式不一致');
    return;
  }
  if(mode==='missingReceipt'){
    expect(batch.pending).toMatchObject({control:'submitChange',assessmentRows:2,objectId:'R'});
    await run();
    expect([submitted,edited,writes.length]).toEqual([1,1,0]);
    expect(batch.pending?.control).toBe('submitChange');
    return;
  }
  expect(batch.results[0],batch.message).toMatchObject({status:'PASSED'});
  expect(batch.vars).toMatchObject({changeNewRecordId:'R',changeNewDetailId:'D1',changeNewInstance:'I'});
  expect(batch.receipts?.map(r=>r.control)).toEqual(separate?['changeAssessment','submitChange','agree']:
    ['submitChange','changeAssessment','agree']);
  if(mode==='self')expect(batch.receipts?.at(-1)).toMatchObject({role:'drafter',detail:expect.stringContaining('150 / ProcessDesigner.approve')});
  expect(writes).toHaveLength(1);
});

it('标定的动态栏逐节点选择：保留显式选人、强制独立复核和 W2 未授权限制',async()=>{
  const {batch,db,step,look}=scenario();
  calibrateChange(batch);
  const pick=(prior:UiStep[]=[])=>matrixPicks(batch.config,step,batch.sessions,batch.plan.roles,prior);
  expect([...pick().values()].every(m=>m.account==='yuan4')).toBe(true);
  useW1(batch,db);
  expect(selfReviewNodes(batch.config,'drafter','yuan1').map(p=>p.node)).toEqual(['key1','key2','key3','key4']);
  expect(selfReviewNodes(batch.config,'drafter','yuan1','other')).toEqual([]);
  const explicit:UiStep={action:'selectMember',flow:'change',node:'key1',component:'dept',value:'yuan2'};
  const picks=pick([explicit]);
  delete batch.vars[step.instance];
  const expected=['yuan2','yuan1','yuan1','yuan2','yuan1'];
  expect(editMembers(batch,step,picks).map(m=>m.account)).toEqual(expected);
  expect((await workflowEvidence(batch,step,look).members(picks,true)).map(m=>m.account)).toEqual(expected);
  expect(()=>pick([{...explicit,value:'yuan4'}])).toThrow('审批人');
  batch.config.automation!.selfReviewGrants=[{identity:'yuan1',orgId:'O',role:'drafter',flow:'change',node:'key3'}];
  expect([...pick().values()].map(m=>m.account)).toEqual(['yuan2','yuan2','yuan1','yuan2','yuan2']);
  batch.config.automation!.allowSelfReview=false;
  expect([...pick().values()].every(m=>m.account==='yuan2')).toBe(true);
});

it('原单回读区分起草人和独立复核人，已有异号不重选',async()=>{
  const {batch,db,step,look,matrix}=scenario();
  useW1(batch,db);calibrateChange(batch);
  db.exec("UPDATE gxp_dms_flow_document_change SET incident=''");
  const picks=matrixPicks(batch.config,step,batch.sessions,batch.plan.roles,[]);
  const read=()=>workflowEvidence(batch,step,look).members(picks);
  matrix('Reviewer','D');
  expect(await read()).toMatchObject([{account:'yuan1',selected:true}]);
  matrix('Reviewer','X');
  await expect(read()).rejects.toThrow('不覆盖');
});

it.each(['错控件','错变量','无选人','权限已关闭','错节点同名'] as const)('动态自审遇到%s不派发',async reason=>{
  const {db,batch,run,writes,matrix}=scenario();
  useW1(batch,db);calibrateChange(batch);
  matrix(reason==='错变量'?'QA':'Reviewer','D');
  if(reason==='错控件')batch.config.workflow.change.nodes.key1.matrix!.controlIds=['other'];
  if(reason==='无选人')db.exec('UPDATE gxp_dms_flow_document_change SET audit_matrix=NULL');
  if(reason==='权限已关闭')batch.config.automation!.allowSelfReview=false;
  if(reason==='错节点同名')db.exec("UPDATE act_ru_task SET TASK_DEF_KEY_='other',NAME_='key1'");
  await run();
  expect(batch.status).toBe('BLOCKED');
  expect(writes).toHaveLength(0);
});

it('动态同意只认原单、原任务及完整 150 回执；写后断开不会重按',async()=>{
  const {batch,flags,run,writes}=scenario();
  flags.interrupt=true;
  await run();
  expect(batch.pending?.taskKey).toBe('key1');
  flags.interrupt=false;
  await run();
  expect(batch.results[0].status).toBe('PASSED');
  expect(batch.receipts?.[0]).toMatchObject({role:'departmentReviewer',objectId:'I',detail:expect.stringContaining('150 / ProcessDesigner.approve')});
  expect(batch.pending).toBeUndefined();
  expect(writes).toHaveLength(1);
});

it.each([
  "UPDATE cpm_ext_task_state SET state='151'",
  "UPDATE cpm_ext_task_state SET operation_name='ProcessDesigner.reject'",
  "UPDATE act_hi_taskinst SET TASK_DEF_KEY_='other'",
  "UPDATE act_hi_taskinst SET DELETE_REASON_='cancelled'",
  "UPDATE cpm_ext_task_state SET task_user_id='X'",
  'INSERT INTO cpm_ext_task_state SELECT * FROM cpm_ext_task_state'
])('实例完成也不接受矛盾回执：%s',async sql=>{
  const {db,batch,flags,run,writes}=scenario();
  flags.interrupt=true;
  await run();
  db.exec(sql);
  await run();
  expect(batch.status).toBe('BLOCKED');
  expect(batch.pending?.taskId).toBe('T1');
  expect(writes).toHaveLength(1);
});

it.each(['另一机构','其他原单','W2 起草人自审','另一泳道','打开后转办','未标定退回','显式 QA 断言'] as const)('%s 不派发审批',async reason=>{
  const {db,batch,run,writes,flags,step,matrix}=scenario();
  if(reason==='另一机构')db.exec("UPDATE gxp_dms_flow_document_change SET orgId='X'");
  if(reason==='其他原单')db.exec("UPDATE act_hi_procinst SET BUSINESS_KEY_='X'");
  if(reason==='W2 起草人自审'){matrix('Reviewer','D');db.exec("UPDATE act_ru_task SET ASSIGNEE_='D'")}
  if(reason==='另一泳道'){matrix('Reviewer','X');db.exec("UPDATE act_ru_task SET ASSIGNEE_='X'")}
  if(reason==='打开后转办')flags.changeOnOpen=true;
  if(reason==='未标定退回')step.returnAt='departmentReviewer';
  if(reason==='显式 QA 断言')step.qaChecks=['preview','allow_extend_edit'];
  await run();
  expect(batch.status).toBe('BLOCKED');
  expect(writes).toHaveLength(0);
});

it('新增 QA 按 task_def_key 和矩阵变量停留；上游造样不附加未声明的 QA 断言',async()=>{
  const stop=scenario('new');
  stop.step.stopAt='qaReviewer';stop.step.saveAs='newQaTaskId';
  await stop.run();
  expect(stop.batch.vars.newQaTaskId).toBe('T1');
  expect(stop.writes).toHaveLength(0);
  const finish=scenario('new');
  await finish.run();
  expect(finish.batch.results[0].status).toBe('PASSED');
  expect(finish.batch.receipts?.[0].role).toBe('qaReviewer');
});

it('W2 只按当前表单的单批或双批字段选人，不继承已办变更的控件 ID 或审批人',async()=>{
  const {db,batch,step,look,matrix}=scenario();
  const proof=workflowEvidence(batch,step,look);
  const members=()=>proof.members('yuan4',true);
  const roles=await members();
  expect(roles.map(m=>m.varName)).toEqual(['Reviewer','Approver','QA','approver1','CompanyDocManager']);
  expect(roles.every(m=>m.account==='yuan4'&&!m.selected&&m.id===m.varName)).toBe(true);
  db.exec("UPDATE act_hi_procinst SET STATE_='COMPLETED';UPDATE gxp_dms_flow_document_change SET flow_status='completed'");
  matrix('Reviewer','X');
  expect(await members()).toEqual(roles);
  await expect(proof.members('yuan3',true)).rejects.toThrow('自审');
  await expect(proof.members('yuan2',true)).rejects.toThrow('排除');
});

it('真实浏览器按可见矩阵字段选人并保留已有选人；待办仅绑定本单同意按钮',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage();
    await page.setContent(`<section data-audit-matrix>
      <button data-type=member data-component-key=Reviewer id=picker onclick="choice.hidden=false">请选择人员</button>
      <div id=choice role=listbox class=ant-select-dropdown hidden>
        <button onclick="picker.innerText='复核人(yuan4)';choice.hidden=true">复核人(yuan4)</button>
        <button>另一个(yuan40)</button>
      </div>
      <table><thead><tr><th>QA审核</th><th>批准人</th></tr></thead>
        <tbody><tr><td><span data-type=member>复核人(yuan4)</span></td><td><span data-type=member>其他(yuan2)</span></td></tr></tbody>
      </table></section>`);
    const member=(id:string,displayName:string):MatrixMember=>({id,displayName,varName:id,taskKey:'t-'+id,
      required:true,selected:false,account:'yuan4'});
    const select=(members:MatrixMember[])=>chooseMembers(page,members,1300,async()=>{},emptyControls());
    const selected=await select([member('Reviewer','部门审核'),member('QA','QA审核')]);
    expect(selected.map(item=>item.value)).toEqual(['yuan4','yuan4']);
    await expect(select([member('CompanyDocManager','批准人')])).rejects.toThrow('不覆盖');
    await page.setContent(`<button>同意</button><section class=pageContainer_wendang-wodedaiban>
      <table><tr data-row-key=T1><td><button onclick="detail.hidden=false">办理</button></td></tr></table></section>
      <form id=detail hidden data-task-id=T1 data-instance-id=I>
        <textarea placeholder="请输入审批意见"></textarea><button type=button>同 意</button></form>`);
    const controls=emptyControls();
    const target={id:'T1',instance:'I',recordId:'R',node:'n',assignee:'yuan4',button:'agree',stop:false};
    const result=await openApproval(page,target,{components:{},timeoutMs:1500} as any,async()=>{},async()=>{},controls);
    expect(result.opinion).toBe('flowOpinion');
    const {scope,selector}=controls.fields.agree;
    expect(await page.locator(scope!).locator(selector!).count()).toBe(1);
    await page.locator('#detail').evaluate(n=>n.setAttribute('data-instance-id','different'));
    await expect(controls.checks.get('taskId')!.check()).rejects.toThrow();
  }finally{await browser.close()}
},20000);

it('MyInbox 搜实例、核任务行、点流程名称，页签三键变化后拒绝审批',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage();
    await page.route('http://localhost/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`
      <section class="pageContainer_wendang-wodedaiban--1">
        <input type="search" placeholder="实例号、发起人、流程名称、摘要" onkeydown="if(event.key==='Enter'&&this.value==='I') rows.hidden=false">
        <table><thead><tr><th></th><th>实例号</th><th>流程名称</th></tr></thead>
        <tbody id=rows hidden>
          <tr data-row-key=T10><td></td><td>I</td><td><button class=ant-btn-link title="无关流程">无关流程</button></td></tr>
          <tr data-row-key=T1><td><button class=ant-btn-link onclick="window.wrong=true">日志</button></td><td>I</td>
          <td><button class=ant-btn-link title="文件变更申请流程"
            onclick="detail.hidden=false;history.pushState({},'','/#/change:I?id=R&amp;taskId=T1&amp;instanceId=I&amp;source=inbox')">
            <span>文件变更申请流程</span></button></td></tr>
        </tbody></table></section>
        <button>同意</button>
        <div id=detail hidden class=gxpTabContent><div class=inbiz-ProcessButton>
          <textarea placeholder="请输入审批意见，只限163个字符。"></textarea>
          <div class=buttonList><button><span>同 意</span></button><button>不同意</button></div>
        </div></div>`}));
    await page.goto('http://localhost/inbox');
    const controls=emptyControls();
    const target={id:'T1',instance:'I',recordId:'R',node:'n',assignee:'yuan4',button:'agree',stop:false};
    const result=await openApproval(page,target,{components:{},timeoutMs:1700} as any,async()=>{},async()=>{},controls);
    expect(await page.evaluate(()=>Object.hasOwn(window,'wrong'))).toBe(false);
    expect(await page.locator('input').inputValue()).toBe('I');
    expect(result.opinion).toBe('flowOpinion');
    const {scope,selector}=controls.fields.agree;
    expect(await page.locator(scope!).locator(selector!).innerText()).toBe('同 意');
    const verify=controls.checks.get('taskInstance')!.check;
    await verify();
    const actual=page.url();
    for(const route of ['taskId=T1&taskId=T10','id=other','instanceId=I2','source=archive']){
      await page.evaluate(url=>history.replaceState({},'',url),actual.replace(new RegExp(route.split('=')[0]+'=[^&]+'),route));
      await expect(verify()).rejects.toThrow('待办页签');
    }
  }finally{await browser.close()}
},15000);
