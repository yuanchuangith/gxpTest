import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserOptions } from '../src/types.js';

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
  const register=async(username:string)=>writeFile(file,JSON.stringify({roles:{drafter:{username,password}}}));
  await register(user);
  const state={submits:0,inputs:0,identity:user};
  const server=createServer((req,res)=>{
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
      }else form.hidden=false;
      form.oninput=()=>fetch('/input');
      form.onsubmit=async e=>{
        e.preventDefault();
        console.error('private sign-in message');
        const reply=await fetch('/submit',{method:'POST',body:new URLSearchParams(new FormData(form))});
        if(reply.ok)enter(await reply.text());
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
  const sessions=new Sessions(config,true,'loopback',policy);
  const driver=new BrowserDriver(config,{sessions});
  cleanup.push(()=>driver.close());
  return {driver,sessions,baseUrl,register,state};
}

it('新开干净 profile 只清退目标站点旧身份，再绑定允许账号',async()=>{
  const {driver,sessions,baseUrl,state}=await site('yuan1');
  await driver.login(role,true,true);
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
  expect(state.submits).toBe(1);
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
