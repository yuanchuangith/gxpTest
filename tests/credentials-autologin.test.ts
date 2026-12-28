import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserOptions } from '../src/types.js';

const cleanup:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{
  for(const dispose of cleanup.splice(0).reverse())await dispose();
  vi.unstubAllEnvs();
  vi.resetModules();
});

type Trigger='before'|'username'|'submit';
type Layout='standard'|'gxp'|'unmasked'|'reveal';
async function fixture(challenge='',trigger:Trigger='before',layout:Layout='standard'){
  const dir=await mkdtemp(path.join(tmpdir(),'cpm-login-'));
  cleanup.push(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  const credFile=path.join(dir,'credentials.local.json');
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',credFile);
  const credential={username:randomUUID(),password:randomUUID()};
  await writeFile(credFile,JSON.stringify({roles:{drafter:credential}}),'utf8');
  const events:string[]=[];
  const fields=layout==='standard'?`
      <input name="username" autocomplete="username">
      <input name="password" type="password">
      <button type="submit" hidden>登录</button>
      <button><span>登</span>    <span>录</span></button>`:`
      <style>#pwd { -webkit-text-security: ${layout==='unmasked'?'none':'disc'}; }</style>
      <input id="account" type="text" placeholder="请输入您的用户名" required>
      <input id="pwd" type="text" name="password" autocomplete="new-password" required>
      <div style="display:none"><input id="verificationCode" name="verificationCode" required></div>
      <button id="sign-in" type="button" onclick="this.form.requestSubmit()">Sign in</button>`;
  const html=`<!doctype html><html><meta charset="utf-8"><body>
    <input name="username" hidden><input type="password" hidden>
    <form id="login" novalidate>${fields}</form>
    <section id="challenge" ${trigger==='before'?'':'hidden'}>${challenge}</section>
    <div id="app" hidden><b id="user">演示起草人</b><b id="org">成都分公司</b></div>
    <script>
      const form=document.getElementById('login');
      const show=()=>{document.getElementById('challenge').hidden=false};
      // Synchronous counters allow assertions after even a short-lived headless page has closed.
      function record(name,body){
        const xhr=new XMLHttpRequest();
        xhr.open('POST','/'+name,false);
        xhr.send(body);
        return xhr.status===200;
      }
      form.oninput=event=>{
        const key=event.target.id==='account'?'username':event.target.name;
        record(key);
        if('${trigger}'==='username'&&key==='username')show();
        if('${layout}'==='reveal'&&key==='username')document.getElementById('pwd').style.webkitTextSecurity='none';
      };
      form.onsubmit=event=>{
        event.preventDefault();
        const fields=new FormData(form);
        if('${layout}'!=='standard')fields.set('username',document.getElementById('account').value);
        if(!record('submit',new URLSearchParams(fields)))return;
        if('${trigger}'==='submit'){show();return}
        form.hidden=true;
        document.getElementById('app').hidden=false;
      };
    </script>
  </body></html>`;
  const server=createServer((req,res)=>{
    if(req.method==='POST'){
      events.push(req.url!.slice(1));
      if(req.url!=='/submit'){res.end();return}
      let body='';
      req.on('data',chunk=>{body+=chunk});
      req.on('end',()=>{
        const fields=new URLSearchParams(body);
        if(fields.get('username')!==credential.username||fields.get('password')!==credential.password)
          res.statusCode=403;
        res.end();
      });
      return;
    }
    res.setHeader('content-type','text/html; charset=utf-8');
    res.end(html);
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  cleanup.push(()=>{server.closeAllConnections();server.close()});
  const addr=server.address();
  if(!addr||typeof addr==='string')throw new Error('回环站点没有可用端口');
  const baseUrl=`http://127.0.0.1:${addr.port}`;
  const opts:BrowserOptions={
    baseUrl,allowedOrigins:[baseUrl],profileDir:path.join(dir,'profiles'),fixtureDir:dir,
    roles:{drafter:{account:'drafter',identity:'@login'}},
    orgName:'@login',identitySelector:'#user',orgSelector:'#org',
    components:{},pages:{home:'/'},timeoutMs:3500,headless:true
  };
  const {BrowserDriver}=await import('../src/browser/index.js');
  const driver=new BrowserDriver(opts);
  cleanup.push(()=>driver.close());
  function safe(result:unknown){
    const text=JSON.stringify(result);
    // Assert a boolean so that even a regression won't print credentials in the test failure.
    expect(Object.values(credential).some(value=>text.includes(value))).toBe(false);
  }
  return {driver,events,safe,opts};
}

describe('本地凭据自动登录与验证码护栏',()=>{
  it('GXP 同一表单按 #account、CSS 遮蔽的文本框 #pwd 和 #sign-in 登录一次',async()=>{
    const {driver,events,safe}=await fixture('','before','gxp');
    const result=await driver.login('drafter');
    safe(result);
    expect(result).toMatchObject({loggedIn:true,autoLoginAttempted:true});
    expect(events).toEqual(['username','password','submit']);
  },20000);

  it.each([
    ['unmasked',[]],['reveal',['username']]
  ] as const)('GXP 文本密码框 %s：遮蔽缺失或动态消失时不填写密码',async(layout,expected)=>{
    const {driver,events}=await fixture('','before',layout);
    await expect(driver.login('drafter')).rejects.toThrow('未遮蔽');
    expect(events).toEqual(expected);
  },20000);

  it('GXP 输入用户名后出现验证码图片，密码不填写也不提交',async()=>{
    const {driver,events,safe}=await fixture('<img id="verifycode" width="60" height="30">','username','gxp');
    const result=await driver.login('drafter');
    safe(result);
    expect(result).toMatchObject({loggedIn:false,autoLoginAttempted:true,captchaRequired:true});
    expect(events).toEqual(['username']);
  },20000);

  it('宿主默认真正无头；旧 headless:false 配置不主动弹窗，仅显式 false 请求可见启动',async()=>{
    const {driver,opts}=await fixture();
    opts.headless=false;
    const {chromium}=await import('playwright');
    const launch=vi.spyOn(chromium,'launch');
    const visible=vi.spyOn(chromium,'launchPersistentContext');
    try{
      const signed=await driver.openTestBrowser('drafter');
      expect(signed).toMatchObject({headless:true,background:true,readyForLogin:false,loggedIn:true});
      const options=launch.mock.calls[0][0];
      expect(options?.headless).toBe(true);
      expect(options?.args).not.toContain('--start-minimized');
      expect(visible).not.toHaveBeenCalled();
      await driver.close();
      // Test the explicit visible request at the launch boundary, without popping up a desktop window.
      visible.mockRejectedValueOnce(new Error('foreground requested'));
      await expect(driver.openTestBrowser('drafter',{headless:false,autoLogin:false})).rejects.toThrow('foreground requested');
      expect(visible.mock.calls[0][1]?.headless).toBe(false);
    }finally{visible.mockRestore();launch.mockRestore()}
  },30000);

  it('本地凭据只使用一次，已登录窗口复用且结果不含凭据',async()=>{
    const {driver,events,safe}=await fixture();
    const signed=await driver.login('drafter');
    safe(signed);
    expect(signed).toMatchObject({loggedIn:true,autoLoginAttempted:true,reused:false});
    const opened=await driver.openTestBrowser('drafter',{headless:true,autoLogin:false});
    safe(opened);
    expect(opened).toMatchObject({loggedIn:true,autoLoginAttempted:false,reused:true});
    expect(await driver.session('drafter')).toEqual({identity:'演示起草人',orgName:'成都分公司'});
    expect(events).toEqual(['username','password','submit']);
  },30000);

  it('关闭自动登录时即使存在凭据也不填写或提交',async()=>{
    const {driver,events,safe}=await fixture();
    const result=await driver.login('drafter',true,true);
    safe(result);
    expect(result).toMatchObject({loggedIn:false,autoLoginAttempted:false});
    expect(events).toEqual([]);
  },30000);

  it.each([
    ['图形验证码','<input placeholder="请输入验证码">'],
    ['短信验证','<input name="smsCode">'],
    ['OTP','<input autocomplete="one-time-code">'],
    ['模态 OTP','<div class="ant-modal"><input autocomplete="one-time-code"></div>'],
    ['子页 MFA','<iframe srcdoc="<p>MFA</p>"></iframe>']
  ])('%s：不填账号密码，也不点击登录',async(_label,markup)=>{
    const {driver,events,safe}=await fixture(markup);
    const result=await driver.login('drafter');
    safe(result);
    expect(result).toMatchObject({loggedIn:false,autoLoginAttempted:false,captchaRequired:true});
    expect(result.message).toContain('headless:false');
    expect(driver.ready('drafter').open).toBe(false);
    expect(events).toEqual([]);
  },30000);

  it.each([
    ['username',['username']],
    ['submit',['username','password','submit']]
  ] as const)('%s 之后才出现验证：立即停止，不再输入或重试',async(trigger,expected)=>{
    const {driver,events,safe}=await fixture('<span>多因素认证</span>',trigger);
    const result=await driver.login('drafter');
    safe(result);
    expect(result).toMatchObject({loggedIn:false,autoLoginAttempted:true,captchaRequired:true});
    expect(result.message).toContain('headless:false');
    expect(driver.ready('drafter').open).toBe(false);
    expect(events).toEqual(expected);
  },30000);
});
