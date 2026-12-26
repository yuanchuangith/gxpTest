import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer, type RequestListener } from 'node:http';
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

async function fixture(host:'codex'|'antigravity',failure?:'missing'|'db'|'xhr'|'foreign'|'denied',parallel=false){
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
  const baseUrl=await listen((req,res)=>{
    const path=new URL(req.url!,'http://127.0.0.1').pathname;
    if(path!=='/favicon.ico')requests.push(req.method+' '+path);
    if(path==='/api/Execute/'+observed){
      res.writeHead(failure==='xhr'?500:200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({success:failure!=='xhr',message:failure==='xhr'?'取数失败':'ok',token:canary,
        related:failure==='foreign'?{actionCode:action}:undefined}));
      return;
    }
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
    if(path==='/'){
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
    res.end(`<!doctype html>${identity}${parallel?'<script>user.textContent=localStorage.account</script>':''}${path==='/new'?`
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
  writeFileSync(join(dir,'credentials.local.json'),JSON.stringify({roles:{
    drafter:{username:'yuan1',password:canary},qa:{username:parallel?'yuan2':'Yuan',password:canary}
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
  return {plan,task,start,call,status,report,look,requests,canary,svc};
}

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
    expect(p.seed.recipes).toMatchObject([{caseId:'T01',gaps:expect.arrayContaining(['待配置审批节点：change'])}]);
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
  expect(await plan({page:'previewer.html'})).toMatchObject({executionMode:'native'});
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
