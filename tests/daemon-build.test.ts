import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

// Only the previous daemon's wire responses are injected. The client, restart
// lock, spawned replacement and its ping all use the current compiled build.
async function previous(mode:'idle'|'busy'|'window'|'legacy'|'policy'){
  const dir=mkdtempSync(join(tmpdir(),'gxp-build-'));
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.resetModules();
  const {home,version}=await import('../dist/config.js');
  expect(home).toBe(dir);
  const {request,buildStamp}=await import('../dist/daemon/pipe.js');
  const token=randomUUID();
  const pipe=process.platform==='win32'?'\\\\.\\pipe\\gxp-build-'+randomUUID():join(dir,'old.sock');
  const calls:string[]=[];
  const ping={version:'0.2.0',pid:process.pid,...(mode==='legacy'||mode==='policy'?{}:{
    pkgVersion:version,buildStamp:'previous-build',busy:mode==='busy',protectedSession:mode==='window'
  })};
  const doctor={version,session:{open:false,pinned:false},
    ...(mode==='legacy'?{activeTask:'unfinished'}:{})};
  const server=createServer(socket=>{
    socket.setEncoding('utf8');
    let buffer='';
    socket.on('data',chunk=>{
      buffer+=chunk;
      if(!buffer.includes('\n'))return;
      const incoming=JSON.parse(buffer);
      const op=incoming.input.op;
      calls.push(op);
      if(incoming.token!==token){socket.destroy();return}
      if(mode==='policy'&&op==='doctor'){
        socket.end(JSON.stringify({ok:false,message:"automation.displayName Required; automation Unrecognized key(s) in object: 'allowedAccounts', 'excludedAccounts'"})+'\n');
        return;
      }
      if(mode==='policy'&&op==='status'){
        socket.end(JSON.stringify({ok:true,data:{status:'NEEDS_NATIVE',phase:'待核回执'}})+'\n');
        return;
      }
      const data=op==='ping'?ping:op==='doctor'?doctor:{status:'STOPPED'};
      socket.end(JSON.stringify({ok:true,data})+'\n',()=>{
        if(op==='stop')server.close();
      });
    });
  });
  await once(server.listen(pipe),'listening');
  writeFileSync(join(dir,'daemon.json'),JSON.stringify({pipe,token}),{mode:0o600});
  close=async()=>{
    try{await request({op:'stop'})}
    finally{
      if(server.listening)server.close();
      rmSync(dir,{recursive:true,force:true,maxRetries:5});
    }
  };
  return {request,buildStamp,version,calls,dir};
}

let close:(()=>Promise<void>)|undefined;
afterEach(async()=>{
  try{await close?.()}
  finally{close=undefined;vi.unstubAllEnvs();vi.resetModules()}
});

it('构建变化时先优雅停止空闲 daemon，拉起真实新进程；一致时复用同一个 PID',async()=>{
  const {request,buildStamp,version,calls}=await previous('idle');
  const [first,other]=await Promise.all([request({op:'ping',host:'codex'}),request({op:'ping',host:'antigravity'})]);
  expect(calls.filter(op=>op==='stop')).toHaveLength(1);
  expect(first).toMatchObject({version:'0.2.0',pkgVersion:version,buildStamp:buildStamp(),busy:false,pid:expect.any(Number)});
  expect(first).not.toMatchObject({pid:process.pid});
  expect(other).toEqual(first);
  expect(await request({op:'ping'})).toEqual(first);
  expect(await request({op:'doctor',host:'codex'})).toMatchObject({staleDaemon:false});
},25000);

it.each(['busy','window','legacy'] as const)('构建过期但有执行任务、专用窗口或旧协议活动清单（%s），仅提示，不停止',async mode=>{
  const {request,calls}=await previous(mode);
  const state=await request({op:'doctor',host:'antigravity'});
  expect(state).toMatchObject({staleDaemon:true,notice:expect.stringContaining('新版')});
  if(mode==='legacy')expect(state).toMatchObject({activeTask:'unfinished'});
  expect(calls).not.toContain('stop');
},15000);

it('旧服务不识别新账号策略时保留旧回执，报告本机自检而不派发新登录',async()=>{
  const {request,calls,dir,version}=await previous('policy');
  const config=JSON.parse(readFileSync('config/environments.example.json','utf8'));
  config.browser.roles={drafter:{account:'draft',identity:'yuan1'}};
  config.automation={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan']};
  writeFileSync(join(dir,'config.json'),JSON.stringify(config));
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(dir,'credentials.local.json'));
  const state=await request({op:'doctor',detail:true,host:'codex'});
  expect(state).toMatchObject({pkgVersion:version,staleDaemon:true,source:'local-config',status:'RESTART_REQUIRED',
    roles:{drafter:{identity:'yuan1',hasCredential:false,policyBlocked:false}},
    automation:{dualSignAccounts:['yuan1','yuan2']}});
  expect(await request({op:'status',taskId:randomUUID()})).toMatchObject({status:'NEEDS_NATIVE',phase:'待核回执'});
  await expect(request({op:'login',role:'drafter'})).rejects.toThrow('旧服务');
  expect(calls).not.toContain('login');
  expect(calls).not.toContain('stop');
},15000);
