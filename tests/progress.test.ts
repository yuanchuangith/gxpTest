import { chromium } from 'playwright';
import { expect,it,vi } from 'vitest';
import { join } from 'node:path';
import { request } from 'node:http';
import { mkdirSync,mkdtempSync,rmSync,statSync,symlinkSync,unlinkSync,writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { Store } from '../src/storage/index.js';
import { TabControl } from '../src/browser/control.js';
import { configSchema, sameExecutionSettings } from '../src/config.js';
import { Observations, ProgressHub, progressBrief, projectPlan, projectRun } from '../src/daemon/progress.js';
import { prepare } from '../src/engine/planner.js';
import type { Batch } from '../src/engine/model.js';
import { calibrated,dms,imported } from './pilot-fixtures.js';

function appHub(dir:string,port=0){
  return new ProgressHub(undefined,undefined,undefined,undefined,port,dir);
}

async function eventStream(url:string){
  const response=await fetch(url,{signal:AbortSignal.timeout(8000)});
  expect(response.status).toBe(200);
  const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer='';
  return {
    close:()=>reader.cancel(),
    async next(name:string){
      for(;;){
        const boundary=buffer.indexOf('\n\n');
        if(boundary<0){
          const chunk=await reader.read();
          if(chunk.done)throw new Error('未收到 '+name);
          buffer+=chunk.value;continue;
        }
        const event=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);
        if(event.split('\n').includes('event: '+name))return JSON.parse(event.split('data: ')[1]);
      }
    }
  };
}

it('看板端口只接受非特权整数；同一目录重启复用地址，另一个服务占用端口时自动换用空闲端口',async()=>{
  const portSchema=configSchema.shape.dashboard;
  const config=calibrated(dms());
  expect(sameExecutionSettings(config,{...config,dashboard:{port:19837}})).toBe(true);
  expect(sameExecutionSettings(config,{...config,environment:'different',dashboard:{port:19837}})).toBe(false);
  for(const port of [1024,19836,65535])expect(portSchema.safeParse({port}).success).toBe(true);
  for(const port of [0,1023,65536,1024.5,'19836'])expect(portSchema.safeParse({port}).success).toBe(false);
  const dir=mkdtempSync(join(tmpdir(),'gxp-app-port-'));
  const first=appHub(dir);
  let second:ProgressHub|undefined,again:ProgressHub|undefined;
  try{
    const {dashboardUrl}=await first.dashboard();
    const {port,pathname}=new URL(dashboardUrl);
    expect(pathname).toMatch(/^\/app\/[\da-f-]{36}$/);
    const file=statSync(join(dir,'dashboard.json'));
    expect(file.isFile()).toBe(true);
    if(process.platform!=='win32')expect(file.mode&0o777).toBe(0o600);
    second=appHub(join(dir,'other'),Number(port));
    const fallback=await second.dashboard();
    expect(fallback.dashboardPortFallback).toBe(true);
    expect(new URL(fallback.dashboardUrl).port).not.toBe(port);
    expect((await fetch(fallback.dashboardUrl)).status).toBe(200);
    first.close();
    again=appHub(dir,Number(port));
    expect(await again.dashboard()).toEqual({dashboardUrl,dashboardPortFallback:false});
    expect((await fetch(dashboardUrl)).status).toBe(200);
  }finally{
    first.close();second?.close();again?.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('看板拒绝链接和损坏的令牌文件，不替换有效配置或回显内容',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-app-path-'));
  const file=join(dir,'dashboard.json');
  const hub=appHub(dir);
  try{
    const target=join(dir,'target');
    mkdirSync(target);
    symlinkSync(target,file,'junction');
    await expect(hub.dashboard()).rejects.toThrow('dashboard.json');
    unlinkSync(file);
    writeFileSync(file,'{"token":"unexpected-private-material"}');
    await expect(hub.dashboard()).rejects.toThrow(/^本机 dashboard\.json [^a-z]+$/);
  }finally{hub.close();rmSync(dir,{recursive:true,force:true})}
});

it('应用首页、SSE、图标与安装清单只对正确本机入口生效，严禁跨源或向单任务路由混传参数',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-app-origin-'));
  const hub=appHub(dir);
  try{
    const {dashboardUrl:url}=await hub.dashboard();
    const {origin,pathname}=new URL(url);
    const legacy=(await hub.url(projectRun(await project())))!;
    for(const path of [origin,origin+'/app',origin+'/app/'+randomUUID(),url+'/',url+'?task=abc',
      url+'/events?extra=1',legacy+'/events?task=abc',legacy+'/manifest.webmanifest',legacy+'/icon.svg']){
      expect((await fetch(path)).status).toBe(404);
    }
    for(const path of [url,url+'/events',url+'/icon.svg',url+'/manifest.webmanifest',url+'/live/yuan1']){
      expect((await fetch(path,{headers:{Origin:'https://other.invalid'}})).status).toBe(404);
      expect((await fetch(path,{method:'POST'})).status).toBe(404);
      for(const headers of [{Host:'localhost'},{'Sec-Fetch-Site':'cross-site'}]){
        expect(await new Promise<number|undefined>((resolve,reject)=>{
          request(path,{headers},response=>{resolve(response.statusCode);response.resume()}).on('error',reject).end();
        })).toBe(404);
      }
    }
    const page=await fetch(url);
    const manifest=await fetch(url+'/manifest.webmanifest');
    const icon=await fetch(url+'/icon.svg');
    for(const res of [page,manifest,icon]){
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toContain('no-store');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      const policy=res.headers.get('content-security-policy');
      for(const part of ["manifest-src 'self'","img-src 'self' data:","frame-ancestors 'none'","connect-src 'self'"])
        expect(policy).toContain(part);
    }
    expect(await page.text()).toContain(pathname+'/manifest.webmanifest');
    expect(manifest.headers.get('content-type')).toContain('application/manifest+json');
    expect(await manifest.json()).toMatchObject({name:'GXP 验收看板',start_url:pathname,display:'standalone',
      icons:expect.arrayContaining([expect.objectContaining({src:pathname+'/icon.svg'})])});
    expect(icon.headers.get('content-type')).toContain('image/svg+xml');
    expect(await icon.text()).toContain('<svg');
    expect(await (await fetch(legacy)).text()).not.toContain(pathname);
  }finally{hub.close();rmSync(dir,{recursive:true,force:true})}
});

it('待机、运行、暂停、结束自动切换；手动选择只影响当前观看者，最近任务不返回会话资料',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-app-stream-')),hub=appHub(dir);
  try{
    const {dashboardUrl}=await hub.dashboard();
    const events=dashboardUrl+'/events';
    const follow=await eventStream(events);
    expect(await follow.next('switch')).toEqual({id:null});
    expect(await follow.next('recent')).toEqual([]);
    const p=projectRun(await project());
    p.status='PLANNED';
    const legacy=await hub.url(p);
    expect(await follow.next('recent')).toEqual([{id:p.id,title:p.title,status:p.status,updated:p.updated}]);
    hub.publish({...p,status:'NEEDS_BATCH',seq:2});
    expect(await follow.next('switch')).toEqual({id:p.id});
    expect(await follow.next('snapshot')).toMatchObject({id:p.id,status:'NEEDS_BATCH'});
    const pinned=await eventStream(events+'?task='+p.id);
    expect(await pinned.next('snapshot')).toMatchObject({id:p.id,seq:2});
    const other={...p,id:randomUUID(),status:'RUNNING',title:'另一批次'};
    await hub.url(other);
    expect(await follow.next('switch')).toEqual({id:other.id});
    expect(await follow.next('snapshot')).toMatchObject({title:other.title});
    hub.publish({...p,seq:3,status:'PAUSED',phase:'保持手动观察'});
    expect(await pinned.next('delta')).toMatchObject({seq:3,phase:'保持手动观察'});
    hub.publish({...other,status:'FINISHED',seq:2});
    expect(await follow.next('switch')).toEqual({id:p.id});
    expect(await follow.next('snapshot')).toMatchObject({status:'PAUSED'});
    hub.publish({...p,status:'STOPPED',seq:4});
    expect(await follow.next('switch')).toEqual({id:null});
    expect(await pinned.next('delta')).toMatchObject({status:'STOPPED'});
    expect((await fetch(legacy!)).status).toBe(200);
    await Promise.all([follow.close(),pinned.close()]);
  }finally{hub.close();rmSync(dir,{recursive:true,force:true})}
});

it('128 分支大事件排空前连续核对会话、更新进度和切换任务，不断流也不丢断点',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-app-drain-')),hub=appHub(dir);
  try{
    const {dashboardUrl}=await hub.dashboard();
    const p=projectRun(await project());
    const url=await hub.url(p);
    const [legacy,pinned,follow]=await Promise.all([
      eventStream(url+'/events'),eventStream(dashboardUrl+'/events?task='+p.id),eventStream(dashboardUrl+'/events')
    ]);
    for(const stream of [legacy,pinned,follow])await stream.next('snapshot');
    const cases=Array.from({length:128},(_,i)=>({...p.cases[0],id:'B'+i,evidence:'核对记录类型'.repeat(64)}));
    const big={...p,seq:2,cases};
    // No await: the next events arrive before the first write can drain.
    hub.publish(big);
    hub.session(p.id,{role:'drafter',account:'yuan1',headless:true,stage:'blocked'});
    hub.publish({...big,seq:3,phase:'会话待核'});
    hub.publish({...big,seq:4,phase:'继续原页'});
    const other={...p,id:randomUUID(),title:'另一任务'};
    hub.register(other);
    for(const stream of [legacy,pinned]){
      expect(await stream.next('delta')).toMatchObject({seq:2});
      const latest=await stream.next('snapshot');
      expect(latest).toMatchObject({id:p.id,seq:4,phase:'继续原页',monitor:[{stage:'blocked'}]});
      expect(latest.cases).toHaveLength(128);
    }
    expect(await follow.next('switch')).toEqual({id:other.id});
    expect(await follow.next('snapshot')).toMatchObject({id:other.id});
    expect((await follow.next('recent'))[0].id).toBe(other.id);
    await follow.close();
    hub.publish({...big,seq:5,phase:'读取下拉框'});
    for(const stream of [legacy,pinned]){
      expect(await stream.next('delta')).toMatchObject({seq:5,phase:'读取下拉框'});
      await stream.close();
    }
  }finally{hub.close();rmSync(dir,{recursive:true,force:true})}
});

it('应用直播只绑定指定的当前任务和账号，控制端额外要求同源和有效的观看授权，登录立即撤流',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-app-live-'));
  const viewers=new Set<string>();
  const control=new TabControl(()=>undefined,id=>id,'#user');
  const hub=new ProgressHub(undefined,(id,account,send)=>{
    viewers.add(id+account);send({state:'idle'});
    return ()=>viewers.delete(id+account);
  },control,undefined,0,dir);
  try{
    const {dashboardUrl}=await hub.dashboard();
    const p=projectRun(await project());
    p.lanes=[{id:'W1',accounts:['yuan1'],branchId:p.current!,step:'查看'}];
    await hub.url(p);
    const origin=new URL(dashboardUrl).origin;
    const live=dashboardUrl+'/live/yuan1',query='?task='+p.id;
    for(const path of [live+'?task=unknown',dashboardUrl+'/live/yuan2',dashboardUrl+'/live/yuan'])
      expect((await fetch(path)).status).toBe(404);
    const automatic=await fetch(live,{signal:AbortSignal.timeout(5000)});
    await hub.url({...p,id:randomUUID()});
    expect(await automatic.text()).toBe('data: {"state":"idle"}\n\n');
    expect(viewers.size).toBe(0);
    const stream=await fetch(live+query,{signal:AbortSignal.timeout(5000)});
    expect(viewers).toEqual(new Set([p.id+'yuan1']));
    const post=(site?:string)=>new Promise<number|undefined>((resolve,reject)=>{
      const body=JSON.stringify({viewer:randomUUID(),revision:1,action:'stop'});
      request(live+'/control'+query,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',
        'Content-Length':Buffer.byteLength(body),...(site?{'Sec-Fetch-Site':site}:{})}},
        res=>{resolve(res.statusCode);res.resume()}).on('error',reject).end(body);
    });
    expect(await post()).toBe(404);
    expect(await post('cross-site')).toBe(404);
    expect(await post('same-origin')).toBe(409);
    hub.session(p.id,{stage:'challenge',headless:true,role:'drafter',account:'yuan1'});
    expect(viewers.size).toBe(0);
    expect(await stream.text()).toBe('data: {"state":"idle"}\n\n');
    expect((await fetch(live+query)).status).toBe(404);
    expect(await post('same-origin')).toBe(404);
  }finally{hub.close();rmSync(dir,{recursive:true,force:true})}
});

it('从手选计划跟到批次；重启只恢复中断后的顶层断点，不暴露子批次或自动开浏览器',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-app-restart-'));
  vi.stubEnv('CPMTEST_HOME',dir);vi.resetModules();
  const {Service}=await import('../src/daemon/service.js');
  const b=await project();
  let svc=new Service();
  try{
    const {dashboardUrl}=await svc.progress.dashboard();
    const url=await svc.progress.url(projectPlan(b.plan));
    const pinned=await eventStream(dashboardUrl+'/events?task='+b.plan.id);
    expect(await pinned.next('switch')).toEqual({id:b.plan.id,pinned:true});
    svc.progress.attach(b.plan.id,projectRun(b));
    expect(await pinned.next('switch')).toEqual({id:b.id,pinned:true});
    expect(await pinned.next('snapshot')).toMatchObject({id:b.id,status:'RUNNING'});
    expect(await svc.progress.url(projectRun(b))).toBe(url);
    await pinned.close();
    svc.store.put('run',b.id,b);
    const child=randomUUID();
    svc.store.put('run',child,{...b,id:child,task:{id:randomUUID(),branchId:'T1'}});
    await svc.handle({op:'stop'});
    svc=new Service();
    const restart=await svc.progress.dashboard();
    expect(new URL(restart.dashboardUrl).pathname).toBe(new URL(dashboardUrl).pathname);
    const events=await eventStream(restart.dashboardUrl+'/events');
    expect(await events.next('switch')).toEqual({id:b.id});
    const snapshot=await events.next('snapshot');
    expect(snapshot).toMatchObject({id:b.id,status:'PAUSED',views:[]});
    expect(JSON.stringify(snapshot)).not.toContain('do-not-publish');
    expect((await events.next('recent')).map((p:{id:string})=>p.id)).toEqual([b.id]);
    await events.close();
    const status=await svc.handle({op:'doctor',host:'codex'});
    expect(status).toMatchObject({dashboardUrl:restart.dashboardUrl,progressUrl:expect.stringContaining('/progress/'),
      session:{open:false,pinned:false}});
  }finally{
    await svc.handle({op:'stop'});vi.unstubAllEnvs();vi.resetModules();
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
},15000);

async function project(){
  const parameters=dms(),config=calibrated(parameters);
  const plan=await prepare(config,{suite:'dms-reissue',parameters,host:'codex'},imported(parameters));
  const at=new Date(Date.now()-32000).toISOString(),now=new Date().toISOString();
  const b:Batch={id:'1234abcd-3f48-4081-87c3-923b8bcb415a',plan,config,batch:'offline',status:'RUNNING',
    createdAt:at,startedAt:at,updatedAt:now,stepIndex:34,caseIndex:0,eventSeq:1,phase:'审批 · QA 审核',results:[],
    vars:{private:'do-not-publish'},sessions:{},publication:[],tasks:{},evidence:[{check:'reissueInput',at,passed:true,
      values:{inputRows:2,objectRows:3}}],metrics:{browserMs:14151,lookMs:1301},events:[
      'selectMember:departmentApprover','selectMember:qaApprover','click:submitReissue','db:workflowReceipt',
      'approveVerified:private-task','preview:preview'
    ].map((name,i)=>({at:new Date(Date.now()-30000+i*4300).toISOString(),caseId:plan.cases[0].id,
      step:30+i,name,role:'drafter',ms:500+i*159,outcome:'ok'}))};
  return b;
}
it('只读实时页：增量、重连、暂停和恢复、刷新、终态过期',async()=>{
  const b=await project(),hub=new ProgressHub(900);
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const url=(await hub.url(projectRun(b)))!;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/progress\/[\da-f-]+$/);
    expect((await fetch(url,{method:'POST'})).status).toBe(404);
    expect((await fetch(url+'?command=approve')).status).toBe(404);
    expect((await fetch(url,{headers:{Origin:'https://other.invalid'}})).status).toBe(404);
    const badHost=await new Promise<number|undefined>(resolve=>{
      request(url,{headers:{Host:'localhost'}},response=>{resolve(response.statusCode);response.resume()}).end();
    });
    expect(badHost).toBe(404);
    const page=await browser.newPage({viewport:{width:1180,height:820}});
    const response=await page.goto(url);
    expect(response?.headers()['cache-control']).toMatch(/no-store/);
    await page.getByText('审批 · QA 审核').waitFor({timeout:2500});
    expect(await page.locator('#counts').innerText()).toMatch(/待执行\s*1/);
    const updates=()=>{b.eventSeq!++;b.updatedAt=new Date().toISOString();hub.publish(projectRun(b))};
    const wait=hub.waitFor(b.id,'settled',600);
    b.phase='暂停在安全边界';b.status='PAUSED';updates();
    await wait;
    await page.getByText('已暂停',{exact:true}).waitFor({timeout:1500});
    b.status='RUNNING';b.phase='核对已办 · QA 审核';updates();
    await page.getByText('核对已办 · QA 审核').waitFor({timeout:1500});
    const stream=await fetch(url+'/events',{headers:{'Last-Event-ID':'1'}});
    const reader=stream.body!.getReader();let payload='';
    while(!payload.includes('id: 3'))payload+=new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect(payload).toContain('id: 2');expect(payload).toContain('event: delta');
    expect(payload).not.toContain('snapshot');expect(payload).not.toContain('private-task');
    await page.reload();
    await page.getByText('核对已办 · QA 审核').waitFor({timeout:2000});
    const preview=process.env.CPMTEST_PREVIEW_DIR;
    if(preview)await page.screenshot({path:join(preview,'progress.png')});
    for(const label of ['用例明细','核库结果','异常证据','性能统计','执行记录']){
      await page.getByRole('tab',{name:label}).click();
      expect(await page.locator('#rows').innerText()).not.toBe('');
    }
    await page.setViewportSize({width:390,height:844});
    if(preview)await page.screenshot({path:join(preview,'progress-mobile.png'),fullPage:true});
    expect(await page.evaluate(()=>document.body.scrollWidth<=innerWidth)).toBe(true);
    expect(b.eventSeq).toBe(3);
    const snapshot=JSON.stringify(projectRun(b));
    expect(snapshot).not.toContain('do-not-publish');expect(snapshot).not.toContain('private-task');
    b.status='FINISHED';b.phase='验收结束';updates();
    await page.getByText('已结束',{exact:true}).waitFor({timeout:750});
    await page.close();
    await expect.poll(async()=>(await fetch(url)).status,{timeout:2000}).toBe(404);
    expect(await hub.url(projectRun(b))).toBeUndefined();
  }finally{hub.close();await browser.close()}
},18000);
it('原生观察与批次隔离；宿主、用例及状态有边界，不复制操作和会话',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'gxp-progress-')),store=new Store(tmp);
  try{
    const b=await project(),native=new Observations(store,'offline');
    expect(()=>native.create(b.plan)).toThrow('原生');
    const p=native.create({...b.plan,executionMode:'native',host:'antigravity'});
    const ctx={traceId:p.id,caseId:b.plan.cases[0].id,phase:'办结核数' as const};
    expect(()=>native.validate(ctx,'codex')).toThrow('宿主');
    expect(()=>native.validate({...ctx,caseId:'other'},'antigravity')).toThrow('用例');
    const next=native.append(ctx,'antigravity',true,'reissueInput');
    expect(next.seq).toBe(2);
    expect(progressBrief(next)).toMatchObject({totals:{PENDING:1,SKIPPED:0},status:'OBSERVING'});
    expect(store.find('run',p.id)).toBeUndefined();
    expect(JSON.stringify(next)).not.toContain('do-not-publish');
  }finally{store.close();rmSync(tmp,{recursive:true,force:true})}
});

it('画面端点只接受本机、当前令牌和两个测试账号，终态停流且不回放图像',async()=>{
  const p=projectRun(await project());
  const viewers=new Set<string>();
  const hub=new ProgressHub(undefined,(id,user,send)=>{
    viewers.add(id+user);
    send({state:'idle'});
    return ()=>viewers.delete(id+user);
  });
  try{
    const url=(await hub.url(p))!,live=url+'/live/yuan1';
    const invalid=[url+'/live/yuan',url+'/live/yuan20',url+'/live/Yuan1',live+'?input=1',url+'1/live/yuan1'];
    for(const path of invalid)expect((await fetch(path)).status).toBe(404);
    expect((await fetch(live,{method:'POST'})).status).toBe(404);
    expect((await fetch(live,{headers:{Origin:'https://other.invalid'}})).status).toBe(404);
    const host=await new Promise<number|undefined>(resolve=>{
      request(live,{headers:{Host:'localhost'}},response=>{resolve(response.statusCode);response.resume()}).end();
    });
    expect(host).toBe(404);
    const native=await hub.url({...p,id:'native',mode:'native'});
    expect((await fetch(native+'/live/yuan2')).status).toBe(404);
    expect(viewers.size).toBe(0);
    const stream=await fetch(live);
    expect(stream.headers.get('cache-control')).toContain('no-store');
    expect(viewers).toEqual(new Set([p.id+'yuan1']));
    p.status='FINISHED';p.seq++;
    hub.publish(p);
    expect(viewers.size).toBe(0);
    expect(await stream.text()).toBe('data: {"state":"idle"}\n\n');
    expect((await fetch(live)).status).toBe(404);
  }finally{hub.close()}
});
