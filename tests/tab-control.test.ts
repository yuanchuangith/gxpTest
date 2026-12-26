import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ControlState } from '../src/browser/control.js';
import type { Batch, Plan } from '../src/engine/model.js';

it('专用等待步骤主动交接，只有本机当前订阅可操作，归还后仍须验证实际页面',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-handoff-'));
  const server=createServer((_,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end('<span id="user">yuan1</span><span id="org">机构甲</span><span id="orgId">O</span>'+
      '<button style="position:fixed;inset:35% 30%" onclick="this.id=\'chosen\'">选定样本</button>');
  });
  await new Promise<void>(ready=>server.listen(0,'127.0.0.1',ready));
  const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const cfg=JSON.parse(readFileSync('config/environments.example.json','utf8'));
  Object.assign(cfg.browser,{baseUrl,allowedOrigins:[baseUrl],orgName:'机构甲',identitySelector:'#user',headless:true,
    orgSelector:'#org',orgIdSelector:'#orgId',roles:{drafter:{account:'draft',identity:'yuan1'}},
    components:{chosen:{selector:'#chosen'}}});
  delete cfg.browser.orgHoverSelector;
  cfg.look.orgId='O';
  cfg.vars={};cfg.navigation={};
  cfg.automation={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan']};
  writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(dir,'credentials.local.json'));
  vi.resetModules();
  const {Service}=await import('../src/daemon/service.js');
  const {createBatch}=await import('../src/engine/batch.js');
  const svc=new Service();
  const role='drafter',runId=randomUUID();
  const stop=new AbortController();
  try{
    await svc.driver.openTestBrowser(role);
    const person=await svc.driver.session(role);
    const plan:Plan={id:randomUUID(),suite:'regression',createdAt:new Date().toISOString(),
      host:'codex',executionMode:'dedicated',roles:[role],actions:[],writes:[],gaps:[],targets:[],needed:[],
      cases:[{id:'P1',title:'人工选择',role,actions:[],steps:[
        {action:'wait',component:'chosen',handoff:true},{action:'assertVisible',component:'chosen'}
      ]}]};
    const b=createBatch(plan,svc.config,{[role]:person},[],undefined,runId);
    b.status='PAUSED';
    svc.store.put('run',runId,b);
    vi.spyOn(svc as any,'getLook').mockResolvedValue({fork:()=>({
      setOrgId(){},verifyScope:async()=>true,verifyPublication:async()=>[]
    })});
    const {progressUrl}=await svc.handle({op:'resume',runId}) as {progressUrl:string};
    const status=()=>svc.handle({op:'status',runId,host:'codex',waitFor:'settled'});
    expect(await status()).toMatchObject({status:'RUNNING',
      handoffs:[{account:'yuan1',phase:'waiting',reason:'requested'}]});
    const url=progressUrl+'/live/yuan1';
    const origin=new URL(url).origin;
    const stream=await fetch(url,{signal:stop.signal});
    const reader=stream.body!.pipeThrough(new TextDecoderStream()).getReader();
    let bytes='';
    const grant=async(phase:string):Promise<ControlState>=>{
      for(;;){
        const at=bytes.indexOf('\n\n');
        if(at===-1){
          const chunk=await reader.read();
          if(chunk.done)throw new Error('订阅已结束');
          bytes+=chunk.value;continue;
        }
        const event=bytes.slice(0,at);bytes=bytes.slice(at+2);
        if(event.startsWith('event: control')){
          const info=JSON.parse(event.split('data: ')[1]);
          if(info.phase===phase)return info;
        }
      }
    };
    const send=async(state:ControlState,action:string,input?:unknown,site=origin)=>{
      const res=await fetch(url+'/control',{method:'POST',headers:{Origin:site,'Content-Type':'application/json'},
        body:JSON.stringify({viewer:state.viewer,revision:state.revision,action,input})});
      return res.status;
    };
    const waiting=await grant('waiting');
    expect(await send(waiting,'claim',undefined,'https://other.invalid')).toBe(404);
    expect(await send(waiting,'input',{type:'click',x:0.5,y:0.5})).toBe(409);
    expect(await send(waiting,'claim')).toBe(204);
    const human=await grant('human');
    expect(await send(waiting,'resume')).toBe(409);
    expect(await send({...human,viewer:randomUUID()},'resume')).toBe(409);
    expect(await send(human,'input',{type:'script',text:'bogus'})).toBe(422);
    expect(await send(human,'input',{type:'click',x:0.5,y:0.5})).toBe(204);
    expect(svc.store.get<Batch>('run',runId).stepIndex).toBe(0);
    expect(await send(human,'resume')).toBe(204);
    expect(await status()).toMatchObject({status:'FINISHED'});
    const final=svc.store.get<Batch>('run',runId);
    expect(final.results[0].status).toBe('PASSED');
    expect(final.metrics!.manualMs).toBeGreaterThan(0);
    expect(JSON.stringify(final)).not.toContain(human.viewer);
    expect(svc.leases.snapshot()).toEqual({held:[],waiting:[]});
  }finally{
    stop.abort();
    svc.control.cancel(runId);
    await svc.handle({op:'status',runId,waitFor:'settled'}).catch(()=>{});
    await svc.handle({op:'stop'});
    server.closeAllConnections();server.close();
    vi.unstubAllEnvs();vi.resetModules();
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
},35000);

it('等待用户期间只暂停本泳道的看门狗，归还后恢复超时保护',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-human-time-'));
  vi.stubEnv('CPMTEST_HOME',dir);vi.resetModules();
  const {watch,waitForOperator,HangTimeout}=await import('../src/storage/diagnostics.js');
  const {loadConfig}=await import('../src/config.js');
  const config=loadConfig('config/environments.example.json');
  config.automation={hangThresholdMs:100,hardTimeoutMs:260};
  const scope={dir,config,runId:'W1',caseId:'C',step:1,action:'等待本人'};
  const human=Promise.withResolvers<void>();
  vi.useFakeTimers();
  try{
    let returned=false;
    const held=watch(scope,async()=>{await waitForOperator(human.promise);returned=true;await new Promise(()=>{})});
    const other=watch({...scope,runId:'W2'},async()=>new Promise(()=>{}));
    const timeout=expect(other).rejects.toBeInstanceOf(HangTimeout);
    await vi.advanceTimersByTimeAsync(1000);
    await timeout;
    expect(returned).toBe(false);
    const resumed=expect(held).rejects.toBeInstanceOf(HangTimeout);
    human.resolve();
    await vi.advanceTimersByTimeAsync(300);
    expect(returned).toBe(true);
    await resumed;
  }finally{
    vi.useRealTimers();vi.unstubAllEnvs();vi.resetModules();
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
});
