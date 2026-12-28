import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer, type RequestListener } from 'node:http';
import { chromium } from 'playwright';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { Settings } from '../src/config.js';

const dispose:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{
  for(const close of dispose.splice(0).reverse())await close();
  vi.unstubAllEnvs();vi.resetModules();
});

async function listen(handler:RequestListener){
  const server=createServer(handler);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  dispose.push(()=>{server.closeAllConnections();server.close()});
  return 'http://127.0.0.1:'+(server.address() as {port:number}).port;
}

const action='UnhVyDLx',page='newdocument',role='drafter';
const detail='gxp_dms_document_change_detailed';
const identity='<span id="user">yuan1</span><span id="org">演示</span><span id="orgId">O</span>';

it('只读规划异步预热无头进程和单条 Look 连接，不访问业务页、不登录、不查库',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-plan-warm-'));
  dispose.push(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(dir,'credentials.local.json'));
  vi.resetModules();
  const requests:string[]=[];
  const baseUrl=await listen((req,res)=>{requests.push(req.url!);res.end()});
  const config=JSON.parse(readFileSync('config/environments.example.json','utf8'));
  config.look.root=dir;
  Object.assign(config.browser,{baseUrl,allowedOrigins:[baseUrl],pages:{newdocument:'/new'},headless:true});
  config.navigation={};
  writeFileSync(join(dir,'config.json'),JSON.stringify(config));
  mkdirSync(join(dir,'scripts'));
  writeFileSync(join(dir,'scripts','start_mcp.mjs'),`
    import {createInterface} from 'node:readline';
    import {appendFileSync} from 'node:fs';
    createInterface({input:process.stdin}).on('line',line=>{
      const {method,id,params}=JSON.parse(line);
      appendFileSync('methods.log',method+'\\n');
      if(method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id,result:{
        protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'offline',version:'1'}
      }}));
    });
  `);
  const {Service}=await import('../src/daemon/service.js');
  const svc=new Service();
  dispose.push(async()=>{await svc.handle({op:'stop'})});
  const warm=vi.spyOn(svc.driver,'prewarm');
  const login=vi.spyOn(svc.driver,'openTestBrowser');
  for(const target of [{page},{action}])await svc.handle({host:'codex',op:'plan',suite:'smoke',...target});
  expect(warm).toHaveBeenCalled();
  await warm.mock.results[0].value;
  const file=join(dir,'methods.log');
  await vi.waitFor(()=>expect(existsSync(file)&&readFileSync(file,'utf8').includes('notifications/initialized')).toBe(true),
    {timeout:6000});
  expect(readFileSync(file,'utf8').trim().split('\n')).toEqual(['initialize','notifications/initialized']);
  expect(login).not.toHaveBeenCalled();
  expect(svc.driver.hasOpenSessions()).toBe(false);
  expect(requests).toEqual([]);
},20000);

async function fixture(host:'codex'|'antigravity',failure?:'missing'|'db'|'xhr'|'foreign'|'denied',parallel:boolean|4=false,gxp=false){
  const dir=mkdtempSync(join(tmpdir(),'gxp-smoke-'));
  dispose.push(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(dir,'credentials.local.json'));
  vi.resetModules();
  const canary=randomUUID(),requests:string[]=[];
  const unrelated=failure==='xhr'||failure==='foreign'?await listen((_req,res)=>{
    res.writeHead(failure==='foreign'?200:502,{'Access-Control-Allow-Origin':'*','Content-Type':'application/json'});
    res.end(JSON.stringify({message:'other-origin-'+canary}));
  }):undefined;
  const observed=failure==='foreign'?'x3QippJQ':action;
  const profile=gxp?identity.replace('<span id="user">yuan1</span>',`
    <div class="inbiz-PersonalInfo-simpleview-infobox">
      <img class="inbiz-PersonalInfo-simpleview-head-img" src="/gxp2/api/users/avatar?userId=31">
      <div class="inbiz-PersonalInfo-simpleview-name" title="隔离起草人">隔离起草人</div>
    </div>`):identity;
  const baseUrl=await listen((req,res)=>{
    const path=new URL(req.url!,'http://127.0.0.1').pathname;
    if(path!=='/favicon.ico')requests.push(req.method+' '+path);
    if(path==='/gxp2/api/users/avatar')return res.end();
    if(path==='/gxp2/api/users/getcurrentuserinfo'){
      res.setHeader('Content-Type','application/json');
      return res.end(JSON.stringify({result:0,data:{Account:'yuan1',Name:'隔离起草人',IdentityId:31}}));
    }
    if(path==='/api/Execute/'+observed){
      res.writeHead(failure==='xhr'?500:200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({success:failure!=='xhr',message:failure==='xhr'?'取数失败':'ok',token:canary,
        related:failure==='foreign'?{actionCode:action}:undefined}));
      return;
    }
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
    if(path==='/'){
      if(gxp)return res.end(`<!doctype html>
        <form><input type="text" id="account"><input type="text" id="pwd" name="password" style="-webkit-text-security:disc">
          <input hidden id="verificationCode"><button type="button" id="sign-in"
            onclick="if(account.value==='yuan1'&&pwd.value){this.form.remove();app.hidden=false}">登录</button>
        </form><div hidden id="app">${profile}</div>`);
      if(failure==='denied')return res.end(identity.replace('yuan1','Yuan'));
      if(parallel)return res.end(`<!doctype html>
        <form onsubmit="event.preventDefault();this.remove();user.textContent=localStorage.account=this.elements.username.value;user.hidden=false">
          <input name="username"><input type="password"><button type="submit">登 录</button>
        </form>${identity.replace('id="user"','hidden id="user"')}
        <script>if(localStorage.account){document.querySelector('form').remove();user.textContent=localStorage.account;user.hidden=false}</script>`);
      return res.end(`<!doctype html><form onsubmit="event.preventDefault();this.hidden=true;user.hidden=false">
        <input name="username"><input type="password"><button type="submit">登 录</button>
      </form>${identity.replace('id="user"','hidden id="user"')}`);
    }
    res.end(`<!doctype html>${profile}${parallel?'<script>user.textContent=localStorage.account</script>':''}${path==='/new'?`
      <main class="pageContainer_newdocument--01">
        <button hidden data-component-key="DocChangeDetailId" id="pick">文件编号</button>
        <button data-component-key="submit" onclick="fetch('/write',{method:'POST'})">提交</button>
      </main>
      <script>
        (async()=>{
          ${unrelated?`await fetch('${unrelated}/api/Execute/${action}').then(r=>r.text());`:''}
          const response=await fetch('/api/Execute/${observed}?token=${canary}');
          await response.text();
          if(!response.ok){
            document.body.insertAdjacentHTML('beforeend','<div role="alert">取数失败</div>');
            console.error('取数失败 token=${canary}');
          }
          document.querySelector('#pick').hidden=false;
        })();
      </script>`:''}`);
  });
  const cfg=JSON.parse(readFileSync('config/environments.example.json','utf8')) as Settings;
  Object.assign(cfg.browser,{baseUrl,allowedOrigins:[baseUrl],timeoutMs:4000,headless:true,
    pages:{newdocument:'/new'},components:{},orgName:'演示',identitySelector:'#user',orgSelector:'#org',
    orgIdSelector:'#orgId',roles:{drafter:{account:'test',identity:'yuan1'},qa:{account:'qa',identity:'yuan2'}}});
  cfg.automation={accountId:'yuan1',allowSelfReview:true,allowedAccounts:['yuan1','yuan2'],
    excludedAccounts:['yuan'],dualSignAccounts:['Yuan','yuan1','yuan2']};
  if(parallel)cfg.automation.parallel={maxConcurrency:2,lanes:[]};
  if(parallel===4){
    const {automation}=JSON.parse(readFileSync('config/four-accounts.example.json','utf8'));
    automation.parallel.singleRoles=Object.fromEntries(automation.allowedAccounts.map((id:string)=>[id,['drafter']]));
    cfg.automation=automation;
  }
  if(gxp)cfg.browser.identitySelector='.inbiz-PersonalInfo-simpleview-name';
  writeFileSync(join(dir,'credentials.local.json'),JSON.stringify({roles:{
    drafter:{username:'yuan1',password:canary},qa:{username:parallel?'yuan2':'Yuan',password:canary},
    ...(parallel===4?{'lane.W2.drafter':{username:'yuan3',password:canary},'lane.W2.reviewer':{username:'yuan4',password:canary}}:{})
  }}));
  delete cfg.browser.orgHoverSelector;
  delete cfg.browser.pageSelector;
  cfg.navigation={};
  Object.assign(cfg.look,{projectId:'PR',appId:'APP',orgId:'O'});
  writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
  const {Service}=await import('../src/daemon/service.js');
  const svc=new Service();
  dispose.push(async()=>{await svc.handle({op:'stop'})});
  const look={
    fork:vi.fn(()=>({...look})),
    currentScope:vi.fn().mockResolvedValue({project_id:'PR',app_id:'APP'}),
    verifyScope:vi.fn(),setOrgId:vi.fn(),getOrgId:()=> 'O',
    verifyPublication:vi.fn(async(names:string[])=>names.map(code=>({
      code,refId:'ref-'+code,designId:'f'.repeat(32),evidence:'published_baseline'}))),
    probeDataCheck:vi.fn(async(check:{table:string})=>{
      if(check.table===detail&&failure!=='missing')return {found:true,rowCount:1,
        exported:{changeNewDetailId:'D1',changeNewFileCode:'UAT-1'},sampleRow:{id:'D1',token:canary}};
      return {found:false,rowCount:0,exported:{}};
    }),
    assertDb:vi.fn(async(spec:{name:string},_vars:Record<string,string>)=>({
      name:spec.name,mode:'records',rowCount:1,passed:failure!=='db',extracted:{},diffs:[],
      sampleRow:{id:'D1',token:canary}})),
    readRaw:vi.fn(async(tool:string,{identifier}:Record<string,string>)=>{
      if(tool==='resolve_action')return {matches:[{action_code:identifier,ref_id:'ref-'+identifier,action_name:'新增表单联动'}]};
      if(tool==='get_design_versions')return {sync_status:'draft_ahead',
        current_published:{design_id:'f'.repeat(32)},current_draft:{design_id:'a'.repeat(32)}};
      return {nodes:[],token:canary};
    })
  };
  vi.spyOn(svc as any,'getLook').mockResolvedValue(look);
  const call=(input:object)=>svc.handle({host,...input}) as Promise<any>;
  const plan=(options:object)=>call({op:'plan',suite:'smoke',role,...options});
  const task=(command:object)=>call({op:'task',command});
  const start=(planId:string)=>task({action:'start',planId});
  const status=(runId:string)=>call({op:'status',runId,detail:true,waitFor:'settled'});
  const report=async(runId:string)=>{
    const result=await call({op:'report',runId});
    const files=[readFileSync(result.json,'utf8'),readFileSync(result.html,'utf8')];
    expect(JSON.stringify([result,...files]).includes(canary)).toBe(false);
    return result;
  };
  return {dir,plan,task,start,call,status,report,look,requests,canary,svc};
}

it('同一计划链接跟随 GXP 遮蔽表单登录、姓名核验、无头执行业务与终态，原编号可找回',async()=>{
  const {plan,start,call,status,requests,canary}=await fixture('codex',undefined,false,true);
  const {planId,progressUrl}=await plan({action,executionMode:'dedicated'});
  expect(requests).toEqual([]);
  await expect(call({op:'login',host:'antigravity',planId})).rejects.toThrow('宿主');
  await expect(call({op:'login',role:'qaReviewer',planId})).rejects.toThrow('该角色');
  const stream=await fetch(progressUrl+'/events',{signal:AbortSignal.timeout(18000)});
  const reader=stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  let received='';
  try{
    expect(await call({op:'login',role,planId})).toMatchObject({progressUrl,autoLoginAttempted:true,loggedIn:true});
    expect((await fetch(progressUrl+'/live/yuan1')).status).toBe(404);
    const run=await start(planId);
    expect(run.progressUrl).toBe(progressUrl);
    expect(await status(run.runId)).toMatchObject({status:'FINISHED',passed:true});
    expect(await call({op:'status',planId})).toMatchObject({progressUrl,runId:run.runId,status:'FINISHED'});
    while(!received.includes('"stage":"finished"')){
      const part=await reader.read();
      if(part.done)break;
      received+=part.value;
    }
    const stages=Array.from(received.matchAll(/"stage":"([a-zA-Z]+)"/g),m=>m[1]);
    expect([...new Set(stages)]).toEqual(['planned','launching','login','identity','signedIn','ready','finished']);
    expect(received).toContain('"views":[{"account":"yuan1"');
    expect(received).not.toContain(canary);
    expect(received).not.toContain('隔离起草人');
  }finally{await reader.cancel()}
},25000);

it('四个独立快测在真实无头页面核对各自账号，控制台一一对应；第五批等待与取消不影响四路',async()=>{
  const {svc,plan,start,call,task,status,report,look,canary}=await fixture('codex',undefined,4);
  const gate=Promise.withResolvers<void>();
  const check=look.assertDb.getMockImplementation()!;
  const accounts=new Set<string>();
  look.assertDb.mockImplementation(async(spec,vars)=>{
    accounts.add(vars.loginAccount);
    await gate.promise;
    return check(spec,vars);
  });
  const plans=await Promise.all(Array.from({length:5},()=>plan({page})));
  const runs=await Promise.all(plans.slice(0,4).map(p=>start(p.planId)));
  const ids=['yuan1','yuan2','yuan3','yuan4'];
  try{
    await vi.waitFor(()=>expect([...accounts].sort()).toEqual(ids),{timeout:20000,interval:100});
    const extra=await start(plans[4].planId);
    const state=await call({op:'doctor',detail:true});
    expect(JSON.stringify(state)).not.toContain(canary);
    expect(state.capacity).toBe(4);
    expect(state.activeSmokes).toHaveLength(5);
    expect(state.queue).toMatchObject([{id:extra.runId,blockedBy:runs[0].runId,reason:'等待账号租约'}]);
    expect(state.instances).toHaveLength(4);
    for(const [i,id] of ids.entries()){
      const tab=svc.driver.livePage(id,true,runs[i].runId);
      if(!tab||tab==='hidden')throw Error('未找到已核准页面：'+id);
      expect(svc.driver.livePage(id,true,runs[(i+1)%runs.length].runId)).toBeUndefined();
      expect(await tab.locator('#user').textContent()).toBe(id);
      expect(state.instances[i]).toMatchObject({account:id,open:true,progressId:runs[i].runId,runId:runs[i].runId});
      expect(state.accounts[id]).toMatchObject({identity:id,hasCredential:true,policyBlocked:false});
    }
    const viewer=await chromium.launch({headless:true,channel:'chrome'});
    try{
      const view=await viewer.newPage({viewport:{width:1320,height:1020}});
      await view.goto(state.dashboardUrl);
      await Promise.all(ids.map(id=>view.locator('#fleet-cards [data-account="'+id+'"] img').waitFor({timeout:6000})));
      expect(await view.locator('#fleet-filter [data-group="live"] b').textContent()).toBe('4');
      if(process.env.TASK_DASHBOARD_PREVIEW)
        await view.screenshot({path:join(process.env.TASK_DASHBOARD_PREVIEW,'fleet-smoke.png')});
      await view.locator('#fleet-cards [data-account="yuan3"]').click();
      await view.locator('#monitor img').waitFor({timeout:6000});
      expect(await view.locator('#browser-states').innerText()).toContain('yuan3');
    }finally{await viewer.close()}
    await task({action:'cancel',taskId:plans[4].planId});
    expect(await status(extra.runId)).toMatchObject({status:'STOPPED'});
    expect(svc.leases.snapshot().held).toHaveLength(4);
  }finally{gate.resolve()}
  for(const {runId} of runs){
    expect(await status(runId)).toMatchObject({passed:true});
    expect((await report(runId)).status).toBe('FINISHED');
  }
  expect(svc.leases.snapshot()).toEqual({held:[],waiting:[]});
  const idle=await call({op:'doctor',detail:true});
  expect(idle.instances.every((i:any)=>i.open&&!i.progressId&&!i.runId)).toBe(true);
},40000);

it('同池运行一份双人清单与两批单人快测，排队快测暂停后按原账号恢复',async()=>{
  const {dir,plan,call,start,task,status,look,svc}=await fixture('codex',undefined,4);
  const source=join(dir,'进度.json'),checklist=join(dir,'混合并行-测试全程清单.md'),manualCases=join(dir,'规则.md');
  writeFileSync(checklist,'# 记录类型及限制编辑功能｜本次修改测试清单\n\n- [ ] **B8 属性变更入口（D-08）。**\n');
  writeFileSync(manualCases,'| D-08 | 进入记录属性变更 | 不改变开关 |\n');
  const actions=['CdeJBste','RdnrbHhJ'].map((code,i)=>({code,ref_id:'ref-'+code,plan_id:String(i).repeat(32)}));
  writeFileSync(source,JSON.stringify({version_order:['actions'],actions}));
  for(const {code,plan_id,ref_id} of actions){
    const folder=join(dir,'动作',code,plan_id);
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,'验收证据.json'),JSON.stringify({plan_id,ref_id,action_code:code}));
    writeFileSync(join(folder,'review_spec.json'),JSON.stringify({schema_version:1,revision:'v1',
      requirements:[{id:'rule',text:'属性变更'}],scenarios:{schema_version:1,cases:[]}}));
  }
  const {importId}=await call({op:'import',source,checklist,manualCases});
  const checklistPlan=await call({op:'plan',suite:'acceptance',importId});
  const group=await start(checklistPlan.planId);
  const taskId=group.taskId;
  const gate=Promise.withResolvers<void>();
  const check=look.assertDb.getMockImplementation()!;
  const accounts=new Set<string>();
  look.assertDb.mockImplementation(async(spec,vars)=>{
    accounts.add(vars.loginAccount);
    await gate.promise;
    return check(spec,vars);
  });
  const runs:any[]=[];
  try{
    expect(group.readyBatches[0].accounts).toEqual(['yuan1','yuan2']);
    const plans=await Promise.all([plan({action}),plan({page}),plan({page})]);
    runs.push(...await Promise.all(plans.map(p=>start(p.planId))));
    expect(runs.map(r=>r.lane)).toEqual(['W2-A','W2-B','W1-A']);
    await vi.waitFor(()=>expect([...accounts].sort()).toEqual(['yuan3','yuan4']),{timeout:15000,interval:100});
    const runId=runs[2].runId;
    expect((await call({op:'status',runId})).queue.blockedBy).toBe(taskId+':B8.attribute');
    await call({op:'pause',runId});
    expect((await status(runId)).status).toBe('PAUSED');
    expect(await call({op:'resume',runId})).toMatchObject({runId,lane:'W1-A',status:'RUNNING'});
    expect(svc.leases.snapshot().waiting).toEqual([{owner:runId,accounts:['yuan1']}]);
  }finally{
    await task({action:'cancel',taskId});
    gate.resolve();
    await call({op:'status',taskId,waitFor:'settled'});
  }
  expect((await Promise.all(runs.map(r=>status(r.runId)))).map(r=>r.passed)).toEqual([true,true,true]);
  expect([...accounts].sort()).toEqual(['yuan1','yuan3','yuan4']);
  expect(svc.leases.snapshot()).toEqual({held:[],waiting:[]});
},35000);

it('真实双路 smoke 独立登录、无重复派发，第三批排队可取消且不影响当前两条泳道',async()=>{
  const {svc,plan,start,call,task,status,report,look,requests}=await fixture('codex',undefined,true);
  const prewarm=vi.spyOn(svc.driver,'prewarm');
  const ready=Promise.withResolvers<void>(),gate=Promise.withResolvers<void>();
  const check=look.assertDb.getMockImplementation()!;
  const accounts=new Set<string>();
  look.assertDb.mockImplementation(async(spec,vars)=>{
    accounts.add(vars.loginAccount);
    if(accounts.size===2)ready.resolve();
    await gate.promise;
    return check(spec,vars);
  });
  const [p,q,r]=await Promise.all([plan({page}),plan({action}),plan({page})]);
  expect(prewarm).toHaveBeenCalled();
  expect(requests).toEqual([]);
  expect(svc.driver.hasOpenSessions()).toBe(false);
  const [a,b,duplicate]=await Promise.all([start(p.planId),start(q.planId),start(p.planId)]);
  expect(a).toMatchObject({lane:'W1',batch:expect.stringMatching(/^W1-CPMTEST-/)});
  expect(b).toMatchObject({lane:'W2',batch:expect.stringMatching(/^W2-CPMTEST-/)});
  expect(duplicate.runId).toBe(a.runId);
  try{
    await ready.promise;
    expect([...accounts].sort()).toEqual(['yuan1','yuan2']);
    const third=await start(r.planId);
    await vi.waitFor(()=>expect(svc.leases.snapshot().waiting).toHaveLength(1),{timeout:2000});
    expect(svc.leases.snapshot().held.map(h=>h.account).sort()).toEqual(['yuan1','yuan2']);
    await task({action:'cancel',taskId:r.planId});
    expect(await status(third.runId)).toMatchObject({status:'STOPPED'});
    expect(svc.leases.snapshot().waiting).toEqual([]);
  }finally{gate.resolve()}
  const results=await Promise.all([status(a.runId),status(b.runId)]);
  expect(results.map(r=>r.passed)).toEqual([true,true]);
  expect(look.fork).toHaveBeenCalledTimes(2);
  expect(look.assertDb).toHaveBeenCalledTimes(2);
  expect(svc.leases.snapshot()).toEqual({held:[],waiting:[]});
  expect((await report(a.runId)).status).toBe('FINISHED');
  expect((await call({op:'failures',taskId:q.planId})).results).toEqual([]);
  expect(requests.filter(p=>p==='GET /new')).toHaveLength(2);
},25000);

it.each([
  {host:'codex',target:{action},executionMode:'dedicated'},
  {host:'antigravity',target:{page},executionMode:'assisted'}
] as const)('$host 快测无交接也可从地图定位、复用前置、操作真实页面并核库',async({host,target,executionMode})=>{
  const {plan,start,task,call,status,report,look,requests,canary}=await fixture(host);
  const readiness=await call({op:'doctor',detail:true});
  expect(readiness.roles).toEqual({
    drafter:{identity:'yuan1',hasCredential:true,policyBlocked:false},
    qa:{identity:'yuan2',hasCredential:false,policyBlocked:true}
  });
  expect(readiness.automation).toEqual({accountId:'yuan1',allowSelfReview:true,
    allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan'],dualSignAccounts:['yuan1','yuan2']});
  expect(JSON.stringify(readiness).includes(canary)).toBe(false);
  const p=await plan({...target,executionMode,autoSeed:executionMode==='assisted'});
  expect(p.seed).toMatchObject({status:'PLANNED',created:[],reused:[],auditCount:0,
    planned:executionMode==='assisted'?['dms.doc_change_new']:[]});
  if(executionMode==='assisted'){
    expect(p.seed.recipes).toMatchObject([{caseId:'T01',
      warnings:expect.arrayContaining(['按本批实例核实审批节点：workflow.change.nodes'])}]);
    expect(p.gaps).toEqual([]);
  }
  expect(p).toMatchObject({planId:p.id,executionMode,smoke:{page,nodeId:'dms.doc_new',marker:'DocChangeDetailId'}});
  expect(requests).toEqual([]);
  const first=await start(p.planId);
  let runId=first.runId;
  if(executionMode==='assisted'){
    expect(first.status).toBe('NEEDS_BATCH');
    expect(requests).not.toContain('GET /new');
    const dispatched=await task({action:'batch',taskId:first.taskId,runId,role,steps:[{action:'runPlan'}]});
    runId=dispatched.runId;
  }
  expect(runId).toBeTruthy();
  const result=await status(runId);
  expect(result).toMatchObject({passed:true,totals:{PASSED:1},smoke:{db:{passed:true,rowCount:1,table:detail}}});
  expect(result.smoke.seed).toMatchObject({status:'READY',reused:['dms.doc_change_new'],created:[],auditCount:0});
  expect((await start(p.planId)).seed).toEqual(result.smoke.seed);
  if('action' in target)expect(result.smoke.actionObserved).toBe(true);
  expect(look.probeDataCheck.mock.calls.some(([check])=>check.table===detail)).toBe(true);
  expect(look.assertDb).toHaveBeenCalledTimes(1);
  expect(look.assertDb.mock.calls[0]).toMatchObject([{
    table:detail,includeOrgScope:true,expectRowCount:{exact:1},
    filters:expect.arrayContaining([{field:'id',operator:'eq',value:'D1'}])
  },{orgId:'O',changeNewDetailId:'D1'}]);
  expect(requests.filter(path=>path.endsWith('/'+action))).toEqual(['GET /api/Execute/'+action]);
  expect(requests).not.toContain('POST /write');
  expect((await report(runId)).smoke.db).toEqual(result.smoke.db);
},30000);

it('快测清退缓存后仍是禁用账号时，不发业务请求、不核对其他人的记录',async()=>{
  const {plan,start,look,requests}=await fixture('codex','denied');
  const p=await plan({action});
  await expect(start(p.planId)).rejects.toThrow('策略排除');
  expect(requests).toEqual(['GET /','GET /']);
  expect(look.probeDataCheck).not.toHaveBeenCalled();
},30000);

it('原生快测不能由专用批次启动；页面路由不接受任意外站 URL',async()=>{
  const {plan,call,requests}=await fixture('antigravity');
  const p=await plan({page,executionMode:'native'});
  expect(p.executionMode).toBe('native');
  await expect(call({op:'run',planId:p.planId})).rejects.toThrow('原生');
  const preview=await plan({page:'previewer.html'});
  expect(preview).toMatchObject({executionMode:'dedicated',next:'blocked',
    gaps:[expect.stringContaining('版式观察')]});
  expect(await call({op:'status',planId:preview.planId})).toMatchObject({status:'BLOCKED',phase:preview.gaps[0]});
  expect(await plan({page:'previewer.html',executionMode:'native'})).toMatchObject({executionMode:'native',next:'test_status.observe'});
  await expect(plan({page:'https://example.invalid/newdocument'})).rejects.toThrow();
  expect(requests).toEqual([]);
});

it('前置为空时仅列出上游路径，不能擅自执行造数或写入',async()=>{
  const {plan,start,status,requests,look}=await fixture('codex','missing');
  const {planId}=await plan({page,executionMode:'dedicated'});
  const {runId}=await start(planId);
  const result=await status(runId);
  expect(result).toMatchObject({passed:false,totals:{BLOCKED:1}});
  expect(result.smoke.prerequisites).toContainEqual(expect.objectContaining({nodeId:'dms.doc_change_new',status:'AUTO_SEED'}));
  expect(result.smoke.path.slice(-2)).toMatchObject([{nodeId:'dms.doc_change_new'},{nodeId:'dms.doc_new'}]);
  expect(requests.every(request=>request==='GET /')).toBe(true);
  expect(look.assertDb).not.toHaveBeenCalled();
},30000);

it('其他站点同码成功或本站响应正文提及目标动作都不能证明本次动作实际执行',async()=>{
  const {plan,start,status}=await fixture('codex','foreign');
  const {planId}=await plan({action});
  const {runId}=await start(planId);
  expect(await status(runId)).toMatchObject({
    passed:false,totals:{BLOCKED:1},smoke:{actionObserved:false,db:{passed:true}}
  });
},30000);

it.each(['xhr','db'] as const)('快测 %s 失败时交付脱敏的页面、截图与 Look 证据',async failure=>{
  const {plan,start,status,report,requests,canary}=await fixture('codex',failure);
  const {planId}=await plan({action,executionMode:'dedicated'});
  const {runId}=await start(planId);
  const result=await status(runId);
  expect(JSON.stringify(result).includes(canary)).toBe(false);
  expect(result.passed).toBe(false);
  const evidence=result.smoke.failure;
  expect(isAbsolute(evidence.screenshot)).toBe(true);
  expect(readFileSync(evidence.screenshot).subarray(1,4).toString('ascii')).toBe('PNG');
  expect(evidence.actions).toMatchObject([{actionCode:action,syncStatus:'draft_ahead',
    publishedDesignId:'f'.repeat(32),draftDesignId:'a'.repeat(32)}]);
  expect(evidence.tables).toContain(detail);
  if(failure==='xhr'){
    expect(JSON.stringify(evidence.pageErrors)).toContain('取数失败');
    expect(evidence.xhr).toMatchObject([{status:500,actionCode:action}]);
  }else expect(result.smoke.db.passed).toBe(false);
  expect(requests).not.toContain('POST /write');
  expect((await report(runId)).smoke.failure).toEqual(evidence);
},30000);
