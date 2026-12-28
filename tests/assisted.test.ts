import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Settings } from '../src/config.js';
import type { ControlState } from '../src/browser/control.js';
import type { BrowserDriver } from '../src/browser/index.js';

const dispose:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{
  for(const close of dispose.splice(0).reverse())await close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();vi.resetModules();
});
const identity='<span id="user">yuan1</span><span id="org">隔离演示</span><span id="orgId">O</span>';
const loginForm=`<form onsubmit="event.preventDefault();if(this.username.value==='yuan1'&&this.password.value){
  this.remove();document.getElementById('app').hidden=false}">
  <input name=username><input type=password name=password><button>登 录</button></form>`;
const codes=['CdeJBste','RdnrbHhJ','UnhVyDLx','VNki5Sut','4Em8Fp72','LKVjb5h6','wfMprIEx',
  'x3QippJQ','05ZVx0Cy','AggCsXzX','FfpapRdE','FuVIZrQG','aI0sWVQt','M7eIkGdT','t1XGYIgM','Bk9ry46I',
  'cmhMQ2ss','1wq5UJlC','T59xSe8b'];
const published='f'.repeat(32);
async function fixture(item:string,rule:string,document:(url:string)=>string,configure?:(cfg:Settings)=>void,
  host:'codex'|'antigravity'='codex',login:'ready'|'automatic'|'missing'='ready',autoSeed=false,draftTests=false){
  const dir=mkdtempSync(join(tmpdir(),'gxp-batch-'));
  dispose.push(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  const credentials=join(dir,'credentials.local.json');
  const register=()=>writeFileSync(credentials,JSON.stringify({roles:{drafter:{username:'yuan1',password:randomUUID()}}}));
  if(login==='automatic')register();
  const server=createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    const page=identity+document(req.url!);
    res.end('<!doctype html><meta charset=utf-8>'+(login!=='ready'&&req.url==='/'
      ?loginForm+'<div id="app" hidden>'+page+'</div>':page));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  dispose.push(()=>{server.closeAllConnections();server.close()});
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const cfg=JSON.parse(readFileSync('config/environments.example.json','utf8')) as Settings;
  Object.assign(cfg.browser,{baseUrl:origin,allowedOrigins:[origin],timeoutMs:1500,headless:true,
    roles:{drafter:{identity:'yuan1',account:'test'}},orgName:'隔离演示',identitySelector:'#user',
    orgIdSelector:'#orgId',orgSelector:'#org',components:{},pages:{}});
  delete cfg.browser.orgHoverSelector;
  delete cfg.browser.pageSelector;
  Object.assign(cfg.look,{appId:'APP',projectId:'PR',orgId:'O'});
  cfg.navigation={};cfg.recipients=['测试组'];cfg.recipientControls={};
  cfg.automation={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan'],dualSignAccounts:['Yuan','yuan1','yuan2']};
  configure?.(cfg);
  const source=join(dir,'进度.json'),manualCases=join(dir,'人工用例.md'),checklist=join(dir,'记录类型及限制编辑功能-测试全程清单.md');
  writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
  writeFileSync(checklist,`# 记录类型及限制编辑功能｜本次修改测试清单\n\n- [ ] **${item} 业务核对（${rule}）。**\n`);
  writeFileSync(manualCases,`| ${rule} | 真实页面 | 保留原有规则 |\n`);
  const actions=codes.map((code,i)=>({code,plan_id:i.toString(16).padStart(32,'0'),ref_id:'ref'+i,published_design_id:published}));
  for(const {code,plan_id,ref_id} of actions){
    const folder=join(dir,'动作',code,plan_id);
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,'验收证据.json'),JSON.stringify({plan_id,ref_id,action_code:code}));
    writeFileSync(join(folder,'review_spec.json'),JSON.stringify({schema_version:1,revision:'v1',
      requirements:[{id:'rule',text:'核对'}],scenarios:{schema_version:1,cases:[]}}));
  }
  writeFileSync(source,JSON.stringify({version_order:['actions'],actions}));
  vi.stubEnv('CPMTEST_HOME',dir);vi.stubEnv('CPMTEST_CREDENTIALS_FILE',credentials);vi.resetModules();
  const {Service}=await import('../src/daemon/service.js');
  const look={
    fork(){return {...this}},
    resolveOrgByName:vi.fn().mockResolvedValue('O'),verifyScope:vi.fn(),setOrgId:vi.fn(),getOrgId:()=>'O',check:vi.fn(),
    readRaw:vi.fn().mockResolvedValue({rows:[],row_count:0,truncated:false}),
    recordLevels:vi.fn().mockResolvedValue({optional_record_levels:'C,B,A,N/A',default_record_levels:'A'}),
    probeDataCheck:vi.fn().mockResolvedValue({found:false,rowCount:0,exported:{}}),
    discover:vi.fn().mockResolvedValue({route:'changeDetail',pageId:'P',outId:'OUT',partial:false,actions:[
      {code:item==='B23'?'x3QippJQ':'CdeJBste',refId:item==='B23'?'ref7':'ref0',designId:published,partial:false,components:[
        {key:'agree',label:'同意',type:'button',event:'click',handler:'G4'},
        {key:'submitRevision',label:'发起修订',type:'button',event:'click',handler:'G6'},
        {key:'returnTask',label:'退回',type:'button',event:'click',handler:'G5'},
        {key:'changeReason',label:'原因',type:'textarea'},{key:'remark',label:'备注',type:'input'},
        {key:'memo',label:'备注',type:'input'},
        {key:'save',label:'保存',type:'button',event:'click',handler:'G1'},
        {key:'saveMore',label:'暂存',type:'button',event:'click',handler:'G2'},
        {key:'saveLost',label:'保存',type:'button',event:'click',handler:'G3'}]}]}),
    verifyPublication:vi.fn(async(names:string[])=>actions.filter(a=>names.includes(a.code)).map(r=>({
      code:r.code,refId:r.ref_id,designId:published,evidence:'published_baseline'})))
  };
  const open=async()=>{
    const svc=new Service();
    vi.spyOn(svc as any,'getLook').mockResolvedValue(look);
    if(login==='ready')await svc.driver.login('drafter',true,true);
    return svc;
  };
  let svc=await open();
  const close=async()=>{await svc.driver.close();svc.progress.close();svc.store.close()};
  dispose.push(close);
  const call=(input:object)=>svc.handle({host,...input}) as Promise<any>;
  const task=(action:string,body:object)=>call({op:'task',command:{action,...body}});
  const plan=async(seedScope?:{stages:string[];maxCreates:number})=>{
    const {importId}=await call({op:'import',source,checklist,manualCases});
    return call({op:'plan',suite:'acceptance',importId,...(draftTests?{draftTests}:{}),
      ...(seedScope?{autoSeed:true,seedScope}:autoSeed?{autoSeed}:{})});
  };
  const first=await plan();
  const {taskId,planId}=first;
  const start=await task('start',{planId});
  const run=(runId:string,...steps:object[])=>task('batch',{taskId,runId,role:'drafter',steps});
  return {first,start,plan,task,taskId,run,look,call,register,service:()=>svc,
    restart:async(update?:(cfg:Settings)=>void)=>{
      await close();
      if(update){
        update(cfg);
        writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
      }
      svc=await open();
    }};
}

const authSlot=(account?:string)=>`<div class="ant-form"><div class="ant-form-item">
  <label>账户：</label><input ${account?'readonly value="'+account+'"':''}></div>
  <label>密码：</label><input type=password class=gxpPassword></div>`;
const dialog=`<div class="ant-modal"><div class="ant-modal-title">电子签名</div>
  ${authSlot('yuan1')}${authSlot()}<button onclick="confirmBoth()">确定</button></div>`;
function form(){
  return `<main class="pageContainer_changeDetail--001">
    <span data-component-key=recordId>UAT-01</span>
    <textarea controlid=changeReason></textarea>
    <div class="ant-form-item"><label>备注</label><input data-component-key=memo></div>
    <input data-component-key=masked type=password value="never-return">
    <input data-component-key=qaApprover value="yuan1" readonly>
    <button data-component-key=save onclick='count();panel.innerHTML=markup'>保存</button>
    <button data-component-key=saveMore onclick='count();receipt.innerText="保存-2"'>暂存</button>
    <button data-component-key=saveLost onclick="count()">保存</button>
    <div id=receipt data-component-key=receipt>${recovered?'恢复-3':'原回执'}</div>
    <div id=counter data-component-key=counter>0</div>
    <div id=panel></div>
    <script>const markup=${JSON.stringify(dialog)};
    function count(){counter.innerText=String(Number(counter.innerText)+1)}
    function confirmBoth(){
      const [a,p,b,q]=[...panel.querySelectorAll('input')].map(el=>el.value);
      if(a==='yuan1'&&b==='yuan2'&&p==='1'&&q==='1'){panel.innerHTML='';receipt.innerText='保存-1'}
    }</script></main>`;
}
let recovered=false;
const write=(component:string,expected:string)=>({action:'write',effect:'save',operation:'属性变更测试',
  objectId:'UAT-01',component,guards:[{component:'recordId',value:'UAT-01'}],recipients:[],
  receipt:{component:'receipt',objectComponent:'recordId',expected}});
const finish={action:'finish',summary:'核对',facts:{id:'UAT-01',controls:['grade'],before:'N',after:'N',
  type:'pageRecord',extended:false,allowed:['edit'],observed:['edit']}};
it('首次操作组自动打开无头页面；缺少凭据关闭临时页，登记后续接原组',async()=>{
  const {start,service,run,register,task,taskId,look,call}=await fixture('B8','D-08',form,undefined,'codex','missing');
  const driver=service().driver;
  const open=vi.spyOn(Object.getPrototypeOf(driver),'openTestBrowser');
  expect(driver.ready('drafter').open).toBe(false);
  const discover={action:'discover',page:'changeDetail'};
  const held=await run(start.runId,discover);
  expect(held).toMatchObject({status:'NEEDS_BATCH',runId:start.runId,error:expect.stringContaining('本人'),results:[]});
  expect(held).toMatchObject({fallbackAllowed:false,loginRole:'drafter'});
  await expect(task('fallback',{taskId,runId:start.runId,reason:'登录未完成'})).rejects.toThrow('不转原生');
  const monitor=await fetch(held.progressUrl+'/events',{signal:AbortSignal.timeout(5000)});
  const reader=monitor.body!.pipeThrough(new TextDecoderStream()).getReader();
  const event=await reader.read();
  await reader.cancel();
  expect(JSON.parse(event.value!.split('data: ')[1])).toMatchObject({
    monitor:[{stage:'missing',account:'yuan1'}],views:[]
  });
  expect(driver.ready('drafter').open).toBe(false);
  expect(held.error).toContain('headless:false');
  expect(look.discover).not.toHaveBeenCalled();
  const owner={op:'login',role:'drafter',headless:false,autoLogin:false};
  await expect(call({...owner,role:'qaReviewer'})).rejects.toThrow('清单任务正在进行');
  await expect(call({...owner,headless:true})).rejects.toThrow('清单任务正在进行');
  await expect(call({...owner,host:'antigravity'})).rejects.toThrow('清单任务正在进行');
  expect(open).toHaveBeenCalledTimes(1);
  // Verify dispatch without creating a real foreground Chrome during regression.
  open.mockRejectedValueOnce(new Error('foreground requested'));
  await expect(call(owner)).rejects.toThrow('foreground requested');
  expect(open).toHaveBeenLastCalledWith('drafter',{headless:false,autoLogin:false});
  register();
  const next=await run(start.runId,discover);
  expect(next.error).toBeUndefined();
  expect(next.results).toHaveLength(1);
  expect(open).toHaveBeenCalledTimes(3);
  expect(await open.mock.results[2].value).toMatchObject({loggedIn:true,reused:false,autoLoginAttempted:true});
  await task('cancel',{taskId});
},20000);

it('机构读空没有登录授权，不允许重新开窗或回退原生',async()=>{
  const {start,taskId,run,task,call}=await fixture('B8','D-08',()=>
    form()+'<style>#org{display:inline-block;width:80px;height:20px}</style>'+
    '<script>document.getElementById("org").textContent=""</script>');
  const result=await run(start.runId,{action:'picture'});
  expect(result).toMatchObject({status:'NEEDS_BATCH',error:expect.stringContaining('无法读取默认登录机构'),
    results:[],fallbackAllowed:false,verificationBlocked:true});
  expect(result.loginRole).toBeUndefined();
  const {nativeGuide}=await import('../src/mcp/native-guide.js');
  for(const host of ['codex','antigravity'] as const){
    const reply=nativeGuide(host,{op:'task',host,command:{action:'next',taskId}},result);
    expect(reply).toMatchObject({batchGuide:[expect.stringContaining('不要求重登'),expect.stringContaining('原页')]});
  }
  await expect(task('fallback',{taskId,runId:start.runId,reason:'机构不可读'})).rejects.toThrow('不转原生');
  await expect(call({op:'login',role:'drafter',headless:false,autoLogin:false})).rejects.toThrow('清单任务正在进行');
  await task('cancel',{taskId});
},20000);

it.each(['codex','antigravity'] as const)('%s 任务批处理绑定实际会话、学习字段、连续核验两次写入和双签，不接受任意点击',async host=>{
  recovered=false;
  const {start,run,task,taskId,call,service}=await fixture('B8','D-08',form,undefined,host);
  const {runId}=start;
  expect(start).toMatchObject({status:'NEEDS_BATCH',mode:'assisted',next:'batch',scope:{dualSignAccounts:['yuan1','yuan2']}});
  const other=host==='codex'?'antigravity':'codex';
  await expect(call({op:'task',host:other,command:{action:'next',taskId}})).rejects.toThrow('宿主');
  await expect(run(runId,{action:'click',selector:'#save'})).rejects.toThrow();
  await expect(task('batch',{taskId,runId,role:'approver',steps:[{action:'picture'}]})).rejects.toThrow('角色');
  await expect(call({op:'quick_browser'})).rejects.toThrow('test_task');
  await expect(task('bind',{taskId,runId,context:{identity:'yuan1',orgId:'O',orgName:'隔离演示',origin:'http://localhost',role:'drafter'}})).rejects.toThrow('身份');
  const filled=await run(runId,{action:'discover',page:'changeDetail'},
    {action:'fillBatch',values:{changeReason:'测试文件变更',remark:'回归验证'}},
    {action:'selectMember',component:'qaApprover',value:'yuan1'},
    {action:'readForm',components:['changeReason','remark','qaApprover']});
  expect(filled.error).toBeUndefined();
  expect(filled.results[3].result).toMatchObject({remark:{value:'回归验证'},changeReason:{value:'测试文件变更'}});
  expect(filled.results[2].result.skipped).toBe(true);
  expect(filled.metrics).toMatchObject({batchCalls:1,batchSteps:4});
  expect(JSON.stringify(filled)).not.toContain('never-return');
  const denied=host==='codex'?'yuan':' YuAn ';
  vi.spyOn(Object.getPrototypeOf(service().driver),'session').mockResolvedValueOnce({identity:denied,orgId:'O',orgName:'隔离演示'});
  expect((await run(runId,write('save','保存-1'))).error).toContain('策略排除');
  expect((await run(runId,{action:'selectMember',component:'qaApprover',value:denied})).error).toContain('策略排除');
  expect((await run(runId,{action:'fillBatch',values:{masked:'NO'}})).error).toContain('敏感');
  await expect(task('fallback',{taskId,runId,reason:'手动切换'})).rejects.toThrow('绑定');
  const wrong=await run(runId,{...write('save','保存-1'),objectId:'UAT-02'});
  expect(wrong.error).toContain('归属');
  const saved=await run(runId,write('save','保存-1'),write('saveMore','保存-2'),{action:'readForm',components:['remark','counter']});
  expect(saved.error).toBeUndefined();
  expect(saved.metrics.auditCount).toBe(2);
  expect(saved.metrics.mappingHits).toBeGreaterThan(0);
  expect(saved.results[2].result.counter.value).toBe('2');
  expect(saved.receipts).toHaveLength(2);
  expect((await run(runId,write('save','保存-1'))).error).toContain('重复');
  const done=await run(runId,finish);
  expect(done).toMatchObject({status:'FINISHED',last:{outcome:'PASSED'}});
  const row=service().store.get<any>('task',taskId).rows[0];
  expect(JSON.parse(readFileSync(row.attempts[0].evidence)).receipts).toHaveLength(2);
  expect(await call({op:'login',role:'drafter',headless:false})).toMatchObject({loggedIn:true,reused:true});
  expect(await call({op:'inspect',component:'counter'})).toMatchObject({component:'counter',value:'2'});
  await expect(call({op:'inspect',component:'masked'})).rejects.toThrow('敏感');
  const scan=await call({op:'discover',page:'changeDetail',view:'runtime'});
  expect(scan.runtime.evidence.controls).toContainEqual(expect.objectContaining({key:'memo'}));
  expect(JSON.stringify(scan)).not.toMatch(/never-return|回归验证|测试文件变更/);
},30000);

it('写入不明时重启仍在同一断点，只读核对后继续且不重提',async()=>{
  recovered=false;
  const {start,run,task,taskId,restart}=await fixture('B8','D-08',form);
  const {runId}=start;
  const lost=await run(runId,write('saveLost','恢复-3'),write('saveMore','保存-2'));
  expect(lost).toMatchObject({status:'NEEDS_BATCH',next:'recover',failedStep:1,pending:'属性变更测试'});
  await expect(task('handoff',{taskId,runId,role:'drafter'})).rejects.toThrow('先核对原回执');
  expect((await run(runId,write('saveLost','恢复-3'))).error).toContain('待核');
  expect((await run(runId,{action:'readForm',components:['counter']})).results[0].result.counter.value).toBe('1');
  recovered=true;
  await restart();
  const resumed=await task('next',{taskId});
  expect(resumed).toMatchObject({runId,next:'recover',checkpoint:{id:lost.checkpoint.id}});
  const done=await run(runId,{action:'recover'},finish);
  expect(done.error).toBeUndefined();
  expect(done).toMatchObject({status:'FINISHED',last:{outcome:'PASSED'}});
},30000);

it('独立核库回执：单据已存在拒点，未取得状态保留原断点，重启后只读核实新草稿',async()=>{
  const {start,run,task,taskId,restart,look,call}=await fixture('B8','D-08',form,undefined,'codex','ready',false,true);
  const {runId}=start;
  const save={...write('saveLost',''),flow:'new',receipt:{mode:'db',expected:'draft'}};
  await expect(run(runId,{...save,receipt:{...save.receipt,sql:'SELECT 1'}})).rejects.toThrow();
  const draft={record_id:'UAT-01',instance_id:null,flow_status:'draft',process_state:null};
  look.readRaw.mockResolvedValueOnce({rows:[draft],truncated:false});
  expect((await run(runId,save)).error).toContain('原状态');
  const lost=await run(runId,save);
  expect(lost).toMatchObject({next:'recover',failedStep:1,pending:'属性变更测试'});
  expect((await run(runId,save)).error).toContain('待核');
  expect((await run(runId,{action:'readForm',components:['counter']})).results[0].result.counter.value).toBe('1');
  await restart();
  const next=await task('next',{taskId});
  expect(next).toMatchObject({runId,next:'recover',checkpoint:{id:lost.checkpoint.id}});
  look.readRaw.mockResolvedValueOnce({rows:[{...draft,record_id:'OTHER'}],truncated:false});
  expect((await run(runId,{action:'recover'})).next).toBe('recover');
  look.readRaw.mockResolvedValueOnce({rows:[draft],truncated:false});
  const done=await run(runId,{action:'recover'},finish);
  expect(done).toMatchObject({status:'FINISHED',last:{outcome:'PASSED'}});
  const status=await call({op:'status',taskId,detail:true});
  const proof=JSON.parse(readFileSync(status.results[0].attempts[0].evidence,'utf8')).receipts[0].database;
  expect(proof).toMatchObject({before:{status:'absent'},after:{status:'draft',targetId:'UAT-01'}});
  expect(look.readRaw).toHaveBeenLastCalledWith('readonly_sql',expect.objectContaining({
    sql:expect.stringContaining('gxp_dms_flow_new_document'),params:{account:'yuan1',orgId:'O',objectId:'UAT-01'}}));
},40000);

it('普通按钮只在目标业务页唯一匹配；辅助观察可告警，关键检查与写入入口不能绕过',async()=>{
  const doc=()=>form().replace('</main>',`<button type="button" onclick="count()">查询</button>
    <button type="button" data-component-key="submitChange" onclick="count()">展开</button>
    <button type="button">详情</button><button type="button">详情</button></main>
    <button type="button" onclick="count()">查询</button>`);
  const {start,run,task,taskId,call}=await fixture('B8','D-08',doc);
  const {runId}=start;
  const click={action:'click',role:'button',label:'查询',page:'changeDetail'};
  await expect(run(runId,{...click,selector:'#save'})).rejects.toThrow();
  for(const bad of [{label:'保存'},{label:'复制'},{label:'详情'},{label:'展开'},{page:'other'}])
    expect((await run(runId,{...click,...bad})).error).toBeTruthy();
  expect((await run(runId,{action:'wait',component:'recordId',optional:true})).error).toContain('不能降级');
  const result=await run(runId,click,{action:'wait',component:'hintText',optional:true},
    {action:'readForm',components:['counter']});
  expect(result.error).toBeUndefined();
  expect(result.results[1].result).toMatchObject({ready:false,warning:expect.stringContaining('hintText')});
  expect(result.results[2].result.counter.value).toBe('1');
  await task('blocked',{taskId,runId,reason:'仅核对操作组的只读范围'});
  const status=await call({op:'status',taskId,detail:true});
  expect(status.results[0].attempts[0].warnings[0].component).toBe('hintText');
},30000);

it('E4.2 复制只走核实的来源勾选行和写前日志，核实新草稿后不可重复点击',async()=>{
  const doc=()=>`<article class="pageContainer_shenqingjilu"><form class="GxpSmartTables">
    <div class="SmartTablesHeader"><div class="right"><div class="buttonsDiv"></div>
      <button type="button" onclick="panel.hidden=false"><i class="anticon-more"></i>更多</button>
    </div></div><table><tbody>
    <tr data-row-key="ROW1"><td><input type="checkbox" checked>甲</td></tr>
    <tr data-row-key="ROW2"><td><input type="checkbox" checked>乙</td></tr>
    </tbody></table></form><span id="counter" data-component-key="counter">0</span></article>
    <aside class="ant-popover" id="panel" hidden><button type="button"
      onclick="counter.innerText=String(Number(counter.innerText)+1);panel.hidden=true">复制</button></aside>`;
  const {start,run,task,taskId,look,service}=await fixture('E4.2','R-05',doc);
  const copy={action:'write',operation:'尝试复制，不发起',effect:'copy',component:'recordCopy',objectId:'SRC',
    sourceIds:['ROW1','ROW2'],guards:[],recipients:[],receipt:{mode:'db',expected:'copied'}};
  expect(start.branch).toBe('E4.2.empty');
  expect((await run(start.runId,copy)).error).toContain('空选');
  const next=await task('blocked',{taskId,runId:start.runId,reason:'空选不派发复制'});
  expect(next.branch).toBe('E4.2.mixed');
  const {runId}=next;
  await expect(run(runId,{...copy,sourceIds:[]})).rejects.toThrow();
  expect((await run(runId,{...copy,sourceIds:['ROW1','OTHER']})).error).toContain('勾选');
  const journal=JSON.stringify(['PR','APP','O','SRC']);
  const seen:boolean[]=[];
  look.readRaw.mockImplementation(async(tool:string,{sql,params}:{sql:string;params:Record<string,string>})=>{
    expect(tool).toBe('readonly_sql');
    expect(params).toMatchObject({orgId:'O',account:'yuan1',id0:'ROW1',id1:'ROW2'});
    if(sql.includes('gxp_rms_view_apply_infos'))return {truncated:false,rows:[
      {id:'ROW1',instance_id:'INST',flag:'Y'},{id:'ROW2',instance_id:'INST',flag:'N'}]};
    const pending=!!service().store.find('pending-write',journal);
    seen.push(pending);
    return {truncated:false,rows:pending?[{id:'NEW-ROW',copy_from_id:'ROW1',target_id:'NEW',
      flow_status:'draft',incident:null}]:[]};
  });
  const result=await run(runId,copy);
  expect(result.error).toBeUndefined();
  expect(result.results[0].result.receipt).toMatchObject({status:'copied',targetId:'NEW',
    links:[{id:'NEW-ROW',copyFrom:'ROW1'}]});
  expect(seen).toEqual([false,true]);
  expect(service().store.find('pending-write',journal)).toBeFalsy();
  expect((await run(runId,copy)).error).toContain('已有对应回执');
  expect((await run(runId,{action:'readForm',components:['counter']})).results[0].result.counter.value).toBe('1');
  await task('cancel',{taskId});
},35000);

function approvalForm(){
  return `<main class="pageContainer_changeDetail--001">
    <span data-component-key="taskInstance">INST-01</span><span data-component-key="taskId">TASK-01</span>
    <span data-component-key="taskAssignee">yuan1</span><span data-component-key="taskNode">复核</span>
    <span data-component-key="notify">测试组</span>
    <textarea required data-component-key="opinion"></textarea>
    <input required data-component-key="note"><input data-component-key="optional">
    <button data-component-key="agree" onclick="result.innerText='同意'">同意</button>
    <button data-component-key="returnTask" onclick="result.innerText='退回'">退回</button>
    <span id="result" data-component-key="decision">待办</span>
  </main>`;
}
function approvalConfig(cfg:Settings){
  delete cfg.automation;
  cfg.recipients=[];
  cfg.workflow.change.nodes={'复核':{roles:['drafter'],opinion:'opinion',readOnly:[],
    fields:[{action:'fill',component:'note'},{action:'fill',component:'optional'}],agree:'agree',sendBack:'returnTask'}};
}
const approval={action:'write',component:'agree',effect:'approve',operation:'发起并审批至图纸分支',
  objectId:'INST-01',taskNumber:'TASK-01',node:'复核',flow:'change',recipients:['测试组'],
  guards:[{component:'taskInstance',value:'INST-01'}],
  receipt:{component:'decision',objectComponent:'taskInstance',expected:'同意'}};
const opinion={action:'fillBatch',values:{opinion:'已核对',note:'测试数据'}};

it('空审批栏按授权节点选实际登录人；保留指定审批人和原有选人',async()=>{
  const doc=()=>`<main class="pageContainer_changeDetail--001">
    <button id="qaApprover" data-value="" onclick="openPicker(this)">请选择人员</button>
    <button id="other" data-value="" onclick="openPicker(this)">请选择人员</button>
    <div id="picker" class="ant-modal" hidden><h2>成员选择</h2><input type="search">
      <label><input type="radio" name="user" value="yuan10">同名(yuan10)</label>
      <label><input type="radio" name="user" value="yuan1">同名(yuan1)</label>
      <label><input type="radio" name="user" value="yuan2">同名(yuan2)</label>
      <button onclick="pick()">确定</button></div>
    <script>let target;
      function openPicker(el){target=el;picker.hidden=false}
      function pick(){target.textContent=target.dataset.value=picker.querySelector(':checked').value;
        picker.querySelector(':checked').checked=false;picker.hidden=true}
    </script></main>`;
  const {start,run,task,taskId}=await fixture('B23','D-02',doc,cfg=>{
    approvalConfig(cfg);
    cfg.automation={allowSelfReview:true,accountId:'yuan1'};
    cfg.browser.roles.drafter.identity='@login';
    cfg.browser.roles.approver={identity:'yuan2',account:'test2'};
    cfg.workflow.change.nodes['终审']={...cfg.workflow.change.nodes['复核'],roles:['approver']};
    for(const id of ['qaApprover','other'])cfg.browser.components[id]={kind:'member',selector:'#'+id};
  });
  const {runId}=start;
  const self={action:'selectMember',component:'qaApprover',flow:'change',node:'复核'};
  expect((await run(runId,{...self,node:'终审'})).error).toContain('自审授权');
  expect((await run(runId,{...self,flow:'new'})).error).toContain('自审授权');
  expect((await run(runId,{action:'selectMember',component:'qaApprover'})).error).toContain('流程和节点');
  const result=await run(runId,self,{...self,component:'other',value:'yuan2'});
  expect(result.error).toBeUndefined();
  expect(result.scope.selfReviewNodes).toEqual([{flow:'change',node:'复核'}]);
  const {nativeGuide}=await import('../src/mcp/native-guide.js');
  for(const host of ['codex','antigravity'] as const){
    const reply=nativeGuide(host,{op:'task',host,command:{action:'next',taskId}},result);
    expect(reply).toMatchObject({batchGuide:expect.arrayContaining([expect.stringContaining('省略 value')])});
  }
  expect(result.results.map((r:any)=>r.result.value)).toEqual(['yuan1','yuan2']);
  expect((await run(runId,{...self,value:'@login'})).results[0].result.skipped).toBe(true);
  expect((await run(runId,{...self,component:'other'})).error).toContain('不覆盖');
  expect((await run(runId,{action:'readForm',components:['other']})).results[0].result.other.value).toBe('yuan2');
  await task('cancel',{taskId});
},20000);

async function liveViewer(progressUrl:string){
  const url=progressUrl+'/live/yuan1';
  const headers={Origin:new URL(url).origin,'Content-Type':'application/json'};
  const response=await fetch(url,{headers:{Origin:headers.Origin},signal:AbortSignal.timeout(12000)});
  expect(response.status).toBe(200);
  const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer='';
  async function state(phase:ControlState['phase']){
    while(true){
      const boundary=buffer.indexOf('\n\n');
      if(boundary<0){
        const part=await reader.read();
        if(part.done)throw new Error('交接结束前画面已关闭');
        buffer+=part.value;continue;
      }
      const message=buffer.slice(0,boundary);
      buffer=buffer.slice(boundary+2);
      if(!message.startsWith('event: control\n'))continue;
      const data:ControlState=JSON.parse(message.split('\ndata: ')[1]);
      if(data.phase===phase)return data;
    }
  }
  async function post({viewer,revision}:ControlState,action:'claim'|'resume'|'input'|'stop',input?:object){
    const result=await fetch(url+'/control',{method:'POST',headers,body:JSON.stringify({viewer,revision,action,input})});
    expect(result.status).toBe(204);
  }
  return {reader,state,post};
}

it('看板 Stop 立即放回在途操作组调用，归还后 next 仅一次取回原组结果和错误',async()=>{
  const {start,taskId,run,task,call,service,look}=await fixture('B23','D-02',approvalForm,undefined,'codex','automatic');
  const {runId}=start;
  const direct=await run(runId,opinion);
  expect(direct.results[0].result.fields.note.value).toBe('测试数据');
  const {reader,state,post}=await liveViewer(direct.progressUrl);
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const discover=look.discover.getMockImplementation()!;
  look.discover.mockClear().mockImplementationOnce(async(...args:unknown[])=>{
    entered.resolve();
    await release.promise;
    return discover(...args);
  });
  try{
    const ai=await state('ai');
    const group=run(runId,{action:'discover',page:'changeDetail'},{action:'readForm',components:['note']},
      {action:'wait',component:'note',value:'不会命中的值'});
    await entered.promise;
    await post(ai,'stop');
    const human=await state('human');
    // The first Look call is still held: an ordinary batch cannot have finished.
    const early=await group;
    expect(early).toMatchObject({taskId,runId,status:'RUNNING',next:'await_user',notice:expect.any(String),
      progressUrl:direct.progressUrl,handoffs:[{account:'yuan1',phase:'human',reason:'user'}]});
    expect(early.results).toBeUndefined();
    expect(JSON.stringify(early)).not.toContain(human.viewer);
    release.resolve();
    expect((await task('next',{taskId})).next).toBe('await_user');
    await post(human,'resume');
    await call({op:'status',taskId,waitFor:'settled'});
    await expect(run(runId,opinion)).rejects.toThrow('test_task.next');
    const result=await task('next',{taskId});
    expect(result).toMatchObject({status:'NEEDS_BATCH',runId,failedStep:3,error:expect.any(String)});
    expect(result.results.map((item:any)=>item.action)).toEqual(['discover','readForm']);
    expect(result.results[1].result.note.value).toBe('测试数据');
    const next=await task('next',{taskId});
    expect(next.results).toBeUndefined();
    expect(next.error).toBeUndefined();
    expect(look.discover).toHaveBeenCalledTimes(1);
    expect((await run(runId,{action:'readForm',components:['note']})).results).toHaveLength(1);
  }finally{
    release.resolve();
    await reader.cancel();
    if(service().tasks.active){await task('cancel',{taskId});await call({op:'status',taskId,waitFor:'settled'})}
  }
},30000);

it('人工交接仅限当前已核实角色；人在看板归还前不能用操作组、回退或结束分支绕过',async()=>{
  const page=()=>approvalForm()+
    '<style>[data-component-key=optional]{position:fixed;left:50vw;top:48vh;width:20vw;height:8vh}</style>';
  const {start,taskId,run,task,call,service}=await fixture('B23','D-02',page,undefined,'codex','automatic');
  const runId=start.runId,owner={taskId,runId,role:'drafter'};
  const {tasks,leases}=service();
  expect(tasks.liveRun(taskId,'yuan1')).toBeUndefined();
  await expect(task('handoff',owner)).rejects.toThrow('已核实');
  await run(runId,opinion);
  expect(tasks.liveRun(taskId,'yuan1')).toBe(runId);
  expect(tasks.liveRun(taskId,'yuan2')).toBeUndefined();
  expect(tasks.liveRun(randomUUID(),'yuan1')).toBeUndefined();
  await expect(task('handoff',{...owner,role:'qaReviewer'})).rejects.toThrow('已核实');
  await expect(call({host:'antigravity',op:'task',command:{action:'handoff',...owner}})).rejects.toThrow('其他宿主');
  const handoff=await task('handoff',owner);
  const waiting={account:'yuan1',reason:'requested',phase:'waiting'};
  expect(handoff).toMatchObject({taskId,runId,next:'await_user',handoffs:[waiting],notice:expect.any(String)});
  expect(await task('next',{taskId})).toMatchObject({next:'await_user',handoffs:[waiting]});
  expect(await call({op:'status',taskId,waitFor:'settled'})).toMatchObject({handoffs:[waiting]});
  const {reader,state,post}=await liveViewer(handoff.progressUrl);
  try{
    await post(await state('waiting'),'claim');
    const human=await state('human');
    expect(human.mine).toBe(true);
    await post(human,'input',{type:'click',x:0.56,y:0.52});
    await post(human,'input',{type:'text',text:'本人补记'});
    const current=await task('next',{taskId});
    expect(current.handoffs).toEqual([{...waiting,phase:'human'}]);
    expect(JSON.stringify(current)).not.toContain(human.viewer);
    expect(JSON.stringify(current)).not.toContain('测试数据');
    expect(JSON.stringify(current)).not.toContain('本人补记');
    expect(JSON.stringify(service().store.get('task',taskId))).not.toContain('本人补记');
    await expect(run(runId,{action:'fillBatch',values:{note:'不能覆盖'}})).rejects.toThrow('人工');
    await expect(task('fallback',{taskId,runId,reason:'切换'})).rejects.toThrow('人工');
    await expect(task('blocked',{taskId,runId,reason:'结束'})).rejects.toThrow('人工');
    await post(human,'resume');
  }finally{await reader.cancel()}
  const next=await task('next',{taskId});
  expect(next.handoffs).toBeUndefined();
  expect(next.next).toBe('batch');
  const result=await run(runId,{action:'readForm',components:['note','optional']});
  expect(result.results[0].result.note.value).toBe('测试数据');
  expect(result.results[0].result.optional.value).toBe('本人补记');
  await task('handoff',owner);
  const paused=await task('pause',{taskId});
  expect(paused.status).toBe('PAUSED');
  expect(paused.handoffs).toBeUndefined();
  expect(tasks.liveRun(taskId,'yuan1')).toBeUndefined();
  expect(leases.snapshot()).toEqual({held:[],waiting:[]});
},30000);
it('仅一次核库复用已验证上游，操作组按变量填表，重启后不替换绑定或回执',async()=>{
  const {first,start,run,task,taskId,look,restart,service}=await fixture('B23','D-02',approvalForm,approvalConfig,
    'codex','ready',true);
  expect(first.seedTargets).toMatchObject([{branchId:'B23.drawing',targetNodeId:'dms.doc_new',autoSeed:true}]);
  expect(first.seed).toMatchObject({status:'PLANNED',planned:['dms.doc_change_new'],created:[],auditCount:0});
  expect(start.seedTarget).toMatchObject({targetNodeId:'dms.doc_new',autoSeed:true});
  expect(look.probeDataCheck).not.toHaveBeenCalled();
  look.probeDataCheck.mockResolvedValue({found:true,rowCount:1,exported:{
    changeNewDetailId:'D-11',changeNewFileCode:'F-12',newFileCode:'F-12'}});
  const result=await run(start.runId,{action:'fillBatch',values:{note:'{{newFileCode}} / {{changeNewDetailId}}'}});
  expect(result.results[0].result.fields.note.value).toBe('F-12 / D-11');
  expect(result.seed).toMatchObject({reused:['dms.doc_change_new'],created:[],auditCount:0,
    current:{status:'READY',evidence:[{stage:'probe',rows:1}]}});
  expect(look.probeDataCheck).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({orgId:'O',loginAccount:'yuan1'}));
  expect(service().tasks.canShow(taskId,'yuan1')).toBe(true);
  expect(service().tasks.canShow(taskId,'yuan2')).toBe(false);
  await restart();
  await task('next',{taskId});
  const next=await run(start.runId,{action:'fillBatch',values:{note:'{{changeNewDetailId}}'}});
  expect(next.results[0].result.fields.note.value).toBe('D-11');
  expect((await run(start.runId,{action:'fillBatch',values:{note:'{{loginAccount}}'}})).error).toContain('缺少运行变量');
  expect(look.probeDataCheck).toHaveBeenCalledTimes(1);
  await task('cancel',{taskId});
},30000);
it('明确开启造数遇管理员前置缺失时停在准确节点，保留截图和核库证据',async()=>{
  const {start,run,task,taskId,service}=await fixture('B23','D-02',approvalForm,approvalConfig,
    'codex','ready',true);
  const result=await run(start.runId,opinion);
  expect(result).toMatchObject({status:'FINISHED',branches:{BLOCKED:1},results:[],
    seed:{created:[],auditCount:0,blocked:[{nodeId:'dms.org_level_config',screenshot:expect.any(String)}]}});
  const report=JSON.parse(readFileSync(service().tasks.report(taskId).json,'utf8'));
  expect(report.results[0].attempts[0].seed.evidence).toContainEqual({stage:'probe',nodeId:'dms.org_level_config',rows:0});
  expect((await task('next',{taskId})).status).toBe('FINISHED');
},30000);
it('备样回执待核时整批停止；重启后 next 只读、resume 不重放',async()=>{
  const {start,run,task,taskId,service,restart,look}=await fixture('B23','D-02',approvalForm,approvalConfig,
    'codex','ready',true);
  const pending={role:'drafter',label:'发起变更',objectId:'ORIGINAL',control:'submitChange'};
  service().store.put('seed-attempt',JSON.stringify([taskId,'dms.doc_change_new']),{batch:'ORIGINAL',pending,auditCount:1});
  expect(await run(start.runId,opinion)).toMatchObject({status:'BLOCKED',pending:pending.label});
  await restart();
  expect(await task('next',{taskId})).toMatchObject({status:'BLOCKED',pending:pending.label});
  await expect(task('resume',{taskId})).rejects.toThrow('禁止重放');
  expect(look.probeDataCheck).not.toHaveBeenCalled();
  const report=JSON.parse(readFileSync(service().tasks.report(taskId).json,'utf8'));
  expect(report.results[0].attempts[0].seedPending).toEqual(pending);
},30000);
it.each([false,true])('正向发起在核实原单及发布版后补选当前人，保留显式账号：%s',async explicit=>{
  const form=()=>`<main class="pageContainer_changeDetail--001">
    <span data-component-key="recordId">UAT-01</span><span data-component-key="owner">本批</span>
    <button id="reviewer" data-component-key="reviewer" data-value="" onclick="opened.innerText='1';picker.hidden=false">请选择人员</button>
    <span id="opened" data-component-key="opened">0</span>
    <div id="picker" class="ant-modal" hidden><h2>成员选择</h2><input type="search">
      <label><input type="radio" name="user" value="yuan1">测试(yuan1)</label>
      <label><input type="radio" name="user" value="yuan2">复核(yuan2)</label>
      <button onclick="reviewer.textContent=reviewer.dataset.value=picker.querySelector(':checked').value;picker.hidden=true">确定</button>
    </div>
    <button data-component-key="submitNew" onclick="receipt.innerText='已发起'">发起</button>
    <span id="receipt" data-component-key="receipt">草稿</span>
  </main>`;
  const {look,run,start,task,taskId}=await fixture('B23','D-02',form,cfg=>{
    approvalConfig(cfg);
    cfg.automation={accountId:'yuan1',allowSelfReview:true,allowedAccounts:['yuan1','yuan2']};
    cfg.browser.roles.approver={identity:'yuan2',account:'test2'};
    cfg.workflow.new.nodes['复核']={...cfg.workflow.change.nodes['复核'],member:'reviewer'};
    cfg.browser.components.reviewer={kind:'member',selector:'#reviewer'};
    cfg.recipientControls.submitNew=['reviewer'];
  });
  const meta=await look.discover();
  meta.actions[0].components.push({key:'submitNew',label:'发起',type:'button',event:'click',handler:'G6'});
  const {runId}=start;
  const account=explicit?'yuan2':'yuan1';
  const submit={...write('submitNew','已发起'),effect:'submit',flow:'new',
    operation:approval.operation,recipients:[account]};
  if(explicit){
    const person={action:'selectMember',component:'reviewer',flow:'new',node:'复核',value:account};
    expect((await run(runId,person,submit)).error).toBeUndefined();
  }else{
    expect((await run(runId,{...submit,operation:'准备三种文件类型的新单'})).error).toContain('未授权发起');
    expect((await run(runId,{...submit,flow:'revision'})).error).toContain('未授权发起');
    expect((await run(runId,{...submit,effect:'save'})).error).toContain('未授权发起');
    const wrong={...submit,guards:[...submit.guards,{component:'owner',value:'另一个批次'}]};
    expect((await run(runId,wrong)).error).toContain('已变化');
    look.verifyPublication.mockResolvedValueOnce([]);
    expect((await run(runId,submit)).error).toContain('发布动作已变化');
    expect((await run(runId,{action:'readForm',components:['opened']})).results[0].result.opened.value).toBe('0');
    expect((await run(runId,submit)).error).toBeUndefined();
  }
  const fields=(await run(runId,{action:'readForm',components:['reviewer','receipt']})).results[0].result;
  expect(fields.reviewer.value).toBe(account);
  expect(fields.receipt.value).toBe('已发起');
  await task('cancel',{taskId});
},30000);
it('已授权节点自审先核对待办和必填字段，空意见自动填同意并回读',async()=>{
  const {start,run,task,taskId}=await fixture('B23','D-02',approvalForm,approvalConfig);
  const {runId}=start;
  expect((await run(runId,approval)).error).toContain('note');
  expect((await run(runId,{...approval,node:'非授权'})).error).toContain('审批角色');
  const note={action:'fillBatch',values:{note:'已核对'}};
  expect((await run(runId,note,{...approval,taskNumber:'错误待办'})).error).toContain('已变化');
  expect((await run(runId,{action:'readForm',components:['opinion']})).results[0].result.opinion.value).toBeFalsy();
  const signed=await run(runId,note,approval);
  expect(signed.error).toBeUndefined();
  expect(signed.results[1].result.receipt).toBe('同意');
  expect((await run(runId,{action:'readForm',components:['opinion']})).results[0].result.opinion.value).toBe('同意');
  expect((await run(runId,approval)).error).toContain('重复');
  await task('cancel',{taskId});
},30000);
it('已配置接收控件和名单时核对实测对象，可填写意见后退回',async()=>{
  const {start,run,task,taskId}=await fixture('B23','D-02',approvalForm,cfg=>{
    approvalConfig(cfg);
    cfg.recipientControls.agree=['notify'];
    cfg.recipients=['测试组','另一组'];
  });
  const {runId}=start;
  expect((await run(runId,opinion,{...approval,recipients:['未授权']})).error).toContain('超出批准范围');
  expect((await run(runId,{...approval,recipients:['另一组']})).error).toContain('实际接收对象');
  const returned=await run(runId,opinion,{...approval,component:'returnTask',effect:'return',
    receipt:{...approval.receipt,expected:'退回'}});
  expect(returned.results.at(-1).result.receipt).toBe('退回');
  await task('cancel',{taskId});
},30000);
it.each([{allowSelfReview:false},{accountId:'yuan2'}])('自审策略 %o 不允许当前人代办',async policy=>{
  const {start,run,task,taskId}=await fixture('B23','D-02',approvalForm,cfg=>{
    approvalConfig(cfg);cfg.automation=policy;
  });
  expect(start.scope.selfReviewNodes).toEqual([]);
  expect((await run(start.runId,{action:'selectMember',component:'qaApprover',flow:'change',node:'复核'})).error)
    .toContain('自审授权');
  expect((await run(start.runId,approval)).error).toContain('自审授权');
  expect((await run(start.runId,{action:'readForm',components:['decision']})).results[0].result.decision.value).toBe('待办');
  await task('cancel',{taskId});
},20000);

const entries=['new','revision','child','historyChild','historyMain','watermark'];
const actualTypes=[['batchProductionRecord','批生产记录'],['inspectionRecord','检验记录'],['batchPackagingRecord','批包装记录'],
  ['documentRecord','成册记录'],['pageRecord','页记录'],['templateRecord','模板记录'],['template','模板'],['labeling','标识']];
it('B1.1 预编排从已标定的列表表头打开新增，读取实际记录类型原码并取消',async()=>{
  const list=()=>`<main class="pageContainer_jilushenqingxinxi--7">
    <form><div class="FormTables" controlid="applicationinfo"><div class="GxpTableHead">
      <button type="button" onclick="detail.hidden=false"><span>新 增</span></button></div>
      <div class="TableBody"><button type="button" onclick="document.body.dataset.bad=1">新增</button></div>
    </div></form></main>
    <div class="pageContainer_jilushenqingxinxixinzeng--9" hidden id="detail">
      <select controlid="form_type_id">${actualTypes.map(([v,t])=>'<option value="'+v+'">'+t+'</option>').join('')}</select>
      <button type="button" onclick="detail.hidden=true"><span>取 消</span></button>
      <button type="submit" onclick="document.body.dataset.bad=1">保存</button>
    </div>`;
  const {start,taskId,call,run,service,task}=await fixture('B1.1','P-01',list);
  expect(start.branch).toBe('B1.1.request');
  await run(start.runId,{action:'runPlan'});
  const status=await call({op:'status',taskId,detail:true,waitFor:'settled'});
  const row=status.results.find((v:any)=>v.id==='B1.1.request');
  expect(row.status,row.reason).toBe('PASSED');
  const batch=service().store.get<any>('run',start.runId);
  expect(batch.choices[0].values.map((v:any)=>[v.value,v.label])).toEqual(actualTypes);
  const page=service().driver.livePage('yuan1');
  if(!page||page==='hidden')throw Error('未保留原标签');
  expect(await page.locator('#detail').isVisible()).toBe(false);
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
  await task('cancel',{taskId});
},25000);

it('记录类型：外置新增窗内 TextWidget 不带 aria-label，按位置读取原码、尾项和禁用状态再取消',async()=>{
  const values=[...actualTypes,['appendix','附录'],['skillDocument','-']];
  const list=()=>`<main class="pageContainer_jilushenqingxinxi--7">
    <form><div class="FormTables"><div class="GxpTableHead">
      <button type="button" onclick="detail.hidden=false">新 增</button></div></div></form></main>
    <div class="ant-modal" id="detail" hidden>
      <div class="ant-modal-title"><span>新增</span></div>
      <div class="pageContainer_jilushenqingxinxipeizhi--3">
        <div class="ant-select" controlid="form_type_id">
          <div class="ant-select-selector" onclick="showList()">
            <input id="combo" role="combobox" aria-controls="sel_list" aria-expanded="false">
          </div>
        </div>
      </div>
      <button type="button" onclick="detail.hidden=true">取 消</button>
      <button type="submit" onclick="document.body.dataset.bad=1">保存</button>
    </div>
    <div class="ant-select-dropdown" id="panel" hidden>
      <div id="sel_list" role="listbox" style="height:0;width:0;overflow:hidden"></div>
      <div class="rc-virtual-list-holder" style="height:140px;overflow:auto">
        <div class="rc-virtual-list-holder-inner">${values.map(([,label],i)=>
          '<div class="ant-select-item-option'+(i===5?' ant-select-item-option-disabled':'')+'">'+label+'</div>').join('')}</div>
      </div>
    </div>
    <script>
      const codes=${JSON.stringify(values.map(([v])=>v))};
      let current;
      function render(){
        combo.setAttribute('aria-activedescendant','sel_list_'+current);
        sel_list.innerHTML=codes.map((v,i)=>Math.abs(i-current)<2?'<div role="option" id="sel_list_'+i+'">'+v+'</div>':'').join('');
      }
      function showList(){current=0;combo.focus();combo.setAttribute('aria-expanded','true');panel.hidden=false;render()}
      document.onkeydown=e=>{
        if(e.key==='ArrowDown'){current=(current+1)%codes.length;if(current===5)current++;render()}
        if(e.key==='Escape'){panel.hidden=true;combo.setAttribute('aria-expanded','false')}
      }
    </script>`;
  const {start,taskId,call,run,service,task}=await fixture('B1.1','P-01',list);
  await run(start.runId,{action:'runPlan'});
  const status=await call({op:'status',taskId,detail:true,waitFor:'settled'});
  const row=status.results.find((v:any)=>v.id==='B1.1.request');
  expect(row.status,row.reason).toBe('FAILED');
  const batch=service().store.get<any>('run',start.runId);
  expect(batch.choices[0].values.map((v:any)=>[v.value,v.label])).toEqual(values);
  expect(batch.choices[0].values[5].disabled).toBe(true);
  const report=JSON.parse(readFileSync(row.attempts.at(-1).evidence,'utf8'));
  expect(report.results[0]).toMatchObject({step:5,lastStep:'assertChoices'});
  expect(report.choices[0].endPicture).toMatch(/-end\.png$/);
  expect(readFileSync(join(row.attempts.at(-1).evidence,'..',report.choices[0].endPicture)).length).toBeGreaterThan(24);
  const page=service().driver.livePage('yuan1');
  if(!page||page==='hidden')throw Error('未能核实业务标签');
  expect(await page.locator('#detail').isVisible()).toBe(false);
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
  await task('cancel',{taskId});
},25000);

it('B1.4 只读新增窗实测禁选项可用时，原定位阻塞转为业务不符合并保留截图',async()=>{
  const list=()=>`<main class="pageContainer_jilushenqingxinxi--7">
    <button type="button" onclick="detail.hidden=false">新 增</button></main>
    <div class="ant-modal" hidden id="detail">
      <select controlid="form_type_id"><option value="templateRecord">模板记录</option>
        <option value="labeling" disabled>标识</option></select>
      <button type="button" onclick="detail.hidden=true">取 消</button>
    </div>`;
  const {taskId,task,start,run,service}=await fixture('B1.4','P-04',list);
  expect(start.branch).toBe('B1.4.templates');
  await task('blocked',{taskId,runId:start.runId,reason:'弹窗定位失败'});
  const retry=await task('retry',{taskId,restored:[start.branch]});
  const missing=await run(retry.runId,{action:'finish',facts:{disabled:['templateRecord','labeling']},summary:'未取证'});
  expect(missing.error).toContain('readOptions');
  const result=await run(retry.runId,{action:'readOptions',openForm:'recordInfoAdd',component:'form_type_id',picture:true},
    {action:'finish',facts:{},summary:'检查禁选状态'});
  expect(result,result.error).toMatchObject({status:'FINISHED',branches:{FAILED:1}});
  const report=JSON.parse(readFileSync(service().tasks.report(taskId).json,'utf8'));
  const last=report.results[0].attempts.at(-1);
  expect(last.summary).toContain('templateRecord');
  expect(last.summary).not.toContain('labeling');
  expect(service().store.get<any>('issue',last.issueId).category).toBe('business');
  const evidence=JSON.parse(readFileSync(last.evidence,'utf8'));
  expect(evidence.facts.applicationTypes.picture).toMatch(/\.png$/);
  const page=service().driver.livePage('yuan1');
  if(!page||page==='hidden')throw Error('未能核实业务标签');
  expect(await page.locator('#detail').isVisible()).toBe(false);
},25000);

it('人工展开记录类型后交还，原页直接读选项，不碰其他下拉框，不重新登录或取消',async()=>{
  const pageContent=()=>`<main class="pageContainer_jilushenqingxinxixinzeng--7">
    <button style="position:fixed;top:40vh;left:40vw;width:20vw;height:10vh" onclick="dialogBox.hidden=false">新增</button>
    <section id="dialogBox" class="ant-modal" hidden>
      <div data-component-key="form_type_id" class="ant-select">
        <div class="ant-select-selector" style="position:fixed;top:60vh;left:40vw;width:20vw;height:10vh"
          onclick="optionsBox.hidden=!optionsBox.hidden;combo.setAttribute('aria-expanded',String(!optionsBox.hidden))">
          <input id="combo" role="combobox" aria-controls="choices" aria-expanded="false">
        </div>
      </div>
      <div data-component-key="other" class="ant-select"><button class="ant-select-selector">其他</button></div>
    </section></main>
    <div id="optionsBox" class="ant-select-dropdown" hidden>
      <div role="listbox" id="choices"></div>
      ${actualTypes.map(([v,t])=>'<div class="ant-select-item-option" data-value="'+v+'">'+t+'</div>').join('')}
    </div>
    <script>document.onkeydown=e=>{if(e.key==='Escape')optionsBox.hidden=true}</script>`;
  const {start,taskId,run,task,service}=await fixture('B1.1','P-01',pageContent);
  const runId=start.runId;
  await run(runId,{action:'picture'});
  const original=service().driver.livePage('yuan1');
  if(!original||original==='hidden')throw Error('未能核实业务标签');
  const open=vi.spyOn(Object.getPrototypeOf(service().driver),'openTestBrowser');
  const handoff=await task('handoff',{taskId,runId,role:'drafter'});
  const {reader,state,post}=await liveViewer(handoff.progressUrl);
  try{
    await post(await state('waiting'),'claim');
    const human=await state('human');
    await post(human,'input',{type:'click',x:0.5,y:0.45});
    await post(human,'input',{type:'click',x:0.5,y:0.65});
    await post(human,'resume');
  }finally{await reader.cancel()}
  const read={action:'readOptions',component:'form_type_id',picture:true};
  const next=await run(runId,{action:'open',page:'jilushenqingxinxixinzeng'},{action:'picture'},
    {action:'discover',page:'jilushenqingxinxixinzeng'},read);
  expect(next.error).toBeUndefined();
  expect(next.results[3].result.rows.map((v:any)=>[v.value,v.label])).toEqual(actualTypes);
  const leave=await run(runId,{action:'open',page:'jilushenqingxinxi'});
  expect(leave.error).toContain('保留原页');
  const other=await run(runId,{...read,component:'other'});
  expect(other.error).toContain('归属');
  expect(service().driver.livePage('yuan1')).toBe(original);
  expect(await original.locator('#optionsBox').isVisible()).toBe(true);
  expect(await original.locator('#combo').inputValue()).toBe('');
  expect(open).not.toHaveBeenCalled();
  await task('cancel',{taskId});
},25000);

function optionPage(url:string){
  const entry=url.slice(1);
  const options=actualTypes.filter(([id])=>entry!=='watermark'||id!=='template');
  return `<main class="pageContainer_${entry}--01">
  <button data-component-key=add onclick="popup.hidden=false">新增</button>
  <section id=popup class=ant-modal hidden>
    <div data-component-key=FormType><button class=ant-select-selector
      onclick="panel.hidden=false;render()" onkeydown="if(event.key==='Escape')panel.hidden=true">类型</button></div>
    <div id=panel class=ant-select-dropdown hidden><div class=rc-virtual-list-scrollbar></div>
      <div id=holder class=rc-virtual-list-holder style="height:90px;overflow:auto" onscroll="render()">
        <div id=inner style="position:relative;height:${options.length*30}px"></div></div></div>
    <button onclick="popup.hidden=true">取消</button>
  </section></main>
  <script>const items=${JSON.stringify(options)};
  function render(){
    const start=Math.floor(holder.scrollTop/30);
    inner.innerHTML=items.map(([k,label],i)=>i<start||i>start+3?'':
      '<div class="ant-select-item-option" data-value="'+k+'" aria-disabled="'+(i===1)+'" style="position:absolute;height:30px;top:'+i*30+'px">'+
      '<span class=ant-select-item-option-content>'+label+'</span></div>').join('')
  }</script>`;
}
it('B1.1 在一个操作组内取齐六个真实下拉的虚拟尾项、禁用状态、截图并关闭临时弹窗',async()=>{
  const {start,run,task,taskId,service}=await fixture('B1.1','P-01',optionPage,cfg=>{
    for(const entry of entries)cfg.browser.pages[entry]='/'+entry;
  });
  expect(start.branch).toBe('B1.1.request');
  const second=await task('blocked',{taskId,runId:start.runId,reason:'本测试只提供六入口'});
  expect(second.branch).toBe('B1.1.options');
  const inputs=entries.map(entry=>({entry,page:entry,component:'FormType',openForm:'add',
    baselineCodes:actualTypes.map(([code])=>code)}));
  const result=await run(second.runId,{action:'collectOptions',entries:inputs});
  expect(result.error).toBeUndefined();
  expect(result.last.outcome).toBe('PASSED');
  const rows=result.results[0].result.entries;
  expect(rows).toHaveLength(6);
  expect(rows[0].options).toEqual(actualTypes);
  expect(rows[0].disabled[1]).toBe(true);
  expect(rows[5].options).toHaveLength(7);
  expect(rows[5].options.at(-1)).toEqual(['labeling','标识']);
  expect(new Set(rows.map((e:any)=>e.picture)).size).toBe(6);
  for(const e of rows)expect(readFileSync(join(second.dir,e.picture)).length).toBeGreaterThan(1000);
  await service().driver.assertClean('drafter');
},30000);

function changePage(url:string){
  const key=(name:string)=>' id="'+name+'" data-component-key="'+name+'"';
  const field=(name:string)=>'<input '+key(name)+'>';
  const show=(name:string,text:string)=>'<span '+key(name)+'>'+text+'</span>';
  const click=(name:string,body:string)=>'<button '+key(name)+' onclick="'+body+'">'+name+'</button>';
  const select=(name:string,values:string[],change='')=>'<select '+key(name)+' onchange="'+change+'">'+
    values.map(v=>'<option value="'+v+'">'+(v||'请选择')+'</option>').join('')+'</select>';
  if(url==='/new')return `<main class=pageContainer_newdocument>
    ${select('DocChangeDetailId',['','CONTROLLED-1'],'fileCode.innerText=this.value')}
    ${show('fileCode','')}${show('IsForm','1')}
    ${select('FormType',['','pageRecord','templateRecord','template'],'toggleField(this.value)')}
    ${select('allow_extend_edit',['','Y','N'])}
    <script>function toggleField(value){
      const box=document.getElementById('allow_extend_edit');
      box.hidden=value==='template';if(box.hidden)box.value='';
    }</script></main>`;
  const grid=(name:string,id:string)=>'<table '+key(name)+'><tbody><tr><td>'+id+'</td></tr></tbody></table>';
  return `<main class=pageContainer_wenjianbiangengliucheng>
    ${field('changeTitle')}${click('addChangeDetail','detail.hidden=false')}
    <div id=detail hidden>
      ${select('changeType',['','fileAddition'])}
      ${field('changeFileName')}${field('changeEnglishName')}${select('changeStrategy',['','manual'])}
      ${field('changeFileCode')}${select('changeIsForm',['','Y'])}${select('changeFileType',['','controlled'])}
      ${click('addChangeChild',"child.hidden=false;changeChildName.value=changeChildEnglishName.value=changeChildCode.value=''")}
      <div id=child hidden>${field('changeChildName')}${field('changeChildEnglishName')}${field('changeChildCode')}
      ${select('changeChildType',['','pageRecord'])}${select('changeChildLevel',['','A'])}
      ${click('saveChangeChild','changeFormList.innerText+=changeChildName.value;child.hidden=true')}</div>
      ${show('changeFormList','')}${click('saveChangeDetail','changeDetailList.innerText=changeFileName.value;detail.hidden=true')}
    </div>
    ${show('changeDetailList','')}
    ${show('notify','测试组')}${click('submitChange',"submittedInstance.innerText+='INST1'")}${show('submittedInstance','')}
    <nav><a role=menuitem onclick="monitor.hidden=false;work.hidden=true">任务监控</a>
    <a role=menuitem onclick="work.hidden=false;monitor.hidden=true">我的待办</a></nav>
    <section id=monitor hidden>${grid('instanceGrid','INST1')}${show('monitorInstance','INST1')}
      ${show('processStatus','inprocess')}
      <table id=activeTasks controlid=RunningRows><thead><tr><th>节点名称</th><th>任务编号</th><th>办理人</th></tr></thead>
        <tbody><tr><td>复核</td><td>TK01</td><td>yuan1</td></tr></tbody></table>
      <table id=completedTasks data-component-key=HistoryRows><thead><tr><th>办理结果</th><th>任务编号</th><th>办理人</th><th>节点</th></tr></thead>
        <tbody></tbody></table></section>
    <section id=work hidden>${grid('todoGrid','TK01')}${show('taskId','TK01')}${show('taskNode','复核')}
      ${show('taskAssignee','yuan1')}${show('taskInstance','INST1')}
      ${click('agree','approve()')}</section>
    <script>function approve(){
      processStatus.innerText='completed';activeTasks.tBodies[0].innerHTML='';
      completedTasks.tBodies[0].innerHTML='<tr><td>ok</td><td>TK01</td><td>yuan1</td><td>复核</td></tr>';
    }</script></main>`;
}
function approved(cfg:Settings){
  cfg.browser.pages={wenjianbiangengliucheng:'/change',newdocument:'/new'};
  cfg.automation={...cfg.automation,allowSelfReview:true,accountId:'yuan1',displayName:'专用测试'};
  cfg.workflow.change.nodes={'复核':{roles:['drafter'],readOnly:[],fields:[],agree:'agree',sendBack:'sendBack'}};
  cfg.workflow.change.timeoutMs=10000;
  cfg.recipientControls={submitChange:['notify'],agree:['notify']};
  cfg.browser.components={
    changeStrategy:{options:{manual:'手动'}},changeFileType:{options:{controlled:'受控'}},
    changeChildLevel:{options:{A:'A'}},changeApprovalResult:{options:{ok:'同意',no:'退回'}}
  };
}
async function readChange(page:BrowserDriver,params:Record<string,string>){
  const current=page.livePage('yuan1');
  if(!current||current==='hidden')throw Error('未保留变更页');
  expect(await current.locator('#changeFileCode').inputValue()).toBe(params.code);
  expect(await current.locator('#changeDetailList').innerText()).toBe(params.fileName);
  const submitted=await current.locator('#submittedInstance').innerText();
  expect(submitted).toBe(params.locked?'INST1':'');
  if(submitted)expect(params).toMatchObject({locked:'D1',parent:'REC1'});
  return {truncated:false,rows:[{detail_id:'D1',record_id:'REC1',...(submitted?
    {instance_id:submitted,task_id:'TK01',assignee:'yuan1'}:{})}]};
}
it.each(['local','look'])('B2 复用 T01–T04，按 %s 等级、页面菜单、乱序任务列、批准规则和每次回执核验五次真实状态',async source=>{
  let code='';
  const page=(url:string)=>changePage(url).replaceAll('CONTROLLED-1',code);
  const {start,run,task,taskId,call,service,look}=await fixture('B2','D-02',page,cfg=>{
    approved(cfg);
    if(source==='look')delete cfg.browser.components.changeChildLevel.options;
  },'antigravity','automatic');
  expect(service().driver.ready('drafter').open).toBe(false);
  expect(look.recordLevels).not.toHaveBeenCalled();
  const open=vi.spyOn(Object.getPrototypeOf(service().driver),'openTestBrowser');
  look.readRaw.mockImplementation(async(tool:string,{params}:{params:Record<string,string>})=>{
    expect(tool).toBe('readonly_sql');
    expect(params).toMatchObject({orgId:'O',account:'yuan1'});
    code=params.code;
    return readChange(service().driver,params);
  });
  look.check.mockImplementation(async(name:string,vars:Record<string,string>)=>{
    expect(vars.changeNewInstance).toBe('INST1');
    expect(vars.changeNewRecordId).toBe('REC1');
    if(name==='changeNewCompleted')return {newFileCode:code,changeNewDetailId:'D1'};
    expect(name).toBe('changeNewInstance');
  });
  expect(start).toMatchObject({status:'NEEDS_BATCH',planSteps:['T01','T02','T03','T04']});
  const dispatch=await run(start.runId,{action:'runPlan'});
  expect(dispatch.status).toBe('RUNNING');
  const status=await call({op:'status',taskId,detail:true,waitFor:'settled'});
  const row=status.results.find((r:any)=>r.id==='B2.switch');
  expect(row.reason).toContain('专用执行完成');
  if(source==='look')expect(look.recordLevels).toHaveBeenCalledWith('pageRecord','O');
  else expect(look.recordLevels).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledTimes(1);
  expect(await open.mock.results[0].value).toMatchObject({
    loggedIn:true,reused:false,autoLoginAttempted:true,headless:true,background:true,readyForLogin:false});
  const batch=service().store.get<any>('run',start.runId);
  expect(batch.results.map((r:any)=>r.status)).toEqual(['PASSED','PASSED','PASSED','PASSED']);
  expect(batch.tasks.INST1).toEqual(['TK01']);
  expect(batch.receipts.map((r:any)=>r.control)).toEqual(['addChangeDetail','addChangeChild','saveChangeChild',
    'addChangeChild','saveChangeChild','saveChangeDetail','submitChange','agree']);
  expect(batch.switchStates.map((r:any)=>[r.type,r.flag,r.visible])).toEqual([
    ['pageRecord','',true],['pageRecord','Y',true],['templateRecord','Y',true],['template','',false],['pageRecord','',true]]);
  expect(status).toMatchObject({current:'B2.child',status:'NEEDS_BATCH',metrics:{batchCalls:1}});
  expect(status.metrics.batchSteps).toBeGreaterThan(40);
  expect(service().store.find('verified-navigation')).toMatchObject({menus:{taskMonitor:'任务监控',todo:'我的待办'}});
  await task('cancel',{taskId});
},40000);

it('分阶段 B2 仅由 S01 建单一次，核实两个导出值后 T02–T04 在同一任务完成五次读数',async()=>{
  let batch='';
  const page=(url:string)=>changePage(url).replaceAll('CONTROLLED-1','UAT-'+batch+'-M');
  const {task,taskId,plan,call,look,service}=await fixture('B2','D-02',page,approved);
  await task('cancel',{taskId});
  const scoped=await plan({stages:['S01'],maxCreates:1});
  expect(scoped.gaps).toEqual([]);
  expect(scoped.seedTargets).toMatchObject([{branchId:'B2.switch',chain:{goal:{stage:'S01',isolated:true}}}]);
  look.probeDataCheck.mockResolvedValue({found:true,rowCount:1,exported:{configOrgId:'O'}});
  look.check.mockImplementation(async(name:string,values:Record<string,string>)=>{
    expect(values).toMatchObject({changeNewRecordId:'REC1',changeNewInstance:'INST1'});
    batch=values.batch;
    if(name==='changeNewCompleted')return {newFileCode:'UAT-'+batch+'-M',changeNewDetailId:'D1'};
    expect(name).toBe('changeNewInstance');
  });
  look.readRaw.mockImplementation(async(tool:string,{params}:{params:Record<string,string>})=>{
    expect(tool).toBe('readonly_sql');
    expect(params.orgId).toBe('O');
    if(params.code&&params.fileName)return readChange(service().driver,params);
    if(params.parent==='D1')return {truncated:false,rows:['Y','N'].map(id=>({id,form_type:'pageRecord',
      form_code:'UAT-'+batch+'-'+id,delete_status:'normal',allow_extend_edit:null}))};
    expect(params).toMatchObject({account:'yuan1',recordId:'REC1'});
    return {truncated:false,rows:[{record_id:'REC1',change_id:'REC1',change_instance:'INST1',detail_id:'D1',
      file_code:'UAT-'+batch+'-M',file_name:batch+'-主记录',doc_id:null}]};
  });
  await task('start',{planId:scoped.planId});
  const status=await call({op:'status',taskId:scoped.taskId,detail:true,waitFor:'settled'});
  const row=status.results.find((r:any)=>r.id==='B2.switch');
  expect(row.status,row.reason).toBe('PASSED');
  expect(status.preparation).toMatchObject({created:1,reservedCreates:1,agreed:1});
  expect(look.check.mock.calls.filter(([name])=>name==='changeNewCompleted')).toHaveLength(1);
  const run=service().store.get<any>('run',row.attempts[0].id);
  expect(run.results.map((r:any)=>r.id)).toEqual(['T02','T03','T04']);
  expect(run.vars).toMatchObject({newFileCode:'UAT-'+batch+'-M',changeNewDetailId:'D1'});
  expect(run.vars.changeNewRecordId).toBeUndefined();
  expect(run.vars.changeNewInstance).toBeUndefined();
  expect(run.switchStates.map((r:any)=>r.flag)).toEqual(['','Y','Y','','']);
  await task('cancel',{taskId:scoped.taskId});
},45000);

it('B6 原编辑页只点一次负向提交，取得新提示和未推进证据后才允许乙行升版并直发',async()=>{
  const code='UAT-CPMTEST-ISOLATED-M',target='UAT-CPMTEST-ISOLATED-N';
  const page=()=>`<main class="pageContainer_documentreversion--1">
      <span data-component-key="fileCode">${code}</span><span data-component-key="childCode">${target}</span>
      <span id="version" data-component-key="childFileVerId">original</span>
      <button data-component-key="previewMain" onclick="preview.hidden=false">正文预览</button>
      <div id="preview" hidden>已载入正文<button id="close" onclick="preview.hidden=true">关闭</button></div>
      <span id="notice" data-component-key="validationMessage">旧提示</span>
      <span id="count">0</span>
      <button data-component-key="submitRevision" onclick="submitOnce()">发起修订</button>
      <script>function submitOnce(){
        count.textContent=Number(count.textContent)+1;
        if(version.textContent==='original')setTimeout(()=>notice.textContent='请升版乙行 ${target}',100);
        else document.body.dataset.sent='yes';
      }</script></main>`;
  const {task,taskId,plan,call,service,look}=await fixture('B6','D-06',page,cfg=>{
    approved(cfg);
    cfg.browser.roles.qaReviewer={identity:'yuan2',account:'review'};
    cfg.browser.roles.reviewer=cfg.browser.roles.qaReviewer;
    cfg.recipientControls.submitNew=['notify'];
    cfg.browser.components.previewMain={readySelector:'#preview',closePreviewSelector:'#close'};
  });
  await task('cancel',{taskId});
  const {SharedSamples}=await import('../src/acceptance/scheduler.js');
  const {seedCheckpoint}=await import('../src/acceptance/state.js');
  const provision=vi.spyOn(SharedSamples.prototype,'prepare').mockImplementation(async ctx=>{
    const edit=await ctx.driver.bindEdit('S05',code);
    const values={newFileCode:code,newDocumentId:'DOC1',changeRevisionDetailId:'D1',changeRevisionRecordId:'C1',
      changeRevisionInstance:'I1',newChildNCode:target,newChildYCode:'UAT-CPMTEST-ISOLATED-Y',
      newChildYId:'Y1',newChildNId:'N1',newChildNFileVerId:'original',newChildYFileVerId:'other'};
    const summary:Parameters<typeof seedCheckpoint>[1]={targetNodeId:'S05',status:'READY',edit,created:['S05'],
      reused:[],auditCount:0,exports:Object.keys(values),timings:{probeMs:0,seedMs:0,verifyMs:0},evidence:[],
      reservedCreates:4,batches:[{nodeId:'S05',batch:'CPMTEST-ISOLATED',caseId:'S05',creates:1}]};
    ctx.update(summary);
    return {summary,values,checks:[]};
  });
  const scoped=await plan({stages:['S01','S02','S03','S04','S05','S06'],maxCreates:4});
  expect(scoped.gaps).toEqual([]);
  const key={taskId:scoped.taskId};
  look.readRaw.mockImplementation(async(_tool:string,{params}:{params:Record<string,string>})=>{
    expect(params).toMatchObject({account:'yuan1',orgId:'O',detail:'D1',code,source:'C1',sourceInstance:'I1'});
    const submitted=await service().driver.livePage('yuan1').locator('body').getAttribute('data-sent');
    if(params.locked)expect(submitted).toBe('yes');
    return {truncated:false,rows:[{detail_id:'D1',...(submitted?
      {record_id:'REV1',instance_id:'NEW1',task_id:'QA1',assignee:'yuan2'}:{})}]};
  });
  look.check.mockImplementation(async (name:string)=>{
    if(name==='revisionCorrectedLaunched')return {revisionChildYId:'RY',revisionChildNId:'RN',revisionChildYFileVerId:'changed'};
    expect(name).toBe('dms.b6.directRejected');
  });
  await task('start',{planId:scoped.planId});
  const at=await call({op:'status',...key,waitFor:'settled',detail:true});
  expect(at.current,at.results?.[0]?.reason).toBe('B6.child');
  const run=(...steps:object[])=>task('batch',{...key,runId:at.runId,role:'drafter',steps});
  const submit={action:'write',effect:'submit',operation:'尝试提交',objectId:code,flow:'revision',
    component:'submitRevision',guards:[{component:'fileCode',value:code}],recipients:[],receipt:{mode:'db',expected:'rejected'}};
  const retry={...submit,operation:'更新目标正文并复验',receipt:{mode:'db',expected:'inprocess'}};
  expect((await run({action:'open',page:'draftList'})).error).toContain('草稿专项');
  expect((await run({action:'open',page:'newdocument'})).error).toContain('只能继续');
  expect((await run(retry)).error).toContain('先观察');
  const result=await run({action:'open',page:'documentreversion'},submit);
  expect(result.error).toBeUndefined();
  expect(result.results[0].result.retained).toBe(true);
  expect(result.results[1].result).toMatchObject({receipt:{status:'rejected'},notice:'请升版乙行 '+target});
  expect(result.preparation).toMatchObject({created:1,reservedCreates:4});
  await expect(service().driver.assertClean('drafter')).rejects.toThrow('原编辑页');
  expect((await run(submit)).error).toContain('已有对应回执');
  expect((await run(retry)).error).toContain('childFileVerId');
  const live=service().driver.livePage('yuan1');
  expect(await live.locator('#count').innerText()).toBe('1');
  await live.locator('#version').evaluate(el=>el.textContent='updated');
  const correction={...retry,guards:[...retry.guards,{component:'childCode',value:target},{component:'childFileVerId',value:'updated'}]};
  const launched=await run(correction);
  expect(launched.error).toBeUndefined();
  expect(launched.results[0].result.receipt).toMatchObject({targetId:'REV1',instance:'NEW1',taskId:'QA1'});
  expect(launched.editing).toBeUndefined();
  await service().driver.assertClean('drafter');
  expect((await run(correction)).error).toContain('已有对应回执');
  expect(await live.locator('#count').innerText()).toBe('2');
  expect(provision).toHaveBeenCalledTimes(1);
  const facts={code:target,before:'N',after:'Y',old:'original',wrong:'original',otherBefore:'other',
    otherAfter:'changed',notice:'请升版乙行 '+target,advanced:false,updated:'updated',remaining:null};
  const finished=await run({action:'finish',facts,summary:'已核实乙行版本与原单回执'});
  expect(finished.error).toBeUndefined();
  expect((await call({op:'status',...key,detail:true})).results[0].status).toBe('PASSED');
  await task('cancel',key);
},35000);

it('审批节点可探测，但没有复核角色时仅阻塞 B2.switch，空收件范围仅警告',async()=>{
  const {first,start,run,task,taskId,call,service}=await fixture('B2','D-02',changePage,cfg=>{cfg.recipients=[]});
  expect(first.gaps).toMatchObject([{id:'B2.switch',gaps:expect.arrayContaining([expect.stringContaining('缺少测试角色')])}]);
  expect(first.warnings).toEqual(expect.arrayContaining(['按本批实例核实审批节点：workflow.change.nodes',
    '缺少收件范围核对：recipientControls.submitChange']));
  expect(start.branch).toBe('B2.child');
  const status=await call({op:'status',taskId,detail:true,waitFor:'settled'});
  expect(status.results[0]).toMatchObject({status:'BLOCKED',attempts:[],reason:expect.stringContaining('缺少测试角色')});
  expect(status.results[0].reason).not.toMatch(/taskMonitor|收件|通知/);
  expect(status.current).toBe('B2.child');
  expect(service().store.find('run',start.runId)).toBeUndefined();
  await expect(task('fallback',{taskId,runId:status.runId,reason:'未进入单据，改用原生浏览器进行独立验证'}))
    .rejects.toThrow('不转原生');
  expect(await task('next',{taskId})).toMatchObject({status:'NEEDS_BATCH',runId:status.runId,metrics:{fallbackCount:0}});
  await task('cancel',{taskId});
},20000);

it('只传播已实测的共同入口阻塞，入口恢复后再派发下游，不重放无关分支',async()=>{
  const {start,task,taskId,run,call,service}=await fixture('E6.2','S-02',()=>'<main></main>');
  expect(start.branch).toBe('E6.2.detail');
  const error=await run(start.runId,{action:'open',page:'recordApply'});
  expect(error.error).toMatch(/菜单|入口/);
  const done=await task('blocked',{taskId,runId:start.runId,reason:error.error});
  expect(done).toMatchObject({status:'FINISHED',branches:{BLOCKED:2},
    blockers:[{id:'E6.2.detail',affected:1,branches:['E6.2.main']}],
    activity:{executed:1,notDispatched:1}});
  expect((await call({op:'status',taskId,detail:true})).results[1]).toMatchObject({
    attempts:[],blockedBy:{branchId:start.branch,gate:'entry:dayinshenqing'}});
  await expect(task('retry',{taskId})).rejects.toThrow('可安全复测');
  await expect(task('retry',{taskId,restored:['E6.2.main']})).rejects.toThrow('可安全复测');
  const root=await task('retry',{taskId,restored:[start.branch]});
  const page=service().driver.livePage('yuan1');
  await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<main class="pageContainer_dayinshenqing--1">记录使用申请</main>'));
  expect((await run(root.runId,{action:'open',page:'dayinshenqing'})).error).toBeUndefined();
  const next=await task('blocked',{taskId,runId:root.runId,reason:'入口已恢复，缺独立批号样本'});
  expect(next).toMatchObject({branch:'E6.2.main',blockers:[{id:'E6.2.detail',affected:0,branches:[]}],
    rootBlockers:{count:1,branches:['E6.2.detail']},cascaded:{count:0,branches:[]}});
  await task('blocked',{taskId,runId:next.runId,reason:'缺独立批号样本'});
  await expect(task('retry',{taskId,restored:[start.branch]})).rejects.toThrow('可安全复测');
  expect((await call({op:'status',taskId,detail:true})).results.map((r:any)=>r.attempts.length)).toEqual([2,1]);
},30000);

it('分阶段清单只读探测先于操作组；缺样时一个上游阻塞，不重复派发或要求二次确认',async()=>{
  const {first,task,taskId,plan,call,look}=await fixture('E6.2','S-02',()=>'<main></main>');
  expect(first.seedScope).toBeUndefined();
  await task('cancel',{taskId});
  const grant={stages:['S07'],maxCreates:0};
  const scoped=await plan(grant);
  expect(scoped.seedScope).toEqual(grant);
  expect(scoped.seedTargets.map((t:any)=>t.chain.goal)).toEqual([
    {stage:'S07',variant:'inspectionRecord'},{stage:'S07',variant:'inspectionRecord'}]);
  expect(scoped.gaps).toEqual([]);
  expect(look.readRaw).not.toHaveBeenCalled();
  look.readRaw.mockResolvedValueOnce({rows:[{has_label:1}],row_count:1,truncated:false});
  await task('start',{planId:scoped.planId});
  const done=await call({op:'status',taskId:scoped.taskId,waitFor:'settled',detail:true});
  expect(done).toMatchObject({status:'FINISHED',branches:{BLOCKED:2},metrics:{batchCalls:0},
    preparation:{created:0,agreed:0},blockers:[{id:'E6.2.detail',branches:['E6.2.main']}]});
  expect(look.readRaw).toHaveBeenCalledTimes(2);
  expect(look.readRaw).toHaveBeenNthCalledWith(1,'readonly_sql',expect.objectContaining({
    params:{orgId:'O',kind:'inspectionRecord'},sql:expect.stringContaining('batch_no')}));
  expect(look.readRaw).toHaveBeenNthCalledWith(2,'readonly_sql',expect.objectContaining({
    params:expect.objectContaining({kind:'inspectionRecord'})}));
  expect(done.results[0].reason).toContain('未授权写入阶段：S01.inspectionRecord');
  expect(done.results[1].attempts).toHaveLength(0);
  const restored=['Y','N'].map(side=>({main_id:'main',main_code:'UAT-CPMTEST-REF-M',
    file_code:'UAT-CPMTEST-REF-'+side,file_version:'1',doc_id:'d'+side,
    file_id:'f'+side,file_ver_id:'v'+side,form_type:'inspectionRecord',allow_extend_edit:side}));
  look.readRaw.mockResolvedValueOnce({rows:[{has_label:1}],row_count:1,truncated:false})
    .mockResolvedValueOnce({rows:restored,row_count:2,truncated:false});
  await task('retry',{taskId:scoped.taskId,restored:['E6.2.detail']});
  await call({op:'status',taskId:scoped.taskId,waitFor:'settled'});
  const bound=await task('next',{taskId:scoped.taskId});
  expect(bound).toMatchObject({status:'NEEDS_BATCH',branch:'E6.2.detail',
    seedValues:{rmsSourceYId:'dY',rmsSourceNId:'dN',rmsSourceYType:'inspectionRecord'},
    preparation:{reused:1,created:0},metrics:{batchCalls:0}});
  await task('cancel',{taskId:scoped.taskId});
},30000);

it('批号标签未配置时，不先创建无法触发校验的页记录，也不继续派发同一前置',async()=>{
  const {task,taskId,plan,call,look,restart}=await fixture('E6.2','S-02',()=>'<main></main>');
  await task('cancel',{taskId});
  const scoped=await plan({stages:['S01','S02','S03','S04','S07'],maxCreates:2});
  expect(scoped).not.toHaveProperty('seedSettings');
  let app='';
  await restart(cfg=>{app=cfg.look.appId;cfg.look.appId='differentApp'});
  await expect(task('start',{planId:scoped.planId})).rejects.toThrow('与原计划不一致');
  expect(look.readRaw).not.toHaveBeenCalled();
  await restart(cfg=>{cfg.look.appId=app});
  look.readRaw.mockResolvedValueOnce({rows:[{has_label:0}],row_count:1,truncated:false});
  await task('start',{planId:scoped.planId});
  const result=await call({op:'status',taskId:scoped.taskId,waitFor:'settled',detail:true});
  expect(result.results[0].reason).toContain('批号字段');
  expect(result.results[1].blockedBy).toEqual({branchId:'E6.2.detail',gate:'seed:S07.inspectionRecord'});
  expect(result.preparation.created).toBe(0);
  expect(look.readRaw).toHaveBeenCalledTimes(1);
},30000);
