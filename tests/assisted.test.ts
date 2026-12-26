import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Settings } from '../src/config.js';

const dispose:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{
  for(const close of dispose.splice(0).reverse())await close();
  vi.unstubAllEnvs();vi.resetModules();
});
const identity='<span id="user">yuan1</span><span id="org">隔离演示</span><span id="orgId">O</span>';
const loginForm=`<form onsubmit="event.preventDefault();if(this.username.value==='yuan1'&&this.password.value){
  this.remove();document.getElementById('app').hidden=false}">
  <input name=username><input type=password name=password><button>登 录</button></form>`;
const codes=['CdeJBste','RdnrbHhJ','UnhVyDLx','VNki5Sut','4Em8Fp72','LKVjb5h6','wfMprIEx',
  'x3QippJQ','05ZVx0Cy','AggCsXzX','FfpapRdE','FuVIZrQG','aI0sWVQt'];
const published='f'.repeat(32);
async function fixture(item:string,rule:string,document:(url:string)=>string,configure?:(cfg:Settings)=>void,
  host:'codex'|'antigravity'='codex',login:'ready'|'automatic'|'missing'='ready'){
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
  const actions=codes.map((code,i)=>({code,plan_id:i.toString(16).repeat(32),ref_id:'ref'+i,published_design_id:published}));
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
    resolveOrgByName:vi.fn().mockResolvedValue('O'),verifyScope:vi.fn(),setOrgId:vi.fn(),check:vi.fn(),
    discover:vi.fn().mockResolvedValue({route:'changeDetail',pageId:'P',outId:'OUT',partial:false,actions:[
      {code:item==='B23'?'x3QippJQ':'CdeJBste',refId:item==='B23'?'ref7':'ref0',designId:published,partial:false,components:[
        {key:'agree',label:'同意',type:'button',event:'click',handler:'G4'},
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
  const plan=async()=>{
    const {importId}=await call({op:'import',source,checklist,manualCases});
    return call({op:'plan',suite:'acceptance',importId});
  };
  const first=await plan();
  const {taskId,planId}=first;
  const start=await task('start',{planId});
  const run=(runId:string,...steps:object[])=>task('batch',{taskId,runId,role:'drafter',steps});
  return {start,plan,task,taskId,run,look,call,register,service:()=>svc,
    restart:async()=>{await close();svc=await open()}};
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
it('首次操作组直接打开专用窗口；缺少凭据停在原组，登记后原窗续接',async()=>{
  const {start,service,run,register,task,taskId,look}=await fixture('B8','D-08',form,undefined,'codex','missing');
  const driver=service().driver;
  const open=vi.spyOn(driver,'openTestBrowser');
  expect(driver.ready('drafter').open).toBe(false);
  const discover={action:'discover',page:'changeDetail'};
  const held=await run(start.runId,discover);
  expect(held).toMatchObject({status:'NEEDS_BATCH',runId:start.runId,error:expect.stringContaining('本人'),results:[]});
  expect(driver.ready('drafter').open).toBe(true);
  expect(look.discover).not.toHaveBeenCalled();
  register();
  const next=await run(start.runId,discover);
  expect(next.error).toBeUndefined();
  expect(next.results).toHaveLength(1);
  expect(open).toHaveBeenCalledTimes(2);
  expect(await open.mock.results[1].value).toMatchObject({loggedIn:true,reused:true,autoLoginAttempted:true});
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
  vi.spyOn(service().driver,'session').mockResolvedValueOnce({identity:denied,orgId:'O',orgName:'隔离演示'});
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
  expect((await run(runId,write('saveLost','恢复-3'))).error).toContain('待核');
  expect((await run(runId,{action:'readForm',components:['counter']})).results[0].result.counter.value).toBe('1');
  recovered=true;
  await restart();
  const resumed=await task('next',{taskId});
  expect(resumed).toMatchObject({runId,next:'recover',checkpoint:{id:lost.checkpoint.id}});
  const done=await run(runId,{action:'recover'},finish);
  expect(done).toMatchObject({status:'FINISHED',last:{outcome:'PASSED'}});
},30000);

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
it('默认允许已授权节点自审，未配置接收控件和名单时可先填写意见、常规字段再同意',async()=>{
  const {start,run,task,taskId}=await fixture('B23','D-02',approvalForm,approvalConfig);
  const {runId}=start;
  expect((await run(runId,approval)).error).toContain('note');
  expect((await run(runId,{action:'fillBatch',values:{note:'已核对'}},approval)).error).toContain('opinion');
  expect((await run(runId,{...approval,node:'非授权'})).error).toContain('审批角色');
  expect((await run(runId,opinion,{...approval,taskNumber:'错误待办'})).error).toContain('已变化');
  const signed=await run(runId,opinion,approval);
  expect(signed.error).toBeUndefined();
  expect(signed.results[1].result.receipt).toBe('同意');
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
  expect((await run(start.runId,approval)).error).toContain('自审授权');
  expect((await run(start.runId,{action:'readForm',components:['decision']})).results[0].result.decision.value).toBe('待办');
  await task('cancel',{taskId});
},20000);

const entries=['new','revision','child','historyChild','historyMain','watermark'];
const actualTypes=[['batchProductionRecord','批生产记录'],['inspectionRecord','检验记录'],['batchPackagingRecord','批包装记录'],
  ['documentRecord','成册记录'],['pageRecord','页记录'],['templateRecord','模板记录'],['template','模板'],['labeling','标识']];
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
    ${show('changeDetailList','')}${click('saveChange',"changeRecordId.innerText='REC1'")}${show('changeRecordId','')}
    ${show('notify','测试组')}${click('submitChange',"submittedInstance.innerText='INST1'")}${show('submittedInstance','')}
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
it('B2 复用 T01–T04，按页面学习菜单、乱序任务列、批准规则和每次回执，核验五次真实状态',async()=>{
  const {start,run,task,taskId,call,service,look}=await fixture('B2','D-02',changePage,approved,'antigravity','automatic');
  expect(service().driver.ready('drafter').open).toBe(false);
  const open=vi.spyOn(service().driver,'openTestBrowser');
  look.check.mockImplementation(async(name:string,vars:Record<string,string>)=>{
    expect(vars.changeNewInstance).toBe('INST1');
    expect(vars.changeNewRecordId).toBe('REC1');
    if(name==='changeNewCompleted')return {newFileCode:'CONTROLLED-1',changeNewDetailId:'D1'};
    expect(name).toBe('changeNewInstance');
  });
  expect(start).toMatchObject({status:'NEEDS_BATCH',planSteps:['T01','T02','T03','T04']});
  const dispatch=await run(start.runId,{action:'runPlan'});
  expect(dispatch.status).toBe('RUNNING');
  const status=await call({op:'status',taskId,detail:true,waitFor:'settled'});
  const row=status.results.find((r:any)=>r.id==='B2.switch');
  expect(row.reason).toContain('专用执行完成');
  expect(open).toHaveBeenCalledTimes(1);
  expect(await open.mock.results[0].value).toMatchObject({
    loggedIn:true,reused:false,autoLoginAttempted:true,headless:false,background:true,readyForLogin:true});
  const batch=service().store.get<any>('run',start.runId);
  expect(batch.results.map((r:any)=>r.status)).toEqual(['PASSED','PASSED','PASSED','PASSED']);
  expect(batch.tasks.INST1).toEqual(['TK01']);
  expect(batch.receipts.map((r:any)=>r.control)).toEqual(['addChangeDetail','addChangeChild','saveChangeChild',
    'addChangeChild','saveChangeChild','saveChangeDetail','saveChange','submitChange','agree']);
  expect(batch.switchStates.map((r:any)=>[r.type,r.flag,r.visible])).toEqual([
    ['pageRecord','',true],['pageRecord','Y',true],['templateRecord','Y',true],['template','',false],['pageRecord','',true]]);
  expect(status).toMatchObject({current:'B2.child',status:'NEEDS_BATCH',metrics:{batchCalls:1}});
  expect(status.metrics.batchSteps).toBeGreaterThan(40);
  expect(service().store.find('verified-navigation')).toMatchObject({menus:{taskMonitor:'任务监控',todo:'我的待办'}});
  await task('cancel',{taskId});
},40000);

it('缺少审批节点只阻塞 B2.switch，空收件配置不单独阻塞',async()=>{
  const {start,run,task,taskId,call,service}=await fixture('B2','D-02',changePage,cfg=>{cfg.recipients=[]});
  expect((await run(start.runId,{action:'runPlan'})).status).toBe('RUNNING');
  const status=await call({op:'status',taskId,detail:true,waitFor:'settled'});
  expect(status.results[0]).toMatchObject({status:'BLOCKED',reason:expect.stringContaining('审批节点')});
  expect(status.results[0].reason).not.toMatch(/taskMonitor|收件|通知/);
  expect(status.current).toBe('B2.child');
  expect(service().store.find('run',start.runId)).toBeUndefined();
  const next=await task('fallback',{taskId,runId:status.runId,reason:'未进入单据，改用原生浏览器进行独立验证'});
  expect(next).toMatchObject({status:'NEEDS_NATIVE',metrics:{fallbackCount:1}});
  await expect(run(status.runId,{action:'picture'})).rejects.toThrow('执行方式');
  await task('cancel',{taskId});
},20000);
