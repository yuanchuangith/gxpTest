import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname,join } from 'node:path';
import { calibrated,dms } from './pilot-fixtures.js';
import type { Row } from '../src/acceptance/state.js';

const cleanup:Array<()=>void>=[];
afterEach(()=>{for(const dispose of cleanup.splice(0).reverse())dispose();vi.unstubAllEnvs();vi.resetModules()});
const published='f'.repeat(32);
const content='# 记录类型及限制编辑功能｜本次修改测试清单\n\n- [ ] **B8 属性变更入口（D-08）。**\n';
it('F3 按分支实际结果区分失败和阻塞，不把环境问题单算成业务不符合',async()=>{
  const {summaryResult}=await import('../src/acceptance/results.js');
  const row=(status:Row['status'],id:string):Row=>({id,status,itemId:id,title:id,mode:'native',
    issueId:'ISS-'+id,attempts:[{id,started:'',mode:'native',evidence:'evidence.json'}]});
  const rows=[row('FAILED','A'),row('BLOCKED','B'),row('BLOCKED','C'),row('UNVERIFIED','D'),row('PASSED','E')];
  expect(summaryResult('F3',rows)).toEqual({status:'UNVERIFIED',message:'业务不符合待复测：1 个分支；阻塞：2；未验证：1'});
});
async function setup(codes=['CdeJBste','RdnrbHhJ']){
  const dir=mkdtempSync(join(tmpdir(),'checklist-acceptance-'));
  cleanup.push(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const cfg=calibrated(dms());
  cfg.browser.roles.drafter.identity='yuan1';
  cfg.automation={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan'],dualSignAccounts:['Yuan','yuan1','yuan2']};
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
  return {plan,task,begin,restart,call,checklist,look,context,source,manualCases,driver:()=>service.driver};
}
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
  await expect(task('retry',{taskId})).resolves.toMatchObject({status:'NEEDS_NATIVE',next:'bind'});
  await task('cancel',{taskId});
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

it('Antigravity 视觉排查留原生；未绑定时可回退，任务重开及交接刷新仍保持原单模式',async()=>{
  const {source,manualCases,checklist,call,task,restart}=await setup();
  const plan=async()=>{
    const {importId}=await call({op:'import',source,checklist,manualCases});
    return call({op:'plan',suite:'acceptance',importId});
  };
  writeFileSync(checklist,content.replace('入口','入口 previewer.html 排版排查'));
  expect((await plan()).modes).toMatchObject({native:1,assisted:0});
  writeFileSync(checklist,content);
  const {planId,taskId}=await plan();
  const start=await task('start',{planId});
  expect(start).toMatchObject({status:'NEEDS_BATCH',fallbackAllowed:true});
  const ref={taskId,runId:start.runId};
  expect(await task('fallback',{...ref,reason:'渲染排查'})).toMatchObject({status:'NEEDS_NATIVE'});
  restart();
  const file=join(dirname(source),'动作','CdeJBste','0'.repeat(32),'review_spec.json');
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,'utf8')),revision:'v2'}));
  const resumed=await task('next',{taskId});
  expect(resumed).toMatchObject({...ref,status:'NEEDS_NATIVE',next:'bind'});
  expect(resumed.planId).not.toBe(planId);
  await expect(task('batch',{...ref,role:'drafter',steps:[{action:'picture'}]})).rejects.toThrow('执行方式');
  await task('cancel',{taskId});
});
