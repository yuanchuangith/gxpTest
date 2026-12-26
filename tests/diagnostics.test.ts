import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Batch, Plan } from '../src/engine/model.js';
import type { DiagnosticRef } from '../src/storage/diagnostics.js';

const disposers:Array<()=>Promise<unknown>|void>=[];
afterEach(async()=>{
  vi.useRealTimers();
  for(const dispose of disposers.splice(0).reverse())await dispose();
  vi.unstubAllEnvs();vi.resetModules();
});

async function isolated(){
  const dir=mkdtempSync(join(tmpdir(),'gxp-watch-'));
  disposers.push(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(dir,'credentials.local.json'));
  vi.resetModules();
  const {loadConfig,root}=await import('../src/config.js');
  const config=loadConfig(join(root,'config/environments.example.json'));
  config.automation={allowedAccounts:['yuan1','yuan2'],dualSignAccounts:['yuan1','yuan2'],
    hangThresholdMs:100,hardTimeoutMs:280};
  config.browser.roles={drafter:{account:'draft',identity:'yuan1'}};
  config.look.orgId='O';
  config.vars={};config.navigation={};
  writeFileSync(join(dir,'config.json'),JSON.stringify(config));
  return {dir,config,watchdog:await import('../src/storage/diagnostics.js')};
}

it('SQLite 每键合并 200ms 进度，pending、回执、终态立即落盘且不会被旧定时器覆盖',async()=>{
  const {dir}=await isolated();
  const {Store}=await import('../src/storage/index.js');
  const db=new Store(dir);
  const puts=vi.spyOn(db,'put');
  vi.useFakeTimers();
  for(let seq=1;seq<=100;seq++)db.progress('run','a',{seq});
  db.progress('task','a',{seq:2});
  vi.advanceTimersByTime(199);
  expect(puts).not.toHaveBeenCalled();
  db.put('run','a',{seq:101,pending:'write'});
  expect(db.get('run','a')).toMatchObject({pending:'write'});
  vi.advanceTimersByTime(1);
  expect(puts).toHaveBeenCalledTimes(2);
  expect(db.get('task','a')).toEqual({seq:2});
  db.progress('run','a',{seq:102});
  db.put('run','a',{seq:103,receipt:'ok'});
  expect(db.get('run','a')).toMatchObject({receipt:'ok'});
  db.progress('run','a',{seq:104});
  db.put('run','a',{seq:105,status:'FINISHED'});
  vi.advanceTimersByTime(400);
  expect(db.get('run','a')).toEqual({seq:105,status:'FINISHED'});
  expect(puts).toHaveBeenCalledTimes(4);
  for(let seq=1;seq<=100;seq++)db.progress('run','b',{seq});
  vi.advanceTimersByTime(200);
  expect(puts).toHaveBeenCalledTimes(5);
  expect(db.get('run','b')).toEqual({seq:100});
  db.progress('run','b',{seq:101});
  db.close();
  const reopened=new Store(dir);
  expect(reopened.get('run','b')).toEqual({seq:101});
  reopened.close();
});

it('写步骤卡死：截取挂起请求与租约，按时中止并唤醒排队者，迟到回执不能清除 pending',async()=>{
  const {dir}=await isolated();
  const {Service}=await import('../src/daemon/service.js');
  const {createBatch}=await import('../src/engine/batch.js');
  const svc=new Service();
  disposers.push(async()=>{await svc.handle({op:'stop'})});
  const role='drafter',person={identity:'yuan1',orgId:'O',orgName:'测试'};
  const plan:Plan={id:randomUUID(),suite:'regression',createdAt:new Date().toISOString(),
    host:'codex',executionMode:'dedicated',roles:[role],actions:['A1'],writes:['create'],gaps:[],targets:[],needed:[],
    cases:[{id:'TC-17',title:'挂起写入',role,actions:['A1'],steps:[
      {action:'assertVisible',component:'header'},
      {action:'click',component:'save',write:'create',guards:[{component:'batch',value:'{{batch}}'}]}
    ]}]};
  const b=createBatch(plan,svc.config,{[role]:person},[]);
  b.status='PAUSED';
  svc.store.put('run',b.id,b);
  const lane=svc.driver.forLane(svc.config);
  vi.spyOn(svc.driver,'forLane').mockReturnValue(lane);
  vi.spyOn(lane,'forTask').mockReturnValue(lane);
  vi.spyOn(lane,'session').mockResolvedValue(person);
  vi.spyOn(svc as any,'getLook').mockResolvedValue({fork:()=>({setOrgId(){},verifyScope:async()=>true,verifyPublication:async()=>[]})});
  const abort=vi.spyOn(lane,'abortLane');
  const dispatched=Promise.withResolvers<void>(),late=Promise.withResolvers<void>();
  vi.spyOn(lane,'execute').mockImplementation(async(_role,step)=>{
    if(!step.write)return;
    dispatched.resolve();
    await late.promise;
  });
  const secret=randomUUID();
  vi.spyOn(lane,'diagnosticPage').mockImplementation(async(_role,file)=>({
    pathname:'https://test.invalid/approval?ticket='+secret,loading:true,
    modalTitles:['提交审批'],toasts:['等待服务器','密码：'+secret],
    requests:Array.from({length:14},(_,i)=>({method:'POST',pathname:'/api/Execute/A1?key='+secret,
      status:i===13?'pending':500,durationMs:100,actionCode:'A1',body:{data:secret},authorization:secret})),
    consoleErrors:[{kind:'pageerror',text:'提交未返回'},{kind:'console',text:'token='+secret}],
    cookie:secret,password:secret,extra:file
  }));
  await svc.handle({op:'resume',runId:b.id});
  const settled=svc.handle({op:'status',runId:b.id,waitFor:'settled'});
  await Promise.race([dispatched.promise,settled.then(()=>{
    throw Error('未进入写步骤：'+svc.store.get<Batch>('run',b.id).message);
  })]);
  expect(svc.store.get<Batch>('run',b.id).pending?.label).toBe('click:save');
  const next=svc.leases.acquire(['yuan1'],'next');
  await settled;
  const release=await next;
  expect(svc.leases.snapshot()).toEqual({held:[{account:'yuan1',owner:'next'}],waiting:[]});
  release();
  expect(abort).toHaveBeenCalledTimes(1);
  const result=svc.store.get<Batch>('run',b.id);
  expect(result).toMatchObject({status:'BLOCKED',message:'步骤卡死超时，已写入诊断日志',
    results:[{status:'BLOCKED',step:2,diagnostic:{kind:'hang'}}],pending:{role,label:'click:save'}});
  const ref=result.diagnostic!;
  const packet=readFileSync(ref.path,'utf8');
  const json=JSON.parse(packet);
  expect(json).toMatchObject({kind:'hang',caseId:'TC-17',role,account:'y***1',
    leases:{held:[{account:'y***1'},{account:'y***2'}],waiting:[{owner:'next',accounts:['y***1']}]},
    page:{pathname:'/approval',loading:true,modalTitles:['提交审批']}});
  expect(json.stalledMs).toBeGreaterThanOrEqual(85);
  expect(json.page.requests).toHaveLength(10);
  expect(json.page.requests.at(-1)).toMatchObject({method:'POST',pathname:'/api/Execute/A1',status:'pending',actionCode:'A1'});
  const log=join(dir,'logs');
  const daily=readFileSync(join(log,readdirSync(log)[0]),'utf8');
  expect(packet+daily).not.toMatch(/password|cookie|authorization|token|ticket=|yuan[12]|[?]/i);
  expect(packet+daily).not.toContain(secret);
  const runId=b.id;
  const failures=await svc.handle({op:'failures',runId}) as any;
  expect(failures.diagnostic.path).toBe(ref.path);
  expect(await svc.handle({op:'issue',issue:{kind:'list',runId}})).toMatchObject([{diagnostic:{path:ref.path}}]);
  const report=await svc.handle({op:'report',runId}) as any;
  expect(report.diagnostic.path).toBe(ref.path);
  expect(readFileSync(report.html,'utf8')).toContain('查看诊断');
  late.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  expect(svc.store.get('run',runId)).toEqual(result);
  await expect(svc.handle({op:'resume',runId})).rejects.toThrow('不可原地重试');
},15000);

it('Look 子调用独立看门狗、排队取消与正常心跳不误报',async()=>{
  const {dir,config,watchdog:{watch,watchLook,heartbeat,HangTimeout}}=await isolated();
  const {AccountLeasePool}=await import('../src/browser/pool.js');
  const leases=new AccountLeasePool(config.automation);
  const release=await leases.acquire(['yuan1'],'holder');
  let ref:DiagnosticRef|undefined;
  const scope={dir,config,leases,caseId:'A',action:'上层',step:1,runId:randomUUID(),lane:'W2',
    onDiagnostic:(event:DiagnosticRef)=>{ref=event}};
  vi.useFakeTimers();
  const first=expect(watch(scope,signal=>leases.acquire(['yuan2','yuan1'],'blocked',signal))).rejects.toBeInstanceOf(HangTimeout);
  await vi.advanceTimersByTimeAsync(300);
  await first;
  expect(leases.snapshot().waiting).toEqual([]);
  expect(JSON.parse(readFileSync(ref!.path,'utf8')).leases.waiting[0].owner).toBe('blocked');
  release();
  ref=undefined;
  const child=expect(watch(scope,async()=>{
    try{await watchLook('verifyScope',4000,()=>new Promise(()=>{}))}
    catch{return '下层将查库失败误作无数据'}
  })).rejects.toBeInstanceOf(HangTimeout);
  await vi.advanceTimersByTimeAsync(300);
  await child;
  const file=JSON.parse(readFileSync(ref!.path,'utf8'));
  expect(file).toMatchObject({action:'Look:verifyScope',lane:'W2'});
  ref=undefined;
  const work=watch(scope,async()=>{
    for(let i=0;i<5;i++){await new Promise(done=>setTimeout(done,80));heartbeat()}
  });
  await vi.advanceTimersByTimeAsync(450);
  await work;
  expect(ref).toBeUndefined();
});

it('两泳道共用同一次 Look 失败时，诊断按分支隔离，同一分支的多层捕获只记录一次',async()=>{
  const {dir,config,watchdog:{diagnose,watch}}=await isolated();
  const shared=Promise.withResolvers<void>();
  const failure=new Error('Look verifyScope 未就绪');
  const reports=['W1','W2'].map(async lane=>{
    const scope={config,runId:randomUUID(),dir:join(dir,lane),caseId:lane+'-check',lane,action:'verifyScope',step:1};
    await expect(watch(scope,()=>shared.promise)).rejects.toBe(failure);
    const ref=await diagnose(scope,failure);
    expect(readdirSync(join(scope.dir,'diagnostics'))).toHaveLength(1);
    expect(JSON.parse(readFileSync(ref.path,'utf8'))).toMatchObject({runId:scope.runId,lane});
    return ref.path;
  });
  shared.reject(failure);
  const files=await Promise.all(reports);
  expect(files[0]).not.toBe(files[1]);
});

it('按日轮转、单文件大小受限、保留 14 天且认证页和未知字段不可落盘',async()=>{
  const {dir,config,watchdog:{diagnose,daemonError}}=await isolated();
  const log=join(dir,'logs');
  mkdirSync(log);
  vi.useFakeTimers();vi.setSystemTime(new Date(2026,9,20,12));
  const day='errors-2026-10-20';
  for(const file of ['errors-2026-10-06.jsonl','errors-2026-10-06.1.jsonl','errors-2026-10-07.jsonl','unrelated.log'])
    writeFileSync(join(log,file),'');
  writeFileSync(join(log,day+'.jsonl'),' '.repeat(4*1024*1024));
  const secret=randomUUID();
  daemonError('uncaughtException',new Error('Authorization: Bearer '+secret));
  daemonError('unhandledRejection',new Error('https://invalid/?password='+secret));
  const scope={dir,config,caseId:'B',step:3,runId:'test',role:'drafter',action:'电子签名',
    driver:{diagnosticPage:async()=>({hidden:true,pathname:'/login',screenshot:secret,requests:[{cookie:secret}]})}};
  const packet=await diagnose(scope,new Error('cookie='+secret));
  expect(readdirSync(log).sort()).toEqual(['errors-2026-10-07.jsonl',day+'.1.jsonl',day+'.jsonl','unrelated.log']);
  expect(existsSync(packet.path)).toBe(true);
  const text=readFileSync(packet.path,'utf8');
  const daily=readFileSync(join(log,day+'.jsonl'),'utf8');
  expect(JSON.parse(text)).toMatchObject({kind:'error',page:{hidden:true},action:'电子签名'});
  expect(daily.trim().split('\n').map(s=>JSON.parse(s).action)).toEqual(['uncaughtException','unhandledRejection','电子签名']);
  expect(text+daily).not.toContain(secret);
  expect(text+daily).not.toMatch(/cookie|password|authorization|token|\/login|screenshot/i);
});
