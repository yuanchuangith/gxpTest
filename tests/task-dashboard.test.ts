import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';
import { TabControl } from '../src/browser/control.js';
import { dashboard } from '../src/daemon/dashboard.js';
import { taskDashboard } from '../src/daemon/task-dashboard.js';
import { ProgressHub, type Progress } from '../src/daemon/progress.js';
import type { LiveFrame } from '../src/browser/live.js';

function fixture():Progress {
  const now=Date.now(),at=(ms:number)=>new Date(now-ms).toISOString();
  const cases:Progress['cases']=[
    ['A1','变更明细可选，主文件与两条页记录已关联','PASSED'],
    ['A2','新增带值：逐行核对编号、记录类型与来源版本','PASSED'],
    ['A3','原单正式生效与版本落值','BLOCKED'],
    ['A4.children','主文件已选择，子行漏选应阻止发起','PENDING'],
    ['A5','同类记录 Y / N 属性对照','PENDING'],
    ['B1.4','模板记录与普通模板选项','FAILED'],
    ['C6.2','关联文件版本与审核人匹配','UNVERIFIED'],
    ['D4','历史文件批量导入','SKIPPED'],
    ['E4.1.copy','按原申请混合复制，保留结果不发起','PENDING'],
    ['E7.NY.same','N → Y，文件 ID 相同','PENDING']
  ].map(([id,title,status],i)=>({
    id,title,status:status as Progress['cases'][number]['status'],itemId:id.replace(/\.(children|copy|NY\.same)$/,''),
    step:i===3?7:0,total:i===3?12:0,mode:i<4?'dedicated':'native',attempts:i<4?1:0,
    reason:i===2?'文件详情返回 404，等待原单恢复后核对。':i===5?'普通模板选项未禁用。':undefined
  }));
  const id='f15e4d7c-03c9-4117-a072-af65103a53d4';
  const counts={PASSED:2,FAILED:1,BLOCKED:1,UNVERIFIED:1,SKIPPED:1,PENDING:4};
  const values=['通过','通过','阻塞','证据不足','未测','不符合','证据不足','挂起','阻塞','未测'];
  const items=cases.map((c,i)=>({id:c.itemId!,title:c.title,status:values[i],baseline:i===0?'证据不足':values[i]}));
  cases[6].itemIds=['C6.2','E4.1'];
  cases[6].byItem={'C6.2':'UNVERIFIED','E4.1':'PASSED'};
  cases[0].evidence='C:\\Users\\test\\reports\\'+id+'\\a1\\evidence.json';
  return {
    id,title:'记录类型及限制编辑功能',host:'codex',mode:'task',phase:'核对第二条页记录的漏选提示',
    status:'RUNNING',current:'A4.children',started:at(1049000),updated:at(0),seq:1,object:'核对当前草稿和两条受控页记录，确认流程未推进。',
    cases,counts,lines:[
      {at:at(180000),caseId:'A1',ms:23500,name:'已匹配两条有效记录',ok:true},
      {at:at(125000),caseId:'A2',ms:42800,name:'来源版本、记录类型和原码一致',ok:true},
      {at:at(25000),caseId:'A3',ms:4300,name:'原单详情暂不可用',ok:false}
    ],metrics:{lookMs:2100,browserMs:53000,blockedMs:850,modelCalls:4,inputTokens:1570,modelMs:2550},
    evidence:[{at:at(120000),check:'逐行核对来源',values:{detailRows:2},passed:true}],
    issues:[{caseId:'A3',status:'BLOCKED',picture:false},{caseId:'B1.4',status:'FAILED',picture:false,index:'ISS-0101'}],
    checklist:{items,totals:{通过:2,不符合:1,阻塞:2,证据不足:2,未测:2,挂起:1},
      summary:{requirements:6,scenarios:12,rules:8,actions:['aI0sWVQt','M7eIkGdT']}}
  };
}

it('异常按原因筛选，共同阻塞可双向定位，诊断不重复，复用结果不记为异常',async()=>{
  const data=fixture();
  const preview=process.env.TASK_DASHBOARD_PREVIEW;
  const blocked=data.cases[2],failed=data.cases[5],downstream=data.cases[8];
  const diagnostic={kind:'error' as const,summary:blocked.reason!,at:data.updated,path:'diagnostics/step-1.json'};
  data.checklist!.recipes={[blocked.id]:{role:'drafter',expect:'核对原单',procedure:[],calibration:[blocked.reason!,'独立设置']}};
  Object.assign(blocked,{cause:'navigation',activity:'executed',diagnostic});
  Object.assign(failed,{cause:'business',activity:'executed'});
  Object.assign(data.cases[0],{diagnostic,reused:true,activity:'reused'});
  Object.assign(data.cases[6],{cause:'evidence'});
  Object.assign(downstream,{status:'BLOCKED',reason:'前置分支未通过：A3',cause:'dependency',activity:'notDispatched',
    blockedBy:{branchId:blocked.id,gate:'branch'}});
  data.counts.BLOCKED++;data.counts.PENDING--;
  data.checklist!.breakdown={
    activity:{executed:4,dispatched:1,notDispatched:4,reused:1,report:0},
    causes:[
      {kind:'business',label:'业务不符合',count:1,branches:[failed.id]},
      {kind:'navigation',label:'页面定位',count:1,branches:[blocked.id]},
      {kind:'dependency',label:'上游阻塞',count:1,branches:[downstream.id]},
      {kind:'evidence',label:'证据不足',count:1,branches:['C6.2']}
    ],blockers:[{id:'A3',affected:1,branches:[downstream.id]}]
  };
  data.checklist!.preparation={agreed:3,returned:1,created:2,reused:1,maxCreates:4,
    current:{stage:'S03.qa',index:3,total:6},pending:'部门审核'};
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1340,height:1050}});
    await page.setContent(taskDashboard(data));
    await page.locator('#tab-issues').click();
    expect(await page.locator('.entry').count()).toBe(4);
    expect(await page.locator('.entry').first().innerText()).toContain('影响 1 个下游分支');
    expect(await page.locator('.entry').first().getByText(blocked.reason!,{exact:true}).count()).toBe(1);
    expect(await page.locator('.diagnosis p').innerText()).toBe(blocked.reason);
    const first=await page.locator('.entry').first().innerText();
    expect(first.split(blocked.reason!)).toHaveLength(2);
    expect(first).toContain('专用执行前置：独立设置');
    expect(await page.locator('#current').innerText()).toContain('同意 3 · 退回 1');
    if(preview)await page.screenshot({path:join(preview,'gxp-task-causes.png')});
    await page.locator('#causes button').filter({hasText:'页面定位'}).click();
    expect(await page.locator('.entry').count()).toBe(1);
    await page.locator('.detail .root').click();
    expect(await page.locator('.entry').innerText()).toContain('未派发');
    await page.locator('.detail .root').click();
    expect(await page.locator('.branch[aria-expanded=true]').innerText()).toContain('A3');
    await page.setViewportSize({width:393,height:852});
    await page.locator('#tab-issues').click();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
    if(preview)await page.screenshot({path:join(preview,'gxp-causes-mobile.png')});
    await page.goto('about:blank');
    await page.setContent(taskDashboard({...data,status:'FINISHED',current:undefined}));
    expect(await page.locator('#baseline').innerText()).toBe('当前结论');
    expect(await page.locator('#legend button').filter({hasText:'通过'}).locator('b').innerText()).toBe('2');
    expect(await page.locator('#current').innerText()).toContain(failed.id);
  }finally{await browser.close()}
},25000);

it('renders a safe task snapshot and handles live updates, reconnect, filters and narrow layout',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const hub=new ProgressHub();
  const dir=await mkdtemp(join(tmpdir(),'gxp-task-dashboard-'));
  const previews=process.env.TASK_DASHBOARD_PREVIEW;
  try {
    const data=fixture();
    data.lanes=[
      {id:'W1',accounts:['yuan1','yuan2'],branchId:'A4.children',step:'核对第二条页记录的漏选提示'},
      {id:'W2',accounts:['yuan3','yuan4'],branchId:'A5',step:'检查记录类型'}
    ];
    data.cases[4].mode='dedicated';
    data.cases[2].lane='W2';
    data.cases[2].diagnostic={kind:'hang',summary:'详情接口等待 20 秒，未返回响应',at:data.updated,
      path:'C:\\Users\\test\\reports\\'+data.id+'\\diagnostics\\A3-3-102.json'};
    data.issues[1].diagnostic={kind:'error',summary:'保存时模板校验失败',at:data.started,
      path:'C:\\Users\\test\\reports\\'+data.id+'\\diagnostics\\B1.4-2-103.json'};
    Object.assign(data.metrics,{activeLanes:2,parallelMs:105000,sumBranchMs:168000,speedup:1.6});
    const url=await hub.url(data);
    const page=await browser.newPage({viewport:{width:1400,height:970}});
    page.setDefaultTimeout(3200);
    const errors:string[]=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url!);
    await page.getByText('实时连接').waitFor();
    await page.locator('#current h2').waitFor();
    expect(await page.locator('#fraction').innerText()).toContain('6 / 10');
    expect(await page.locator('#parallel b').allInnerTexts()).toEqual(['2','1 分 45 秒','2 分 48 秒','1.60×']);
    expect(await page.locator('.entry.current .lane').allInnerTexts()).toEqual(['W1','W2']);
    if(previews)await page.screenshot({path:join(previews,'gxp-task.png')});
    expect(await page.locator('#baseline').innerText()).toBe('导入基线');
    await page.locator('#legend button').filter({hasText:'通过'}).click();
    expect(await page.locator('.entry').count()).toBe(1);
    expect(await page.locator('.entry').innerText()).toContain('A2');
    await page.locator('#counts button').filter({hasText:'阻塞'}).click();
    expect(await page.locator('.entry').count()).toBe(1);
    await page.locator('.branch').click();
    expect(await page.locator('.detail').innerText()).toContain('404');
    await page.locator('#tab-files').click();
    expect(await page.locator('#results a').count()).toBe(0);
    await page.getByText('复制位置').waitFor();
    await page.locator('#tab-items').click();
    const linked=page.locator('[data-key="E4.1"]');
    expect(await linked.innerText()).toContain('2 个分支 · 本次通过 1');
    await linked.locator('.branch').click();
    expect(await page.locator('.entry').count()).toBe(2);
    expect(await page.locator('[data-key="C6.2"] .pill').innerText()).toBe('通过');
    await page.locator('#reset').click();
    await page.locator('#line').selectOption('E');
    await page.locator('#filter').selectOption('PASSED');
    expect(await page.locator('.entry').count()).toBe(1);
    expect(await page.locator('.entry').innerText()).toContain('C6.2 未验证');
    await page.locator('#tab-items').click();
    await page.locator('.branch').last().click();
    expect(await page.locator('.entry').count()).toBe(1);
    await page.locator('#reset').click();
    await page.locator('#tab-issues').click();
    expect(await page.locator('.diagnosis').allInnerTexts()).toEqual([
      expect.stringMatching(/卡死诊断[\s\S]*详情接口等待 20 秒[\s\S]*A3-3-102\.json/),
      expect.stringMatching(/错误诊断[\s\S]*保存时模板校验失败[\s\S]*B1\.4-2-103\.json/)
    ]);
    if(previews)await page.screenshot({path:join(previews,'gxp-diagnostics.png')});
    const firstIssue=page.locator('.entry').first();
    await firstIssue.locator('.branch').click();
    expect(await firstIssue.locator('.detail').count()).toBe(0);
    await firstIssue.locator('.branch').click();
    await page.locator('#search').fill('ISS-0101');
    expect(await page.locator('.entry').count()).toBe(1);
    data.seq++;
    data.phase='回执核对';
    data.checklist!.warning='清单行已由其他对话修改';
    data.checklist!.pending='核查发起结果';
    hub.publish(data);
    await page.getByText('回写冲突').waitFor();
    expect(await page.locator('#search').inputValue()).toBe('ISS-0101');
    await page.locator('#tab-time').click();
    expect(await page.locator('#results').innerText()).toContain('浏览器操作');
    expect(await page.locator('#results').innerText()).toContain('阻塞等待');
    expect(await page.locator('.usage').first().locator('dd').allInnerTexts()).toEqual(['2','1 分 45 秒','2 分 48 秒','1.60×']);
    expect(await page.locator('.usage').last().locator('dd').allInnerTexts()).toEqual(['2.5 秒','4 次','1,570','未采集']);
    data.seq++;data.status='NEEDS_BATCH';data.cases[3].mode='assisted';
    data.object='已读回 3 个字段，等待下一操作组。';
    delete data.checklist!.warning;delete data.checklist!.pending;
    Object.assign(data.metrics,{batchCalls:3,batchSteps:16,mappingHits:8,fallbackCount:0,auditCount:2});
    hub.publish(data);
    await page.locator('#current').getByText('等待操作组',{exact:true}).waitFor();
    expect(await page.locator('#current').innerText()).toContain('本机 Playwright 批处理');
    expect(await page.locator('.usage').last().locator('dd').allInnerTexts()).toEqual(['3','16','8','0','2']);
    if(previews)await page.screenshot({path:join(previews,'gxp-batches.png')});
    // A sequence gap must force a fresh snapshot, without duplicating events.
    data.seq+=2;data.phase='完成原回执核对';delete data.checklist!.pending;
    data.lines.push({at:data.updated,caseId:'A4.children',ms:1100,name:'已核对原回执',ok:true});
    hub.publish(data);
    await page.getByText('已核对原回执',{exact:true}).first().waitFor();
    expect(await page.locator('.event').count()).toBe(4);
    await page.locator('#tab-issues').click();
    await page.setViewportSize({width:390,height:844});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    if(previews)await page.screenshot({path:join(previews,'gxp-task-mobile.png'),fullPage:true});

    data.cases[0].reason='</script><script>window.PWNED=1</script> token=secret-example';
    const html=taskDashboard(data);
    expect(html).not.toContain('实时只读画面');
    expect(html).not.toContain('yuan1');
    expect(html).not.toContain('secret-example');
    const report=join(dir,'index.html');
    await writeFile(report,html);
    await page.goto(pathToFileURL(report).href);
    await page.getByText('本地快照').waitFor();
    expect(await page.locator('#parallel').innerText()).toContain('1.60×');
    await page.locator('#tab-issues').click();
    expect(await page.locator('.diagnosis').first().innerText()).toContain('A3-3-102.json');
    await page.locator('#tab-files').click();
    expect(await page.getByText('打开本地证据').getAttribute('href')).toBe('./a1/evidence.json');
    expect(await page.evaluate(()=>Object.hasOwn(window,'PWNED'))).toBe(false);
    data.cases=[];data.lines=[];data.issues=[];data.evidence=[];data.current=undefined;
    data.checklist!.items=[];data.checklist!.totals={};data.counts={};
    await writeFile(report,taskDashboard(data));
    await page.reload();
    await page.getByText('暂无记录').waitFor();
    expect(errors).toEqual([]);
  } finally {hub.close();await browser.close();await rm(dir,{recursive:true,force:true});}
},18000);

it('两类看板按需开画面，认证时清屏，切账号、收起、刷新和离开立即退订',async()=>{
  const previews=process.env.TASK_DASHBOARD_PREVIEW;
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const listeners=new Map<string,(frame:LiveFrame)=>void>();
  const hub=new ProgressHub(undefined,(_id,user,send)=>{
    listeners.set(user,send);
    send({state:'idle'});
    return ()=>listeners.delete(user);
  });
  try {
    const task=fixture();
    const page=await browser.newPage({viewport:{width:1280,height:920}});
    page.setDefaultTimeout(4000);
    const active=(...accounts:string[])=>expect.poll(()=>[...listeners.keys()]).toEqual(accounts);
    const open=page.getByRole('button',{name:'开启实时画面'});
    const image=page.getByAltText('实时只读画面');
    const url=(await hub.url(task))!;
    await page.goto(url);
    await open.waitFor();
    await active();
    const jpeg=(await page.locator('#results').screenshot({type:'jpeg'})).toString('base64');
    await open.click();
    await page.getByText('等待当前账号进入业务页面').waitFor();
    await active('yuan1');
    const send=listeners.get('yuan1')!;
    send({state:'frame',jpeg});
    await image.waitFor();
    await image.evaluate(el=>(el as HTMLImageElement).decode());
    if(previews)await page.screenshot({path:join(previews,'gxp-live.png')});
    send({state:'hidden'});
    await page.getByText('登录认证中（画面已隐藏）').waitFor();
    expect(await image.getAttribute('src')).toBeNull();
    await page.getByRole('button',{name:'yuan2'}).click();
    await active('yuan2');
    send({state:'frame',jpeg}); // A delayed message from the previous account must not appear.
    await page.getByText('等待当前账号进入业务页面').waitFor();
    expect(await image.getAttribute('src')).toBeNull();
    await page.setViewportSize({width:390,height:844});
    listeners.get('yuan2')!({state:'frame',jpeg});
    await image.waitFor();
    expect(await page.evaluate(()=>document.body.scrollWidth)).toBe(390);
    if(previews)await page.screenshot({path:join(previews,'gxp-live-mobile.png')});
    await page.getByRole('button',{name:'关闭实时画面'}).click();
    await active();
    await open.click();
    await active('yuan2');
    await page.reload();
    await open.waitFor();
    await active();
    expect(await image.getAttribute('src')).toBeNull();
    const progress=(await hub.url({...task,id:'batch',mode:'dedicated',checklist:undefined}))!;
    await page.goto(progress);
    await open.click();
    await active('yuan1');
    listeners.get('yuan1')!({state:'hidden'});
    await page.getByText('登录认证中（画面已隐藏）').waitFor();
    if(previews)await page.screenshot({path:join(previews,'gxp-live-hidden.png')});
    await page.close();
    await active();
  } finally {hub.close();await browser.close()}
},20000);

it('看板从规划持续显示到认证、原生和断线，恢复查询只含原编号',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const previews=process.env.TASK_DASHBOARD_PREVIEW;
  const subscriptions=new Set<string>();
  let jpeg='';
  const hub=new ProgressHub(undefined,(_id,account,send)=>{
    subscriptions.add(account);send({state:'frame',jpeg});
    return ()=>{subscriptions.delete(account)};
  },new TabControl(()=>undefined,()=>undefined,'#user'));
  const task={...fixture(),status:'PLANNED',phase:'等待启动',current:undefined,lanes:[]};
  const plan={...task,id:'plan',planId:'plan',checklist:undefined,mode:'dedicated'};
  const promoted={...plan,id:'preview2',planId:'preview2'};
  const run={...plan,id:'batch',planId:undefined,status:'RUNNING'};
  const trace={...run,id:'trace',mode:'native',status:'OBSERVING'};
  const errors:string[]=[];
  const pages=[];
  try{
    for(const data of [task,plan,promoted,trace]){
      const page=await browser.newPage({viewport:{width:1280,height:920}});
      page.setDefaultTimeout(5000);
      page.on('pageerror',e=>errors.push(e.message));
      await page.goto((await hub.url(data))!);
      await page.locator('#browser-states strong').waitFor();
      expect(await page.locator('#viewer-toggle').isVisible()).toBe(false);
      pages.push(page);
    }
    const page=pages[0],states=page.locator('#browser-states');
    expect(await states.innerText()).toContain('计划已生成');
    expect(await pages[1].locator('#id-label').innerText()).toBe('计划标识');
    hub.attach(promoted.id,run);
    await pages[2].getByText('批次标识').waitFor();
    const active={...task,status:'RUNNING',phase:'核实起草会话',seq:task.seq+1,current:'A4.children'};
    hub.publish(active);
    const signal={role:'drafter',account:'yuan1',headless:true};
    for(const stage of ['launching','login','identity','challenge'] as const){
      hub.session(task.id,{...signal,stage});
      await states.locator('[data-stage="'+stage+'"]').waitFor();
      expect(await page.locator('#monitor').isVisible()).toBe(false);
    }
    expect(await states.innerText()).toContain('本人');
    if(previews)await page.screenshot({path:join(previews,'monitor-owner.png')});
    await page.setViewportSize({width:390,height:844});
    expect(await page.evaluate(()=>document.body.scrollWidth)).toBe(390);
    if(previews)await page.screenshot({path:join(previews,'monitor-mobile.png')});
    expect(subscriptions.size).toBe(0);
    hub.publish({...active,seq:task.seq+2,
      lanes:[{id:'W1',accounts:['yuan1'],branchId:'A4.children',step:'核对变更明细'}]});
    hub.session(task.id,{...signal,headless:false,stage:'visible'},'A4.children','W1');
    await states.getByText('W1 · yuan1').waitFor();
    await page.locator('#viewer h2').getByText('实时只读画面').waitFor();
    jpeg=(await page.screenshot({type:'jpeg'})).toString('base64');
    await page.getByRole('button',{name:'开启实时画面'}).click();
    const image=page.getByAltText('实时只读画面');
    await image.waitFor();
    expect([...subscriptions]).toEqual(['yuan1']);
    hub.session(task.id,{...signal,headless:false,stage:'challenge'},'A4.children','W1');
    await page.locator('#monitor').waitFor({state:'hidden'});
    expect(await image.getAttribute('src')).toBeNull();
    hub.publish({...active,status:'NEEDS_NATIVE',seq:task.seq+3,phase:'原生 · 核对正式版本'});
    await states.getByText('原生浏览器').waitFor();
    expect(await states.innerText()).toContain('原对话');
    expect(subscriptions.size).toBe(0);
    for(const html of [dashboard(task),taskDashboard(task)]){
      expect(html).not.toMatch(/browser-states|复制查询|浏览器状态/);
    }
    hub.close();
    const keys=[['taskId',task.id],['planId',plan.planId],['runId',run.id],['traceId',trace.id]];
    for(const [i,view] of pages.entries()){
      const query=view.locator('#reconnect code');
      await query.waitFor();
      const [key,id]=keys[i];
      expect(await query.innerText()).toBe('get_test_progress({'+key+':"'+id+'"})');
      expect(await view.getByRole('button',{name:'复制查询'}).isVisible()).toBe(true);
    }
    expect(await page.evaluate(()=>document.body.scrollWidth)).toBe(390);
    if(previews)await page.screenshot({path:join(previews,'monitor-reconnect.png')});
    // In a client without clipboard permission, the query remains selected.
    await page.context().grantPermissions([]);
    await page.getByRole('button',{name:'复制查询'}).click();
    await page.getByText('已选中，请手动复制').waitFor();
    expect(await page.evaluate(()=>getSelection()?.toString())).toBe(await page.locator('#reconnect code').innerText());
    expect(errors).toEqual([]);
  }finally{hub.close();await browser.close()}
},25000);
