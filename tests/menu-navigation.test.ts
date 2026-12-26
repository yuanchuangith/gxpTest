import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { BrowserDriver } from '../src/browser/index.js';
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
