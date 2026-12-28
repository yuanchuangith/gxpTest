import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, type Page } from 'playwright';
import { expect, it } from 'vitest';
import { BrowserDriver } from '../src/browser/index.js';
import { followMenu,withRecordCopy } from '../src/browser/menu.js';
import { navigatePage } from '../src/browser/navigation.js';
import { Component } from '../src/adapters/component.js';
import { legacyList, MissingTarget } from '../src/adapters/dom.js';
import { tableAction } from '../src/adapters/business.js';
import { collectChoices } from '../src/adapters/options.js';
import { menuEntry } from '../src/map/menu.js';
import { loadConfig, root } from '../src/config.js';
import { Store } from '../src/storage/index.js';
import { IssueLog } from '../src/storage/issues.js';
import type { LookClient } from '../src/integrations/index.js';
import { Learning } from '../src/map/learning.js';
import { taskPage } from '../src/acceptance/task-page.js';
import { learningScope, type Runtime } from '../src/acceptance/dedicated.js';
import type { Current, TaskState } from '../src/acceptance/state.js';

const html=`<!doctype html><meta charset="UTF-8">
<span id="user">yuan1</span><span id="org">测试机构</span>
<div class="pageContainer_top"><a onclick="list.hidden=false">文件</a>
  <a onclick="records.hidden=false">记录</a></div>
<aside class="pageContainer_left">
  <span id="list" hidden onclick="effective.hidden=false">已生效文件</span>
  <span id="records" hidden onclick="info.hidden=false">记录配置</span>
  <span id="info" hidden onclick="target.hidden=false">记录申请信息</span>
</aside>
<section id="effective" hidden class="pageContainer_yishengxiaowenjian--list">
  <button onclick="detail.hidden=false">修 订</button>
  <form><button onclick="wrong()">新增</button></form>
</section>
<section hidden id="detail" class="area pageContainer_documentreversion--current">
  <div class="ant-form-item"><label>用途</label><input controlid="PurposeInput"></div>
</section>
<section hidden id="target" class="pageContainer_jilushenqingxinxi">申请信息</section>
<section class="pageContainer_documentreversionExtra"><button onclick="wrong()">修订</button></section>
<form><button type="button" role="menuitem" data-component-key="submit" onclick="wrong()">发起</button></form>
<script>
  let scans=0;
  const query=document.querySelectorAll.bind(document);
  document.querySelectorAll=selector=>{
    if(selector==='[data-component-key],[controlid]')scans++;
    return query(selector);
  };
  function wrong(){document.body.dataset.wrong='yes'}
</script>`;

it('按核实路径打开 DMS / RMS，隔离身份与发布版，复跑精确探测，失效只清一条',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'gxp-menu-'));
  const store=new Store(dir);
  const server=createServer((_,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');res.end(html)});
  await new Promise<void>(ready=>server.listen(0,'127.0.0.1',ready));
  const address=server.address();
  if(!address||typeof address==='string')throw Error('测试服务未启动');
  const origin='http://127.0.0.1:'+address.port;
  const role='drafter',identity='yuan1',orgId='O',orgName='测试机构';
  const config=loadConfig(join(root,'config/environments.example.json'));
  Object.assign(config.look,{projectId:'project',appId:'app',orgId});
  Object.assign(config.browser,{baseUrl:origin,allowedOrigins:[origin],roles:{drafter:{identity,account:'draft'}},
    identitySelector:'#user',orgSelector:'#org',orgName,timeoutMs:1300,headless:true,
    components:{purpose:{label:'用途'}},pages:{home:'/'}});
  config.navigation={};
  const context={identity,role,orgId,orgName,origin};
  const state:Partial<TaskState>={environment:config.environment,host:'codex',identities:{drafter:context},metrics:{}};
  const t=state as TaskState;
  const pin={code:'Doc',designId:'published',refId:'ref',evidence:'published_baseline',data:'v1',csharp:'v1'};
  const c:Current={context,id:'B1.entry',runId:'first',pins:[pin],receipts:[]};
  const browser=new BrowserDriver({...config.browser,profileDir:join(dir,'profiles')});
  const metadata:Pick<LookClient,'discover'>={
    discover:async route=>({route,pageId:'id',outId:'out',partial:false,source:'published_hints',
      actions:[{...pin,name:'Doc',partial:false,publicActions:[],components:[{
        key:'PurposeInput',type:'input',label:'用途',group:'G',node:'N',event:undefined,handler:undefined
      }]}]})
  };
  const runtime:Runtime={browser:()=>browser,config,store,issues:new IssueLog(store),
    look:async()=>metadata as LookClient};
  const learner=new Learning(store);
  const scope=learningScope(config,t,c,'assisted',role);
  const route='documentreversion';
  const menu=learner.menu(scope,'dms',route)!;
  const home=()=>browser.execute(role,{action:'open',component:'home'});
  try{
    await browser.login(role,true,true);
    await browser.session(role);
    const page=browser.livePage(identity);
    if(!page||page==='hidden')throw Error('未绑定隔离页面');
    const open=async()=>{
      const task=taskPage(runtime,t,c,role);
      await task.open(route);
      await task.locate([{action:'fill',component:'purpose'}]);
      await task.driver.execute(role,{action:'fill',component:'purpose',value:'测试用途'});
      await task.learn();
    };
    await open();
    expect(menu.path?.map(s=>s.label)).toEqual(['文件','已生效文件','修订']);
    expect(await page.evaluate('scans')).toBe(1);
    expect(learner.bindings(scope).purpose.selector).toBe('[controlid="PurposeInput"]');
    expect(JSON.stringify(learner.list(scope))).not.toContain('测试用途');
    await home();
    c.runId='second';
    await open();
    expect(t.metrics.mappingHits).toBe(2);
    expect(await page.evaluate('scans')).toBe(0);
    for(const change of [{identity:'yuan2'},{orgId:'other'},{environment:'other'},
      {publications:[{...pin,designId:'updated'}]}]){
      const other={...scope,...change};
      expect(learner.menu(other,'dms',route)?.path).toBeUndefined();
      expect(learner.bindings(other)).toEqual({});
    }
    await home();
    const rms='recordApplicationInfo';
    const info=taskPage(runtime,t,c,role);
    await info.open(rms);
    expect((await info.discover(rms)).page).toBe(rms);
    const recordMenu=learner.menu(scope,'rms',rms)!;
    expect(recordMenu.path?.map(s=>s.label)).toEqual(['记录','记录配置','记录申请信息']);
    await home();
    await page.locator('#detail').evaluate(n=>n.setAttribute('class','pageContainer_documentreversionExtra'));
    await expect(browser.openMenu(role,route,undefined,'dms',menu)).rejects.toThrow('目标页面');
    expect(menu.path).toBeUndefined();
    expect(recordMenu.path).toHaveLength(3);
    await expect(browser.openMenu(role,'submit','发起')).rejects.toThrow('业务区');
    await expect(browser.openMenu(role,'newdocument')).rejects.toThrow('菜单入口');
    expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
    await page.locator('body').evaluate(n=>n.setAttribute('data-unsaved','true'));
    await expect(browser.openMenu(role,rms)).rejects.toThrow('草稿');
  }finally{
    await browser.close();store.close();server.close();
    await rm(dir,{recursive:true,force:true});
  }
},25000);

async function menuPage(run:(page:Page,open:(key:string,title?:string,hash?:string)=>Promise<string>)=>Promise<void>){
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const server=createServer((_,res)=>res.end('<!doctype html>'));
  try{
    await new Promise<void>(ready=>server.listen(0,'127.0.0.1',ready));
    const address=server.address();
    if(!address||typeof address==='string')throw Error('测试服务未启动');
    const origin='http://127.0.0.1:'+address.port;
    const page=await browser.newPage();
    await page.goto(origin);
    const check=(url:string)=>expect(new URL(url).origin).toBe(origin);
    const open=(key:string,title?:string,hash?:string)=>followMenu(page,key,menuEntry(key),title,1200,
      check,async()=>check(page.url()),undefined,undefined,hash);
    await run(page,open);
  }finally{
    await browser.close();server.close();
  }
}

it('B1.1 / E8：页面外层 form 和布局表不拦截真实菜单；新增只取父页工具栏，不取同名数据行',()=>menuPage(async(page,open)=>{
  await page.setContent(`<form><table><tr><td>
    <nav class="ant-menu"><a onclick="options.hidden=false">记录</a></nav>
    <div hidden id="options" class="edocMenu-collMenuHeader" onclick="info.hidden=false">记录配置</div>
    <a hidden id="info" class="edocMenu-popoverItem" onclick="list.hidden=false">记录申请信息</a>
    <section hidden id="list" class="pageContainer_jilushenqingxinxi--list">
      <table><tbody class="ant-table-tbody"><tr><td>
        <button type="button" onclick="document.body.dataset.bad=1">新增</button>
      </td></tr></tbody></table>
      <button type="button" onclick="detail.hidden=false"><span>新 增</span></button>
    </section>
    <section hidden id="detail" class="pageContainer_jilushenqingxinxixinzeng">明细</section>
  </td></tr></table></form>`);
  expect(await open('recordApplicationInfo')).toBe('记录申请信息');
  expect(await open('jilushenqingxinxixinzeng')).toBe('新 增');
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
  await page.setContent(`<form><table><tr><td>
    <a role="menuitem" data-form-navigation-address="jiludayin">记录打印</a>
  </td></tr></table></form><script>
    document.querySelector('a').onclick=()=>{
      const printing=document.createElement('section');
      printing.className='pageContainer_jiludayin';
      printing.textContent='打印';
      document.body.append(printing);
    };
  </script>`);
  expect(await open('jiludayin')).toBe('记录打印');
}),18000);

it('记录台账切换至记录配置时，折叠组内仍有尺寸的菜单项必须先展开再点',()=>menuPage(async(page,open)=>{
  await page.setContent(`<div class="pageContainer_top"><span>记录</span></div>
    <div class="pageContainer_left">
      <p class="edocMenu-collMenuHeader" onclick="group.style.height='auto'">记录配置</p>
      <div id="group" style="height:0;overflow:hidden">
        <p class="edocMenu-normalItem" data-form-navigation-address="jilushenqingxinxi"
           onclick="list.hidden=false">记录申请信息</p>
      </div>
      <div style="height:60px" onclick="document.body.dataset.bad=1">记录台账</div>
    </div>
    <section id="list" class="pageContainer_jilushenqingxinxi--list" hidden>列表</section>`);
  expect(await open('recordApplicationInfo','记录申请信息')).toBe('记录申请信息');
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
  await page.setContent(`<div class="pageContainer_top"><span>记录</span></div>
    <div class="pageContainer_left">
      <p class="edocMenu-collMenuHeader" aria-expanded="true" onclick="document.body.dataset.bad=1;child.hidden=true">记录配置</p>
      <p id="child" class="edocMenu-normalItem" onclick="list.hidden=false">水印策略</p></div>
    <section id="list" class="pageContainer_shuiyincelveliebiao--view" hidden>水印策略列表</section>`);
  expect(await open('watermark')).toBe('水印策略');
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
}));

it('记录切回文件时只展开本侧文件列表一次，已展开或扁平时直达已生效文件和全部子入口',()=>menuPage(async(page,open)=>{
  const shell=(mode:'collapsed'|'open'|'flat'|'duplicate')=>`
    <div class="pageContainer_top"><a onclick="requestAnimationFrame(()=>{files.hidden=false})">文件</a><a>记录</a></div>
    <aside class="pageContainer_left--v2">
      <div id="files" hidden>
        <div class="edocMenu-collMenuHeader">流程审批</div>
        ${mode==='flat'?'':`<div class="edocMenu-collMenuHeader"
          onclick="track('展开');group.style.height=group.style.height==='0px'?'auto':'0px'"><span>文件列表</span></div>`}
        ${mode==='duplicate'?'<div class="edocMenu-collMenuHeader" onclick="wrong()">文件列表</div>':''}
        <div id="group" style="overflow:hidden;height:${mode==='collapsed'||mode==='duplicate'?'0':'auto'}">
          <p class="edocMenu-normalItem" onclick="track('列表');effective.hidden=false">已生效文件</p>
        </div>
        <div class="edocMenu-collMenuHeader" onclick="wrong()" style="height:60px">模板记录管理</div>
      </div>
    </aside>
    <main class="pageContainer_dayinshenqing" onclick="wrong()">
      <a role="menuitem">文件列表</a><a role="menuitem">已生效文件</a>原申请记录
    </main>
    <section id="effective" hidden class="pageContainer_yishengxiaowenjian">
      <button onclick="revision.hidden=false">修订</button><button onclick="createDoc.hidden=false">新增</button>
      <button onclick="reissue.hidden=false">分发信息调整</button><button onclick="changes.hidden=false">变更</button>
    </section>
    <section id="revision" hidden class="pageContainer_documentreversion">修订</section>
    <section id="createDoc" hidden class="pageContainer_newdocument">新增</section>
    <section id="reissue" hidden class="pageContainer_wenjianbufaliucheng">调整</section>
    <section id="changes" hidden class="pageContainer_wenjianbiangengliucheng">
      <button onclick="detail.hidden=false">新增</button>
    </section>
    <section id="detail" hidden class="pageContainer_xinzengwenjianbiangeng">明细</section>
    <output></output><script>
      function track(t){document.querySelector('output').textContent+=t}
      function wrong(){document.body.dataset.wrong='yes'}
    </script>`;
  await page.setContent(shell('collapsed'));
  expect(await open('documentreversion','文件修订流程')).toBe('修订');
  expect(await open('newdocument')).toBe('新增');
  expect(await open('fileReissue')).toBe('分发信息调整');
  expect(await open('wenjianbiangengliucheng')).toBe('变更');
  expect(await open('xinzengwenjianbiangeng')).toBe('新增');
  expect(await page.locator('output').textContent()).toBe('展开列表');
  expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
  for(const mode of ['open','flat'] as const){
    await page.setContent(shell(mode));
    expect(await open('yishengxiaowenjian','已生效文件')).toBe('已生效文件');
    expect(await page.locator('output').textContent()).toBe('列表');
    expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
  }
  await page.setContent(shell('duplicate'));
  await expect(open('documentreversion')).rejects.toThrow('菜单入口不唯一');
  expect(await page.locator('output').textContent()).toBe('');
  expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
  await page.setContent(shell('open'));
  await page.locator('#group').evaluate(group=>group.append(group.firstElementChild!.cloneNode(true)));
  await expect(open('documentreversion')).rejects.toThrow('菜单入口不唯一');
  expect(await page.locator('output').textContent()).toBe('');
  expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
}),20000);

const workbenchRoutes=[
  ['wenjianbiangengliucheng','文件变更'],['newdocument','文件新增'],['documentreversion','文件修订']
] as const;
function workbenchPage(options:{tab?:boolean;expanded?:boolean;effective?:boolean;dirty?:boolean;modal?:boolean;
  duplicate?:boolean;missing?:boolean;external?:boolean;noPanel?:boolean;wrongTarget?:boolean}={}){
  const tile=(route:string,label:string)=>`<div role="menuitem" data-component-key="${route}" onclick="track('${label}');${options.wrongTarget?'':'show(\''+route+'\')'}"><span>${label}</span></div>`;
  const revision=tile('documentreversion','文件修订');
  return `<div class="pageContainer_top"><span onclick="wrong()">工作台</span><span>文件</span></div>
    <div class="pageContainer_left">
      <div class="edocMenu-collMenuHeader" onclick="group.hidden=!group.hidden;track('展开')">文件列表</div>
      <div id="group" ${options.expanded?'':'hidden'}>
        <p class="edocMenu-normalItem" onclick="wrong()">待执行文件</p>
        ${options.effective?'<p onclick="effective.hidden=false;track(\'列表\')">已生效文件</p>':''}
      </div>
    </div>
    <div role="tab" onclick="desk.hidden=false;track('工作台')"><span>工作台</span></div>
    <section id="desk" ${options.tab?'hidden class="pageContainer_workbench--1"':''}>
      <div>管理组件</div><div>待办事项</div>
      <aside><h3>快捷入口</h3><div>
        ${options.noPanel?'':workbenchRoutes.slice(0,2).map(([route,label])=>tile(route,label)).join('')}
        ${options.missing||options.noPanel?'':options.external?'<a href="/other-app" onclick="wrong()">文件修订</a>':revision}
        ${options.duplicate?revision:''}
        <span onclick="wrong()">变更申请</span>
      </div></aside>
      <div onclick="wrong()">文件修订</div>
    </section>
    <section id="effective" hidden class="pageContainer_yishengxiaowenjian">
      <button onclick="show('documentreversion');track('修订')">修订</button>
    </section>
    ${options.dirty?'<b data-dirty="true">草稿</b>':''}
    ${options.modal?'<div class="ant-modal">待核弹窗</div>':''}
    <output></output><script>
      function track(t){document.querySelector('output').textContent+=t+';'}
      function wrong(){document.body.dataset.wrong='yes'}
      function show(route){const s=document.createElement('section');s.className='pageContainer_'+route;s.textContent='表单';document.body.append(s)}
    </script>`;
}

it('已生效文件优先，缺少列表权限时仅从真实工作台的独立快捷入口打开变更、新增或修订',()=>menuPage(async(page,open)=>{
  await page.setContent(workbenchPage({effective:true}));
  expect(await open('documentreversion')).toBe('修订');
  expect(await page.locator('output').textContent()).toBe('展开;列表;修订;');
  for(const [route,label] of workbenchRoutes){
    const tab=route==='newdocument',expanded=route==='documentreversion';
    await page.setContent(workbenchPage({tab,expanded}));
    expect(await open(route)).toBe(label);
    expect(await page.locator('output').textContent()).toBe((expanded?'':'展开;')+(tab?'工作台;':'')+label+';');
    expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
  }
}),22000);

it('工作台在 InBiz 表单外壳内按可见分组识别嵌套中文，缺少地标或混入控件时指出具体原因',()=>menuPage(async(page,open)=>{
  const desk='<form>'+workbenchPage({expanded:true})
    .replace('<div>管理组件</div>','<button type="button">进入<b>管 理</b> 组 件设置</button>')
    .replace('<div>待办事项</div>','<div><b>待办</b> 事项（全部）</div>')
    .replace('<h3>快捷入口</h3>','<h3><b>快 捷</b> 入 口</h3><input type="hidden"><div hidden>文件修订</div>')
    .replace(/<span>文件(..)<\/span>/g,'<input type="hidden"><span><b>文 件</b> $1</span>')+'</form>';
  await page.setContent(desk);
  expect(await open('documentreversion')).toBe('文件修订');
  expect(await page.locator('output').textContent()).toBe('文件修订;');
  expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
  for(const [html,reason] of [
    [desk.replace('<button type="button">','<button hidden type="button">'),'未找到可见的「管理组件」'],
    [desk.replace('待办','其他'),'未找到可见的「待办事项」'],
    [desk.replace('<input type="hidden">','<input>'),'编辑区'],
    [desk.replace('变更申请','文件新增'),'唯一可见的「文件新增」']
  ]){
    await page.setContent(html);
    await expect(open('documentreversion')).rejects.toThrow(reason);
    expect(await page.locator('output').textContent()).toBe('');
    expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
  }
}),19000);

it('工作台权限降级拒绝重名、跨应用、弹窗和草稿；目标未挂载也不重复点击',()=>menuPage(async(page,open)=>{
  for(const [options,message] of [
    [{duplicate:true},'唯一可见'],[{missing:true},'唯一可见'],[{external:true},'当前应用'],
    [{dirty:true},'未保存'],[{modal:true},'弹窗'],[{wrongTarget:true},'不重复打开'],
    [{tab:true,noPanel:true},'未确认工作台独立快捷入口']
  ] as const){
    await page.setContent(workbenchPage(options));
    await expect(open('documentreversion')).rejects.toThrow(message);
    expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
    const actions=await page.locator('output').textContent();
    expect(actions?.match(/文件修订/g)?.length??0).toBe('wrongTarget' in options?1:0);
  }
}),25000);

it('申请记录表头用 Radio.Button 打开记录使用申请，不点击普通单选框和列表数据行',()=>menuPage(async(page,open)=>{
  const choice=(action:string)=>'<label class="ant-radio-button-wrapper" onclick="'+action+'">'+
    '<input class="ant-radio-button-input" type="radio"><span>记录使用申请</span></label>';
  const wrong=choice('document.body.dataset.bad=1');
  await page.setContent(`<section class="pageContainer_shenqingjilu--1"><form>${wrong}
    <div class="GxpSmartTables"><div class="SmartTablesHeader"><div class="buttonsDiv">
      ${choice('detail.hidden=false')}</div></div><div class="TableBody">${wrong}</div></div>
    </form></section><section id="detail" hidden class="pageContainer_dayinshenqing">申请理由</section>`);
  expect(await open('dayinshenqing')).toBe('记录使用申请');
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
}),12000);

it('旧 DMS 校准可用表头 Radio.Button；仅点击前缺入口时查地图，不重放已打开的表单',()=>menuPage(async(page,open)=>{
  const config=loadConfig(join(root,'config/environments.example.json'));
  config.browser.timeoutMs=180;
  config.browser.components.openNew.scope=legacyList;
  const radio='<label class="ant-radio-button-wrapper"><input type="radio" class="ant-radio-button-input">新增</label>';
  await page.setContent(`<main class="pageContainer_yishengxiaowenjian--1">${radio}
    <form class="GxpSmartTables"><div class="SmartTablesHeader"><div class="buttonsDiv">${radio}</div></div>
    <div class="TableBody">${radio}</div></form></main>
    <section hidden id="draft" class="pageContainer_newdocument">新建</section><output></output>
    <script>document.querySelector('.buttonsDiv label').onclick=e=>{
      if(!e.detail)return;document.querySelector('output').textContent+='新增';draft.hidden=false;
    }</script>`);
  const driver={execute:async(_:string,step:{component:string;action:string})=>{
    const component=await Component.resolve(page,step.component,config.browser,()=>{});
    if(step.action==='wait')await component.target();
    else await component.interact({action:'click',component:step.component},async()=>{});
  }};
  let maps=0;
  const run=()=>navigatePage(driver,config,'drafter','newdocument',{mapped:()=>{maps++;return open('newdocument')}});
  config.navigation.newdocument=[{action:'click',component:'openNew'},{action:'wait',component:'missing'}];
  await expect(run()).rejects.toThrow('组件未定位');
  expect(maps).toBe(0);
  expect(await page.locator('output').innerText()).toBe('新增');
  await page.locator('#draft').evaluate(el=>el.setAttribute('hidden',''));
  config.browser.components.openNew.scope='.obsolete';
  await run();
  expect(maps).toBe(1);
  expect(await page.locator('output').innerText()).toBe('新增新增');
  await page.setContent('<div class="obsolete">列表甲</div><div class="obsolete">列表乙</div>');
  await expect(run()).rejects.toThrow('不唯一');
  expect(maps).toBe(1);
  const failedIdentity={execute:async()=>{throw new MissingTarget('未找到身份标识')}};
  await expect(navigatePage(failedIdentity,config,'drafter','newdocument',{mapped:async()=>{maps++}}))
    .rejects.toThrow('身份标识');
  expect(maps).toBe(1);
}),15000);

it('折叠的修订只查父列表本次展开的菜单，拒绝原有浮层、错误归属与同名行按钮',()=>menuPage(async(page,open)=>{
  const setup=(id:string,prior=false)=>page.setContent(`<main class="pageContainer_yishengxiaowenjian">
    <form class="GxpSmartTables"><div class="SmartTablesHeader"><div class="right"><div class="buttonsDiv"></div>
    <button type="button" aria-controls="${id}" onclick="panel.hidden=false"><span class="anticon-unordered-list"> </span></button>
    </div></div><div class="TableBody"><button type="button" onclick="document.body.dataset.bad=1">修订</button></div></form>
    </main><aside class="ant-popover" id="panel" ${prior?'':'hidden'}>
    <a role="menuitem" onclick="detail.hidden=false">修订</a></aside>
    <div id="other">其他菜单</div><div hidden class="pageContainer_documentreversion" id="detail">修订详情</div>`);
  await setup('panel');
  expect(await open('documentreversion')).toBe('修订');
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
  await setup('other');
  await expect(open('documentreversion')).rejects.toThrow('浮层归属');
  expect(await page.locator('#detail').isHidden()).toBe(true);
  await setup('panel',true);
  await expect(open('documentreversion')).rejects.toThrow('未找到本次列表更多菜单入口');
  expect(await page.locator('#detail').isHidden()).toBe(true);
  await expect(open('dayinshenqing_jiluwenjian')).rejects.toThrow('唯一定位数据行');
  await expect(open('lishixinzengliucheng')).rejects.toThrow('待标定');
}),15000);

it('多层 InBiz 容器和 form 内的已生效文件只取表头新增与折叠修订',()=>menuPage(async(page,open)=>{
  await page.setContent(`<section class="pageContainer_shell"><main class="pageContainer_yishengxiaowenjian--1">
    <form class="GxpSmartTables"><div class="pageContainer_inner--2"><div class="SmartTablesHeader">
      <div class="right"><div class="buttonsDiv">
        <button type="button" onclick="draft.hidden=false">新 增</button>
      </div><button type="button" onclick="panel.hidden=false"><i data-icon="more"></i>更多</button></div>
    </div></div><div class="TableBody"><button type="button" onclick="document.body.dataset.bad=1">新增</button></div>
    <aside hidden class="ant-popover" id="panel"><button type="button" onclick="edit.hidden=false">修 订</button></aside>
    </form></main></section>
    <section id="draft" hidden class="pageContainer_newdocument">新建</section>
    <section id="edit" hidden class="pageContainer_documentreversion">修订</section>`);
  const config=loadConfig(join(root,'config/environments.example.json'));
  config.browser.components.openNew.scope=legacyList;
  const button=await Component.resolve(page,'openNew',config.browser,()=>{});
  expect(await (await button.target()).textContent()).toBe('新 增');
  expect(await open('newdocument')).toBe('新 增');
  expect(await open('documentreversion')).toBe('修 订');
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
}),12000);

it('申请记录 portal 支持 body 和共用布局外壳，拒绝其他业务页和明确冲突的归属',()=>menuPage(async(page,open)=>{
  const setup=(mount:string,aria='')=>page.setContent(`<main class="pageContainer_layout--0" id="layout">
    <article class="pageContainer_shenqingjilu"><form class="GxpSmartTables"><div class="SmartTablesHeader">
      <div class="right"><button type="button" ${aria} onclick="panel.hidden=false"><i class="anticon-more"></i>更多</button></div>
    </div></form></article><div id="other" class="pageContainer_yishengxiaowenjian">其他页</div></main>
    <aside hidden class="ant-dropdown" id="panel"><div class="ant-dropdown-menu-item" id="open" onclick="detail.hidden=false">
      记录使用申请</div><button type="button" onclick="document.body.dataset.bad=1">复制</button></aside>
    <section class="pageContainer_dayinshenqing" id="detail" hidden>申请理由</section>
    <script>document.querySelector('${mount}').append(panel)</script>`);
  for(const [mount,aria] of [['body',''],['#layout','aria-owns="open"'],['#layout','aria-describedby="missing"']]){
    await setup(mount,aria);
    expect(await open('dayinshenqing')).toBe('记录使用申请');
    expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
  }
  await setup('#other','aria-controls="panel"');
  await expect(open('dayinshenqing')).rejects.toThrow('浮层不属于当前列表');
  expect(await page.locator('#detail').isHidden()).toBe(true);
  await setup('body','aria-owns="other"');
  await expect(open('dayinshenqing')).rejects.toThrow('浮层归属不符');
  expect(await page.locator('#detail').isHidden()).toBe(true);
}),12000);

it('只从本次新增浮层取目标；复制仅交给写入回调，不接管常驻同名按钮',()=>menuPage(async(page,open)=>{
  const setup=()=>page.setContent(`<article class="pageContainer_shenqingjilu"><form class="GxpSmartTables">
    <div class="SmartTablesHeader"><div class="right"><div class="buttonsDiv"></div>
      <button type="button" onclick="setTimeout(()=>panel.hidden=!panel.hidden,40)"><i class="anticon-more"></i>更多</button>
    </div></div><aside class="ant-popover" onclick="document.body.dataset.bad=1">
      <button type="button">复制</button><button type="button">记录使用申请</button></aside>
    </form></article>
    <aside hidden class="ant-popover" id="panel"><button type="button" onclick="detail.hidden=false">记录使用申请</button>
      <button type="button" onclick="document.body.dataset.copied=1">复制</button></aside>
    <section id="detail" class="pageContainer_dayinshenqing" hidden>申请理由</section>`);
  await setup();
  expect(await open('dayinshenqing')).toBe('记录使用申请');
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
  await setup();
  await expect(withRecordCopy(page,1200,()=>{},async()=>{},async()=>{throw new Error('未授权复制')}))
    .rejects.toThrow('未授权复制');
  expect(await page.locator('body').getAttribute('data-copied')).toBeNull();
  await setup();
  const observed=await withRecordCopy(page,1200,()=>{},async()=>{},async node=>{
    expect(await node.isVisible()).toBe(true);
  },true);
  expect(observed).toBe('复制');
  expect(await page.locator('#panel').isVisible()).toBe(false);
  expect(await page.locator('body').getAttribute('data-copied')).toBeNull();
  await withRecordCopy(page,1200,()=>{},async()=>{},node=>node.click());
  expect(await page.locator('body').getAttribute('data-copied')).toBe('1');
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
}),12000);

it('只读核对复制后先离开悬停菜单，收起失败或原按钮被替换时不点击其他控件',()=>menuPage(async page=>{
  const setup=(hover=false)=>page.setContent(`<article class="pageContainer_shenqingjilu"><form class="GxpSmartTables">
    <div class="SmartTablesHeader"><div class="right"><div class="buttonsDiv"></div>
      <button type="button" id="more" onclick="log.textContent+='更多;'; panel.hidden=${hover}"
        ${hover?'onmouseenter="setTimeout(()=>panel.hidden=false,90)" onmouseleave="setTimeout(()=>panel.hidden=true,80)"':''}>
        <i class="anticon-more"></i>更多</button>
    </div></div></form></article>
    <aside hidden class="ant-popover" id="panel" onclick="log.textContent+='误点;'">
      <button type="button">保存视图</button><button type="button">复制</button></aside>
    <output id="log"></output>`);
  const inspect=(replace=false)=>withRecordCopy(page,800,()=>{},async()=>{},async node=>{
    expect(await node.isVisible()).toBe(true);
    if(replace)await page.locator('#more').evaluate(n=>n.replaceWith(n.cloneNode(true)));
  },true);
  await setup(true);
  expect(await inspect()).toBe('复制');
  expect(await page.locator('#panel').isHidden()).toBe(true);
  expect(await page.locator('#log').textContent()).toBe('');
  await setup();
  await expect(inspect(true)).rejects.toThrow('更多按钮已变化');
  expect(await page.locator('#log').textContent()).toBe('更多;');
  await setup();
  await expect(inspect()).rejects.toThrow('原列表更多菜单未能收起');
  expect(await page.locator('#log').textContent()).toBe('更多;更多;');
}),12000);

it('行编辑只接受唯一编号及版本的本次菜单，不接管旧菜单或其他行',()=>menuPage(async page=>{
  const row=(version:string)=>`<tr><td>R1</td><td>${version}</td><td>
    <button aria-label="setting" aria-controls="pop" onmouseover="pop.hidden=false">${version}菜单</button></td></tr>`;
  await page.setContent(`<table>${row('1.0')}${row('2.0')}</table><aside id="pop" class="ant-dropdown">
    <button onclick="document.body.dataset.edited=1">编辑</button></aside>`);
  const edit=(version?:string)=>tableAction(page.mainFrame(),page.locator('table'),{},
    {component:'recordGrid',action:'editRow',value:'R1',version},700,async()=>{});
  await expect(edit()).rejects.toThrow('不唯一');
  await expect(edit('2.0')).rejects.toThrow('已有编辑菜单');
  expect(await page.locator('body').getAttribute('data-edited')).toBeNull();
  await page.locator('#pop').evaluate(e=>e.setAttribute('hidden',''));
  await edit('2.0');
  expect(await page.locator('body').getAttribute('data-edited')).toBe('1');
  await page.setContent(`<button id="add" onclick="pick.hidden=false">组合记录</button>
    <div class="ant-modal" id="pick" hidden><b>组合记录</b>
    <table><tbody><tr data-row-key="wrong"><td>组合甲</td><td>G</td><td onclick="document.body.dataset.bad=1">选择</td></tr>
    <tr data-row-key="G"><td>组合甲</td><td onclick="document.body.dataset.key='G';pick.hidden=true">选择</td></tr>
    </tbody></table></div>`);
  await tableAction(page.mainFrame(),page.locator('#add'),{picker:{dialog:'组合记录'}},
    {action:'pickRecord',component:'addCombination',value:'G',recordName:'组合甲'},700,async()=>{});
  expect(await page.locator('body').getAttribute('data-key')).toBe('G');
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
}),12000);

it('文件待办的同名表格不能冒充记录待办，任务监控使用独立实例表',()=>menuPage(async page=>{
  await page.setContent(`<section class="pageContainer_wendang-wodedaiban">
    <div data-component-key="todoGrid">文件待办</div></section>
    <a role="menuitem" data-form-navigation-address="wenjian-wodedaiban" onclick="rms.hidden=false">记录待办</a>
    <section id="rms" class="pageContainer_wenjian-wodedaiban" hidden><div controlid="todoGrid">记录</div></section>
    <a role="menuitem" onclick="monitor.hidden=false">任务监控</a>
    <section id="monitor" controlid="instanceGrid" hidden>实例表</section>`);
  const check=()=>{};
  await followMenu(page,'todo',menuEntry('todo','rms'),'我的待办',900,check,async()=>{});
  expect(await page.locator('#rms').isVisible()).toBe(true);
  await followMenu(page,'taskMonitor',undefined,'任务监控',900,check,async()=>{});
  expect(await page.locator('#monitor').isVisible()).toBe(true);
}),12000);

it('文件待办按流程审批分组打开，已展开时不折回',()=>menuPage(async page=>{
  for(const expanded of [false,true]){
    await page.setContent(`<nav class=pageContainer_top><span onclick="menu.hidden=false">文件</span></nav>
      <nav class=pageContainer_left id=menu hidden>
        <span class="edocMenu-collMenuHeader" onclick="group.hidden=!group.hidden">流程审批</span>
        <div id=group ${expanded?'':'hidden'}><span onclick="todo.hidden=false">我的待办</span></div>
      </nav><section id=todo class=pageContainer_wendang-wodedaiban hidden>本机构待办</section>`);
    await followMenu(page,'todo',menuEntry('todo','dms'),'我的待办',1100,()=>{},async()=>{});
    expect(await page.locator('#todo').isVisible()).toBe(true);
  }
}),12000);

it('类型列表先空后加载，保留稳定末项的原码、禁用状态及首尾取证',()=>menuPage(async page=>{
  await page.setContent(`<div id="field"><button class="ant-select-selector" onclick="load()"
    onkeydown="if(event.key==='Escape')panel.hidden=true">选择</button></div>
    <div hidden id="panel" class="ant-select-dropdown" aria-busy="true"><div class="ant-empty">暂无数据</div></div>
    <script>function load(){panel.hidden=false;setTimeout(()=>{
      panel.innerHTML='<div class="rc-virtual-list-holder" style="height:20px;overflow:auto"><div class="rc-virtual-list-holder-inner"><div class="ant-select-item-option" data-value="A">甲</div></div></div>';
      setTimeout(()=>{panel.querySelector('.rc-virtual-list-holder-inner').insertAdjacentHTML('beforeend',
       '<div class="ant-select-item-option" aria-disabled="true" data-value="B">乙</div>');panel.removeAttribute('aria-busy')},200);
    },40)}</script>`);
  const pictures:string[]=[];
  const rows=await collectChoices(page.locator('#field'),page.mainFrame(),1400,async pos=>pictures.push(pos??'start'));
  expect(rows).toEqual([{value:'A',label:'甲',disabled:false},{value:'B',label:'乙',disabled:true}]);
  expect(pictures).toEqual(['start','end']);
  expect(await page.locator('#panel').isHidden()).toBe(true);
}),12000);

it('记录申请信息页内 form：只点击已标定的 FormTables 顶栏新增，不碰行内、编辑表或提交按钮',()=>menuPage(async(page,open)=>{
  const key='jilushenqingxinxixinzeng';
  const wrong='<button type="button" onclick="document.body.dataset.bad=1">新增</button>';
  const list=(header:string)=>page.setContent(`<main class="pageContainer_jilushenqingxinxi--01">
    <form class="ant-form"><div controlid="applicationinfo"><div class="FormTables">
      <div class="GxpTableHead"><div class="ant-space">${header}</div></div>
      <div class="TableBody">${wrong}</div>
    </div></div><div class="GxpTableHead TableCoreOperation">${wrong}</div></form>
    </main><section hidden id="detail" class="pageContainer_jilushenqingxinxixinzeng">记录类型</section>`);
  await list('<button class="ant-btn" type="button" onclick="detail.hidden=false"><span>新 增</span></button>');
  expect(await open(key)).toBe('新 增');
  for(const unsafe of [
    '<div class="ant-modal">'+wrong+'</div>','<div data-write>'+wrong+'</div>',
    '<div role="row">'+wrong+'</div>',wrong.replace('button"','submit"'),
    wrong.replace('onclick','aria-label="保存" onclick'),wrong+wrong
  ]){
    await list(unsafe);
    await expect(open(key)).rejects.toThrow('导航入口「新增」');
    expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
  }
}),15000);

it('route 直达和地址均未命中才逐级回退；父菜单未知或直达后出现草稿不能继续点击',()=>menuPage(async(page,open)=>{
  const path=`<a role="menuitem" onclick="track('文件')">文件</a>
    <a role="menuitem" onclick="track('已生效文件');fileList.hidden=false">已生效文件</a>
    <a role="menuitem" onclick="track('文件打印')">文件打印</a>
    <section hidden id="fileList" class="pageContainer_yishengxiaowenjian">
      <button onclick="track('变更');changes.hidden=false">变更</button>
    </section>
    <section hidden id="changes" class="pageContainer_wenjianbiangengliucheng">
      <button onclick="track('新增');detail.hidden=false">新增</button>
    </section>
    <section hidden id="detail" class="pageContainer_xinzengwenjianbiangeng">明细</section>
    <output></output><script>function track(label){document.querySelector('output').textContent+=label+';'}</script>`;
  const key='xinzengwenjianbiangeng';
  const direct=`<a role="menuitem" data-component-key="${key}" onclick="track('直达')">明细</a>`;
  await page.setContent(path+direct);
  expect(await open(key,undefined,'#/'+key)).toBe('新增');
  expect(new URL(page.url()).hash).toBe('#/'+key);
  expect(await page.locator('output').textContent()).toBe('直达;文件;已生效文件;变更;新增;');
  await page.setContent(path);
  await expect(open('wenjiandayin')).rejects.toThrow('菜单入口');
  expect(await page.locator('output').textContent()).toBe('');
  await page.setContent(path+direct.replace('onclick="','onclick="document.body.dataset.unsaved=true;'));
  await expect(open(key)).rejects.toThrow('未保存');
  expect(await page.locator('output').textContent()).toBe('直达;');
}),18000);

it('route 末段为菜单时也只使用已核实父页面，不点击同名外部菜单或表格行',()=>menuPage(async(page,open)=>{
  const wrong='<a role="menuitem" onclick="document.body.dataset.bad=1">已打印条码</a>';
  await page.setContent(`<nav><a role="menuitem">文件</a><a role="menuitem">文件打印</a>${wrong}</nav>
    <section hidden id="printing" class="pageContainer_wenjiandayin--primary">
      <table><tr><td>${wrong}</td></tr></table>
      <a role="menuitem" onclick="codes.hidden=false">已打印条码</a>
    </section>
    <section hidden id="codes" class="pageContainer_yidayintiaoma">条码</section>`);
  await expect(open('yidayintiaoma')).rejects.toThrow('入口父页面 文件打印');
  await page.locator('#printing').evaluate(n=>n.removeAttribute('hidden'));
  expect(await open('yidayintiaoma')).toBe('已打印条码');
  expect(await page.locator('body').getAttribute('data-bad')).toBeNull();
}),12000);

it('拦截真实写入、弹窗和数据行，指出具体菜单及原因，不带出控件值',()=>menuPage(async(page,open)=>{
  const button='<button type="button">新增</button>';
  const blocked=async(markup:string,key:string,title:string,reason:string)=>{
    await page.setContent('<section class="pageContainer_yishengxiaowenjian" onclick="this.dataset.bad=1">'+
      markup+'<input value="sensitive-value"></section>');
    await expect(open(key,title)).rejects.toThrow(new RegExp('^导航入口「'+title+'」位于业务区或不可用（命中: '+reason+'(?:，非菜单入口)?）$'));
    expect(await page.locator('section').getAttribute('data-bad')).toBeNull();
  };
  for(const [markup,reason] of [
    ['<div class="ant-modal">'+button+'</div>','业务弹窗'],
    ['<div class="layui-layer">'+button+'</div>','业务弹窗'],
    ['<table><tbody class="ant-table-tbody"><tr><td>'+button+'</td></tr></tbody></table>','数据表行'],
    ['<table><tr><td>'+button+'</td></tr></table>','数据表行'],
    ['<div role="row">'+button+'</div>','数据表行'],
    ['<div data-write>'+button+'</div>','写入标记'],
    ['<div aria-disabled="true">'+button+'</div>','控件禁用'],
    ['<div contenteditable="true">'+button+'</div>','可编辑控件'],
    ['<button type="submit">新增</button>','提交按钮'],
    ['<form><button>新增</button></form>','提交按钮'],
    ['<form>'+button+'</form>','表单内控件'],
    [button+button,'菜单入口不唯一']
  ])await blocked(markup,'newdocument','新增',reason);
  await blocked('<table><tbody><tr><td><a class="ant-menu-item">更多菜单</a></td></tr></tbody></table>',
    'unknown','更多菜单','数据表行');
  await blocked('<li role="menuitem"><button data-write>新增</button></li>','unknown','新增','写入标记');
  await blocked('<li role="menuitem"><a href="https://example.invalid/?value=sensitive-value">入口</a></li>',
    'unknown','入口','链接未获许可');
  for(const name of ['保存','暂存','发起','提交','发布','删除','终止','撤销','同意','审批','退回','退出登录','切换机构'])
    await blocked('<button role="menuitem" type="button">'+name+'</button>','unknown',name,'写操作');
}),18000);
