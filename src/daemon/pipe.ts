import { createConnection,createServer,type Socket } from 'node:net';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { platform } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkedError,home,loadConfig,root,version } from '../config.js';
import { Blocked } from '../types.js';
import type { Input, Service } from './service.js';

const stateFile=path.join(home,'daemon.json');
interface State{pipe:string;token:string;staleDaemon?:boolean;incompatiblePolicy?:boolean;planMonitor?:boolean;fleetMonitor?:boolean}
type Ping={version:string;pkgVersion?:string;buildStamp?:string;busy?:boolean;protectedSession?:boolean;planMonitor?:boolean;fleetMonitor?:boolean};
const artifacts=['daemon/pipe','daemon/service','daemon/task-registry','daemon/dashboard-overview-client',
  'browser/pool','adapters/native-ui','acceptance/assisted','acceptance/tasks'];

/** Clients may outlive a rebuild. Read the package version from disk, not the module cache. */
export function buildStamp(){
  const version=JSON.parse(readFileSync(path.join(root,'package.json'),'utf8')).version;
  return [version,...artifacts.map(name=>{
    const file=statSync(path.join(root,'dist',name+'.js'),{throwIfNoEntry:false});
    return file?file.mtimeMs+':'+file.size:'missing';
  })].join('|');
}
type Reply={ok:true;data:unknown}|{ok:false;message:string};
function current():State|undefined{
  if(!existsSync(stateFile))return;
  const s:State=JSON.parse(readFileSync(stateFile,'utf8'));
  if(!s.pipe||!s.token)throw new Blocked('常驻服务地址无效');
  return s;
}
function frame(sock:Socket,limit:number,cb:(s:string)=>void){
  let data='';
  sock.setEncoding('utf8');
  const read=(chunk:string)=>{
    data+=chunk;
    if(data.length>limit){sock.destroy(new Error('消息过长'));return}
    const end=data.indexOf('\n');
    if(end>=0){sock.off('data',read);cb(data.slice(0,end))}
  };
  sock.on('data',read);
}
export function createPipeServer(service:Pick<Service,'handle'>,token:string){
  const server=createServer(sock=>{
    sock.on('error',()=>{});
    sock.setTimeout(180000,()=>sock.destroy());
    frame(sock,131072,async line=>{
      let reply:Reply;
      let shutdown=false;
      try{
        const req=JSON.parse(line);
        if(req.token!==token)throw new Blocked('无效本机会话');
        const data=await service.handle(req.input);
        shutdown=req.input.op==='stop';
        reply={ok:true,data};
      }catch(e){reply={ok:false,message:checkedError(e)}}
      // A client timeout only abandons the response. The server must finish
      // journalling the request, including a stop whose caller went away.
      if(!sock.destroyed&&!sock.writableEnded)sock.end(JSON.stringify(reply)+'\n');
      if(shutdown&&server.listening)server.close();
    });
  });
  return server;
}
export function startServer(){
  const id=randomUUID();
  const pipe=platform()==='win32'?'\\\\.\\pipe\\gxp-cpmtest-'+id:path.join(home,'ipc-'+id);
  const token=randomUUID();
  mkdirSync(home,{recursive:true});
  return import('./service.js').then(async ({Service})=>{
    const service=new Service();
    // The installed app can reconnect before the first plan or status call.
    await service.progress.dashboard();
    const server=createPipeServer(service,token);
    server.listen(pipe,()=>{
      const temp=stateFile+'.'+id;
      writeFileSync(temp,JSON.stringify({pipe,token}),{mode:0o600});
      renameSync(temp,stateFile);
      process.send?.({ready:true});process.disconnect?.();
    });
  });
}
async function exchange(s:State,input:Input,timeout=175000):Promise<unknown>{
  return new Promise((resolve,reject)=>{
    const sock=createConnection(s.pipe);
    sock.on('error',reject);
    sock.once('connect',()=>sock.write(JSON.stringify({token:s.token,input})+'\n'));
    sock.setTimeout(timeout,()=>sock.destroy(new Error('本机请求超时，请查询 status，勿重复执行')));
    frame(sock,12*1024*1024,line=>{
      try{
        const r:Reply=JSON.parse(line);
        if(r.ok)resolve(r.data);else reject(new Blocked(r.message));
      }catch(e){reject(e)}
      sock.end();
    });
    sock.once('end',()=>reject(Object.assign(new Error('常驻服务未完成请求'),{code:'ECONNRESET'})));
  });
}
const gone=(e:unknown)=>['ECONNREFUSED','ENOENT'].includes((e as NodeJS.ErrnoException).code??'');
async function waitForShutdown(s:State){
  const until=Date.now()+10000;
  while(Date.now()<until){
    try{await exchange(s,{op:'ping'},1200)}
    catch(e){
      if(gone(e))return;
      if(!['ECONNRESET','EPIPE'].includes((e as NodeJS.ErrnoException).code??''))throw e;
    }
    await wait(60);
  }
  throw new Blocked('旧常驻服务尚未退出，请稍后查看状态，未启动第二个服务');
}

function rejectsAccountPolicy(e:unknown){
  return e instanceof Blocked&&/automation Unrecognized key\(s\)[^;]*(allowedAccounts|excludedAccounts)/.test(e.message);
}

async function alive(mode:'probe'|'upgrade'|'stop'='probe'):Promise<State|undefined>{
  const s=current();if(!s)return;
  let pong:Ping;
  try{
    pong=await exchange(s,{op:'ping'},2200) as Ping;
  }catch(e){if(gone(e))return;throw e}
  if(mode==='stop')return s;
  if(pong?.version!=='0.2.0'){
    throw new Blocked('常驻服务协议不同，请先处理进行中的测试和未保存页面，再手动 stop、start');
  }
  if(pong.buildStamp===buildStamp())return s;
  const stale={...s,staleDaemon:true,planMonitor:pong.planMonitor,fleetMonitor:pong.fleetMonitor};
  if(pong.busy||pong.protectedSession)return stale;
  // Older compatible servers had no busy flag. A missing flag never proves idleness.
  if(pong.busy===undefined){
    try{
      const status=await exchange(s,{op:'doctor',host:'codex'},5000) as {
        activeTask?:string;activeRun?:string;session?:{open:boolean}};
      if(status.activeTask||status.activeRun||status.session?.open!==false)return stale;
    }catch(e){
      // Pre-0.9 doctor re-parses config even when an old task is waiting for
      // a receipt. A schema failure is never permission to replace that daemon.
      if(rejectsAccountPolicy(e))return {...stale,incompatiblePolicy:true};
      throw e;
    }
  }
  // The startup lock serializes the entire stop + restart across both MCP hosts.
  if(mode!=='upgrade')return;
  try{await exchange(s,{op:'stop'},12000)}
  catch(e){
    // A task may have started since the last ping. The server owns the final veto.
    if(e instanceof Blocked)return stale;
    if(!gone(e))throw e;
  }
  await waitForShutdown(s);
}
async function launch(){
  mkdirSync(home,{recursive:true});
  const {openSync,closeSync,unlinkSync}=await import('node:fs');
  const lock=path.join(home,'startup.lock');
  let file:number;
  try{file=openSync(lock,'wx')}
  catch(e){
    if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
    if(Date.now()-statSync(lock).mtimeMs>30000)throw new Blocked('启动锁过期，请核对运行进程后移除 '+lock);
    for(let i=0;i<220&&existsSync(lock);i++)await wait(120);
    const live=await alive();if(live)return live;
    throw new Blocked('常驻服务仍在启动');
  }
  try{
    const existing=await alive('upgrade');if(existing)return existing;
    const child=spawn(process.execPath,[fileURLToPath(new URL('./start.js',import.meta.url))],{
      stdio:['ignore','ignore','ignore','ipc'],windowsHide:true,detached:true});
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('启动超时，请先检查 doctor')),12000);
      child.once('error',e=>{clearTimeout(timer);reject(e)});
      child.once('exit',()=>{clearTimeout(timer);reject(new Error('启动失败，请检查配置'))});
      child.once('message',(m:{ready?:boolean;error?:string})=>{
        clearTimeout(timer);if(m.ready)resolve();else reject(new Error(m.error));
      });
    }).finally(()=>{child.unref();child.channel?.unref()});
    const state=current();if(!state)throw new Error('启动时未返回服务地址');return state;
  }finally{closeSync(file);unlinkSync(lock)}
}
const policyNotice='旧服务无法加载新账号策略。当前仅显示本机配置自检，请先核对原任务回执并安全结束旧服务，再使用新版执行。';
async function localPolicyStatus(input:Input){
  const config=loadConfig();
  const {readiness}=await import('./service.js');
  return {host:input.host??'cli',pkgVersion:version,staleDaemon:true,status:'RESTART_REQUIRED',
    source:'local-config',notice:policyNotice,...(input.detail?readiness(config):{roles:Object.keys(config.browser.roles)})};
}

export async function request(input:Input){
  const s=await alive(input.op==='stop'?'stop':'probe');
  if(!s&&input.op==='stop')return {status:'STOPPED'};
  const peer=s??await launch();
  const statusOnly=input.op==='doctor'&&!input.observe&&!input.progress;
  // Older daemons ignore planId on status/login and could return an unrelated run.
  if(peer.staleDaemon&&!peer.planMonitor&&input.planId&&(input.op==='status'||input.op==='login'))
    throw new Blocked('当前旧服务不支持按计划关联看板，请用原 taskId、runId 或 traceId 查询进度，空闲后自动更新');
  // Old daemons can ignore a lane or issue an implicit native plan. Do not
  // downgrade a scoped request to the root session. Preserve original reads.
  if(peer.staleDaemon&&!peer.fleetMonitor&&(
    input.laneId||input.reviewFlow||input.op==='login'&&input.runId||
    input.observe&&input.executionMode!=='native'||
    input.op==='plan'&&input.host&&input.host!=='cli'||
    input.command&&(input.command.action==='start'||input.command.action==='fallback'||
      'dispatchId' in input.command||input.command.action==='next'&&input.command.runId)))
    throw new Blocked('旧服务不支持多任务和显式原生路由，请先核对原任务、回执和专用窗口，安全升级后重试');
  if(peer.incompatiblePolicy){
    if(statusOnly)return localPolicyStatus(input);
    const control=input.op==='task'&&['pause','cancel'].includes(input.command?.action??'');
    if(!control&&!['ping','status','report','failures','pause','cancel'].includes(input.op))
      throw new Blocked(policyNotice);
  }
  let data:unknown;
  try{data=await exchange(peer,input)}
  catch(e){
    if(statusOnly&&peer.staleDaemon&&rejectsAccountPolicy(e))return localPolicyStatus(input);
    throw e;
  }
  // A pre-0.14 task can advance from an assisted group to an implicit native
  // branch. Keep the completed group's result, but never issue a browser guide
  // from that response. Read-only progress still reports the original state.
  const command=input.command;
  if(peer.staleDaemon&&!peer.fleetMonitor&&command&&['next','batch','retry','resume'].includes(command.action)
    &&!(command.action==='next'&&command.executionMode==='native')
    &&data&&typeof data==='object'&&'status' in data&&data.status==='NEEDS_NATIVE'){
    return {...data,staleDaemon:true,status:'BLOCKED',next:'await_user',
      phase:'旧服务返回原生断点，请保留原页和回执，仅在本人明确指定后用 next 和 executionMode:native 续接'};
  }
  if(input.op==='doctor'&&peer.staleDaemon){
    // Keep the old daemon's live task and role status separate from the new
    // client's registration diagnostics. Never stop a task to diagnose login.
    const status={...data as object,staleDaemon:true,notice:'已有新版，当前任务或专用窗口仍在使用；空闲后下次连接自动更新。'};
    if(statusOnly&&input.detail&&!('credentialIssues' in status)){
      const {credentialReadiness}=await import('../credentials.js');
      return {...status,localReadiness:{source:'local-config',...credentialReadiness(loadConfig())}};
    }
    return status;
  }
  return data;
}
