import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname,join } from 'node:path';
import { calibrated,dms } from './pilot-fixtures.js';
import type { Row } from '../src/acceptance/state.js';

const cleanup:Array<()=>void>=[];
afterEach(()=>{for(const dispose of cleanup.splice(0).reverse())dispose();vi.unstubAllEnvs();vi.resetModules()});
const published='f'.repeat(32);
it('显式恢复仅识别同一流水的空复测；实际推进、待核或已获许可均不再分配机会',async()=>{
  const {restoredChange}=await import('../src/acceptance/tasks.js');
  const row:Row={id:'B2.switch',itemId:'B2',title:'切换',status:'BLOCKED',mode:'dedicated',attempts:[
    {id:'attempt1',mode:'dedicated',lane:'W1',started:'1',ended:'2',outcome:'BLOCKED',seed:{
      journalId:'seed',targetNodeId:'dms.doc_change_new',status:'BLOCKED',reused:[],created:[],exports:[],auditCount:0,
      timings:{probeMs:0,seedMs:34038,verifyMs:0},evidence:[],batches:[{nodeId:'S01',caseId:'S01',batch:'W1-CPMTEST-11'}],
      progress:{stage:'S01',index:1,total:1},blocked:{nodeId:'S01',reason:'定位失败'}}}
  ]};
  const explicit=[row.id];
  expect(restoredChange(row,[])).toBe(false);
  expect(restoredChange(row,explicit)).toBe(true);
  row.retried=true;
  const noop=structuredClone(row.attempts[0]);
  Object.assign(noop,{id:'attempt2',started:'3',ended:'4'});
  noop.seed!.blocked!.reason='旧执行器未启动';
  row.attempts.push(noop);
  expect(restoredChange(row,explicit)).toBe(true);
  expect(restoredChange(row,['B2.child'])).toBe(false);
  for(const patch of [
    {lane:'W2'},{step:1},{pending:'submitChange'},{restartJournal:'seed'},{observed:true},
    {seed:{...noop.seed!,journalId:'another'}},
    {seed:{...noop.seed!,timings:{probeMs:0,seedMs:34039,verifyMs:0}}},
    {seed:{...noop.seed!,auditCount:1}}
  ])expect(restoredChange({...row,attempts:[row.attempts[0],{...noop,...patch}]},explicit)).toBe(false);
  row.attempts.push({...noop,id:'attempt3'});
  expect(restoredChange(row,explicit)).toBe(false);
});

const content='# 记录类型及限制编辑功能｜本次修改测试清单\n\n- [ ] **B8 属性变更入口（D-08）。**\n';
it('发起补选只认用例声明、流程、操作和按钮；反例、重提及历史无流调用不补选',async()=>{
  const {mayFillMatrix}=await import('../src/acceptance/native.js');
  const {submitWrite,writePolicy}=await import('../src/acceptance/contract.js');
  const {a4DraftAttempt,dmsBranches}=await import('../src/acceptance/dms.js');
  const {rmsBranches}=await import('../src/acceptance/rms.js');
  const branches=await dmsBranches();
  const get=(id:string)=>branches.find(b=>b.id===id)!;
  const launch={effect:'submit',operation:'start #17',control:'submitNew',flow:'new'} as const;
  const policy=writePolicy([submitWrite('new',launch.operation,'fill'),'upload']);
  expect(mayFillMatrix(policy,launch)).toBe(true);
  expect(mayFillMatrix(policy,{...launch,flow:undefined})).toBe(false);
  expect(mayFillMatrix(policy,{...launch,flow:undefined,control:undefined})).toBe(false);
  expect(()=>mayFillMatrix(policy,{...launch,control:'submitRevision'})).toThrow('未授权发起');
  expect(()=>mayFillMatrix({...policy,writes:[]},launch)).toThrow('未授权发起');
  expect(()=>mayFillMatrix(get('A4.children'),{...launch,control:'submitChange',flow:'change',operation:'上传主子附件'}))
    .toThrow('未授权发起');
  expect(mayFillMatrix(get('A4.children'),{...launch,control:'submitChange',flow:'change',
    operation:'准备或复用待执行变更（按需发起并办结）'})).toBe(true);
  expect(mayFillMatrix(get('A4.children'),{...launch,flow:undefined,operation:a4DraftAttempt.operation})).toBe(false);
  const rms=await rmsBranches();
  const copy=rms.find(b=>b.id==='E4.2.mixed')!;
  expect(()=>mayFillMatrix(copy,{...launch,operation:copy.writes[0],flow:'recordApply',control:'submitRecordApply'}))
    .toThrow('未授权发起');
  expect(rms.flatMap(b=>b.submissions??[]).every(s=>s.matrix==='preserve')).toBe(true);
  expect(mayFillMatrix(get('B3.newSubmit'),{...launch,operation:'尝试提交（预期拦截）'})).toBe(false);
  const qa=get('C5.1.revision'),revision={...launch,control:'submitRevision',flow:'revision'} as const;
  expect(mayFillMatrix(qa,{...revision,operation:'准备本批申请并发起至指定节点'})).toBe(true);
  expect(mayFillMatrix(qa,{...revision,operation:'重开重提'})).toBe(false);
  expect(()=>mayFillMatrix(qa,{...launch,operation:'准备本批申请并发起至指定节点'})).toThrow('未授权发起');
});
it('DB 发起与同意只认本单的新流程及该待办的完成状态和动作码',async()=>{
  const {beforeDb,afterDb}=await import('../src/acceptance/db-receipt.js');
  const ctx={identity:'yuan1',role:'drafter',origin:'http://localhost',orgId:'O',orgName:'测试'};
  const look={verifyScope:vi.fn(),getOrgId:()=>'O',readRaw:vi.fn()};
  const reply=(row:object)=>look.readRaw.mockResolvedValueOnce({truncated:false,rows:[row]});
  const write={action:'write',effect:'submit',operation:'本分支动作',component:'submitNew',objectId:'R1',
    flow:'new',guards:[{component:'recordId',value:'R1'}],recipients:[],receipt:{mode:'db',expected:'inprocess'}} as const;
  const pending={...write,id:'checkpoint',identity:'yuan1',role:'drafter',at:new Date().toISOString(),recipients:[]};
  const draft={record_id:'R1',instance_id:null,flow_status:'draft',process_state:null};
  reply(draft);
  const proof=await beforeDb(look,ctx,'B23', {...write,guards:[...write.guards],recipients:[]});
  reply({...draft,flow_status:'inprocess'});
  expect(await afterDb(look,ctx,pending,proof)).toBeUndefined();
  reply({...draft,flow_status:'inprocess',instance_id:'I1',process_state:'ACTIVE'});
  expect(await afterDb(look,ctx,pending,proof)).toMatchObject({status:'inprocess',targetId:'R1',instance:'I1'});
  const approve={...pending,effect:'approve',component:'agree',objectId:'I1',node:'复核',taskNumber:'T1',
    guards:[{component:'taskInstance',value:'I1'}],receipt:{mode:'db',expected:'approved'}} as const;
  const open={record_id:'R1',task_id:'T1',instance_id:'I1',ended:0,state:null,reason:null,operation:null};
  reply(open);
  const decision=await beforeDb(look,ctx,'B23',{...approve,guards:[...approve.guards],recipients:[]});
  const done={...open,ended:1,state:150,reason:'completed',operation:'ProcessDesigner.approve'};
  reply({...done,operation:'ProcessDesigner.return'});
  expect(await afterDb(look,ctx,approve,decision)).toBeUndefined();
  reply({...done,task_id:'T2'});
  await expect(afterDb(look,ctx,approve,decision)).rejects.toThrow('同一审批任务');
  reply(done);
  expect(await afterDb(look,ctx,approve,decision)).toMatchObject({status:'approved',targetId:'R1',instance:'I1'});
  expect(look.readRaw).toHaveBeenLastCalledWith('readonly_sql',expect.objectContaining({
    params:{task:'T1',node:'复核',objectId:'I1',account:'yuan1',orgId:'O'}}));
});
it('F3 按分支实际结果区分失败和阻塞，不把环境问题单算成业务不符合',async()=>{
  const {summaryResult}=await import('../src/acceptance/results.js');
  const row=(status:Row['status'],id:string):Row=>({id,status,itemId:id,title:id,mode:'native',
    issueId:'ISS-'+id,attempts:[{id,started:'',mode:'native',evidence:'evidence.json'}]});
  const rows=[row('FAILED','A'),row('BLOCKED','B'),row('BLOCKED','C'),row('UNVERIFIED','D'),row('PASSED','E')];
  expect(summaryResult('F3',rows)).toEqual({status:'UNVERIFIED',message:'业务不符合待复测：1 个分支；阻塞：2；未验证：1'});
});
async function setup(codes=['CdeJBste','RdnrbHhJ'],parallel=false){
  const dir=mkdtempSync(join(tmpdir(),'checklist-acceptance-'));
  cleanup.push(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const cfg=calibrated(dms());
  cfg.browser.roles.drafter.identity='yuan1';
  cfg.automation={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan'],dualSignAccounts:['Yuan','yuan1','yuan2']};
  if(parallel){
    const {automation}=JSON.parse(readFileSync('config/four-accounts.example.json','utf8'));
    automation.parallel.singleRoles=Object.fromEntries(automation.allowedAccounts.map((id:string)=>[id,['drafter']]));
    cfg.automation=automation;
  }
  cfg.browser.orgName='隔离演示';
  cfg.browser.baseUrl='https://example.invalid/';
  cfg.browser.allowedOrigins=['https://example.invalid'];
  cfg.browser.pages={};
  const checklist=join(dir,'记录类型及限制编辑功能-测试全程清单.md');
  const source=join(dir,'进度.json'),manualCases=join(dir,'人工用例.md');
  writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
  writeFileSync(checklist,content);
  writeFileSync(manualCases,'| D-08 | 进入记录属性变更 | 不改变开关 |\n');
  const actions=codes.map((code,i)=>({code,plan_id:String(i).repeat(32),ref_id:'ref'+i,published_design_id:published}));
  writeFileSync(source,JSON.stringify({version_order:['actions'],actions}));
  for(const {code,plan_id,ref_id} of actions){
    const folder=join(dir,'动作',code,plan_id);
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,'验收证据.json'),JSON.stringify({plan_id,ref_id,action_code:code}));
    writeFileSync(join(folder,'review_spec.json'),JSON.stringify({schema_version:1,revision:'v1',
      requirements:[{id:'rule',text:'属性变更'}],scenarios:{schema_version:1,cases:[]}}));
  }
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(dir,'credentials.local.json'));vi.resetModules();
  const {Service}=await import('../src/daemon/service.js');
  const look={
    fork(){return {...this}},
    currentScope:vi.fn().mockResolvedValue({project_id:'PR',app_id:'APP',environment:'local-fixture'}),
    resolveOrgByName:vi.fn().mockResolvedValue('O'),verifyScope:vi.fn(),setOrgId:vi.fn(),check:vi.fn(),discover:vi.fn(),
    verifyPublication:vi.fn().mockResolvedValue(actions.map(r=>({code:r.code,refId:r.ref_id,designId:published,evidence:'published_baseline'})))
  };
  function open(){
    const svc=new Service();
    vi.spyOn(svc as any,'getLook').mockResolvedValue(look);
    return svc;
  }
  let service=open();
  cleanup.push(()=>{service.progress.close();service.store.close()});
  const call=(input:object)=>service.handle({host:'antigravity',...input}) as Promise<any>;
  const task=(action:string,fields:object={})=>call({op:'task',command:{action,...fields}});
  const plan=async()=>{
    const data=await call({op:'import',source,checklist,manualCases});
    expect(data).toMatchObject({scenarios:0,requirementsOnly:2,requirements:2,items:1});
    const response=await call({op:'plan',suite:'acceptance',executionMode:'native',importId:data.importId});
    expect(response).toMatchObject({selected:1,branches:1,modes:{native:1},gaps:[]});
    return response;
  };
  const restart=()=>{service.progress.close();service.store.close();service=open()};
  const context={orgId:'O',orgName:'隔离演示',identity:'yuan1',role:'drafter',origin:'https://example.invalid'};
  const begin=async()=>{
    const {planId,taskId}=await plan();
    const first=await task('start',{planId});
    const {runId}=first;
    const base={taskId,runId,context};
    expect(first).toMatchObject({status:'NEEDS_NATIVE',next:'bind',
      scope:{auditOnly:'1',dualSignAccounts:['yuan1','yuan2']}});
    await expect(task('start',{planId})).resolves.toMatchObject({runId});
    const bound=await task('bind',base);
    const operation=bound.writes[0];
    const claim={...base,operation,recipients:[],objectId:'UAT-test'};
    return {base,claim};
  };
  return {plan,task,begin,restart,call,checklist,look,context,source,manualCases,driver:()=>service.driver,store:()=>service.store};
}

it('多清单各自调度；同文件排队、取消、交棒，重启逐任务保留原泳道和尝试',async()=>{
  const {source,manualCases,checklist,call,task,restart}=await setup(undefined,true);
  const second=join(dirname(checklist),'第二份-测试全程清单.md');
  writeFileSync(second,content);
  async function prepare(file:string){
    const {importId}=await call({op:'import',source,checklist:file,manualCases});
    return call({op:'plan',suite:'acceptance',importId});
  }
  const [a,b,c,d]=await Promise.all([prepare(checklist),prepare(second),prepare(checklist),prepare(checklist)]);
  const start=(p:any)=>task('start',{planId:p.planId});
  const state=()=>call({op:'doctor',detail:true});
  const [left,right]=await Promise.all([start(a),start(b)]);
  const groups=[left.readyBatches[0],right.readyBatches[0]];
  expect(groups.map(g=>g.accounts).sort()).toEqual([['yuan1','yuan2'],['yuan3','yuan4']]);
  expect((await start(c)).queue).toMatchObject({blockedBy:a.taskId,reason:'等待清单文件'});
  expect((await start(d)).queue).toMatchObject({blockedBy:a.taskId});
  expect((await state()).leases.held).toHaveLength(4);
  await expect(call({op:'task',host:'codex',command:{action:'cancel',taskId:b.taskId}})).rejects.toThrow('宿主');
  expect((await task('cancel',{taskId:d.taskId})).status).toBe('STOPPED');
  expect((await state()).queue).toHaveLength(1);
  await task('cancel',{taskId:a.taskId});
  const after=await call({op:'status',taskId:c.taskId,waitFor:'settled'});
  expect(after.readyBatches[0].accounts).toEqual(groups[0].accounts);
  expect((await task('next',{taskId:b.taskId})).readyBatches[0].runId).toBe(groups[1].runId);
  expect(new Set((await state()).activeTasks)).toEqual(new Set([b.taskId,c.taskId]));
  restart();
  expect((await state()).activeTasks).toEqual([]);
  for(const [p,prior] of [[b,groups[1]],[c,after.readyBatches[0]]]){
    expect((await call({op:'status',taskId:p.taskId})).status).toBe('PAUSED');
    const resumed=await task('next',{taskId:p.taskId});
    expect(resumed.readyBatches[0]).toMatchObject({runId:prior.runId,accounts:prior.accounts,lane:prior.lane});
    expect(resumed.readyBatches[0].dispatchId).not.toBe(prior.dispatchId);
    await task('cancel',{taskId:p.taskId});
    await call({op:'status',taskId:p.taskId,waitFor:'settled'});
  }
  expect((await state()).leases).toEqual({held:[],waiting:[]});
},25000);

it('旧隐式原生断点不自动调起内置浏览器，明确续接才返回原尝试且不重写',async()=>{
  const {task,begin,restart,store,call}=await setup();
  const {base,claim}=await begin();
  const receipt=await task('beforeWrite',claim);
  const saved=store().get<any>('task',base.taskId);
  const legacy=store().get<any>('checklist-plan',saved.planId);
  delete legacy.request.executionMode;
  store().put('checklist-plan',saved.planId,legacy);
  restart();
  const blocked=await task('next',{taskId:base.taskId});
  expect(blocked).toMatchObject({status:'BLOCKED',phase:expect.stringContaining('原生断点')});
  const resume=await task('next',{taskId:base.taskId,executionMode:'native'});
  expect(resume).toMatchObject({status:'NEEDS_NATIVE',runId:base.runId,next:'bind'});
  const original=await task('bind',base);
  expect(original.checkpoint.id).toBe(receipt.checkpointId);
  expect((await call({op:'status',taskId:base.taskId,detail:true})).results[0].attempts).toHaveLength(1);
});
const facts={id:'UAT-test',controls:['grade'],before:'N',after:'N',type:'pageRecord',extended:false,allowed:['edit'],observed:['edit']};
it('仅为清单内唯一可执行目标计划造数；保留只读、专用备样链和原生边界',async()=>{
  const {source,manualCases,checklist,call}=await setup([
    'UnhVyDLx','x3QippJQ','VNki5Sut','cmhMQ2ss','aI0sWVQt','CdeJBste','RdnrbHhJ']);
  writeFileSync(checklist,content+'- [ ] **B1.2 只读检查（P-02）。**\n- [ ] **B2 切换（D-02）。**\n- [ ] **B23 图纸（D-02）。**\n');
  writeFileSync(manualCases,'| D-08 | 属性 | 不变 |\n| P-02 | 核对 | 等级 |\n| D-02 | 检查 | 类型 |\n');
  const {importId}=await call({op:'import',source,checklist,manualCases});
  const plan={op:'plan',suite:'acceptance',importId};
  expect((await call(plan)).seed.planned).toEqual([]);
  const active=await call({...plan,autoSeed:true});
  expect(active.seedTargets.map((target:any)=>[target.branchId,target.autoSeed])).toEqual([
    ['B1.2.new',false],['B1.2.revision',false],['B23.drawing',true]
  ]);
  expect(active.seed.planned).toEqual(['dms.doc_change_new']);
  const unavailable=await call({...plan,itemIds:['B23'],executionMode:'dedicated',autoSeed:true});
  expect(unavailable.gaps).toHaveLength(1);
  expect(unavailable.seedTargets).toEqual([]);
  await expect(call({...plan,executionMode:'native',autoSeed:true})).rejects.toThrow('专用执行器');
});
it('原生入口拦截策略排除的实际身份与办理人，策略变化后不恢复禁用账号的待核写入',async()=>{
  const {plan,task,context,look,restart,source}=await setup();
  const {planId,taskId}=await plan();
  const {runId}=await task('start',{planId});
  const base={taskId,runId,context};
  for(const identity of ['yuan',' YuAn ']){
    await expect(task('bind',{...base,context:{...context,identity}})).rejects.toThrow('策略排除');
  }
  expect(look.verifyPublication).not.toHaveBeenCalled();
  const bound=await task('bind',base);
  const claim={...base,operation:bound.writes[0],objectId:facts.id,recipients:['测试/甲']};
  await expect(task('beforeWrite',{...claim,assignee:'Yuan'})).rejects.toThrow('策略排除');
  const {checkpointId}=await task('beforeWrite',claim);
  const file=join(dirname(source),'config.json');
  const cfg=JSON.parse(readFileSync(file,'utf8'));
  cfg.automation.excludedAccounts.push('Yuan1');
  writeFileSync(file,JSON.stringify(cfg));
  restart();
  await expect(task('next',{taskId})).rejects.toThrow('策略排除');
  cfg.automation.excludedAccounts.pop();
  writeFileSync(file,JSON.stringify(cfg));
  restart();
  await task('resume',{taskId});
  await expect(task('bind',base)).resolves.toMatchObject({checkpoint:{id:checkpointId}});
});
it('清单接受修复后发布的动作和无回执动作，重新绑定时仍核对真实发布版',async()=>{
  const {source,begin,look,task,restart}=await setup();
  const manifest=JSON.parse(readFileSync(source,'utf8'));
  delete manifest.actions[1].published_design_id;
  writeFileSync(source,JSON.stringify(manifest));
  const file=join(dirname(source),'动作','CdeJBste','0'.repeat(32),'人工保存回执.json');
  const receipt={verified:true,session_released:true,publication_target:{
    action_code:'CdeJBste',ref_id:'ref0',expected_saved:{ref_id:'ref0',draft_design_id:'old'}}};
  writeFileSync(file,JSON.stringify(receipt));
  const {base,claim}=await begin();
  expect(look.verifyPublication).toHaveBeenCalledWith(expect.arrayContaining(['CdeJBste','RdnrbHhJ']),'current_published');
  restart();
  writeFileSync(file,JSON.stringify({...receipt,verified:false}));
  await task('next',{taskId:base.taskId});
  await task('bind',base);
  look.verifyPublication.mockResolvedValueOnce(manifest.actions.map((a:any)=>({
    code:a.code,refId:a.ref_id,designId:'changed',evidence:'published_baseline'})));
  await expect(task('beforeWrite',claim)).resolves.toMatchObject({objectId:'UAT-test'});
});
it('旧人工设计 ID 不限制当前发布版；同编码换了动作仍然拦截',async()=>{
  const {source,plan,task,look,context}=await setup();
  const manifest=JSON.parse(readFileSync(source,'utf8'));
  manifest.actions[0].published_design_id='a'.repeat(32);
  writeFileSync(source,JSON.stringify(manifest));
  const {planId,taskId}=await plan();
  const {runId}=await task('start',{planId});
  const base={taskId,runId,context};
  look.verifyPublication.mockResolvedValueOnce(manifest.actions.map((a:any)=>({
    code:a.code,refId:'other',designId:published,evidence:'published_baseline'})));
  await expect(task('bind',base)).rejects.toThrow('动作与交接身份不一致');
  await expect(task('bind',base)).resolves.toMatchObject({runId});
});
it('原生执行前锁版；保存后断线只收原回执；独立验证后写回并按差异复用',async()=>{
  const {task,begin,call,restart,checklist,plan,context}=await setup();
  const {base,claim}=await begin();
  expect(readFileSync(checklist,'utf8')).toBe(content);
  const {checkpointId}=await task('beforeWrite',{...claim,recipients:['未登记单位']});
  await expect(task('beforeWrite',claim)).rejects.toThrow('待核');
  restart();
  const resume=await task('resume',{taskId:base.taskId});
  expect(resume.next).toBe('bind');
  expect((await task('bind',base)).checkpoint.id).toBe(checkpointId);
  await expect(task('finish',{...base,facts,summary:'页面正常'})).rejects.toThrow('待核');
  await task('receipt',{...base,checkpointId,receiptId:'history:1',result:'committed',detail:'记录属性变更回执'});
  await expect(task('finish',{...base,facts:{},summary:'页面正常'})).rejects.toThrow('实测字段');
  expect((await task('finish',{...base,facts,summary:'正式行属性不变'}))).toMatchObject({status:'FINISHED',items:{通过:1}});
  const result=await call({op:'report',taskId:base.taskId});
  expect(readFileSync(checklist,'utf8')).toContain('[x] **B8');
  expect(JSON.parse(readFileSync(result.json,'utf8')).results[0].attempts[0].outcome).toBe('PASSED');
  await expect(call({op:'status',host:'codex',taskId:base.taskId})).rejects.toThrow('宿主');
  const next=await plan();
  const rerun=await task('start',{planId:next.planId});
  const reused=await task('bind',{context,taskId:next.taskId,runId:rerun.runId});
  expect(reused).toMatchObject({status:'FINISHED',reused:1});
},20000);
it('不接受漂移交接、原单越界和冒充通过；未决写入不重试',async()=>{
  const {task,begin,checklist,plan,call}=await setup();
  const {base,claim}=await begin();
  await expect(task('finish',{...base,summary:'通过',facts})).rejects.toThrow('回执');
  await task('beforeWrite',{...claim,objectId:'831576'});
  const {taskId,runId}=base;
  const done=await task('blocked',{taskId,runId,reason:'连接丢失'});
  expect(done).toMatchObject({status:'FINISHED',branches:{UNVERIFIED:1}});
  await expect(task('retry',{taskId})).rejects.toThrow('可安全复测');
  await expect(task('retry',{taskId,restored:['B8.attribute']})).rejects.toThrow('可安全复测');
  const p=await plan();
  writeFileSync(checklist,content+'变更');
  await expect(task('start',{planId:p.planId})).resolves.toMatchObject({status:'NEEDS_NATIVE',next:'bind'});
  await task('cancel',{taskId:p.taskId});
  expect((await call({op:'status',taskId:p.taskId})).status).toBe('STOPPED');
});
it('保留中途人工修改并增量回写；错误观测不会变成通过',async()=>{
  const {task,begin,checklist,call}=await setup();
  const {base,claim}=await begin();
  const {checkpointId}=await task('beforeWrite',claim);
  await task('receipt',{...base,checkpointId,receiptId:'history:1',result:'committed',detail:'已办'});
  writeFileSync(checklist,content+'人工记录');
  const done=await task('finish',{...base,facts:{...facts,after:'Y'},summary:'通过'});
  expect(done).toMatchObject({status:'FINISHED',branches:{FAILED:1}});
  expect(done.writeError).toBeUndefined();
  const disk=readFileSync(checklist,'utf8');
  expect(disk).toContain('人工记录');
  expect(disk).toContain('[!] **B8');
  const out=await call({op:'report',taskId:base.taskId});
  const report=JSON.parse(readFileSync(out.json,'utf8'));
  expect(report.pendingChanges).toHaveLength(0);
  expect(report.results[0].issueId).toMatch(/^ISS-/);
});

it('同一业务操作可服务多个主项，附加断言只影响对应条目',async()=>{
  const {source,manualCases,checklist,task,call,context}=await setup();
  writeFileSync(checklist,content+'- [ ] **B9 属性变更保留原码（D-08）。**\n');
  const {importId}=await call({op:'import',source,manualCases,checklist});
  const p=await call({op:'plan',suite:'acceptance',executionMode:'native',importId,drafts:[{itemId:'B9',compose:[{
    recipe:'B8.attribute',rule:'D-08',assertions:[{field:'before',op:'equals',value:'Y'}]
  }]}]});
  expect(p).toMatchObject({selected:2,branches:1});
  const {runId}=await task('start',{planId:p.planId});
  const base={taskId:p.taskId,runId,context};
  const b=await task('bind',base);
  expect(b.itemIds).toEqual(['B8','B9']);
  const {checkpointId}=await task('beforeWrite',{...base,operation:b.writes[0],objectId:facts.id,recipients:[]});
  await task('receipt',{...base,checkpointId,receiptId:'history:1',detail:'属性变更',result:'committed'});
  const done=await task('finish',{...base,facts,summary:'核对原码'});
  expect(done).toMatchObject({status:'FINISHED',items:{通过:1,不符合:1}});
  const {results}=await call({op:'status',taskId:p.taskId,detail:true});
  expect(results[0].byItem).toEqual({B8:'PASSED',B9:'FAILED'});
  expect(readFileSync(checklist,'utf8')).toContain('[x] **B8');
  expect(done.writeError).toBeUndefined();
});

it('仅修复后自动复测一次；主动暂停不随 next 复跑；计量分段去重',async()=>{
  const {task,begin,call,restart}=await setup();
  const {base,claim}=await begin();
  const ref={taskId:base.taskId};
  const {checkpointId}=await task('beforeWrite',claim);
  await task('receipt',{...base,checkpointId,receiptId:'audit:A',result:'committed',detail:'已保存'});
  await task('finish',{...base,facts:{...facts,after:'Y'},summary:'正式值变动'});
  await expect(task('retry',ref)).rejects.toThrow('复测');
  const {results}=await call({op:'status',...ref,detail:true});
  const {issueId}=results[0];
  await call({op:'issue',issue:{kind:'update',issueId,state:'FIXED',note:'受控修复已就绪'}});
  const retry=await task('next',ref);
  expect(retry).toMatchObject({status:'NEEDS_NATIVE',next:'bind'});
  expect(retry.runId).not.toBe(base.runId);
  await task('pause',ref);
  restart();
  expect((await task('next',ref)).status).toBe('PAUSED');
  await task('resume',ref);
  const second={...base,runId:retry.runId};
  await task('bind',second);
  const write=await task('beforeWrite',{...claim,...second});
  await task('receipt',{...second,checkpointId:write.checkpointId,receiptId:'audit:B',result:'committed',detail:'已保存'});
  expect(await task('finish',{...second,facts,summary:'原码保持'})).toMatchObject({status:'FINISHED',items:{通过:1}});
  expect(await call({op:'issue',issue:{kind:'list',issueId}})).toMatchObject([{state:'VERIFIED'}]);
  const usage={...ref,segment:'B8:1',usage:{modelMs:4800,modelCalls:4}};
  await task('metrics',usage);
  expect(await task('metrics',usage)).toMatchObject({metrics:usage.usage});
  const end=await call({op:'status',...ref,detail:true});
  expect(end.results[0].attempts.map((r:any)=>r.outcome)).toEqual(['FAILED','PASSED']);
});

it('同范围换版重新锁定；一次请求可先收最后回执再提交事实',async()=>{
  const {plan,task,source,context,look}=await setup();
  const p=await plan();
  const file=join(dirname(source),'动作','CdeJBste','0'.repeat(32),'review_spec.json');
  const review=JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(file,JSON.stringify({...review,revision:'v2'}));
  const first=await task('start',{planId:p.planId});
  expect(first.planId).not.toBe(p.planId);
  const base={taskId:p.taskId,runId:first.runId,context};
  const b=await task('bind',base);
  look.discover.mockResolvedValue({partial:false,actions:[
    {code:'CdeJBste',refId:'ref0',designId:published,name:'属性',components:[{key:'grade',label:'等级',type:'field'},{key:'password'}]},
    {code:'other',name:'其他页面'}]});
  const page=await task('discover',{...base,page:'record'});
  expect(page.actions).toHaveLength(1);
  expect(page.actions[0].controls).toEqual([{key:'grade',label:'等级',type:'field'}]);
  const {checkpointId}=await task('beforeWrite',{...base,operation:b.writes[0],objectId:facts.id,recipients:[]});
  const previous={checkpointId,receiptId:'audit:1',result:'committed',detail:'正式行保存'};
  await expect(task('finish',{...base,previous,facts:{...facts,id:'UAT-other'},summary:'核对'})).rejects.toThrow('同一正式行');
  await expect(task('finish',{...base,previous,facts,summary:'核对'})).rejects.toThrow('回执');
  await expect(task('finish',{...base,facts,summary:'核对'})).resolves.toMatchObject({status:'FINISHED',items:{通过:1}});
});

it.each([['codex','yuan1'],['antigravity','yuan1'],['codex','yuan'],['antigravity',' YuAn ']])
('%s 专用 B4 校验 %s 后才可核库，首次自动打开且不重复登录',async(host,identity)=>{
  const {source,manualCases,checklist,call,driver,look}=await setup(['AggCsXzX','FuVIZrQG','cmhMQ2ss']);
  const manifest=JSON.parse(readFileSync(source,'utf8'));
  for(const action of manifest.actions)delete action.published_design_id;
  writeFileSync(source,JSON.stringify(manifest));
  writeFileSync(checklist,content.replace('B8 属性变更入口（D-08）','B4 复核两次复制（D-03）'));
  writeFileSync(manualCases,'| D-03 | 复制链 | 逐行不丢失 |\n');
  const plugin=(x:object)=>call({host,...x});
  const {importId}=await plugin({op:'import',source,checklist,manualCases});
  const p=await plugin({op:'plan',suite:'acceptance',importId});
  expect(p.modes).toMatchObject({dedicated:1,assisted:4,native:0});
  const browser=driver();
  vi.spyOn(browser,'forLane').mockReturnValue(browser);
  const open=vi.spyOn(browser,'openTestBrowser').mockResolvedValue({
    role:'drafter',loggedIn:true,readyForLogin:true,reused:false,headless:true,background:true,autoLoginAttempted:true
  });
  vi.spyOn(browser,'session').mockResolvedValue({identity,orgId:'O',orgName:'隔离演示'});
  vi.spyOn(browser,'assertClean').mockResolvedValue(undefined);
  vi.spyOn(browser,'forTask').mockReturnValue(browser);
  const picture=vi.spyOn(browser,'screenshot');
  look.check.mockResolvedValue({b4FileCode:'UAT-A',revisionRecordId:'draft1'});
  const start=await plugin({op:'task',command:{action:'start',planId:p.planId}});
  expect(start.status).toBe('RUNNING');
  const status=await plugin({op:'status',taskId:p.taskId,waitFor:'settled',detail:true});
  expect(open).toHaveBeenCalledExactlyOnceWith('drafter');
  const row=status.results.find((r:any)=>r.id==='B4.lineage');
  expect(status.status).toBe('NEEDS_BATCH');
  expect(picture).not.toHaveBeenCalled();
  if(identity==='yuan1'){
    expect(row).toMatchObject({status:'PASSED'});
    expect(look.check).toHaveBeenCalledTimes(1);
    expect(look.verifyPublication.mock.calls.map(([,source])=>source)).toEqual(['current_published','current_published']);
  }else{
    expect(row).toMatchObject({status:'BLOCKED',reason:expect.stringContaining('策略排除')});
    expect(look.check).not.toHaveBeenCalled();
    expect(look.verifyPublication).not.toHaveBeenCalled();
  }
  await plugin({op:'task',command:{action:'cancel',taskId:p.taskId}});
});

it('Antigravity 默认不回退；仅显式原生计划在重启与交接刷新后保持原生',async()=>{
  const {source,manualCases,checklist,call,task,restart}=await setup();
  const plan=async(executionMode?:'native')=>{
    const {importId}=await call({op:'import',source,checklist,manualCases});
    return call({op:'plan',suite:'acceptance',importId,executionMode});
  };
  writeFileSync(checklist,content.replace('入口','入口 previewer.html 排版排查'));
  const visual=await plan();
  expect(visual.modes.native).toBe(0);
  expect(visual.gaps[0].gaps.join()).toContain('版式观察');
  writeFileSync(checklist,content);
  const normal=await plan();
  const batch=await task('start',{planId:normal.planId});
  expect(batch).toMatchObject({status:'NEEDS_BATCH',fallbackAllowed:false});
  await expect(task('fallback',{taskId:normal.taskId,runId:batch.runId,reason:'渲染排查'})).rejects.toThrow('不转原生');
  await task('cancel',{taskId:normal.taskId});
  const {planId,taskId}=await plan('native');
  const start=await task('start',{planId});
  const ref={taskId,runId:start.runId};
  expect(start).toMatchObject({status:'NEEDS_NATIVE'});
  restart();
  const file=join(dirname(source),'动作','CdeJBste','0'.repeat(32),'review_spec.json');
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,'utf8')),revision:'v2'}));
  const resumed=await task('next',{taskId});
  expect(resumed).toMatchObject({...ref,status:'NEEDS_NATIVE',next:'bind'});
  expect(resumed.planId).not.toBe(planId);
  await expect(task('batch',{...ref,role:'drafter',steps:[{action:'picture'}]})).rejects.toThrow('执行方式');
  await task('cancel',{taskId});
});
