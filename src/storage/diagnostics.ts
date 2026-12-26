import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { home, type Settings } from '../config.js';
import { Blocked } from '../types.js';
import type { BrowserDriver } from '../browser/index.js';
import type { AccountLeasePool } from '../browser/pool.js';

export type DiagnosticRef={path:string;summary:string;kind:'error'|'hang';at:string;screenshot?:string};
export interface DiagnosticScope {
  config:Settings;runId:string;dir:string;caseId:string;step:number|string;action:string;
  lane?:string;role?:string;identity?:string;driver?:Partial<Pick<BrowserDriver,'diagnosticPage'|'abortLane'>>;leases?:AccountLeasePool;
  onDiagnostic?:(ref:DiagnosticRef)=>void;
  onTimeout?:()=>void;
}
type Active={scope:DiagnosticScope;beat:()=>void;child:()=>()=>void;abort:(error:Error)=>void;signal:AbortSignal;parent?:Active};
const active=new AsyncLocalStorage<Active>();
// A failed in-flight Look query can reject several callers with the *same*
// Error. Only coalesce nested catches inside the same branch/run.
const captured=new WeakMap<Error,Map<string,DiagnosticRef>>();

export class HangTimeout extends Blocked {
  constructor(readonly diagnostic:DiagnosticRef,runId:string){
    super('步骤卡死超时，已写入诊断日志');
    captured.set(this,new Map([[runId,diagnostic]]));
  }
}

const sensitive=/(?:password|passwd|passphrase|authorization|api[-_]?key|token|session(?:id|key)|cookie|csrf|secret|bearer\s|credentials?|request\s*body|postData|密码|口令|密钥|验证码|凭据)/i;
const privateId=/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]+)?\b/;
const label=(value:unknown,limit=240)=>{
  if(typeof value!=='string'&&typeof value!=='number')return '';
  const text=String(value).replace(/(?:https?:\/\/[^/\s?#]+)/gi,'').replace(/[?#][^\s]*/g,'')
    .replace(/[\u0000-\u001f]+/g,' ').trim();
  return sensitive.test(text)||privateId.test(text)||/[{[]\s*["']/.test(text)?'（敏感内容已隐藏）':
    text.replace(/\byuan([\d]+)\b/gi,'y***$1').slice(0,limit);
};
function pathname(url:unknown){
  if(typeof url!=='string'||!url)return '';
  try{return label(new URL(url,'http://localhost').pathname)}catch{return ''}
}
function mask(identity?:string){
  return identity&&identity.length>2?identity[0]+'***'+identity.at(-1):'***';
}
const safeName=(name:string|number)=>label(name,96).replace(/[^\w.-]+/g,'_')||'step';
const asObject=(item:unknown):Record<string,unknown>=>typeof item==='object'&&item!==null?item as Record<string,unknown>:{};
function pageFacts(data:Awaited<ReturnType<BrowserDriver['diagnosticPage']>>){
  if(data.hidden)return {hidden:true};
  return {
    pathname:pathname(data.pathname),loading:!!data.loading,
    modalTitles:data.modalTitles?.slice(-5).map(t=>label(t)),toasts:data.toasts?.slice(-5).map(t=>label(t)),
    requests:data.requests?.slice(-10).map(item=>{
      const r=asObject(item);
      return {method:label(r.method,12),pathname:pathname(r.pathname),actionCode:label(r.actionCode,100),
        status:typeof r.status==='number'?r.status:r.status==='pending'?'pending':'failed',
        durationMs:typeof r.durationMs==='number'?r.durationMs:undefined};
    }),
    consoleErrors:data.consoleErrors?.slice(-10).map(item=>{
      const r=asObject(item);
      return {kind:label(r.kind,32),text:label(r.text??item)};
    })
  };
}

const logDir=path.join(home,'logs');
let cleaned='';
function dayOf(date:Date){
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
// Only files produced here are rotated. The same event loop owns all appends.
function append(entry:object){
  const now=new Date(),day=dayOf(now);
  mkdirSync(logDir,{recursive:true,mode:0o700});
  if(cleaned!==day){
    const earlier=new Date(now);
    earlier.setDate(earlier.getDate()-13);
    const cutoff=dayOf(earlier);
    for(const name of readdirSync(logDir)){
      const stamp=/^errors-(\d{4}-\d\d-\d\d)(?:\.1)?\.jsonl$/.exec(name)?.[1];
      if(stamp&&stamp<cutoff)unlinkSync(path.join(logDir,name));
    }
    cleaned=day;
  }
  const file=path.join(logDir,'errors-'+day+'.jsonl');
  const line=JSON.stringify(entry)+'\n';
  if(existsSync(file)&&statSync(file).size+Buffer.byteLength(line)>4*1024*1024)
    renameSync(file,path.join(logDir,'errors-'+day+'.1.jsonl'));
  appendFileSync(file,line,{mode:0o600});
}

export function daemonError(action:string,error:unknown){
  try{
    append({at:new Date().toISOString(),kind:'error',action:label(action),
      summary:label(error instanceof Error?error.message:error)});
  }catch{console.error('本机诊断日志无法写入，请检查磁盘空间和目录权限')}
}

function journal(scope:DiagnosticScope,kind:'error'|'hang',summary:string,stalledMs?:number){
  const date=new Date(),at=date.toISOString();
  const dir=path.join(scope.dir,'diagnostics');
  const name=safeName(scope.caseId)+'-'+safeName(scope.step);
  const file=path.join(dir,name+'-'+date.getTime()+'.json');
  const ref:DiagnosticRef={path:file,summary:label(summary),kind,at};
  const pool=scope.leases?.snapshot();
  const facts={at,kind,summary:ref.summary,runId:label(scope.runId),lane:label(scope.lane),role:label(scope.role),
    account:mask(scope.identity),caseId:label(scope.caseId),step:typeof scope.step==='number'?scope.step:label(scope.step),action:label(scope.action),stalledMs,
    leases:pool&&{held:pool.held.map(h=>({account:mask(h.account),owner:label(h.owner)})),
      waiting:pool.waiting.map(w=>({owner:label(w.owner),accounts:w.accounts.map(mask)}))}};
  const save=(extra:object)=>{
    try{
      mkdirSync(dir,{recursive:true,mode:0o700});
      writeFileSync(file,JSON.stringify({...facts,...extra},null,2),{mode:0o600});
    }catch{ref.path='';daemonError('diagnostics','诊断包无法写入，请检查目录权限')}
  };
  // Commit the minimal evidence before attempting to talk to a hung page.
  save({});
  try{append({...facts,path:ref.path})}catch{console.error('无法追加本机诊断日志')}
  const capture=async()=>{
    if(!scope.driver?.diagnosticPage||!scope.role)return;
    const image=path.join(dir,(kind==='hang'?'hang-':'error-')+name+'.png');
    const info=await scope.driver.diagnosticPage(scope.role,image);
    if(!info.hidden&&info.screenshot===image&&existsSync(image))ref.screenshot=image;
    save({page:pageFacts(info),screenshot:ref.screenshot});
  };
  let timer:NodeJS.Timeout;
  const done=Promise.race([capture().catch(()=>{}),new Promise<void>(ok=>{timer=setTimeout(ok,1100)})])
    .finally(()=>clearTimeout(timer));
  return {ref,done};
}

export function heartbeat(){active.getStore()?.beat()}
// A voluntary handoff has no elapsed-step deadline. Suspend only the
// current step, not another lane, a pending write, or the whole service.
export async function waitForOperator<T>(done:Promise<T>):Promise<T>{
  const resume=active.getStore()?.child();
  try{return await done}finally{resume?.()}
}
export function watchRole(role:string,identity?:string){
  const ctx=active.getStore();
  if(ctx)Object.assign(ctx.scope,{role,identity});
}
export function executionAborted(){
  for(let ctx=active.getStore();ctx;ctx=ctx.parent)if(ctx.signal.aborted)return true;
  return false;
}
export async function diagnose(scope:DiagnosticScope,error:unknown):Promise<DiagnosticRef>{
  const refs=error instanceof Error?captured.get(error)??new Map<string,DiagnosticRef>():undefined;
  const prior=refs?.get(scope.runId);
  if(prior)return prior;
  const message=error instanceof Error?error.message:String(error);
  const {ref,done}=journal(scope,error instanceof HangTimeout?'hang':'error',message);
  if(error instanceof Error&&refs){
    refs.set(scope.runId,ref);
    captured.set(error,refs);
  }
  await done;
  return ref;
}

/** A child step owns the timeout while it runs. Heartbeats reflect actual
 * progress (step transitions/receipts), not a polling loop or network traffic. */
export async function watch<T>(scope:DiagnosticScope,work:(signal:AbortSignal)=>Promise<T>):Promise<T>{
  const parent=active.getStore();
  if(executionAborted())throw new Blocked('执行已终止');
  const current:DiagnosticScope={...parent?.scope,...scope};
  const resume=parent?.child();
  const controller=new AbortController();
  const warn=current.config.automation?.hangThresholdMs??Math.max(20000,current.config.browser.timeoutMs);
  const hard=current.config.automation?.hardTimeoutMs??warn*2;
  let warning:NodeJS.Timeout,stop:NodeJS.Timeout;
  let rejectTimeout:(error:Error)=>void;
  const failure=new Promise<never>((_,reject)=>{rejectTimeout=reject});
  let reported:DiagnosticRef|undefined;
  let closed=false,children=0;
  const clear=()=>{clearTimeout(warning);clearTimeout(stop)};
  const abort=(reason:Error)=>{
    if(closed||controller.signal.aborted)return;
    clear();
    rejectTimeout(reason);
    controller.abort(reason);
  };
  const report=(since:number)=>{
    if(reported)return reported;
    const {ref,done}=journal(current,'hang','步骤无进展：'+current.action,Date.now()-since);
    reported=ref;
    current.onDiagnostic?.(ref);
    void done.then(()=>{if(!closed&&ref.screenshot)current.onDiagnostic?.(ref)});
    return ref;
  };
  const beat=()=>{
    if(closed||controller.signal.aborted||children)return;
    clear();
    const since=Date.now();
    reported=undefined;
    warning=setTimeout(()=>report(since),warn);
    stop=setTimeout(()=>{
      const ref=report(since);
      abort(new HangTimeout(ref,current.runId));
      current.onTimeout?.();
      void current.driver?.abortLane?.().catch(()=>{});
    },hard);
  };
  // Several independent Look probes may be nested at once. The parent clock
  // resumes only once the last child finishes, never in the middle of a probe.
  const child=()=>{clear();children++;return ()=>{children--;beat()}};
  const cancel=()=>abort(parent?.signal.reason??new Blocked('上级任务已终止'));
  parent?.signal.addEventListener('abort',cancel,{once:true});
  beat();
  try{
    return await Promise.race([failure,active.run({scope:current,beat,child,abort,signal:controller.signal,parent},
      ()=>work(controller.signal))]);
  }catch(error){
    closed=true;clear();
    if(!controller.signal.aborted&&!executionAborted()){
      const ref=await diagnose(current,error);
      current.onDiagnostic?.(ref);
    }
    throw error;
  }finally{
    closed=true;clear();parent?.signal.removeEventListener('abort',cancel);resume?.();
  }
}

export async function watchLook<T>(name:string,timeoutMs:number,work:()=>Promise<T>):Promise<T>{
  const parent=active.getStore();
  const action='Look:'+name;
  if(parent){
    try{return await watch({...parent.scope,action},work)}
    catch(error){
      // A probe helper may catch an ordinary Look exception and try another
      // query. Never let that recovery path swallow a hard step timeout.
      if(error instanceof HangTimeout)parent.abort(error);
      throw error;
    }
  }
  const warn=Math.max(timeoutMs,20000);
  const timer=setTimeout(()=>daemonError(action,'Look 调用无进展，等待超时中止'),warn);
  let stop:NodeJS.Timeout;
  const deadline=new Promise<never>((_,reject)=>{
    stop=setTimeout(()=>reject(new Blocked('Look 调用卡死超时')),warn*2);
  });
  try{return await Promise.race([work(),deadline])}
  catch(error){daemonError(action,error);throw error}
  finally{clearTimeout(timer);clearTimeout(stop!)}
}
