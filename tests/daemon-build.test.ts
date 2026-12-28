import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

it('请求端中途断连：完成原操作但不向已结束的流回复，stop 仍关闭监听',async()=>{
  const {createPipeServer}=await import('../src/daemon/pipe.js');
  const token=randomUUID();
  let complete!:()=>void;
  const waiting=new Promise<void>(resolve=>{complete=resolve});
  const handle=vi.fn(async()=>{await waiting;return {status:'STOPPED'}});
  const server=createPipeServer({handle},token);
  await once(server.listen(0,'127.0.0.1'),'listening');
  const connected=once(server,'connection');
  const client=createConnection((server.address() as AddressInfo).port,'127.0.0.1');
  const [peer]=await connected as [Socket];
  try{
    const closed=once(peer,'close');
    client.end(JSON.stringify({token,input:{op:'stop'}})+'\n');
    await closed;
    expect(handle).toHaveBeenCalledExactlyOnceWith({op:'stop'});
    const late=vi.spyOn(peer,'end');
    const stopped=once(server,'close');
    complete();
    await stopped;
    expect(late).not.toHaveBeenCalled();
    expect(server.listening).toBe(false);
  }finally{
    complete();client.destroy();peer.destroy();
    if(server.listening)server.close();
  }
});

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
      if(mode==='window'&&op==='task'){
        socket.end(JSON.stringify({ok:true,data:{status:'NEEDS_NATIVE',branch:'A4.children',runId:'original',next:'bind'}})+'\n');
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

it('活动旧服务缺少凭据诊断时，单独报告新版登记检查并保留原任务',async()=>{
  const {request,calls,dir}=await previous('legacy');
  const config=JSON.parse(readFileSync('config/environments.example.json','utf8'));
  writeFileSync(join(dir,'config.json'),JSON.stringify(config));
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(dir,'credentials.local.json'));
  const state=await request({op:'doctor',detail:true,host:'codex'});
  expect(state).toMatchObject({staleDaemon:true,activeTask:'unfinished',localReadiness:{
    source:'local-config',credentialIssues:{drafter:{code:'NOT_REGISTERED'}}
  }});
  for(const op of ['status','login'] as const)
    await expect(request({op,planId:randomUUID()})).rejects.toThrow('按计划关联看板');
  expect(calls).not.toContain('status');
  expect(calls).not.toContain('stop');
  expect(calls).not.toContain('login');
});

it('不把泳道、分支令牌和默认专用计划交给缺少多任务能力的旧服务',async()=>{
  const {request,calls}=await previous('window');
  await expect(request({op:'login',host:'codex',role:'drafter',laneId:'W2'})).rejects.toThrow('旧服务');
  await expect(request({op:'plan',host:'antigravity',suite:'smoke',page:'previewer.html'})).rejects.toThrow('显式原生');
  await expect(request({op:'task',host:'codex',command:{action:'next',taskId:randomUUID(),runId:randomUUID()}}))
    .rejects.toThrow('多任务');
  await expect(request({op:'doctor',host:'codex',observe:{planId:randomUUID()}})).rejects.toThrow('显式原生');
  expect(calls).toEqual(['ping','ping','ping','ping']);
  const taskId=randomUUID();
  expect(await request({op:'task',host:'codex',command:{action:'next',taskId}})).toMatchObject({
    status:'BLOCKED',runId:'original',next:'await_user',staleDaemon:true
  });
  expect(await request({op:'task',host:'codex',command:{action:'next',taskId,executionMode:'native'}}))
    .toMatchObject({status:'NEEDS_NATIVE',runId:'original',next:'bind'});
});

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
