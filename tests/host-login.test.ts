import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('宿主复用同一个已登录角色；自检只返回本地凭据可用性',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-host-auth-'));
  const password=randomUUID(),username=randomUUID();
  const server=createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
    res.end(`<!DOCTYPE html><form onsubmit="event.preventDefault();this.hidden=true;who.hidden=false">
      <input name="username"><input type="password"><button type="submit">登录</button></form>
      <span id="who" hidden>qaHost</span><span id="org">演示</span>`);
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const cfg=JSON.parse(readFileSync('config/environments.example.json','utf8'));
  Object.assign(cfg.browser,{baseUrl,allowedOrigins:[baseUrl],pages:{},orgName:'演示',identitySelector:'#who',
    orgSelector:'#org',roles:{drafter:{account:'draft',identity:'qaHost'},qa:{account:'qa',identity:'yuan2'},
      reviewer:{account:'reviewer',identity:'yuan1'}}});
  delete cfg.browser.orgHoverSelector;
  delete cfg.browser.orgIdSelector;
  cfg.automation={accountId:'qaHost',allowSelfReview:false};
  cfg.navigation={};
  writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
  const credentials=join(dir,'credentials.local.json');
  writeFileSync(credentials,JSON.stringify({roles:{drafter:{username,password},reviewer:{username,password}}}));
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',credentials);
  vi.resetModules();
  try{
    const {Service}=await import('../src/daemon/service.js');
    const svc=new Service();
    try{
      vi.spyOn(svc as any,'getLook').mockResolvedValue({currentScope:async()=>({project_id:'P',app_id:'A'})});
      const status=await svc.handle({op:'doctor',host:'antigravity',detail:true});
      expect(status).toMatchObject({pkgVersion:expect.any(String),staleDaemon:false,
        roles:{drafter:{identity:'qaHost',hasCredential:true,policyBlocked:false},qa:{hasCredential:false,policyBlocked:false}},
        automation:{allowSelfReview:false,accountId:'qaHost',dualSignAccounts:['yuan1','yuan2']}});
      const start=await svc.handle({op:'login',host:'codex',headless:true,role:'drafter'});
      expect(start).toMatchObject({loggedIn:true,autoLoginAttempted:true,background:true});
      const next=await svc.handle({op:'login',host:'antigravity',headless:true,autoLogin:false,role:'drafter'});
      expect(next).toMatchObject({loggedIn:true,reused:true,autoLoginAttempted:false});
      const manual=await svc.handle({op:'login',host:'antigravity',headless:true,autoLogin:false,role:'reviewer'});
      expect(manual).toMatchObject({loggedIn:false,autoLoginAttempted:false,readyForLogin:false,headless:true,
        message:expect.stringContaining('headless:false')});
      expect(svc.driver.ready('reviewer').open).toBe(false);
      const result=JSON.stringify({status,start,next,manual});
      expect([username,password,'credentials.local.json'].some(x=>result.includes(x))).toBe(false);
    }finally{await svc.handle({op:'stop'})}
  }finally{
    server.closeAllConnections();server.close();
    vi.unstubAllEnvs();vi.resetModules();
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
},30000);
