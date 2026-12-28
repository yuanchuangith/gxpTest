import { afterEach,expect,it,vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Settings } from '../src/config.js';
import type { Branch } from '../src/acceptance/contract.js';
import type { ChecklistPlan } from '../src/acceptance/planner.js';
import type { TaskState } from '../src/acceptance/state.js';
import type { SeedContext } from '../src/engine/seeder.js';
import type { Batch } from '../src/engine/model.js';
import type { Progress } from '../src/daemon/progress.js';
import type { ControlState } from '../src/browser/control.js';

const cleanup:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{
  for(const dispose of cleanup.splice(0).reverse())await dispose();
  vi.restoreAllMocks();vi.unstubAllEnvs();vi.resetModules();
});

function business(user:string,groups:boolean){
  const slot=(name:string)=>`<div class="ant-form"><div class="ant-form-item">
    <label>账户：</label><input ${name?'readonly value="'+name+'"':''}></div>
    <label>密码：</label><input type=password class="gxpPassword"></div>`;
  const dialog=(pair:boolean)=>`<div class="ant-modal"><h2 class="ant-modal-title">电子签名</h2>
    ${slot(user)}${pair?slot(''):''}<button onclick="confirmSlots(${pair})">确定</button></div>`;
  return `<span id=user>${user}</span><span id=org>演示</span><span id=orgId>O</span>
    <main class="pageContainer_form--01">
      ${groups?'<span data-component-key="recordId">UAT-01</span>':''}
      <input data-component-key=sample id="sample">
      <button data-component-key=one onclick="panel.innerHTML=single">保存</button>
      <button data-component-key=pair onclick="panel.innerHTML=dual">${groups?'双签保存':'复核'}</button>
      <span id=first></span><span id=second data-component-key=receipt></span><div id=panel></div>
      <script>
      const single=${JSON.stringify(dialog(false))},dual=${JSON.stringify(dialog(true))};
      async function confirmSlots(pair){
        const fields=[...panel.querySelectorAll('input')];
        const accounts=fields.filter(i=>i.type!=='password').map(i=>i.value);
        const typed=fields.filter(i=>i.type==='password').every(i=>i.value==='1');
        await fetch('/commit',{method:'POST',body:JSON.stringify({accounts,typed,batch:sample.value})});
        panel.innerHTML='';(pair?second:first).innerText='完成';
      }
      </script></main>`;
}

function recipe(id:string,action:string,steps:NonNullable<Branch['cases']>[number]['steps'],extra:Partial<Branch>={}):Branch{
  return {id,itemId:'B23',role:'drafter',actions:[action],rules:['D-02'],title:id,procedure:['测试核对'],
    expect:'本批完成',facts:{result:'页面'},writes:[],cases:[{id,actions:[action],role:'drafter',title:id,steps}],...extra};
}

type Controls=Pick<NonNullable<Settings['automation']>,'hangThresholdMs'|'hardTimeoutMs'|'allowSelfReview'>;
async function setup(branches:Branch[],four=false,controls?:Controls,groups=false){
  const dir=mkdtempSync(join(tmpdir(),'gxp-dag-'));
  cleanup.push(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  const credentials=join(dir,'credentials.local.json');
  vi.stubEnv('CPMTEST_HOME',dir);vi.stubEnv('CPMTEST_CREDENTIALS_FILE',credentials);vi.resetModules();
  const updates:Array<{accounts:string[];typed:boolean;batch:string}>=[];
  const server=createServer(async(req,res)=>{
    if(req.url==='/commit'){
      let body='';
      for await(const chunk of req)body+=chunk;
      updates.push(JSON.parse(body));res.writeHead(200).end('ok');return;
    }
    const user=req.headers.cookie?.match(/demo=(yuan[1-4])\b/)?.[1];
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
    res.end('<!doctype html>'+(user?business(user,groups):`<form onsubmit="event.preventDefault();document.cookie='demo='+this.username.value+';path=/';location.reload()">
    <input name=username><input type=password name=password><button type=submit>登 录</button></form>`));
  });
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  cleanup.push(()=>{server.closeAllConnections();server.close()});
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const cfg=JSON.parse(readFileSync('config/environments.example.json','utf8')) as Settings;
  const names=four?['yuan1','yuan2','yuan3','yuan4']:['yuan1','yuan2'];
  const roles=['drafter','qaReviewer','third','fourth'];
  const lanes=[{id:'W1',prefix:'W1-',drafter:'yuan1',reviewer:'yuan2',dualSignAccounts:['yuan1','yuan2']}];
  if(four)lanes.push({id:'W2',prefix:'W2-',drafter:'yuan3',reviewer:'yuan4',dualSignAccounts:['yuan3','yuan4']});
  cfg.automation={allowedAccounts:names,excludedAccounts:['yuan'],dualSignAccounts:names,
    parallel:groups?{maxConcurrency:4,lanes,singleRoles:Object.fromEntries(names.map(name=>[name,['drafter']]))}:
      {maxConcurrency:2,lanes},...controls};
  Object.assign(cfg.browser,{baseUrl:origin,allowedOrigins:[origin],timeoutMs:3500,headless:true,orgName:'演示',
    identitySelector:'#user',orgIdSelector:'#orgId',orgSelector:'#org',roles:Object.fromEntries(
      names.map((identity,i)=>[roles[i],{identity,account:roles[i]}])),pages:{form:'/form'},
    components:{changeTitle:cfg.browser.components.changeTitle,
      sample:{selector:'#sample'},one:{selector:'[data-component-key=one]',readySelector:'#first:not(:empty)'},
      pair:{selector:'[data-component-key=pair]',readySelector:'#second:not(:empty)'}}});
  delete cfg.browser.orgHoverSelector;delete cfg.browser.pageSelector;
  cfg.navigation={};cfg.recipients=['测试组'];cfg.recipientControls={};cfg.vars={};
  if(controls?.allowSelfReview===false){
    const taskColumns={row:'tbody tr',id:'.id',node:'.node',assignee:'.owner'};
    Object.assign(cfg.browser.pages,{taskMonitor:'/monitor',todo:'/todo'});
    Object.assign(cfg.browser.components,{activeTasks:{taskColumns},completedTasks:{taskColumns:{...taskColumns,result:'.result'}}});
    cfg.workflow.change.nodes={'复核':{roles:['drafter'],readOnly:[],fields:[],agree:'agree',sendBack:'sendBack'}};
    cfg.workflow.change.approveResult='同意';cfg.workflow.change.returnResult='退回';
    cfg.recipientControls.agree=['notify'];
  }
  Object.assign(cfg.look,{orgId:'O',appId:'APP',projectId:'PR',root:join(dir,'offline')});
  writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
  writeFileSync(credentials,JSON.stringify({roles:Object.fromEntries(names.map((username,i)=>
    [roles[i],{username,password:randomUUID()}]))}));
  const itemIds=[...new Set(branches.map(b=>b.itemId))];
  const rules=[...new Set(branches.flatMap(b=>b.rules))];
  const source=join(dir,'进度.json'),checklist=join(dir,'记录类型及限制编辑功能-测试全程清单.md'),manualCases=join(dir,'人工用例.md');
  writeFileSync(checklist,'# 记录类型及限制编辑功能｜本次修改测试清单\n\n'+
    itemIds.map(id=>'- [ ] **'+id+' 核对（'+branches.find(b=>b.itemId===id)!.rules[0]+'）。**\n').join(''));
  writeFileSync(manualCases,rules.map(rule=>'| '+rule+' | 业务 | 核对 |\n').join(''));
  const actions=[...new Set(branches.flatMap(b=>b.actions))].map((code,i)=>{
    const plan_id=i.toString(16).repeat(32),ref_id='ref-'+i;
    const folder=join(dir,'动作',code,plan_id);
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,'验收证据.json'),JSON.stringify({plan_id,ref_id,action_code:code}));
    writeFileSync(join(folder,'review_spec.json'),JSON.stringify({schema_version:1,revision:'v1',
      requirements:[{id:'rule',text:'业务'}],scenarios:{schema_version:1,cases:[]}}));
    return {code,plan_id,ref_id,published_design_id:'f'.repeat(32)};
  });
  writeFileSync(source,JSON.stringify({version_order:['actions'],actions}));
  const catalog=await import('../src/acceptance/dms.js');
  vi.spyOn(catalog,'dmsBranches').mockResolvedValue(branches.filter(b=>!b.itemId.startsWith('E6.')));
  const {Service}=await import('../src/daemon/service.js');
  let service=new Service();
  cleanup.push(async()=>{await service.driver.close();service.progress.close();service.store.close()});
  const look={
    verifyScope:vi.fn(),setOrgId:vi.fn(),resolveOrgByName:vi.fn().mockResolvedValue('O'),
    check:vi.fn(),probeDataCheck:vi.fn(),
    discover:vi.fn(async(page:string,codes:string[])=>({route:page,partial:false,actions:actions.filter(a=>codes.includes(a.code))
      .map(a=>({code:a.code,refId:a.ref_id,designId:a.published_design_id,partial:false,
        components:[{key:'pair',label:'双签保存',type:'button',event:'click',handler:'test'}]}))})),
    verifyPublication:vi.fn(async(codes:string[])=>actions.filter(a=>codes.includes(a.code))
      .map(a=>({code:a.code,refId:a.ref_id,designId:a.published_design_id}))),
    fork:vi.fn(()=>({...look,setOrgId:vi.fn()}))
  };
  vi.spyOn(service as any,'getLook').mockResolvedValue(look);
  const progress:Progress[]=[];
  const publish=service.progress.publish.bind(service.progress);
  vi.spyOn(service.progress,'publish').mockImplementation(p=>{
    if(p.mode==='task')progress.push(structuredClone(p));
    return publish(p);
  });
  const call=(input:object)=>service.handle({host:'codex',...input}) as Promise<any>;
  const {importId}=await call({op:'import',source,checklist,manualCases});
  const plan=await call({op:'plan',suite:'acceptance',executionMode:groups?'assisted':'dedicated',importId});
  expect(plan.gaps).toEqual([]);
  const {taskId,planId}=plan;
  const task=(command:object)=>call({op:'task',command});
  const start=()=>task({action:'start',planId});
  const settled=()=>call({op:'status',taskId,waitFor:'settled',detail:true});
  const restart=async(change:(config:Settings)=>void)=>{
    await service.driver.close();service.progress.close();service.store.close();
    const next=structuredClone(cfg);
    change(next);
    writeFileSync(join(dir,'config.json'),JSON.stringify(next));
    service=new Service();
    vi.spyOn(service as any,'getLook').mockResolvedValue(look);
  };
  return {service,look,checklist,progress,updates,task,taskId,start,settled,restart,call,importId};
}

it('同机构批号缺口仅探测一次，独立分支不等待备样或继承阻塞',async()=>{
  const {rmsBranches}=await import('../src/acceptance/rms.js');
  const e6=(await rmsBranches()).filter(b=>b.itemId==='E6.2');
  const read=recipe('B23.read','Read',[{action:'db',check:'scope'}]);
  const {task,call,progress,look,importId}=await setup([...e6,read],true,undefined,true);
  const {planId,taskId}=await call({op:'plan',suite:'acceptance',executionMode:'assisted',importId,
    autoSeed:true,seedScope:{stages:['S07'],maxCreates:0}});
  const readRaw=vi.fn().mockResolvedValue({truncated:false,row_count:1,rows:[{has_label:0}]});
  Object.assign(look,{getOrgId:()=>'O',readRaw});
  await task({action:'start',planId});
  try{
    await vi.waitFor(()=>expect(progress.at(-1)?.cases.find(c=>c.id==='E6.2.main')?.status)
      .toBe('BLOCKED'),{timeout:10000});
    expect(progress.some(p=>p.lanes?.some(l=>l.branchId==='E6.2.detail')&&
      p.lanes.some(l=>l.branchId==='B23.read'))).toBe(true);
    const result=await call({op:'status',taskId,detail:true});
    expect(result).toMatchObject({rootBlockers:{count:1},cascaded:{count:1}});
    expect(result.results.find((r:any)=>r.id==='E6.2.main')).toMatchObject({attempts:[],
      blockedBy:{branchId:'E6.2.detail',gate:'seed:S07.inspectionRecord'}});
    expect(readRaw).toHaveBeenCalledTimes(1);
  }finally{
    await task({action:'cancel',taskId});
    await call({op:'status',taskId,waitFor:'settled'});
  }
},30000);

it('审批栏中断后不派发同源写入，原任务续用同一页、泳道和尝试',async()=>{
  const {rmsBranches}=await import('../src/acceptance/rms.js');
  const e6=(await rmsBranches()).filter(b=>b.itemId==='E6.2');
  const observation=recipe('B23.view','Read',[],{observationOnly:true,cases:undefined});
  const {service,task,call,importId}=await setup([...e6,observation],false,undefined,true);
  const {SharedSamples}=await import('../src/acceptance/scheduler.js');
  const {Blocked}=await import('../src/types.js');
  const {planId,taskId}=await call({op:'plan',suite:'acceptance',executionMode:'assisted',importId,itemIds:['E6.2'],
    autoSeed:true,seedScope:{stages:['S01','S02','S03','S04','S07'],maxCreates:4}});
  const prepare=vi.spyOn(SharedSamples.prototype,'prepare').mockImplementation(async ctx=>{
    const page=ctx.driver.livePage(ctx.session.identity);
    if(!page||page==='hidden')throw Error('expected an authenticated test page');
    if(ctx.matrixEdit){
      await ctx.driver.assertEdit(ctx.matrixEdit);
    }else{
      await page.locator('main').evaluate(el=>el.insertAdjacentHTML('afterend',
        '<section class="pageContainer_wenjianbiangengliucheng--01"><textarea data-component-key="ChangeReason">S01-新增</textarea></section>'));
    }
    const edit=ctx.matrixEdit??await ctx.driver.bindEdit('S01','S01-新增');
    ctx.update({journalId:'seed1',edit,targetNodeId:ctx.target.targetNodeId,status:'BLOCKED',
      blocked:{nodeId:'S01',reason:'QA 账号没有唯一匹配'},auditCount:0,created:[],reused:[],exports:[],
      timings:{probeMs:0,seedMs:0,verifyMs:0},evidence:[],batches:[]});
    throw new Blocked('QA 账号没有唯一匹配');
  });
  const settled=()=>call({op:'status',taskId,waitFor:'settled',detail:true});
  try{
    await task({action:'start',planId});
    const first=await settled();
    expect(first.status,JSON.stringify(first.readyBatches?.map((b:any)=>[b.branch,b.message])??first.message)).toBe('BLOCKED');
    expect(first.message).toContain('resume');
    const original=service.store.get<TaskState>('task',taskId).running!;
    expect(original).toHaveLength(1);
    expect(original[0]).toMatchObject({active:false,matrixWaiting:true,lane:{id:'W1'}});
    expect(first.results.filter((r:any)=>r.attempts.length)).toHaveLength(1);
    const view=await call({op:'plan',suite:'acceptance',executionMode:'assisted',importId,itemIds:['B23']});
    const next=await task({action:'start',planId:view.planId});
    try{
      expect(next.readyBatches).toMatchObject([{readOnlyTab:true,accounts:['yuan1']}]);
      const batch=({runId,dispatchId,role}:any,steps:unknown[])=>task({action:'batch',taskId:view.taskId,runId,dispatchId,role,steps});
      await expect(batch(next.readyBatches[0],[{action:'fillBatch',values:{sample:'禁止'}}])).rejects.toThrow('只读标签');
      const allowed=await task({action:'next',taskId:view.taskId});
      const visible=await batch(allowed.readyBatches[0],[{action:'picture'}]);
      expect(visible.results[0].result.picture).toMatch(/\.png$/);
      expect(service.driver.livePage('yuan1',false,original[0].runId)).not.toBe(service.driver.livePage('yuan1',false,visible.runId));
    }finally{
      await task({action:'cancel',taskId:view.taskId});
      await call({op:'status',taskId:view.taskId,waitFor:'settled'});
    }
    await task({action:'resume',taskId});
    const second=await settled();
    expect(second.status).toBe('BLOCKED');
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare.mock.calls[1][0].matrixEdit?.value).toBe('S01-新增');
    expect(service.store.get<TaskState>('task',taskId).running?.[0].runId).toBe(original[0].runId);
    expect(second.results.find((r:any)=>r.id===original[0].id).attempts).toHaveLength(1);
  }finally{
    if(service.tasks.active){await task({action:'cancel',taskId});await settled()}
  }
},30000);

it('明确恢复的首写前流水固定原泳道，泳道缺失时不能切换其他账号',async()=>{
  const branch=recipe('B23.restart','restart',[{action:'db',check:'scope'}],{writes:['保存']});
  const {service,taskId}=await setup([branch],true,undefined,true);
  const {nextSlot}=await import('../src/acceptance/scheduler.js');
  const {config,store}=service;
  const t=store.get<TaskState>('task',taskId);
  const plan=store.get<ChecklistPlan>('checklist-plan',t.planId);
  const row=t.rows[0];
  const [w1,w2]=config.automation!.parallel!.lanes;
  expect(nextSlot(t,plan,config)?.lane.id).toBe(w1.id);
  row.restartJournal='seed';
  row.attempts.push({id:'prior',lane:w2.id,started:t.created,mode:row.mode});
  expect(nextSlot(t,plan,config)?.lane.id).toBe(w2.id);
  config.automation!.parallel!.lanes=[w1];
  expect(()=>nextSlot(t,plan,config)).toThrow('原变更起草泳道不可用');
});

it('只复用同轮同身份的前置缺样，不跳过其他账号、变体、独占样本或写断点',async()=>{
  const jobs=['first','next'].map(key=>recipe('B23.'+key,key,[{action:'db',check:'scope'}],{writes:['保存']}));
  const {service,taskId}=await setup(jobs,true,undefined,true);
  const {SharedSamples,nextSlot}=await import('../src/acceptance/scheduler.js');
  const {chainTarget}=await import('../src/engine/seeder.js');
  const {laneConfig}=await import('../src/config.js');
  const {config,store}=service;
  const t=store.get<TaskState>('task',taskId);
  const plan=store.get<ChecklistPlan>('checklist-plan',t.planId);
  const [first,next]=plan.jobs;
  const [root,row]=t.rows;
  const [w1,w2]=config.automation!.parallel!.lanes;
  const firstCfg=laneConfig(config,w1);
  t.scope={orgId:'O',orgName:'演示',origin:config.browser.baseUrl};
  for(const job of [first,next])job.seedTarget=chainTarget(job.branch.id,
    {stage:'S07',variant:'inspectionRecord'},{stages:['S07'],maxCreates:0});
  root.status='BLOCKED';
  root.attempts.push({id:'root',mode:'assisted',started:t.created,seed:{
    targetNodeId:first.seedTarget!.targetNodeId,status:'BLOCKED',reused:[],created:[],auditCount:0,
    exports:[],timings:{probeMs:5,seedMs:0,verifyMs:0},batches:[],
    evidence:[{nodeId:'S07.inspectionRecord',stage:'probe',rows:0}],
    blocked:{nodeId:'S01.inspectionRecord',reason:'无可用样本',sharedMiss:true}}});
  const c={id:root.id,runId:'root',lane:w1,receipts:[],
    context:{...t.scope,role:'drafter',identity:w1.drafter}};
  const samples=new SharedSamples();
  samples.observe(t,first,c,config);
  const miss=(cache=samples)=>cache.dependency(t,next,row,firstCfg,w1.prefix);
  expect(miss()).toEqual({branchId:root.id,gate:'seed:S07.inspectionRecord'});
  expect(nextSlot(t,plan,config,samples)?.lane.id).toBe(w2.id);
  expect(miss(new SharedSamples())).toBeUndefined();
  expect(samples.dependency({...t,id:'other'},next,row,firstCfg,w1.prefix)).toBeUndefined();
  expect(samples.dependency({...t,scope:{...t.scope,orgId:'other'}},next,row,firstCfg,w1.prefix)).toBeUndefined();
  expect(samples.dependency(t,next,{...row,attempts:[{id:'pending',mode:'assisted',started:t.created,
    pending:'保存'}]},firstCfg,w1.prefix)).toBeUndefined();
  const goal=next.seedTarget!.chain!.goal;
  goal.variant='documentRecord';expect(miss()).toBeUndefined();
  goal.variant='inspectionRecord';goal.isolated=true;expect(miss()).toBeUndefined();
  goal.isolated=false;
  // The only remaining actor for the first provider is occupied. The
  // second provider is ready on W1 even though it has its own consumers.
  for(const [id,variant] of [['B23.sibling','inspectionRecord'],['B23.doc','documentRecord'],
    ['B23.doc2','documentRecord'],['B23.busy',null]] as const){
    const job=structuredClone(next);job.branch.id=id;
    job.seedTarget=variant?chainTarget(id,{stage:'S07',variant},{stages:['S07'],maxCreates:0}):undefined;
    plan.jobs.push(job);t.rows.push({...row,id});
  }
  t.running=[{id:'B23.busy',runId:'busy',lane:w2,accounts:w2.dualSignAccounts,active:true,receipts:[]}];
  expect(nextSlot(t,plan,config,samples)).toMatchObject({row:{id:'B23.doc'},preparing:true,lane:w1});
  root.attempts[0].seed!.batches.push({nodeId:'S01.inspectionRecord',batch:'W1-1',caseId:'S01'});
  const afterWrite=new SharedSamples();afterWrite.observe(t,first,c,config);
  expect(miss(afterWrite)).toBeUndefined();
});

it('多泳道降为单路显示告警；调整上限和标定后保留原尝试，换号不能恢复',async()=>{
  const branch=recipe('B23.pin','Pinned',[{action:'db',check:'scope'}]);
  const {start,taskId,task,settled,call,restart,importId}=await setup([branch],true,undefined,true);
  const initial=await start();
  const {runId,lane,accounts}=initial.readyBatches[0];
  expect(lane).toBe('W1-A');
  await task({action:'pause',taskId});
  expect((await settled()).status).toBe('PAUSED');
  await restart(cfg=>{
    const w1=cfg.automation!.parallel!.lanes[0];
    [w1.drafter,w1.reviewer]=[w1.reviewer,w1.drafter];
  });
  await expect(task({action:'resume',taskId})).rejects.toThrow('泳道配置');
  await restart(cfg=>{cfg.browser.roles.drafter.account='changed'});
  await expect(task({action:'resume',taskId})).rejects.toThrow('账号绑定');
  await restart(cfg=>{
    cfg.automation!.parallel!.maxConcurrency=1;
    cfg.vars.fileType='calibrated';
    cfg.workflow.change.nodes.review={roles:['qaReviewer'],fields:[],readOnly:[],agree:'agree',sendBack:'sendBack'};
  });
  const health=await call({op:'doctor',detail:true});
  expect(health.parallelWarning).toContain('maxConcurrency: 1');
  const plan=await call({op:'plan',suite:'acceptance',executionMode:'assisted',importId});
  expect(plan.parallelWarning).toBe(health.parallelWarning);
  const resumed=await task({action:'resume',taskId});
  expect(resumed.readyBatches).toMatchObject([{runId,lane,accounts}]);
  await task({action:'cancel',taskId});
  await settled();
  await restart(()=>{});
  expect((await call({op:'doctor',detail:true})).parallelWarning).toBeUndefined();
},30000);

it('增加独立泳道后按原单人泳道、账号与业务前缀续跑',async()=>{
  const branch=recipe('B23.solo','Solo',[{action:'db',check:'scope'}]);
  const {start,taskId,task,settled,restart}=await setup([branch],false,undefined,true);
  const {runId,lane,accounts}=(await start()).readyBatches[0];
  expect(lane).toBe('W1');
  await task({action:'pause',taskId});
  expect((await settled()).status).toBe('PAUSED');
  await restart(cfg=>{
    cfg.automation!.allowedAccounts!.push('yuan3','yuan4');
    cfg.automation!.parallel!.lanes.push({id:'W2',prefix:'W2-',drafter:'yuan3',reviewer:'yuan4',
      dualSignAccounts:['yuan3','yuan4']});
  });
  const resumed=await task({action:'resume',taskId});
  expect(resumed.readyBatches).toMatchObject([{runId,lane,accounts}]);
  await task({action:'cancel',taskId});
  await settled();
},30000);

it('两账号清单实跑 B4/B7，单一协调序列回写结果，串行分支独占，按动作复测仅更新受影响分支',async()=>{
  const {dmsBranches}=await import('../src/acceptance/dms.js');
  const real=(await dmsBranches()).filter(b=>['B4.lineage','B7.released'].includes(b.id));
  const serial=recipe('B23.exclusive','Exclusive',[{action:'db',check:'serial'}],{serial:true});
  const {service,task,taskId,look,progress,checklist,start,settled}=await setup([...real,serial]);
  const calls:string[]=[];
  const active=new Set<string>();
  const sync=Promise.withResolvers<void>();
  look.check.mockImplementation(async(name:string)=>{
    calls.push(name);
    if(name==='serial'){expect(active.size).toBe(0);return}
    if(name==='revisionEffective'||calls.length>4)return;
    active.add(name);
    if(active.size===2)sync.resolve();
    await sync.promise;
    active.delete(name);
  });
  await start();
  const result=await settled();
  expect(result.results.map((r:any)=>[r.id,r.status,r.reason])).toEqual(
    [...real,serial].map(b=>[b.id,'PASSED',expect.any(String)]));
  expect(calls.at(-1)).toBe('serial');
  expect(result.metrics.speedup).toBeGreaterThan(1.1);
  const parallel=progress.find(p=>p.lanes?.length===2);
  expect(parallel?.lanes?.flatMap(l=>l.accounts)).toEqual(['yuan1','yuan2']);
  for(let i=1;i<progress.length;i++)expect(progress[i].seq).toBeGreaterThan(progress[i-1].seq);
  expect(service.leases.snapshot()).toEqual({held:[],waiting:[]});
  const report=service.tasks.report(taskId);
  const data=JSON.parse(readFileSync(report.json,'utf8'));
  const {parallelMs,sumBranchMs,speedup}=data.metrics;
  expect(sumBranchMs).toBeGreaterThan(parallelMs);
  expect(speedup).toBeCloseTo(sumBranchMs/parallelMs,6);
  console.info('DAG ms',JSON.stringify({parallelMs,sumBranchMs,speedup,
    branches:data.results.map((r:any)=>[r.id,r.attempts[0].lane,r.attempts[0].durationMs])}));
  const text=readFileSync(checklist,'utf8');
  for(const row of data.results){
    expect(text).toContain(row.id);
    const attempt=row.attempts[0];
    const batch=service.store.get<Batch>('run',attempt.id);
    expect(batch.batch).toMatch(new RegExp('^'+attempt.lane+'-CPMTEST-'));
    expect(batch.results[0].status).toBe('PASSED');
  }
  await task({action:'retry',taskId,actionCodes:['AggCsXzX']});
  const increment=await settled();
  expect(increment.reused).toBe(2);
  expect(increment.results.map((r:any)=>r.attempts.length)).toEqual([2,1,1]);
  expect(calls.slice(4)).toEqual(['dms.b4.lineage']);
},35000);

it('两对账号同时经过真实单签和双签，操作仅使用各自泳道的批名及签名池',async()=>{
  const branch=(n:number)=>recipe('B23.sign'+n,'Sign'+n,[
    {action:'open',component:'form'},{action:'fill',component:'sample',value:'{{batch}}'},
    ...['one','pair'].map(component=>({action:'click' as const,component,write:'save' as const,
      guards:[{component:'sample',value:'{{batch}}'}]}))
  ],{writes:['保存']});
  const {service,start,settled,updates,progress}=await setup([branch(1),branch(2)],true);
  await start();
  const result=await settled();
  expect(result.results.map((r:any)=>[r.id,r.status,r.reason])).toEqual([
    ['B23.sign1','PASSED',expect.any(String)],['B23.sign2','PASSED',expect.any(String)]]);
  expect(progress.some(p=>p.lanes?.length===2&&p.lanes.every(l=>l.accounts.length===2))).toBe(true);
  expect(result.metrics.auditCount).toBe(6);
  expect(updates.every(u=>u.typed)).toBe(true);
  expect(updates.filter(u=>u.batch.startsWith('W1-')).map(u=>u.accounts)).toEqual([['yuan1'],['yuan1','yuan2']]);
  expect(updates.filter(u=>u.batch.startsWith('W2-')).map(u=>u.accounts)).toEqual([['yuan3'],['yuan3','yuan4']]);
  expect(service.leases.snapshot().held).toEqual([]);
},35000);

it('卡死泳道写入脱敏诊断并释放租约，另一泳道推进依赖；增量复测包含故障及传递依赖',async()=>{
  const make=(id:string,extra?:Partial<Branch>)=>recipe('B23.'+id,id,[{action:'db',check:id}],extra);
  const {service,start,settled,task,taskId,look,progress}=await setup([
    make('stall'),make('changed'),make('next',{requires:['B23.changed']}),make('retained')
  ],false,{hangThresholdMs:3500,hardTimeoutMs:6500});
  const stalled=Promise.withResolvers<void>();
  let wait=true;
  look.check.mockImplementation(async(name:string)=>{
    if(name==='stall'&&wait)await stalled.promise;
  });
  await start();
  const first=await settled();
  expect(first.results.map((r:any)=>r.status)).toEqual(['BLOCKED','PASSED','PASSED','PASSED']);
  expect(first.results[0].reason).toContain('步骤卡死超时');
  const ref=service.tasks.failures(taskId).failures[0].diagnostic!;
  expect(ref.kind).toBe('hang');
  expect(first.diagnostics[0].path).toBe(ref.path);
  const snapshot=JSON.parse(readFileSync(ref.path,'utf8'));
  expect(snapshot).toMatchObject({kind:'hang',lane:'W1',caseId:'B23.stall',action:'db:stall'});
  expect(snapshot.account).not.toContain('yuan1');
  expect(snapshot.leases.held.some((h:any)=>h.owner.endsWith(':B23.stall'))).toBe(true);
  expect(progress.some(p=>p.cases.find(c=>c.id==='B23.next')?.status==='PASSED'&&
    p.lanes?.some(l=>l.branchId==='B23.stall'))).toBe(true);
  expect(service.leases.snapshot()).toEqual({held:[],waiting:[]});
  // A late response may not mutate the terminal attempt or relaunch the step.
  wait=false;
  stalled.resolve();
  await task({action:'retry',taskId,actionCodes:['changed']});
  const second=await settled();
  expect(second.results.map((r:any)=>[r.status,r.attempts.length])).toEqual([
    ['PASSED',2],['PASSED',2],['PASSED',2],['PASSED',1]]);
  expect(second.results[0].attempts[0].diagnostic.path).toBe(ref.path);
  expect(second.reused).toBe(1);
  expect(service.leases.snapshot()).toEqual({held:[],waiting:[]});
},35000);

it('明确不允许自审时，不能借单签泳道或串行回退先保存再等待审批',async()=>{
  const branch=recipe('B23.self','Self',[
    {action:'open',component:'form'},{action:'fill',component:'sample',value:'{{batch}}'},
    {action:'click',component:'one',write:'save',guards:[{component:'sample',value:'{{batch}}'}]},
    {action:'capture',component:'sample',saveAs:'changeNewInstance'},
    {action:'workflow',flow:'change',instance:'changeNewInstance'}
  ],{writes:['保存','审批'],dualSign:false});
  const {service,start,settled,updates}=await setup([branch],false,{allowSelfReview:false});
  await start();
  const result=await settled();
  expect(result.results[0]).toMatchObject({status:'BLOCKED',reason:expect.stringContaining('自审授权')});
  const attempt=result.results[0].attempts[0];
  expect(JSON.parse(readFileSync(attempt.evidence,'utf8')).diagnostic.path).toBe(attempt.diagnostic.path);
  expect(service.store.get<any>('issue',attempt.issueId).diagnostic.path).toBe(attempt.diagnostic.path);
  expect(updates).toEqual([]);
  expect(service.leases.snapshot().held).toEqual([]);
},35000);

it('A4 先核对可复用来源；旧计划未获造数授权不执行 T01，复用也不要求 T01 的自审授权',async()=>{
  const branch=recipe('A4.children','Probe',[]);
  branch.cases=[
    {id:'T01',title:'新建',role:'drafter',actions:['Probe'],steps:[
      {action:'db',check:'createSource'},{action:'capture',component:'sample',saveAs:'changeNewInstance'},
      {action:'workflow',flow:'change',instance:'changeNewInstance'}]},
    {id:'A4.source',title:'复用',dependsOn:['T01'],role:'drafter',actions:['Probe'],steps:[{action:'db',check:'reuseSource'}]}
  ];
  const {service,start,settled,look,task,taskId}=await setup([branch],false,{allowSelfReview:false});
  const t=service.store.get<TaskState>('task',taskId);
  const saved=service.store.get<ChecklistPlan>('checklist-plan',t.planId);
  expect(saved.jobs[0].plan!.gaps).toContain('未授权新建 T01 变更，仅可复用现有来源');
  saved.jobs[0].plan!.gaps=[]; // emulate an older, unguarded plan
  service.store.put('checklist-plan',t.planId,saved);
  look.check.mockResolvedValueOnce({});
  await start();
  const missing=await settled();
  expect(missing.results[0]).toMatchObject({status:'BLOCKED',reason:expect.stringContaining('未授权新建 T01')});
  expect(look.check.mock.calls.map(a=>a[0])).toEqual(['dms.a4.probe']);
  look.check.mockResolvedValueOnce({a4SourceDetailId:'available'});
  await task({action:'retry',taskId,restored:[branch.id]});
  const reused=await settled();
  expect(reused.results[0].status).toBe('PASSED');
  expect(look.check.mock.calls.map(a=>a[0])).toEqual(['dms.a4.probe','dms.a4.probe','reuseSource']);
  expect(service.store.get('claimed-source','available')).toBe(reused.results[0].attempts[1].id);
},35000);

it('双泳道暂停释放账号，原批次原角色从下一步继续，不重跑第一步',async()=>{
  const make=(id:string)=>recipe('B23.'+id,id,[{action:'db',check:id},{action:'db',check:id+'After'}]);
  const {service,start,settled,task,taskId,look}=await setup([make('left'),make('right')]);
  const both=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  const calls:string[]=[];
  look.check.mockImplementation(async(name:string)=>{
    calls.push(name);
    if(calls.length===2)both.resolve();
    await resume.promise;
  });
  await start();
  await both.promise;
  const pause=await task({action:'pause',taskId});
  expect(pause.status).toBe('PAUSING');
  resume.resolve();
  const paused=await settled();
  expect(paused.status).toBe('PAUSED');
  expect(calls.sort()).toEqual(['left','right']);
  expect(service.leases.snapshot()).toEqual({held:[],waiting:[]});
  await task({action:'resume',taskId});
  const result=await settled();
  expect(result.results.map((r:any)=>[r.status,r.attempts.length,r.attempts[0].lane,r.reason])).toEqual([
    ['PASSED',1,'W1',expect.any(String)],['PASSED',1,'W2',expect.any(String)]]);
  expect(result.results.map((r:any)=>r.attempts[0].id)).toEqual(paused.results.map((r:any)=>r.attempts[0].id));
  expect(calls.sort()).toEqual(['left','leftAfter','right','rightAfter']);
  expect(service.leases.snapshot()).toEqual({held:[],waiting:[]});
},35000);

it('一条泳道等待本人时，另一条继续执行；暂停撤销交接并保留原批断点',async()=>{
  const make=(id:string)=>recipe('B23.'+id,id,[
    {action:'db',check:id},{action:'open',component:'form'},{action:'db',check:id+'After'}
  ]);
  const {service,start,settled,task,taskId,look,progress}=await setup([make('left'),make('right')]);
  const both=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const calls:string[]=[];
  look.check.mockImplementation(async(name:string)=>{
    calls.push(name);
    if(calls.length===2)both.resolve();
    await release.promise;
  });
  await start();
  try{
    await both.promise;
    const runId=service.tasks.liveRun(taskId,'yuan2')!;
    expect(runId).toBeTruthy();
    expect(service.tasks.liveRun(taskId,'yuan1')).not.toBe(runId);
    const waiting=await task({action:'handoff',taskId,runId,role:'drafter'});
    expect(waiting).toMatchObject({status:'RUNNING',next:'await_user',current:'B23.right',runId,
      handoffs:[{account:'yuan2',phase:'waiting',reason:'requested'}]});
    expect(await task({action:'next',taskId})).toMatchObject({runId,current:'B23.right',next:'await_user'});
    release.resolve();
    await vi.waitFor(()=>expect(progress.at(-1)?.cases.find(c=>c.id==='B23.left')?.status).toBe('PASSED'),
      {timeout:8000});
    expect(calls).not.toContain('rightAfter');
    expect(service.leases.snapshot().held.map(h=>h.account)).toEqual(['yuan2']);
    expect((await task({action:'next',taskId})).next).toBe('await_user');
    expect((await settled()).handoffs).toEqual(waiting.handoffs);
    await task({action:'pause',taskId});
    const paused=await settled();
    expect(paused.status).toBe('PAUSED');
    expect(paused.handoffs).toBeUndefined();
    expect(service.leases.snapshot()).toEqual({held:[],waiting:[]});
    await task({action:'resume',taskId});
    const result=await settled();
    expect(result.status).toBe('FINISHED');
    expect(result.results.map((r:any)=>r.status)).toEqual(['PASSED','PASSED']);
    expect(result.results[1].attempts.map((a:any)=>a.id)).toEqual([runId]);
    expect(calls.sort()).toEqual(['left','leftAfter','right','rightAfter']);
    expect(service.tasks.liveRun(taskId,'yuan2')).toBeUndefined();
    await expect(task({action:'handoff',taskId,runId,role:'drafter'})).rejects.toThrow('只能交接当前已绑定');
  }finally{
    release.resolve();
    if(service.tasks.active){await task({action:'cancel',taskId});await settled()}
  }
},35000);

it('四个账号独立领取本机操作组；同一令牌只用一次，交接与恢复按原分支和账号',async()=>{
  const branches=['A','B','C','D'].map(id=>recipe('B23.'+id,'Task'+id,[{action:'db',check:'Task'+id}]));
  const {service,start,settled,task,taskId}=await setup(branches,true,undefined,true);
  const startView=await start();
  expect(startView.status).toBe('NEEDS_BATCH');
  const groups=startView.readyBatches;
  expect(groups.map((b:any)=>b.accounts)).toEqual([['yuan1'],['yuan2'],['yuan3'],['yuan4']]);
  expect(new Set(groups.map((b:any)=>b.dispatchId)).size).toBe(4);
  expect(groups.every((b:any)=>b.scope.dualSignAccounts.length===1&&!b.fallbackAllowed&&b.routeReason)).toBe(true);
  const batch=({runId,dispatchId,role}:any,action='picture')=>task({action:'batch',taskId,runId,dispatchId,role,steps:[{action}]});
  const [one,two,three,four]=groups;
  await expect(batch({...one,dispatchId:undefined})).rejects.toThrow('dispatchId');
  await expect(batch({...one,dispatchId:two.dispatchId})).rejects.toThrow('dispatchId');
  const first=batch(one);
  await expect(batch(one)).rejects.toThrow('dispatchId');
  const [left,right]=await Promise.all([first,batch(two)]);
  for(const result of [left,right])expect(result.results[0].result.picture).toMatch(/\.png$/);
  await expect(batch(one)).rejects.toThrow('dispatchId');
  expect(service.tasks.liveRun(taskId,'yuan1')).toBe(one.runId);
  expect(service.tasks.liveRun(taskId,'yuan2')).toBe(two.runId);
  const held=await task({action:'handoff',taskId,runId:one.runId,role:one.role});
  expect(held.handoffs).toMatchObject([{account:'yuan1'}]);
  expect(held.readyBatches.some((b:any)=>b.runId===one.runId)).toBe(false);
  const other=await task({action:'next',taskId,runId:two.runId});
  expect(other.readyBatches).toMatchObject([{runId:two.runId}]);
  await batch(three,'runPlan');
  await batch(four,'runPlan');
  await vi.waitFor(()=>expect(service.leases.snapshot().held.map(h=>h.account)).toEqual(['yuan1','yuan2']),{timeout:10000});
  await task({action:'pause',taskId});
  const paused=await settled();
  expect(paused.status).toBe('PAUSED');
  expect(service.leases.snapshot()).toEqual({held:[],waiting:[]});
  const resumed=await task({action:'resume',taskId});
  expect(resumed.readyBatches.map((b:any)=>[b.runId,b.lane])).toEqual([[one.runId,one.lane],[two.runId,two.lane]]);
  await expect(batch(other.readyBatches[0])).rejects.toThrow('dispatchId');
  await Promise.all(resumed.readyBatches.map((b:any)=>batch(b,'runPlan')));
  const done=await settled();
  expect(done.status).toBe('FINISHED');
  expect(done.results.map((r:any)=>[r.status,r.attempts.length])).toEqual(branches.map(()=>['PASSED',1]));
  expect(service.leases.snapshot()).toEqual({held:[],waiting:[]});
},35000);

it('避开其他任务占用的账号；两个在途组分别交接后，按 runId 逆序各取一次结果',async()=>{
  const branches=['A','B'].map(id=>recipe('B23.'+id,'Task'+id,[{action:'db',check:'Task'+id}]));
  const {service,start,settled,task,taskId}=await setup(branches,true,undefined,true);
  const release=await service.leases.acquire(['yuan1'],'another-checklist');
  const groups=(await start()).readyBatches;
  release();
  expect(groups.map((b:any)=>b.accounts)).toEqual([['yuan2'],['yuan3']]);
  const picture=({runId,dispatchId,role}:any)=>task({action:'batch',taskId,runId,dispatchId,role,steps:[{action:'picture'}]});
  await Promise.all(groups.map(picture));
  const ready=(await task({action:'next',taskId})).readyBatches;
  const viewers=ready.map(({accounts:[account]}:any)=>{
    let state:ControlState;
    const sub=service.control.subscribe(taskId,account,s=>{state=s});
    sub.frame(true);
    return {close:sub.close,command:(action:'stop'|'resume')=>
      service.control.command(taskId,account,{viewer:state.viewer,revision:state.revision,action})};
  });
  try{
    const inFlight=ready.map(picture);
    await Promise.all(viewers.map((v:any)=>v.command('stop')));
    const interrupted=await Promise.all(inFlight);
    expect(interrupted.map(r=>[r.runId,r.next])).toEqual(ready.map((b:any)=>[b.runId,'await_user']));
    const deferred=await task({action:'next',taskId});
    expect(deferred.readyBatches).toEqual([]);
    expect(deferred.deferredRunIds.sort()).toEqual(ready.map((b:any)=>b.runId).sort());
    for(const i of [1,0]){
      await viewers[i].command('resume');
      const query={action:'next',taskId,runId:ready[i].runId};
      const result=await task(query);
      expect(result.runId).toBe(ready[i].runId);
      expect(result.deferredRunIds).toEqual(i?[ready[0].runId]:[]);
      expect(result.handoffs?.map((h:any)=>h.account)??[]).toEqual(i?ready[0].accounts:[]);
      if(!i)expect(result.next).not.toBe('await_user');
      expect(result.results[0]).toMatchObject({action:'picture',result:{picture:expect.stringMatching(/\.png$/)}});
      const second=await task(query);
      expect(second.results).toBeUndefined();
      expect(second.readyBatches).toMatchObject([{runId:ready[i].runId}]);
    }
    const active=(await task({action:'next',taskId})).readyBatches;
    await Promise.all(active.map(({runId,dispatchId}:any)=>task({action:'blocked',taskId,runId,dispatchId,reason:'独立等待验证'})));
    const done=await settled();
    expect(done.status).toBe('FINISHED');
    expect(done.results.map((r:any)=>[r.status,r.attempts.length])).toEqual(branches.map(()=>['BLOCKED',1]));
  }finally{
    viewers.forEach((v:any)=>v.close());
    if(service.tasks.active){await task({action:'cancel',taskId});await settled()}
  }
},35000);

it('本机组按泳道双签；已核回执后仍占用原单，暂停恢复不允许另一泳道插入写入',async()=>{
  const branches=['A','B'].map(id=>recipe('B23.'+id,'Task'+id,[{action:'db',check:'Task'+id}],{writes:['双签保存']}));
  const {service,start,settled,task,taskId,updates}=await setup(branches,true,undefined,true);
  const [first,second]=(await start()).readyBatches;
  const save=({runId,dispatchId,role}:any)=>task({action:'batch',taskId,runId,dispatchId,role,steps:[{
    action:'write',effect:'save',operation:'双签保存',objectId:'UAT-01',component:'pair',
    guards:[{component:'recordId',value:'UAT-01'}],recipients:[],
    receipt:{component:'receipt',objectComponent:'recordId',expected:'完成'}
  }]});
  const result=await save(first);
  expect(result.error).toBeUndefined();
  expect(result.results[0].result).toMatchObject({objectId:'UAT-01',receipt:'完成'});
  expect(updates).toMatchObject([{accounts:['yuan1','yuan2'],typed:true}]);
  expect((await save(second)).error).toContain('其他分支使用');
  await task({action:'pause',taskId});
  expect((await settled()).status).toBe('PAUSED');
  const resumed=await task({action:'resume',taskId});
  expect((await save(resumed.readyBatches.find((g:any)=>g.runId===second.runId))).error).toContain('其他分支使用');
  expect(updates).toHaveLength(1);
  await task({action:'cancel',taskId});
  expect((await settled()).status).toBe('STOPPED');
  expect(service.leases.snapshot()).toEqual({held:[],waiting:[]});
},35000);

it('排队中的操作组没有派发令牌，暂停撤销等待，恢复仍沿用原账号和尝试',async()=>{
  const branch=recipe('B23.queue','Queued',[{action:'db',check:'queued'}]);
  const {service,start,settled,task,taskId}=await setup([branch],true,undefined,true);
  const release=await service.leases.acquire(['yuan1','yuan2','yuan3','yuan4'],'other');
  const queued=await start();
  expect(queued.status).toBe('RUNNING');
  expect(queued.readyBatches).toEqual([]);
  expect(service.leases.snapshot().waiting).toHaveLength(1);
  await task({action:'pause',taskId});
  expect((await settled()).status).toBe('PAUSED');
  expect(service.leases.snapshot().waiting).toEqual([]);
  release();
  const resumed=await task({action:'resume',taskId});
  expect(resumed.readyBatches).toMatchObject([{runId:queued.runId,lane:queued.lanes[0].id,accounts:queued.lanes[0].accounts}]);
  await task({action:'cancel',taskId});
  expect((await settled()).status).toBe('STOPPED');
  expect(service.leases.snapshot()).toEqual({held:[],waiting:[]});
},35000);

it('共享证明不跨机构、个人过滤或不同前置，也不重分配已启动的双号断点',async()=>{
  const {service,taskId,look}=await setup([recipe('B23.scope','Scope',[{action:'db',check:'sample'}])]);
  const {BusinessMapEngine}=await import('../src/map/resolver.js');
  const {seedTarget}=await import('../src/engine/seeder.js');
  const {SharedSamples,nextSlot}=await import('../src/acceptance/scheduler.js');
  const {config,store}=service;
  const maps=new BusinessMapEngine(store);
  const map=structuredClone(maps.getMap('dms'));
  vi.spyOn(maps,'getMap').mockReturnValue(map);
  const samples=new SharedSamples(maps);
  const target=seedTarget(maps,'dms','dms.doc_new',false);
  const exported={changeNewDetailId:'D1',changeNewFileCode:'F1',newFileCode:'F1'};
  look.probeDataCheck.mockResolvedValue({found:true,rowCount:1,exported});
  const ctx:SeedContext={target,maps,config,store,role:'drafter',session:{identity:'yuan1',orgId:'O',orgName:'演示'},
    dir:process.env.CPMTEST_HOME!,runId:taskId,driver:service.driver,look:look as unknown as SeedContext['look'],
    host:'codex',running:()=>true,update:()=>{}};
  await samples.prepare(ctx);
  const proof=samples.proof(taskId,config,'O',target);
  expect(proof).toStrictEqual(exported);
  expect(Object.isFrozen(proof)).toBe(true);
  expect(samples.proof(taskId,config,'other',target)).toBeUndefined();
  expect(samples.proof('other',config,'O',target)).toBeUndefined();
  expect(samples.proof(taskId,config,'O',{...target,upstream:target.upstream.slice(1)})).toBeUndefined();
  const t=store.get<TaskState>('task',taskId);
  const plan=store.get<ChecklistPlan>('checklist-plan',t.planId);
  plan.jobs[0].seedTarget={...target,autoSeed:true};
  t.scope={orgId:'O',orgName:'演示',origin:config.browser.baseUrl};
  expect(nextSlot(t,plan,config,samples)?.accounts).toEqual(['yuan1']);
  const lane=config.automation!.parallel!.lanes[0];
  t.running=[{id:'B23.scope',runId:'original',lane,accounts:['yuan1','yuan2'],recovery:true,receipts:[]}];
  expect(nextSlot(t,plan,config,samples)).toMatchObject({lane,accounts:['yuan1','yuan2'],resume:{runId:'original'}});
  map.nodes['dms.doc_change_new'].dataCheck!.filters!.push({field:'creatorId',operator:'eq',value:'{{loginAccount}}'});
  await samples.prepare(ctx);
  expect(samples.proof(taskId,config,'O',target)).toBeUndefined();
  await samples.prepare({...ctx,session:{...ctx.session,identity:'yuan2'}});
  expect(look.probeDataCheck).toHaveBeenCalledTimes(3);
});
