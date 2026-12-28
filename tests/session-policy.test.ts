import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserOptions } from '../src/types.js';
import type { Settings } from '../src/config.js';

const role='drafter';
const policy={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan']};
const cleanup:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{
  for(const dispose of cleanup.splice(0).reverse())await dispose();
  vi.unstubAllEnvs();vi.resetModules();
});

async function site(user:string,cached=false,draft=false){
  const dir=await mkdtemp(join(tmpdir(),'gxp-session-'));
  cleanup.push(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
  const file=join(dir,'credentials.local.json');
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',file);
  const password=randomUUID();
  const register=async(username:string,binding=role)=>writeFile(file,JSON.stringify({roles:{[binding]:{username,password}}}));
  await register(user);
  const state={submits:0,inputs:0,identity:user,pending:'',homeLoads:0,firstResponseMs:0};
  const server=createServer(async(req,res)=>{
    if(req.url==='/'&&++state.homeLoads===1&&state.firstResponseMs)
      await new Promise(ok=>setTimeout(ok,state.firstResponseMs));
    if(req.url==='/input'){state.inputs++;res.end();return}
    if(req.url==='/submit'){
      state.submits++;
      let body='';
      req.on('data',chunk=>{body+=chunk});
      req.on('end',()=>{
        const fields=new URLSearchParams(body);
        if(fields.get('username')!==user||fields.get('password')!==password)res.statusCode=403;
        res.end(state.identity);
      });
      return;
    }
    res.setHeader('content-type','text/html; charset=utf-8');
    if(cached)res.setHeader('Set-Cookie','prior=1; Path=/; Max-Age=300');
    res.end(`<form id="login" hidden>
        <input name="username" autocomplete="username"><input name="password" type="password">
        <button>登 录</button></form>
      <section hidden id="app"><b id="user"></b><b id="org">机构</b></section>
      <script>
      const form=document.querySelector('#login');
      const app=document.querySelector('#app');
      const enter=id=>{app.hidden=false;form.hidden=true;document.querySelector('#user').textContent=id};
      if(document.cookie.includes('prior=1')){
        enter('Yuan');localStorage.prior='1';sessionStorage.prior='1';
        if(${draft})app.dataset.unsaved='true';
      }else if(location.pathname==='/tasks'&&sessionStorage.signed)enter(sessionStorage.signed);
      else form.hidden=false;
      form.oninput=()=>fetch('/input');
      form.onsubmit=async e=>{
        e.preventDefault();
        console.error('private sign-in message');
        const reply=await fetch('/submit',{method:'POST',body:new URLSearchParams(new FormData(form))});
        if(reply.ok)enter(sessionStorage.signed=await reply.text());
      };
      </script>`);
  });
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  cleanup.push(()=>{server.closeAllConnections();server.close()});
  const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const config:BrowserOptions={baseUrl,allowedOrigins:[baseUrl],profileDir:join(dir,'profiles'),fixtureDir:dir,
    roles:{drafter:{identity:user,account:role}},identitySelector:'#user',orgName:'机构',orgSelector:'#org',
    timeoutMs:4000,headless:true,components:{},pages:{}};
  const {Sessions}=await import('../src/browser/session.js');
  const {BrowserDriver}=await import('../src/browser/index.js');
  const sessions=new Sessions(config,true,'loopback',policy,name=>state.pending===name);
  const driver=new BrowserDriver(config,{sessions});
  cleanup.push(()=>driver.close());
  return {driver,sessions,baseUrl,register,state};
}

it('冷启动首屏不受短控件超时截断：只加载一次，准确提示本人登录',async()=>{
  const {driver,sessions,state}=await site('yuan1');
  sessions.config.timeoutMs=500;
  state.firstResponseMs=750;
  const result=await driver.openTestBrowser(role,{autoLogin:false});
  expect(result).toMatchObject({loggedIn:false,headless:true,message:expect.stringContaining('headless:false')});
  expect(state).toMatchObject({homeLoads:1,submits:0,inputs:0});
  expect(driver.ready(role).open).toBe(false);
},20000);

it('同一身份并发首次开页只登录一次、只用一个 profile，切角色前保护草稿与待核操作',async()=>{
  const {driver,sessions,baseUrl,state,register}=await site('yuan2');
  const roles=['qaReviewer','departmentReviewer','approver'];
  sessions.config.roles={
    drafter:{account:'author',identity:'yuan1'},
    qaReviewer:{account:'qaReviewer',identity:' YUAN2 '},
    departmentReviewer:{account:'departmentReviewer',identity:'yuan2'},
    approver:{account:'approver',identity:'yuan2'},
    other:{account:'isolated',identity:'@login'}
  };
  expect(sessions.sessionKey('other')).toBe('isolated');
  await register('yuan2','departmentReviewer');
  const opened=await Promise.all(roles.map(r=>driver.openTestBrowser(r)));
  expect(opened.map(r=>[r.loggedIn,r.reused])).toEqual([[true,false],[true,true],[true,true]]);
  expect(new Set(roles.map(r=>sessions.get(r).context)).size).toBe(1);
  expect(await readdir(sessions.config.profileDir)).toEqual(['yuan2-state.json']);
  expect(state.submits).toBe(1);
  const {page}=sessions.get('approver');
  expect(sessions.livePage('yuan1')).toBeUndefined();
  expect(sessions.livePage('yuan2')).toBe('hidden');
  for(const logicalRole of roles)expect(await driver.session(logicalRole)).toMatchObject({identity:'yuan2',orgName:'机构'});
  expect(sessions.livePage('Yuan2')===page).toBe(true);
  expect(state.submits).toBe(1);
  await page.locator('#app').evaluate(n=>n.setAttribute('data-unsaved','true'));
  await expect(driver.openTestBrowser('qaReviewer')).rejects.toThrow('草稿');
  await page.locator('#app').evaluate(n=>n.removeAttribute('data-unsaved'));
  state.pending='approver';
  await expect(driver.session('departmentReviewer')).rejects.toThrow('待核写入');
  expect(await driver.session('approver')).toMatchObject({identity:'yuan2'});
  await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<div role="alert">已在别处登录</div>'));
  await expect(driver.openTestBrowser('approver')).rejects.toThrow('待核写入');
  await page.goto(baseUrl);
  await expect(driver.openTestBrowser('approver')).rejects.toThrow('待核写入');
  expect(sessions.livePage('yuan2')).toBe('hidden');
  expect(driver.ready('approver').open).toBe(true);
  expect(state.submits).toBe(1);
},30000);

it('审批选人保护原标签：同号只读用独立页，不重登，不把新任务或重载后的同名单据当成原页',async()=>{
  const {driver,sessions,state,baseUrl}=await site('yuan1');
  const browser=sessions.config;
  browser.components.changeTitle={selector:'#title'};
  const config={browser,environment:'loopback',automation:policy} as Settings;
  const owner=driver.forLane(config,undefined,'original');
  await owner.openTestBrowser(role);
  await owner.session(role,true);
  const {page,context}=sessions.get(role);
  const form='<main class="pageContainer_wenjianbiangengliucheng--01"><input id="title" value="S01-新增"></main>';
  await page.locator('#app').evaluate((app,form)=>app.insertAdjacentHTML('beforeend',form),form);
  const edit=await owner.bindEdit('S01','S01-新增');
  const other=driver.forLane(config,undefined,'unrelated');
  expect(other.hasBoundTab(role)).toBe(false);
  await expect(other.openTestBrowser(role)).rejects.toThrow('保留原角色现场');
  const resume=driver.forLane(config,undefined,'original');
  expect(resume.hasBoundTab(role)).toBe(true);
  const reader=driver.forLane(config,undefined,'read',true);
  // Simulate the existing login cookie being recognized on a second page.
  await context.route(baseUrl+'/',route=>route.fulfill({contentType:'text/html; charset=utf-8',
    body:'<b id="user">yuan1</b><b id="org">机构</b><p>列表</p>'}));
  expect(await reader.openTestBrowser(role)).toMatchObject({loggedIn:true,autoLoginAttempted:false,reused:true});
  expect(context.pages()).toHaveLength(2);
  expect(sessions.livePage('yuan1',false,'original')).toBe(page);
  expect(sessions.livePage('yuan1',false,'read')).toBe(context.pages()[1]);
  expect(resume.hasBoundTab(role)).toBe(false);
  await reader.releaseReader();
  expect(context.pages()).toEqual([page]);
  await expect(reader.session(role)).rejects.toThrow('请先登录');
  await resume.assertEdit(edit);
  await page.locator('#title').fill('另一张单');
  await expect(resume.assertEdit(edit)).rejects.toThrow('目标归属不一致');
  await page.locator('main').evaluate((n,form)=>n.outerHTML=form,form);
  await expect(resume.assertEdit(edit)).rejects.toThrow('原编辑页');
  expect(state.submits).toBe(1);
},20000);

it.each(['/tasks','/#/tasks'])('被踢提示保留旧身份时只重登一次并恢复已核实路由 %s，有草稿不清退、不重登',async route=>{
  const {driver,sessions,state,baseUrl}=await site('yuan1');
  sessions.config.pages.tasks=route;
  await driver.openTestBrowser(role);
  const {page}=sessions.get(role);
  await driver.session(role);
  await driver.execute(role,{action:'open',component:'tasks'});
  const displace=()=>page.evaluate(()=>{
    sessionStorage.removeItem('signed');
    document.body.insertAdjacentHTML('beforeend','<div class="ant-modal">本账号已在其他地方登录，请重新登录</div>');
  });
  await displace();
  let hidden=false;
  await page.route('**/submit',async route=>{
    hidden=sessions.livePage('yuan1')==='hidden';
    await route.continue();
  });
  expect(await driver.session(role)).toMatchObject({identity:'yuan1',orgName:'机构'});
  expect(page.url()).toBe(baseUrl+route);
  expect(hidden).toBe(true);
  expect(state.submits).toBe(2);
  sessions.drafts.add(page);
  await displace();
  await expect(driver.openTestBrowser(role)).rejects.toThrow('草稿');
  expect(page.url()).toBe(baseUrl+route);
  expect(state.submits).toBe(2);
  await page.goto(baseUrl);
  await expect(driver.openTestBrowser(role)).rejects.toThrow('草稿');
  expect(state.submits).toBe(2);
},30000);

it('身份不能逃逸 profile 根目录或使用 Windows 设备名',async()=>{
  const {sessions}=await site('yuan2');
  for(const identity of ['../outside','..','user\\peer','C:target','com1','NUL.txt','other.']){
    sessions.config.roles.drafter.identity=identity;
    expect(()=>sessions.sessionKey(role)).toThrow('会话目录');
  }
});

it('业务页遇身份挑战仅允许已绑定的同一角色留存脱敏证据，不恢复直播或重登',async()=>{
  const {driver,sessions,state}=await site('yuan1');
  sessions.config.roles.other={identity:'yuan1',account:'other'};
  await driver.openTestBrowser(role);
  const {page}=sessions.get(role);
  await expect(sessions.session(role,false,true)).rejects.toThrow('脱敏证据');
  await driver.session(role);
  await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend',
    '<section role="dialog">身份验证<input autocomplete="one-time-code"></section>'));
  await expect(driver.session(role)).rejects.toThrow('本人');
  await expect(driver.openTestBrowser(role)).rejects.toThrow('本人');
  expect(sessions.livePage('yuan1')).toBe('hidden');
  await expect(sessions.session('other',false,true)).rejects.toThrow('脱敏证据');
  expect(await sessions.session(role,false,true)).toMatchObject({identity:'yuan1'});
  expect(sessions.livePage('yuan1')).toBe('hidden');
  expect(state.submits).toBe(1);
  await page.locator('#user').evaluate(n=>n.textContent='Yuan');
  await expect(sessions.session(role,false,true)).rejects.toThrow('排除');
},30000);

it('新开干净 profile 只清退目标站点旧身份，再绑定允许账号',async()=>{
  const {driver,sessions,baseUrl,state}=await site('yuan1');
  await driver.login(role);
  const {context,page}=sessions.get(role);
  const expires=Math.floor(Date.now()/1000)+300;
  await context.addCookies([{url:baseUrl,name:'prior',value:'1',expires},
    {url:'http://localhost/',name:'neighbor',value:'1',expires}]);
  await page.evaluate(()=>{localStorage.prior='1'});
  await driver.close();
  expect(await driver.login(role)).toMatchObject({reused:false,loggedIn:true,autoLoginAttempted:true});
  expect(await driver.session(role)).toMatchObject({identity:'yuan1'});
  const current=sessions.get(role);
  expect(await current.page.evaluate(()=>!!(localStorage.prior||sessionStorage.prior))).toBe(false);
  expect((await current.context.cookies()).map(c=>c.name)).toEqual(['neighbor']);
  expect(state.submits).toBe(2);
},30000);

it.each(['draft','manual','excluded'])('存在 %s 时保留受限旧账号现场，复用不会再清退',async mode=>{
  const {driver,sessions,register,state}=await site('yuan1',true,mode==='draft');
  if(mode==='excluded')await register('Yuan');
  await expect(driver.login(role,true,mode==='manual')).rejects.toThrow('排除');
  const {page}=sessions.get(role);
  expect(await page.evaluate(()=>!!(localStorage.prior&&sessionStorage.prior&&document.cookie.includes('prior=1')))).toBe(true);
  await page.locator('#app').evaluate(n=>n.removeAttribute('data-unsaved'));
  await register('yuan1');
  await expect(driver.openTestBrowser(role)).rejects.toThrow('排除');
  await expect(driver.session(role,true)).rejects.toThrow('排除');
  expect(state.inputs+state.submits).toBe(0);
},30000);

it.each(['yuan1','yuan2'])('复用 %s 登录过期只重登一次；不采集登录内容，已绑定身份仍需匹配',async user=>{
  const {driver,sessions,baseUrl,state,register}=await site(user);
  await register('yuan');
  await expect(driver.login(role)).rejects.toThrow('排除');
  expect(state.inputs+state.submits).toBe(0);
  await register(user);
  const {page}=sessions.get(role);
  const pending=Promise.withResolvers<void>();
  await page.route('**/late',async route=>{
    await pending.promise;
    await route.fulfill({json:{success:false,message:'private auth failure'}});
  });
  await page.locator('form').evaluate(form=>form.addEventListener('submit',async()=>{
    await (await fetch('/late')).text();
    document.body.dataset.received='yes';
  }));
  expect(await driver.login(role)).toMatchObject({reused:true,loggedIn:true});
  await driver.session(role,true);
  pending.resolve();
  await page.locator('body[data-received=yes]').waitFor();
  await page.goto(baseUrl);
  await page.locator('form').evaluate(n=>n.className='ant-modal');
  await expect(driver.openTestBrowser(role)).rejects.toThrow('弹窗');
  await page.locator('form').evaluate(n=>n.className='');
  expect(await driver.openTestBrowser(role)).toMatchObject({reused:true,loggedIn:true,autoLoginAttempted:true});
  expect(await driver.openTestBrowser(role)).toMatchObject({loggedIn:true,autoLoginAttempted:false});
  expect(state.submits).toBe(2);
  expect(driver.telemetry(role).recentRequests.length).toBe(0);
  expect(driver.telemetry(role).consoleErrors.length).toBe(0);
  await page.locator('#user').evaluate(n=>n.textContent='Yuan');
  await expect(driver.session(role)).rejects.toThrow('排除');
  await expect(driver.session(role,true)).rejects.toThrow('排除');
  await expect(driver.openTestBrowser(role)).rejects.toThrow('排除');
  expect(state.submits).toBe(2);
},30000);
