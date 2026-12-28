import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { home, loadConfig, root, version } from '../src/config.js';
import { Blocked } from '../src/types.js';
import { daemonError, diagnose, watch, type DiagnosticScope } from '../src/storage/diagnostics.js';
import { reportHealth } from '../src/storage/health-events.js';
import { SkillHealth } from '../src/storage/health.js';
import { Store } from '../src/storage/index.js';

const config=loadConfig(join(root,'config/environments.example.json'));
config.look.orgId='org1';
config.automation={hangThresholdMs:100,hardTimeoutMs:300};
let folder:string,store:Store,health:SkillHealth;
function start(){
  store=new Store(folder);
  health=new SkillHealth(store,config,{historyHome:folder});
}
function stop(){health.close();store.close()}
beforeEach(()=>{
  folder=mkdtempSync(join(home,'health-'));
  start();
});
afterEach(()=>{vi.useRealTimers();stop()});

function scope(runId:string):DiagnosticScope{
  return {config,runId,dir:join(folder,'reports',config.environment,'acceptance','task-1',runId),
    caseId:'B2',action:'click:add',step:1,role:'drafter',lane:'W1',identity:'yuan1',
    health:{page:'change',control:'add',target:'B2 新增',taskId:'task-1',branchId:'B2',verified:()=>true}};
}
const fail=async(s:DiagnosticScope,message='组件未定位：新增')=>{
  await expect(watch(s,async()=>{throw new Blocked(message)})).rejects.toThrow(message);
};
const succeed=(s:DiagnosticScope)=>watch(s,async()=>true);

it('选人定位错误在旧日志和新捕获中都进入技能故障，候选缺失、既有异号及未授权不能当成定位故障',async()=>{
  const summaries=['审批栏 部门审核（Reviewer）：未找到本泳道完整复核账号',
    '审批栏 部门审核（Reviewer）：本单审核矩阵存在无法唯一识别的人员栏，不能按顺序选人',
    '未找到已加载的审批人员栏：Reviewer（部门审核）','未找到本机构完整审批账号 yuan4',
    '审批矩阵已有其他选人，不覆盖','当前节点未授权'];
  for(const [i,reason] of summaries.entries()){
    const s=scope('matrix-'+i);
    s.action='click:submitChange';
    await fail(s,reason);
  }
  const check=()=>summaries.map(text=>health.snapshot().items.find(item=>item.summary===text.replace('yuan4','y***4'))?.category);
  const expected=['skill','skill','skill','prerequisite','unknown','prerequisite'];
  expect(check()).toEqual(expected);
  const original=health.snapshot().items.map(i=>i.id);
  health.close();
  const events=store.healthEvents<any>();
  for(const e of events)if(e.fault?.category==='skill')e.fault.category='unknown';
  vi.spyOn(store,'healthEvents').mockReturnValueOnce(events);
  health=new SkillHealth(store,config,{historyHome:folder});
  expect(check()).toEqual(expected);
  expect(health.snapshot().items.map(i=>i.id)).toEqual(original);
  expect(health.snapshot().items.every(i=>i.state==='OPEN')).toBe(true);
});

it('旧版日志按行增量导入，隔离离线注入、外层捕获、业务、前置与其他环境，QUICK 不改问题账',()=>{
  const logs=join(folder,'logs'),file=join(logs,'errors-2026-12-27.jsonl');
  mkdirSync(logs);
  const line=(i:number,fields:object)=>JSON.stringify({
    at:new Date(Date.UTC(2026,11,27,5,0,i)).toISOString(),kind:'error',caseId:'B2',runId:'run-A',
    action:'click:add',step:1,summary:'组件未定位：新增',...fields
  })+'\n';
  const quick=['92E729F9','E78D9F1B','F110972C','CCCDD73B','80E32818','DCF9F96D','EA1BCD2D'];
  for(const id of quick){
    const issueId='ISS-'+id;
    store.put('issue',issueId,{issueId,caseId:'QUICK',createdAt:'2026-12-27T00:00:00Z',actual:'历史试错',state:'OPEN'});
  }
  const injections=Array.from({length:56},(_,i)=>line(i,{runId:i<34?'batch':'offline',
    caseId:i<34?'workflow':i<46?'A4.children':'RMS-E3',path:'C:\\Users\\tester\\Temp\\diagnostics\\event.json'}));
  const incomplete=line(62,{runId:'run-B'}).trim();
  writeFileSync(file,injections.join('')+line(56,{})+line(57,{action:'专用执行',summary:'前置 S01：组件未定位：新增'})+
    line(58,{summary:'缺少测试参数：fileType'})+line(59,{summary:'业务校验未通过'})+
    line(60,{environment:'elsewhere'})+line(61,{source:'injection'})+'bad json\n'+incomplete);
  const first=health.snapshot();
  const old=first.items.filter(item=>item.source==='quick');
  expect(first.stats).toMatchObject({events:61,offline:57,open:8,warnings:0});
  expect(old).toHaveLength(7);
  expect(old.every(item=>item.state==='OPEN'&&item.count===1)).toBe(true);
  expect(new Set(old.map(item=>item.history[0].note)).size).toBe(7);
  const route=old.find(item=>item.issueId==='ISS-92E729F9')!;
  expect(health.evidence(route.evidenceId)?.details[0]).toContain('已补菜单');
  health.note(route.id,'FIXED','需要走同一路径复验');
  expect(store.issues({state:'OPEN'})).toHaveLength(7);
  expect(first.items.filter(item=>item.source!=='quick').map(item=>item.category).sort())
    .toEqual(['business','prerequisite','skill']);
  appendFileSync(file,'\n');
  expect(health.snapshot().items.find(item=>item.source==='historical'&&item.category==='skill'))
    .toMatchObject({count:2,runs:2,accounts:[]});
  renameSync(file,join(logs,'errors-2026-12-27.1.jsonl'));
  writeFileSync(file,line(63,{runId:'run-C'}));
  stop();start();
  expect(health.stats()).toMatchObject({events:63,offline:57});
  expect(health.snapshot().items.find(item=>item.id===route.id)?.state).toBe('FIXED');
  expect(health.snapshot().items.find(item=>item.source==='historical'&&item.category==='skill')?.count).toBe(3);
});

it('同一尝试只记一次；核实同站点、机构、角色、账号及目标，再次发生须在已验证之后',async()=>{
  const row={mode:'dedicated',status:'BLOCKED',attempts:[]};
  store.put('task','task-1',{environment:config.environment,rows:[
    {...row,id:'B2',reason:'组件未定位：新增'},{...row,id:'B3',reason:'前置分支未通过：B2'},
    {...row,id:'B4',blockedBy:{branchId:'B3',gate:'branch'}}]});
  const a=scope('a'),error=new Blocked('组件未定位：新增');
  await expect(watch(a,async()=>{throw error})).rejects.toBe(error);
  await diagnose(a,error);
  await fail(a);
  const first=health.snapshot().items[0];
  expect(first).toMatchObject({state:'OPEN',category:'skill',count:1,runs:1,tasks:1,
    downstream:['B3','B4'],versions:[version],accounts:['y***1'],pages:['change'],lanes:['W1']});
  expect(health.stats().events).toBe(2);
  const id=first.id;
  expect(()=>health.note(id,'FIXED','password=123')).toThrow(Blocked);
  expect(()=>health.note(id,'FIXED','http://test.invalid/path')).toThrow(Blocked);
  expect(()=>health.note(id,'VERIFIED' as never,'强行通过')).toThrow(Blocked);
  await succeed(scope('b'));
  expect(health.note(id,'REPAIR','修正定位').state).toBe('REPAIR');
  health.note(id,'FIXED','已调整，等同路径实测');
  await fail(scope('c'));
  expect(health.snapshot().items[0]).toMatchObject({state:'REPAIR',count:2});
  health.note(id,'FIXED','补齐弹窗归属');
  stop();start();
  for(const patch of [{page:'other'},{control:'other'},{orgId:'other'},{target:'B3 新增'},
    {verified:()=>false},{verified:undefined},{pending:()=>true},{write:true}]){
    const s=scope('d');
    Object.assign(s.health!,patch);
    await succeed(s);
  }
  const other=scope('d');
  await succeed({...other,role:'reviewer'});
  await succeed({...other,identity:'ytest1'});
  await succeed({...other,config:{...config,browser:{...config.browser,baseUrl:'https://elsewhere.invalid/'}}});
  await succeed(a);
  expect(health.snapshot().items[0].state).toBe('FIXED');
  await succeed(scope('e'));
  const done=health.snapshot().items[0];
  expect(done).toMatchObject({state:'VERIFIED',history:expect.arrayContaining([
    expect.objectContaining({operator:'本机维护',target:'B2 新增',version,state:'FIXED'}),
    expect.objectContaining({operator:'执行器',target:'B2 新增',version,state:'VERIFIED'})
  ])});
  expect(health.evidence(done.evidenceId)).toMatchObject({kind:'verified',runId:'e',taskId:'task-1',branchId:'B2'});
  expect(()=>health.note(id,'REPAIR','再查')).toThrow(Blocked);
  await fail(scope('f'));
  expect(health.stats()).toMatchObject({recurring:1,open:1});
  expect(health.snapshot().items[0]).toMatchObject({id,state:'RECURRED',count:3,runs:3});
  expect(JSON.stringify(store.healthEvents())).not.toMatch(/yuan1|test\.invalid/);
});

it('写入没有明确回执不能验证；原单待核期间不能登记已修',async()=>{
  function write(id:string){
    const s=scope(id);
    s.health!.write=true;
    delete s.health!.verified;
    return s;
  }
  await fail(write('a'));
  const {id}=health.snapshot().items[0];
  health.note(id,'FIXED','修复签名等待');
  const b=write('b');
  await succeed(b);
  b.health!.verified=()=>true;
  await succeed(b);
  b.health!.receipt=()=>({businessKey:'BATCH-1',receiptId:'ACK-8',result:'主表与流程一致'});
  b.health!.pending=()=>true;
  await succeed(b);
  expect(health.snapshot().items[0].state).toBe('FIXED');
  b.health!.pending=()=>false;
  await succeed(b);
  const fixed=health.snapshot().items[0];
  expect(fixed.state).toBe('VERIFIED');
  expect(health.evidence(fixed.evidenceId)?.details).toEqual(['业务键：BATCH-1','回执编号：ACK-8','核实结果：主表与流程一致']);
  const c=write('c');
  c.health!.pending=()=>true;
  c.health!.checkpointId=()=>'checkpoint-3';
  await fail(c);
  expect(health.snapshot().items[0].pending).toBe(true);
  expect(()=>health.note(id,'FIXED','未核')).toThrow(Blocked);
  const settle=(runId:string,checkpointId:string)=>reportHealth(config.environment,
    {kind:'reconciled',runId,checkpointId,receiptId:'ACK-3',result:'committed'});
  settle('other','checkpoint-3');
  settle('c','other');
  expect(health.snapshot().items[0].pending).toBe(true);
  settle('c','checkpoint-3');
  stop();start();
  const settled=health.snapshot().items[0];
  expect(settled).toMatchObject({state:'RECURRED',pending:false,count:2});
  expect(settled.history.at(-1)?.note).toContain('ACK-3');
  expect(health.note(id,'FIXED','已核清，等待下次复测').state).toBe('FIXED');
});

it('独立登记维护人、适用版本和复验步骤，不能把旧执行器的回执算作指定版本通过',async()=>{
  await fail(scope('first'));
  const {id}=health.snapshot().items[0];
  for(const unsafe of [{operator:'password:***'},{operator:'YUAN2'},{operator:'执行器'},{verification:'http://test.invalid'},{version:'../build'}])
    expect(()=>health.note(id,'FIXED','待实测',unsafe)).toThrow(Blocked);
  const info={operator:'值班甲',version:'0.99.0',verification:'按原单进入本次明细窗'};
  health.note(id,'FIXED','修复父表定位',info);
  stop();start();
  await succeed(scope('old'));
  const item=health.snapshot().items[0];
  expect(item.state).toBe('FIXED');
  expect(item.history.at(-1)).toMatchObject(info);
  health.note(id,'FIXED','当前执行器实测',{...info,version});
  await succeed(scope('fresh'));
  expect(health.snapshot().items[0].state).toBe('VERIFIED');
});

it('预警恢复不记故障，硬超时只记一次，服务错误保留单独证据',async()=>{
  vi.useFakeTimers();
  const resumed=watch(scope('a'),()=>new Promise<void>(done=>setTimeout(done,170)));
  await vi.advanceTimersByTimeAsync(170);
  await resumed;
  expect(health.stats()).toMatchObject({events:1,warnings:1,open:0});
  const slow=health.snapshot().warnings!;
  expect(slow).toMatchObject([{runId:'a',action:'click:add',recoveredAt:expect.any(String),elapsedMs:170}]);
  expect(health.evidence(slow[0].evidenceId)?.details.join()).toContain('慢操作已返回');
  const hang=watch(scope('b'),()=>new Promise<void>(()=>{}));
  const rejection=expect(hang).rejects.toThrow('步骤卡死超时');
  await vi.advanceTimersByTimeAsync(300);
  await rejection;
  const timed=health.snapshot();
  expect(timed.stats).toMatchObject({events:2,warnings:1,open:1});
  expect(timed.warnings).toEqual(slow);
  expect(timed.items[0]).toMatchObject({count:1,summary:'步骤卡死超时：click:add'});
  expect(health.evidence(timed.items[0].evidenceId)?.kind).toBe('hang');
  daemonError('uncaughtException',new Error('write after end'));
  stop();start();
  expect(health.snapshot().items).toContainEqual(expect.objectContaining({source:'service',summary:'write after end'}));
  expect(health.stats()).toMatchObject({events:3,warnings:1,open:2});
  expect(health.snapshot().warnings).toEqual(slow);
});

it('过期日志消失或单日路径失效不影响已登记故障、备注与后续增量',()=>{
  stop();
  const logs=join(folder,'logs'),old=join(logs,'errors-2026-01-01.jsonl');
  mkdirSync(logs);
  mkdirSync(join(logs,'errors-2026-01-02.jsonl'));
  const entry={kind:'error',at:'2026-01-01T12:00:00.000Z',action:'uncaughtException',summary:'write after end'};
  writeFileSync(old,JSON.stringify(entry)+'\n');
  start();
  // Simulate an expired day between service startup and the first UI view.
  renameSync(old,join(folder,'expired.jsonl'));
  const item=health.snapshot().items[0];
  expect(item.count).toBe(1);
  health.note(item.id,'REPAIR','检查已关闭的响应');
  writeFileSync(join(logs,'errors-2026-02-05.jsonl'),JSON.stringify({...entry,at:'2026-02-05T00:00:00.000Z'})+'\n');
  expect(health.snapshot().items[0]).toMatchObject({id:item.id,count:2,state:'REPAIR'});
});

it('历史备样沿原清单尝试回溯上游，关联原任务下游而非匹配相似分支名称',()=>{
  const root=join(folder,'reports',config.environment,'acceptance','task-2','original-run');
  const logs=join(folder,'logs');
  mkdirSync(logs);
  const entry={kind:'error',at:'2026-12-27T01:00:00Z',caseId:'S01',runId:'seed-batch',step:2,
    summary:'组件未定位：新增',action:'click:add',path:join(root,'seed','S01','diagnostics','S01-2-1798290000000.json')};
  writeFileSync(join(logs,'errors-2026-12-27.jsonl'),JSON.stringify(entry)+'\n');
  const row={mode:'dedicated',status:'BLOCKED',attempts:[]};
  store.put('task','task-2',{environment:config.environment,rows:[
    {...row,id:'B2',attempts:[{id:'original-run'}],reason:'组件未定位：新增'},
    {...row,id:'B3',reason:'前置分支未通过：B2'},
    {...row,id:'S01',attempts:[{id:'different-run'}],reason:'缺少对照'}]});
  const item=health.snapshot().items[0];
  expect(item).toMatchObject({tasks:1,downstream:['B3']});
  expect(health.evidence(item.evidenceId)).toMatchObject({taskId:'task-2',branchId:'B2',runId:'seed-batch'});
});

it('证据只接受已关联的诊断包和同目录 PNG；敏感页面、伪造路径与敏感字段均不预览',async()=>{
  const s=scope('picture');
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  s.driver={diagnosticPage:async(_,file)=>{
    writeFileSync(file,Buffer.from(png,'base64'));
    return {pathname:'/change',screenshot:file,toasts:['已加载','password=test-secret'],
      requests:[{method:'POST',status:500,actionCode:'ACT-1',pathname:'/api?token=test-secret'}],
      consoleErrors:[{text:'token=test-secret'}]};
  }};
  const diagnostic=await diagnose(s,new Blocked('组件未定位：新增'));
  const id=health.snapshot().items[0].evidenceId;
  const proof=health.evidence(id)!;
  expect(proof.screenshot).toBe('data:image/png;base64,'+png);
  expect(proof.details).toContain('POST ACT-1 500');
  expect(JSON.stringify(proof)).not.toMatch(/test-secret|yuan1|diagnostics|password|token/);
  expect(health.evidence('../credentials.local.json')).toBeUndefined();
  const packet=JSON.parse(readFileSync(diagnostic.path,'utf8'));
  writeFileSync(diagnostic.path,JSON.stringify({...packet,screenshot:join(folder,'elsewhere.png')}));
  expect(health.evidence(id)?.screenshot).toBeUndefined();
  expect(health.evidence(id)?.details.at(-1)).toContain('失效');
  writeFileSync(diagnostic.path,JSON.stringify({...packet,page:{hidden:true}}));
  expect(health.evidence(id)).toMatchObject({details:['敏感页面已隐藏，未采集画面']});
});
