import { randomUUID } from 'node:crypto';
import { mkdtemp,mkdir,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { expect,it,vi } from 'vitest';
import type { Settings } from '../src/config.js';
import type { DiagnosticScope } from '../src/storage/diagnostics.js';
import type { HealthSignal } from '../src/storage/health-events.js';
import type { HealthItem } from '../src/storage/health-types.js';

async function fixture(){
  const home=await mkdtemp(join(tmpdir(),'gxp-dashboard-health-'));
  vi.stubEnv('CPMTEST_HOME',home);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(home,'credentials.local.json'));
  const {ProgressHub}=await import('../src/daemon/progress.js');
  const {Store}=await import('../src/storage/index.js');
  const {SkillHealth}=await import('../src/storage/health.js');
  const {reportHealth}=await import('../src/storage/health-events.js');
  const environment='开发隔离环境';
  const config={environment,browser:{baseUrl:'http://127.0.0.1/',roles:{}},
    look:{orgId:'local-org',appId:'local-app',projectId:'local-project'}} as Settings;
  const store=new Store(join(home,'data'));
  const health=new SkillHealth(store,config,{historyHome:home});
  const hub=new ProgressHub(undefined,undefined,undefined,undefined,0,home);
  hub.setFleetSource(()=>({capacity:2,instances:[],leases:{held:[],waiting:[]},queue:[]}));
  hub.setHealth(health);
  const {dashboardUrl:url}=await hub.dashboard();
  const dir=join(home,'reports',environment,'sample','diagnostics');
  await mkdir(dir,{recursive:true});
  const scope:DiagnosticScope={config,dir,runId:'run-1',caseId:'B2.switch',step:3,action:'点击新增',
    role:'drafter',lane:'W1',identity:'yuan1',health:{category:'skill',page:'变更申请',control:'新增',target:'申请明细表格'}};
  function fault(summary:string,change:Partial<DiagnosticScope>={},minutes=60,path?:string){
    const current={...scope,...change,health:{...scope.health,taskId:'task-'+(change.runId??scope.runId),
      branchId:change.caseId??scope.caseId,...change.health}};
    const {runId,caseId,step,action,role,lane,identity}=current;
    const entry={at:new Date(Date.now()-minutes*60000).toISOString(),eventId:randomUUID(),kind:'error',summary,
      runId,caseId,step,action,role,lane,account:'y***'+identity!.at(-1),path,version:'0.15.0'};
    reportHealth(environment,{kind:'observation',entry,scope:current});
    return entry;
  }
  const verified=()=>reportHealth(environment,{kind:'success',began:Date.now(),scope:{...scope,runId:'run-check'}});
  const historical=(action:string)=>reportHealth(environment,{kind:'observation',entry:{
    eventId:randomUUID(),at:'2025-07-01T12:30:00.000Z',kind:'error',action,caseId:'B2.legacy',runId:'run-old',
    summary:'LocatorHistory'+'TimeoutWaitingForElement'.repeat(12)
  }});
  const close=async()=>{
    hub.close();health.close();store.close();vi.unstubAllEnvs();
    await rm(home,{recursive:true,force:true,maxRetries:3});
  };
  return {url,fault,verified,historical,dir,health,scope,report:(e:HealthSignal)=>reportHealth(environment,e),close};
}

it('技能健康只在本机应用按 ID 读取证据，修复登记拒绝伪造、陈旧、越权或敏感输入',async()=>{
  const {url,fault,health,close}=await fixture();
  try{
    fault('定位工具栏超时');
    fault('业务校验未通过',{action:'校验份数',health:{category:'business'}});
    fault('提交后回执不明',{action:'发起',health:{pending:()=>true}});
    const {items}=health.snapshot();
    const item=items.find(i=>i.action==='点击新增')!;
    const pending=items.find(i=>i.pending)!;
    const business=items.find(i=>i.category==='business')!;
    const api=url+'/health',origin=new URL(url).origin;
    const response=await fetch(url+'/fleet');
    const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const text=(await reader.read()).value;
    await reader.cancel();
    expect(text).not.toContain(item.id);
    expect(text).not.toContain('定位工具栏超时');
    for(const path of [origin+'/health',url.replace('/app/','/progress/')+'/health',api+'?task=t0',api+'/evidence',
      api+'/evidence/C%3A%5Csecret.png',api+'/evidence/'+randomUUID(),api+'/evidence/'+item.id+'?path=foo',api+'/note']){
      expect((await fetch(path)).status).toBe(404);
    }
    expect((await fetch(api,{headers:{Origin:'https://other.invalid'}})).status).toBe(404);
    expect((await fetch(api,{headers:{'Sec-Fetch-Site':'cross-site'}})).status).toBe(404);
    const proof=await fetch(api+'/evidence/'+item.evidenceId);
    expect(proof.headers.get('cache-control')).toContain('no-store');
    expect(await proof.json()).toMatchObject({id:item.evidenceId,account:'y***1',caseId:'B2.switch'});
    const headers={'Content-Type':'application/json',Origin:origin,'Sec-Fetch-Site':'same-origin'};
    const change=(i:HealthItem)=>({id:i.id,previous:i.state,seen:i.history.at(-1)!.at,state:'FIXED',note:'已按控件范围修正定位'});
    const post=async(data:object,extra:Record<string,string>={})=>
      (await fetch(api+'/note',{method:'POST',headers:{...headers,...extra},body:JSON.stringify(data)})).status;
    const valid=change(item);
    for(const extra of [{Origin:'null'},{'Content-Type':'text/plain'},{'Sec-Fetch-Site':'cross-site'}]){
      expect(await post(valid,extra)).toBe(404);
    }
    for(const data of [{state:'VERIFIED'},{state:'RECURRED'},{note:' '},{note:'a'.repeat(401)},{note:'password: fake'},
      {operator:'a'.repeat(41)},{operator:'yuan1'},{version:'0.15 release'},{version:'x'.repeat(65)},
      {verification:'a'.repeat(241)},{verification:'token: fake'},
      {note:'查看 C:\\private\\file.png'},{path:'unexpected'},{retry:true}]){
      expect(await post({...valid,...data})).toBe(422);
    }
    expect(await post({...valid,note:'a'.repeat(4097)})).toBe(413);
    expect(await post(change(pending))).toBe(422);
    expect(await post(change(business))).toBe(404);
    expect(await post({...valid,seen:'old'})).toBe(409);
    expect(await post(valid)).toBe(204);
    expect(await post(valid)).toBe(409);
    expect(health.snapshot().items.find(i=>i.id===item.id)).toMatchObject({state:'FIXED',history:[{}, {note:valid.note}]});
  }finally{await close()}
});

it('技能健康独立于任务：实测与复发、筛选、截图、修复登记、待核只读、窄屏返回',async()=>{
  const {url,fault,verified,historical,dir,health,close}=await fixture();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const first='新增明细按钮未出现，等待工具栏加载超时';
    fault(first,{},240);
    fault('电子签名已确认，未收到主单发起回执',{action:'发起流程',runId:'run-2',caseId:'S01',lane:'W2',
      identity:'yuan3',health:{page:'文件变更',target:'原单回执',control:'发起',pending:()=>true}},30);
    fault('已选模板后，下拉列表未按预期收起',{action:'选择模板',runId:'run-3',caseId:'E4.edit',
      health:{page:'记录申请',control:'模板',target:'模板名称回读'}},180);
    fault('用印申请缺少样本',{action:'查找样本',health:{category:'prerequisite'}},220);
    const repaired=health.snapshot().items.find(i=>i.summary===first)!;
    health.note(repaired.id,'FIXED','改为等待当前表格工具栏可见');
    verified();
    expect(health.snapshot().items.find(i=>i.id===repaired.id)?.state).toBe('VERIFIED');
    const sample=await browser.newPage({viewport:{width:780,height:180}});
    await sample.setContent('<body style="background:#eef3f5;font:16px system-ui;margin:25px;color:#164946">'+
      '<strong>变更申请　/　申请明细</strong><div style="background:white;padding:30px;margin-top:12px">正在加载工具栏…</div></body>');
    const image=join(dir,'error-sample.png'),packet=join(dir,'sample-1783000000000.json');
    await sample.screenshot({path:image});await sample.close();
    const entry=fault(first,{runId:'run-recur'},0,packet);
    await writeFile(packet,JSON.stringify({...entry,screenshot:image,page:{loading:true,toasts:['工具栏加载中','token: must-hide']}}));
    const view=await browser.newPage({viewport:{width:1320,height:1040}});
    await view.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
      writeText:async(text:string)=>{document.body.dataset.copied=text}
    }}));
    view.setDefaultTimeout(4500);
    const errors:string[]=[],writes:string[]=[];
    view.on('pageerror',e=>errors.push(e.message));
    view.on('request',req=>{if(req.method()!=='GET')writes.push(req.url())});
    const preview=async(name:string)=>{
      if(process.env.TASK_DASHBOARD_PREVIEW)await view.screenshot({path:join(process.env.TASK_DASHBOARD_PREVIEW,'health-'+name+'.png')});
    };
    const nav=(title:string)=>view.locator('#fleet-nav').getByRole('button',{name:title});
    const pane=view.locator('#health'),dialog=pane.getByRole('dialog'),info=pane.locator('#health-info');
    const ui=(name:string)=>pane.locator('#health-'+name);
    const detail=(name:string)=>info.getByRole('button',{name}).first();
    const closeModal=()=>dialog.getByRole('button',{name:'关闭'}).click();
    await view.goto(url);
    await view.locator('#health-recurring').getByText('1').waitFor();
    await nav('技能健康').click();
    await info.getByText('实测验证后再次发生',{exact:false}).waitFor();
    expect(await ui('count').textContent()).toBe('3 组问题');
    expect(await ui('list').locator('button').first().innerText()).toMatch(/首次[\s\S]*最近[\s\S]*上次验证通过/);
    expect(await info.innerText()).toContain('发生 2 次 · 涉及 2 个任务');
    expect(await info.innerText()).toContain('已验证');
    await preview('desktop');
    await ui('states').getByRole('button',{name:/复发/}).click();
    expect(await ui('list').locator('button').count()).toBe(1);
    await detail('查看证据').click();
    await dialog.getByRole('img',{name:'脱敏现场截图'}).waitFor();
    expect(await dialog.innerText()).not.toContain('must-hide');
    expect(await dialog.innerText()).not.toContain(dir);
    await preview('evidence');
    await closeModal();
    await rm(image);
    await detail('查看证据').click();
    await dialog.getByText(/截图已失效/).waitFor();await closeModal();
    await detail('查看复测范围').click();
    expect(await dialog.getByLabel('请求内容').inputValue()).toContain('B2.switch');
    await preview('scope');
    await dialog.getByRole('button',{name:'复制复测请求'}).click();
    await dialog.getByText('已复制请求，尚未执行。').waitFor();
    expect(await view.locator('body').getAttribute('data-copied')).toContain('B2.switch');
    await closeModal();
    await ui('reset').click();
    await ui('category').selectOption('prerequisite');
    expect(await info.getByRole('button',{name:'登记进度'}).count()).toBe(0);
    await ui('reset').click();
    for(const [key,value] of [['versions','0.15.0'],['accounts','y***3'],['lanes','W2'],['pages','文件变更'],['action','发起流程'],['time','1']]){
      await ui(key).selectOption(value);
    }
    expect(await ui('list').locator('button').count()).toBe(1);
    await detail('查看回执核对范围').click();
    expect(await dialog.getByLabel('请求内容').inputValue()).toContain('仅只读核对原单回执');
    expect(await dialog.getByRole('button',{name:'复制复测请求'}).count()).toBe(0);
    await dialog.getByRole('button',{name:'复制回执核对请求'}).click();
    await dialog.getByText('已复制请求，尚未执行。').waitFor();
    expect(await view.locator('body').getAttribute('data-copied')).toContain('不得重试');
    await closeModal();
    await detail('登记进度').click();
    expect(await ui('next').locator('option').allTextContents()).toEqual(['待排查','待修复']);
    await closeModal();
    expect(writes).toEqual([]);
    await nav('任务队列').click();
    await view.getByRole('heading',{name:'暂无任务'}).waitFor();
    await nav('任务详情').click();
    await view.locator('#ready').waitFor();
    await nav('技能健康').click();
    expect(await view.locator('#standby').isVisible()).toBe(false);
    expect(await ui('lanes').inputValue()).toBe('W2');
    await ui('reset').click();
    await view.setViewportSize({width:390,height:844});
    await preview('mobile');
    expect(await view.evaluate(()=>document.body.scrollWidth)).toBe(390);
    await ui('more').click();
    await ui('pages').selectOption('记录申请');
    await ui('list').getByRole('button',{name:/下拉列表/}).click();
    await preview('detail');
    await detail('登记进度').click();
    await ui('next').selectOption('FIXED');
    await dialog.getByLabel('修复人').fill('维护甲');
    await dialog.getByLabel('适用版本').fill('0.16.0-rc.2');
    await ui('memo').fill('改为等待当前列表收起，待实测');
    await dialog.getByLabel('验证步骤').fill('选入模板后核对列表关闭及名称回读');
    await preview('note');
    await dialog.getByRole('button',{name:'登记进度'}).click();
    await info.getByText('改为等待当前列表收起，待实测').waitFor();
    expect(writes).toEqual([url+'/health/note']);
    expect(await info.innerText()).toContain('已修待实测');
    expect(await info.innerText()).toContain('修复人 维护甲 · 适用版本 0.16.0-rc.2');
    expect(await info.innerText()).toContain('验证步骤：选入模板后核对列表关闭及名称回读');
    await ui('back').click();
    expect(await ui('pages').inputValue()).toBe('记录申请');
    await view.setViewportSize({width:320,height:720});
    expect(await view.evaluate(()=>document.body.scrollWidth)).toBe(320);
    const longAction='locator.'+'veryLongSelector'.repeat(7);
    historical(longAction);
    await ui('reset').click();
    await ui('refresh').click();
    await ui('list').getByText(/LocatorHistory/).waitFor();
    await ui('action').selectOption(longAction);
    expect(await view.evaluate(()=>document.body.scrollWidth)).toBe(320);
    await ui('list').getByRole('button',{name:/LocatorHistory/}).click();
    await info.getByText(/历史记录/).waitFor();
    expect(await view.evaluate(()=>document.body.scrollWidth)).toBe(320);
    await detail('查看证据').click();
    await dialog.getByText(/LocatorHistory/).waitFor();
    expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await closeModal();
    await nav('实例监控').click();
    await view.getByRole('heading',{name:'等待专用浏览器'}).waitFor();
    expect(errors).toEqual([]);
  }finally{await browser.close();await close()}
},20000);

it('慢操作预警独立于故障：按证据查看恢复、历史预警、转超时的状态',async()=>{
  const {url,report,scope,close}=await fixture();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const id=randomUUID(),legacy=randomUUID();
    report({kind:'observation',entry:{kind:'hang',at:'2025-07-01T12:30:00Z',eventId:legacy,runId:'run-previous',
      caseId:'S01',step:2,action:'Look:读取原单',summary:'Look 调用无进展，等待超时中止'}});
    report({kind:'observation',entry:{kind:'hang',at:new Date(Date.now()-8000).toISOString(),eventId:id,
      runId:scope.runId,caseId:scope.caseId,step:scope.step,action:scope.action,summary:'变更页面等待工具栏加载'},
      scope:{...scope,health:{...scope.health,taskId:'task-current'}}});
    const view=await browser.newPage({viewport:{width:1240,height:880}});
    const writes:string[]=[];
    view.on('request',req=>{if(req.method()!=='GET')writes.push(req.url())});
    view.setDefaultTimeout(4000);
    const preview=async(name:string)=>{
      if(process.env.TASK_DASHBOARD_PREVIEW)await view.screenshot({path:join(process.env.TASK_DASHBOARD_PREVIEW,'health-warnings-'+name+'.png')});
    };
    await view.goto(url);
    await view.locator('#fleet-nav').getByRole('button',{name:'技能健康'}).click();
    const pane=view.locator('#health'),warnings=pane.getByRole('region',{name:'慢操作预警'});
    const toggle=pane.getByRole('button',{name:/慢操作预警/});
    const refresh=pane.getByRole('button',{name:'刷新'});
    await toggle.getByText('慢操作预警 2').waitFor();
    await toggle.click();
    const current=warnings.getByRole('article').filter({hasText:'task-current'});
    const old=warnings.getByRole('article').filter({hasText:'run-previous'});
    expect(await current.innerText()).toContain('仅预警');
    expect(await old.innerText()).toContain('耗时未记录');
    report({kind:'recovered',id,elapsedMs:12650});
    await refresh.click();
    await current.getByText('已恢复').waitFor();
    expect(await current.innerText()).toMatch(/B2\.switch.*步骤 3[\s\S]*run-1[\s\S]*耗时 12\.65 秒[\s\S]*恢复 \d{4}/);
    expect(await warnings.innerText()).not.toMatch(/已验证|登记进度|复测/);
    expect(await pane.locator('#health-empty').innerText()).toContain('暂无故障记录');
    await preview('desktop');
    await current.getByRole('button',{name:'查看证据'}).click();
    const dialog=pane.getByRole('dialog');
    await dialog.getByText('变更页面等待工具栏加载').waitFor();
    expect(await dialog.innerText()).toContain('12650 ms');
    expect(await dialog.innerText()).not.toMatch(/已验证|实测验证/);
    await dialog.getByRole('button',{name:'关闭'}).click();
    await view.setViewportSize({width:390,height:844});
    await preview('mobile');
    expect(await view.evaluate(()=>document.body.scrollWidth)).toBe(390);
    expect(await old.innerText()).toContain('仅预警');
    report({kind:'timeout',id:legacy});
    await refresh.click();
    await pane.getByText('慢操作预警 1').waitFor();
    expect(await warnings.getByRole('article').count()).toBe(1);
    expect(await pane.locator('#health-count').textContent()).toBe('1 组问题');
    await toggle.click();
    expect(await warnings.isVisible()).toBe(false);
    expect(writes).toEqual([]);
  }finally{await browser.close();await close()}
},15000);
