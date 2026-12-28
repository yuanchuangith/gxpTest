import { afterEach, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserOptions } from '../src/types.js';
import type { SessionEvent } from '../src/browser/lifecycle.js';

const cleanup:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{
  for(const dispose of cleanup.splice(0).reverse())await dispose();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const role='drafter';
const selector='.inbiz-PersonalInfo-simpleview-name';

async function site(){
  const dir=await mkdtemp(join(tmpdir(),'gxp-current-'));
  cleanup.push(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
  vi.stubEnv('CPMTEST_HOME',dir);
  const state={name:'起草人',account:'yuan1',id:23,profileRequests:0,fail:false,body:'',
    organization:{} as Record<string,unknown>};
  const server=createServer((req,res)=>{
    if(req.url==='/gxp2/api/users/getcurrentuserinfo'){
      state.profileRequests++;
      if(state.fail||req.method!=='GET'||req.headers.cookie!=='current=1'){
        res.writeHead(403).end();return;
      }
      res.end(JSON.stringify({result:0,data:{Account:state.account,Name:state.name,IdentityId:state.id,...state.organization}}));
      return;
    }
    if(req.url!=='/'){res.end();return}
    res.setHeader('content-type','text/html; charset=utf-8');
    res.setHeader('set-cookie','current=1; HttpOnly; Path=/');
    res.end(state.body||`<div class="inbiz-PersonalInfo-simpleview-infobox">
      <img class="inbiz-PersonalInfo-simpleview-head-img" src="/gxp2/api/users/avatar?userId=23&r=2">
      <div class="inbiz-PersonalInfo-simpleview-name" title="${state.name}">${state.name}</div>
    </div><div id="org">机构甲</div>`);
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  cleanup.push(()=>{server.closeAllConnections();server.close()});
  const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const config:BrowserOptions={baseUrl,allowedOrigins:[baseUrl],profileDir:join(dir,'profiles'),fixtureDir:dir,
    roles:{drafter:{identity:'yuan1',account:'old-author'}},identitySelector:selector,orgName:'机构甲',
    orgSelector:'#org',timeoutMs:2000,headless:true,components:{},pages:{}};
  const events:SessionEvent[]=[];
  const {Sessions}=await import('../src/browser/session.js');
  const {publicPage}=await import('../src/browser/live.js');
  const sessions=new Sessions(config,false,'local',{allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan']},
    undefined,undefined,'run1',event=>events.push(event));
  cleanup.push(()=>sessions.close());
  return {state,sessions,events,publicPage,config};
}

async function popover(organization:Record<string,unknown>){
  const {state,sessions,config}=await site();
  config.orgHoverSelector='.inbiz-PersonalInfo-simpleview-infobox';
  state.organization=organization;
  await sessions.login(role);
  config.timeoutMs=450;
  const {page}=sessions.get(role);
  const trigger=page.locator(config.orgHoverSelector);
  await trigger.evaluate(el=>{
    const org=document.getElementById('org')!;
    org.hidden=true;
    org.style.minHeight='20px';
    el.setAttribute('data-enters','0');
    el.addEventListener('mouseenter',()=>el.setAttribute('data-enters',String(Number(el.getAttribute('data-enters'))+1)));
    el.addEventListener('mouseleave',()=>{org.hidden=true});
    el.addEventListener('click',()=>el.setAttribute('data-clicked','true'));
  });
  return {sessions,state,config,page,trigger};
}

it('机构浮层首轮读空时移开重试一次，第二轮读取可见机构，不点击头像',async()=>{
  const {sessions,state,trigger}=await popover({});
  await trigger.evaluate(el=>el.addEventListener('mouseenter',()=>{
    const org=document.getElementById('org')!;
    org.hidden=false;
    org.innerText=el.getAttribute('data-enters')==='2'?'机构甲':'';
  }));
  expect(await sessions.session(role)).toEqual({identity:'yuan1',orgName:'机构甲'});
  expect(await trigger.getAttribute('data-enters')).toBe('2');
  expect(await trigger.getAttribute('data-clicked')).toBeNull();
  expect(state.profileRequests).toBe(1);
},15000);

it('浮层两轮均未出现时复用同文档资料；写前快检不重复悬浮，刷新后接口拒绝不能沿用旧机构',async()=>{
  const {sessions,state,trigger,page}=await popover({CurrentOrgName:' 机构甲 ',OrgId:217});
  await page.locator('#org').evaluate(el=>{el.textContent='@login'});
  expect(await sessions.session(role)).toEqual({identity:'yuan1',orgName:'机构甲',orgId:'217'});
  expect((await sessions.beforeAction(role)).orgId).toBe('217');
  expect(await trigger.getAttribute('data-enters')).toBe('2');
  expect(state.profileRequests).toBe(1);
  state.fail=true;
  await page.reload();
  await expect(sessions.beforeAction(role)).rejects.toThrow('无法核实当前登录账号');
  expect(state.profileRequests).toBe(2);
},15000);

it('原页交还后刷新账号资料不再触碰头像；同文档机构冲突或重载不能借用已核机构',async()=>{
  const {sessions,state,trigger,page}=await popover({});
  await trigger.evaluate(el=>el.addEventListener('mouseenter',()=>{
    document.getElementById('org')!.hidden=false;
  },{once:true}));
  expect(await sessions.session(role)).toMatchObject({identity:'yuan1',orgName:'机构甲'});
  await page.evaluate(()=>{
    location.hash='/add';
    document.getElementById('org')!.remove();
    document.body.insertAdjacentHTML('beforeend','<div class="ant-select-dropdown">模板记录</div>');
    document.addEventListener('mousemove',()=>document.querySelector('.ant-select-dropdown')?.remove());
  });
  expect(await sessions.session(role,true)).toMatchObject({identity:'yuan1',orgName:'机构甲'});
  expect(state.profileRequests).toBe(2);
  expect(await trigger.getAttribute('data-enters')).toBe('1');
  expect(await page.locator('.ant-select-dropdown').isVisible()).toBe(true);
  state.organization={OrgName:'机构乙'};
  await expect(sessions.session(role,true)).rejects.toThrow('登录机构已变化');
  state.organization={};
  await page.reload();
  await page.locator('#org').evaluate(n=>n.remove());
  await expect(sessions.session(role,true)).rejects.toThrow('无法读取默认登录机构');
},15000);

it('悬浮期间头像变动时不借用旧资料里的机构',async()=>{
  const {sessions,state,trigger}=await popover({CompanyName:'机构甲'});
  await trigger.evaluate(el=>el.addEventListener('mouseenter',()=>{
    el.querySelector('img')!.src='/gxp2/api/users/avatar?userId=24';
  }));
  await expect(sessions.session(role)).rejects.toThrow('读取机构期间登录身份已变化');
  expect(state.profileRequests).toBe(1);
},15000);

it('读取浮层期间出现登录挑战，不能以已绑定的机构资料继续',async()=>{
  const {sessions,trigger}=await popover({OrgName:'机构甲'});
  await trigger.evaluate(el=>el.addEventListener('mouseenter',()=>{
    document.body.insertAdjacentHTML('beforeend','<input autocomplete="one-time-code">');
  },{once:true}));
  await expect(sessions.session(role)).rejects.toThrow('验证码');
  expect(sessions.ready(role).pinned).toBe(false);
},15000);

it('资料回退按机构范围校验，空值、占位符与错误类型不作机构；绑定后防止同名机构换号',async()=>{
  const {sessions,state,page}=await popover({OrgName:'机构乙',OrgId:'217'});
  await expect(sessions.session(role)).rejects.toThrow('与测试范围不一致');
  state.organization={CurrentOrgName:' ',OrgName:['机构甲'],CompanyName:'@login',OrgId:217};
  await page.reload();
  await page.locator('#org').evaluate(el=>el.setAttribute('hidden',''));
  await expect(sessions.session(role)).rejects.toThrow('无法读取默认登录机构');
  state.organization={CompanyName:'机构甲',OrgId:' 217 '};
  await page.reload();
  await page.locator('#org').evaluate(el=>el.setAttribute('hidden',''));
  expect(await sessions.session(role)).toEqual({identity:'yuan1',orgName:'机构甲',orgId:'217'});
  state.organization={OrgName:'机构甲',OrgId:218};
  await expect(sessions.session(role,true)).rejects.toThrow('与测试范围不一致');
},18000);

it('唯一可见机构无需悬浮，机构不一致或存在多个可见机构不能以资料替代',async()=>{
  const {sessions,page,trigger,config}=await popover({OrgName:'机构甲',OrgId:{id:217}});
  config.orgName='@login';
  const org=page.locator('#org');
  await org.evaluate(el=>{el.removeAttribute('hidden');el.textContent='机构乙'});
  await expect(sessions.session(role)).rejects.toThrow('与测试范围不一致');
  await org.evaluate(el=>{el.textContent='机构甲';el.after(el.cloneNode(true))});
  await expect(sessions.session(role)).rejects.toThrow('默认登录机构不唯一');
  await org.last().evaluate(el=>el.remove());
  expect(await sessions.session(role)).toEqual({identity:'yuan1',orgName:'机构甲'});
  expect(await trigger.getAttribute('data-enters')).toBe('0');
},15000);

it('SimpleView 头像与登录资料绑定；写前和直播验账号、不拿姓名比白名单、不逐帧请求资料',async()=>{
  const {sessions,state,events,publicPage}=await site();
  expect(await sessions.login(role)).toMatchObject({loggedIn:true});
  const entry=sessions.get(role);
  const {page}=entry;
  expect(sessions.livePage('yuan1',true)).toBe('hidden');
  expect(await sessions.session(role,true)).toEqual({identity:'yuan1',orgName:'机构甲'});
  expect(await publicPage(page,selector,'yuan1')).toBe(true);
  expect(await publicPage(page,selector,'yuan2')).toBe(false);
  await sessions.beforeAction(role);
  expect(state.profileRequests).toBe(1);
  expect(events.map(e=>e.stage)).toEqual(['launching','identity','signedIn','identity','ready']);
  expect(events.every(e=>e.runId==='run1'&&e.account==='yuan1'&&e.role===role)).toBe(true);
  // Exercise the read-only visible-window gate without opening a desktop window.
  entry.headless=false;
  expect(sessions.livePage('yuan1')).toBe('hidden');
  expect(sessions.livePage('yuan1',true)===page).toBe(true);
  entry.headless=true;
  await page.locator('img').evaluate(img=>img.setAttribute('src','/gxp2/api/users/avatar?userId=24'));
  expect(await publicPage(page,selector,'yuan1')).toBe(false);
  await expect(sessions.beforeAction(role)).rejects.toThrow('无法核实');
  expect(events.at(-1)?.stage).toBe('unverified');
  expect(entry.telemetry.snapshot().recentRequests).toHaveLength(0);
  state.id=24;
  state.account='yuan2';
  await expect(sessions.beforeAction(role)).rejects.toThrow('指定测试身份');
  expect(events.at(-1)?.stage).toBe('conflict');
  expect(await publicPage(page,selector,'yuan1')).toBe(false);
},20000);

it('姓名即便与授权账号同名，缺少可信资料也不能冒用；保留原页，恢复后核实实际账号',async()=>{
  const {sessions,state,events,publicPage}=await site();
  state.name='yuan1';
  state.fail=true;
  await expect(sessions.login(role)).rejects.toThrow('无法核实');
  const {page}=sessions.get(role);
  expect(await publicPage(page,selector,'yuan1')).toBe(false);
  expect(events.at(-1)?.stage).toBe('unverified');
  state.account='yuan';
  state.fail=false;
  await expect(sessions.login(role)).rejects.toThrow('排除');
  expect(events.at(-1)?.stage).toBe('conflict');
  expect(sessions.get(role).page===page).toBe(true);
  expect(state.profileRequests).toBe(2);
},20000);

it('未识别的干净新页面可转人工，保留已有输入的页面；看板不暴露动态目录或表单值',async()=>{
  const {sessions,state,events,config}=await site();
  config.timeoutMs=400;
  config.roles.drafter.identity='@login';
  state.body='<main>空白</main>';
  expect(await sessions.login(role)).toMatchObject({loggedIn:false,message:expect.stringContaining('headless:false')});
  expect(sessions.ready(role).open).toBe(false);
  expect(events.at(-1)).toMatchObject({stage:'unrecognized',account:'@login'});
  state.body='<textarea>预填内容</textarea>';
  await expect(sessions.login(role)).rejects.toThrow('已有输入');
  expect(sessions.ready(role).open).toBe(true);
  expect(JSON.stringify(events)).not.toMatch(/old-author|预填内容/);
  const entry=sessions.get(role);
  entry.headless=false;
  await entry.page.setContent('<input id="verificationCode">');
  expect(await sessions.login(role,false,{manual:true})).toMatchObject({captchaRequired:true,readyForLogin:true});
  expect(events.at(-1)?.stage).toBe('challenge');
  await entry.context.close();
  expect(events.at(-1)?.stage).toBe('closed');
},20000);
