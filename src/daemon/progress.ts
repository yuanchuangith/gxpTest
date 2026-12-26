import { randomUUID } from 'node:crypto';
import { createServer,type IncomingMessage,type ServerResponse } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { accountKey, home } from '../config.js';
import { Blocked,key } from '../types.js';
import type { Batch, Plan } from '../engine/model.js';
import type { LiveFeed } from '../browser/live.js';
import { commandSchema, InputRejected, type TabControl } from '../browser/control.js';
import type { Store } from '../storage/index.js';
import type { DiagnosticRef } from '../storage/diagnostics.js';
import { dashboard } from './dashboard.js';
import { taskDashboard } from './task-dashboard.js';

const states=['PASSED','FAILED','BLOCKED','UNVERIFIED','SKIPPED','PENDING'] as const;
const phases=['前置核对','选入业务对象','填写基础字段','保存分发单位','编辑申请明细','填写审批矩阵','发起并核对回执',
  '审批','核对已办','办结核数','登记问题','结束'] as const;
export const observe=z.object({planId:z.string().uuid()}).strict();
export const milestone=z.enum(['submitted','settled']);
export const nativeProgress=z.object({traceId:z.string().uuid(),caseId:key,phase:z.enum(phases),
  outcome:z.enum(['PASSED','FAILED','BLOCKED','UNVERIFIED','SKIPPED']).optional(),finish:z.boolean().optional()}).strict();
type Context=z.infer<typeof nativeProgress>;
type Case={id:string;title:string;status:typeof states[number];step:number;total:number;
  lane?:string;diagnostic?:DiagnosticRef;
  itemId?:string;itemIds?:string[];byItem?:Record<string,string>;
  reason?:string;mode?:string;reused?:boolean;evidence?:string;attempts?:number};
type Line={at:string;name:string;caseId:string;ms?:number;ok:boolean};
export type Progress={
  lanes?:Array<{id:string;accounts:string[];branchId:string;step:string}>;
  checklist?:{items:{id:string;title:string;status:string;baseline?:string}[];totals:Record<string,number>;
    recipes?:Record<string,{role:string;expect:string;procedure:string[];calibration:string[]}>;
    summary:{requirements:number;scenarios:number;rules:number;actions:string[]};warning?:string;pending?:string};
  id:string;host:string;mode:string;title:string;phase:string;status:string;current?:string;
  seq:number;started:string;updated:string;cases:Case[];counts:Record<string,number>;lines:Line[];
  metrics:Record<string,number>;evidence:NonNullable<Batch['evidence']>;object:string;
  issues:Array<{caseId:string;status:string;index?:string;picture:boolean;diagnostic?:DiagnosticRef}>;
};
const totals=(cases:Case[])=>Object.fromEntries(states.map(s=>[s,cases.filter(c=>c.status===s).length]));
const checks:Record<string,string>={reissueInput:'补发输入行',reissueSettlement:'补发落账和任务',
  recordApplyDetails:'三态明细与正文',recordApplyPages:'页数和打印配置',workflowReceipt:'流程回执'};
const labels:Record<string,string>={open:'打开页面',click:'点击',select:'选择',assertRow:'核对明细',editRow:'编辑明细',
  fill:'填写',selectMember:'选择审批人',selectDepartment:'选择部门',pickRecord:'选入对象',preview:'核实正文预览',
  assertEmpty:'检查空白表单',assertValue:'回读字段',capture:'绑定业务标识',workflow:'核对审批链',db:'核库',
  approveVerified:'同意回执',returnVerified:'退回回执',selectRow:'定位本批单据',assertVisible:'核对页面标识'};
const controls:Record<string,string>={adjustmentType:'调整类型',training:'培训',departmentApprover:'部门审核人',
  qaApprover:'QA',responsibleApprover:'责任人',recordCopies:'份数',recordPurpose:'用途',recordRange:'打印范围',
  recordPaper:'纸张',addDocument:'普通文件',addTemplate:'模板记录',addCombination:'组合记录',
  saveDistribution:'保存分发单位',saveRecord:'保存明细',submitReissue:'发起补发',submitRecordApply:'发起申请',
  distributionCopies:'纸质分发数量',reissueReason:'申请理由',agree:'同意',noTrainingReason:'不培训理由'};
function describe(event:string) {
  const [verb,key]=event.split(':');
  const fields=key?.split(',').map(k=>controls[k]??checks[k]).filter(Boolean)??[];
  return [labels[verb]??'核对业务步骤',...fields].join(' · ');
}
function base(plan:Plan,id:string,at:string) {
  const p=plan.parameters;
  const title=p?.scenario==='dms.reissue'?'DMS 文件补发':p?'RMS 记录使用申请':plan.suite;
  const object=p?.scenario==='dms.reissue'?p.objects.length+' 个对象 · '+p.distributions.length+' 个分发单位':
    p?'3 条明细 · Y / N / NULL':'';
  return {id,host:plan.host??'cli',mode:plan.executionMode??'dedicated',title,object,started:at};
}
export function projectRun(b:Batch):Progress {
  const accounts=[...new Set(Object.values(b.sessions).map(s=>accountKey(s.identity)))];
  const cases:Case[]=b.plan.cases.map((c,i)=>{
    const r=b.results.find(r=>r.id===c.id);
    return {id:c.id,title:c.title,status:r?.status??'PENDING',total:c.steps.length,step:r?.step??(i===b.caseIndex?b.stepIndex:0),
      lane:b.lane,diagnostic:r?.diagnostic??(i===b.caseIndex?b.diagnostic:undefined)};
  });
  return {...base(b.plan,b.id,b.startedAt??b.createdAt),status:b.status,phase:b.phase??'等待本人确认',
    lanes:b.lane||accounts.length?(['RUNNING','PAUSING','STOPPING'].includes(b.status)?[
      {id:b.lane??'',accounts,branchId:b.plan.cases[b.caseIndex]?.id??b.plan.suite,step:b.phase??''}
    ]:[]):undefined,
    current:b.plan.cases[b.caseIndex]?.id,updated:b.updatedAt,seq:b.eventSeq??0,cases,counts:totals(cases),
    metrics:b.metrics??{},evidence:b.evidence??[],lines:b.events.map(e=>({at:e.at,name:describe(e.name),
      caseId:e.caseId,ms:e.ms,ok:e.outcome==='ok'})),issues:b.results.filter(r=>!['PASSED','SKIPPED'].includes(r.status))
      .map<Progress['issues'][number]>(r=>({caseId:r.id,status:r.status,index:r.issueId,picture:!!r.screenshot,diagnostic:r.diagnostic}))
      .concat(b.diagnostic&&!b.results.some(r=>r.diagnostic?.path===b.diagnostic?.path)
        ?[{caseId:b.plan.cases[b.caseIndex]?.id??'setup',status:b.status,index:b.issueId,picture:!!b.diagnostic.screenshot,diagnostic:b.diagnostic}]:[])};
}
export function progressBrief(p:Progress){
  return {runId:p.id,host:p.host,executionMode:p.mode,status:p.status,phase:p.phase,eventSeq:p.seq,updated:p.updated,
    current:p.current,totals:p.counts,step:p.cases.find(c=>c.id===p.current)?.step,issues:p.issues.slice(-3),
    evidence:p.evidence.at(-1),metrics:p.metrics,lanes:p.lanes};
}
export class Observations {
  constructor(private store:Store,private environment:string) {}
  create(plan:Plan){
    if(plan.executionMode!=='native'||!plan.host)throw new Blocked('只能为原生计划创建观察记录');
    const at=new Date().toISOString();
    const cases:Case[]=plan.cases.map(c=>({id:c.id,title:c.title,status:'PENDING',step:0,total:0}));
    const p:Progress={...base(plan,randomUUID(),at),seq:1,status:'OBSERVING',phase:'等待首个业务节点',updated:at,
      cases,counts:totals(cases),metrics:{},lines:[],issues:[],evidence:[]};
    this.store.put('trace-plan',p.id,plan.id);
    this.store.put('trace',p.id,p);return p;
  }
  get(traceId:string,host?:string){
    const p=this.store.get<Progress>('trace',traceId);
    if(host&&host!==p.host)throw new Blocked('原生观察记录宿主不一致');
    return p;
  }
  validate(ctx:Context,host?:string){
    const p=this.get(ctx.traceId,host);
    if(p.status!=='OBSERVING'||!p.cases.some(c=>c.id===ctx.caseId&&c.status==='PENDING'))
      throw new Blocked('观察记录已结束或用例不属于当前计划');
    return p;
  }
  append(ctx:Context,host:string|undefined,ok:boolean,check?:string){
    const p=this.validate(ctx,host);
    p.updated=new Date().toISOString();p.seq++;p.current=ctx.caseId;p.phase=ctx.phase;
    const c=p.cases.find(r=>r.id===ctx.caseId)!;
    const outcome=ok?ctx.outcome:'UNVERIFIED';
    c.step++;
    if(outcome)c.status=outcome;
    p.lines.push({at:p.updated,name:ctx.phase,caseId:c.id,ok:ok&&(!outcome||outcome==='PASSED')});
    if(check)p.evidence.push({at:p.updated,passed:ok,check:checks[check]??'只读核库',values:{}});
    if(outcome&&outcome!=='PASSED'&&outcome!=='SKIPPED')p.issues.push({caseId:c.id,status:outcome,picture:false});
    p.counts=totals(p.cases);
    if(ctx.finish||!p.counts.PENDING)p.status='FINISHED';
    this.store.put('trace',p.id,p);
    if(p.status==='FINISHED')this.report(p);
    return p;
  }
  report(p:Progress){
    const dir=path.join(home,'reports',this.environment,'native',p.id);
    mkdirSync(dir,{recursive:true});
    const html=path.join(dir,'index.html'),json=path.join(dir,'report.json');
    writeFileSync(json,JSON.stringify(p,null,2));writeFileSync(html,dashboard(p));
    return {html,json,...progressBrief(p)};
  }
}

interface Channel {
  path:string; latest:Progress; peers:Set<ServerResponse>; replay:Array<{seq:number;body:string}>;
  viewers:Map<()=>void,string>;
  observers:Set<(p:Progress)=>void>;
  expiry?:NodeJS.Timeout;
}
function viewsOf(p:Progress){
  const views:Array<{account:string;lane:string}>=[];
  if(p.mode==='native'||!['RUNNING','NEEDS_BATCH','PAUSING','STOPPING'].includes(p.status))return views;
  // Only legacy snapshots lack a lane list; an empty list revokes all subscriptions.
  const lanes=p.lanes??[{id:'',accounts:['yuan1','yuan2'],branchId:p.current}];
  for(const lane of lanes){
    const mode=p.cases.find(c=>c.id===lane.branchId)?.mode;
    if(mode==='native'||mode==='report')continue;
    for(const id of lane.accounts){
      const account=accountKey(id);
      if(account==='yuan'||!/^[a-z0-9_.-]{1,100}$/.test(account)||account.endsWith('.')||views.some(v=>v.account===account))continue;
      views.push({account,lane:lane.id});
    }
  }
  return views;
}

// Pictures are never part of the progress snapshot, event history or saved report.
function subscribe(channel:Channel,identity:string,res:ServerResponse,live:LiveFeed,control?:TabControl){
  res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'});
  res.flushHeaders();
  const viewer=control?.subscribe(channel.latest.id,identity,state=>{
    if(!res.destroyed&&!res.writableEnded)res.write('event: control\ndata: '+JSON.stringify(state)+'\n\n');
  });
  const unsubscribe=live(channel.latest.id,identity,message=>{
    if(res.destroyed||res.writableEnded)return;
    if(message.state==='switched')viewer?.close();
    else viewer?.frame(message.state==='frame');
    // Drop a frame instead of buffering behind a slow viewer. Privacy changes
    // always take precedence over waiting for the next picture.
    if(res.writableNeedDrain&&message.state==='frame')return;
    res.write('data: '+JSON.stringify(message)+'\n\n');
  });
  const stop=()=>{
    if(!channel.viewers.delete(stop))return;
    viewer?.close();
    unsubscribe();
    res.end();
  };
  channel.viewers.set(stop,identity);
  res.once('close',stop);
}
// This endpoint is for a live local dashboard, never an MCP command or a
// replayable link. Reject cross-origin/oversized requests before parsing.
async function controlRequest(req:IncomingMessage,res:ServerResponse,control:TabControl,id:string,account:string){
  const limit=16*1024;
  const size=Number(req.headers['content-length']);
  if(!Number.isInteger(size)||size<=0||size>limit){res.writeHead(413).end();return}
  try{
    const parts:Buffer[]=[];
    for await(const part of req)parts.push(part);
    const parsed=commandSchema.safeParse(JSON.parse(Buffer.concat(parts).toString('utf8')));
    if(!parsed.success){res.writeHead(422).end();return}
    await control.command(id,account,parsed.data);
    res.writeHead(204).end();
  }catch(error){
    res.writeHead(error instanceof InputRejected?422:409).end();
  }
}
function frame(kind:string,seq:number,data:unknown){
  return 'id: '+seq+'\nevent: '+kind+'\ndata: '+JSON.stringify(data)+'\n\n';
}
function delta(prev:Progress,next:Progress){
  const changes:Record<string,unknown>={};
  for(const key of Object.keys(next) as Array<keyof Progress>){
    if(key==='lines'||key==='evidence')continue;
    if(!isDeepStrictEqual(prev[key],next[key]))changes[key]=next[key]??null;
  }
  if(prev.current && !next.current)changes.current=null;
  return {...changes,lines:next.lines.slice(prev.lines.length),evidence:next.evidence.slice(prev.evidence.length)};
}

export class ProgressHub {
  private channels=new Map<string,Channel>();
  private origin='';
  private opening?:Promise<void>;
  private server=createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store, max-age=0');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const livePath=req.url?.match(/^(\/progress\/[\da-f-]+)\/live\/([a-z0-9_.-]{1,100})(\/control)?$/);
    const channel=[...this.channels.values()].find(c=>req.url===c.path||req.url===c.path+'/events'||livePath?.[1]===c.path);
    if(!channel||'http://'+req.headers.host!==this.origin||
      (req.headers.origin!==undefined&&req.headers.origin!==this.origin)){
      res.writeHead(404);res.end();return;
    }
    if(livePath?.[3]){
      const sameOrigin=req.headers.origin===this.origin&&(!req.headers['sec-fetch-site']||req.headers['sec-fetch-site']==='same-origin');
      if(req.method!=='POST'||!sameOrigin||!this.control||!this.live||
          req.headers['content-type']?.split(';')[0].trim()!=='application/json'||
          !viewsOf(channel.latest).some(v=>v.account===livePath[2])){res.writeHead(404).end();return}
      void controlRequest(req,res,this.control,channel.latest.id,livePath[2]);
      return;
    }
    if(req.method!=='GET'){res.writeHead(404).end();return}
    if(livePath){
      if(!this.live||!viewsOf(channel.latest).some(v=>v.account===livePath[2])){res.writeHead(404);res.end();return}
      if(this.control&&!this.control.canView(channel.latest.id,livePath[2])){res.writeHead(409).end();return}
      return subscribe(channel,livePath[2],res,this.live,this.control);
    }
    if(req.url===channel.path){
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end(channel.latest.checklist?taskDashboard():dashboard());return;
    }
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'});
    const last=Number(req.headers['last-event-id']);
    if(Number.isSafeInteger(last)&&last>0&&last<=channel.latest.seq&&last>=(channel.replay[0]?.seq??Infinity)-1){
      for(const item of channel.replay)if(item.seq>last)res.write(item.body);
      if(this.control)res.write(this.handoffEvent(channel.latest.id));
      res.write(': connected\n\n');
    } else res.write(frame('snapshot',channel.latest.seq,this.withViewer(channel.latest,channel.latest)));
    channel.peers.add(res);
    res.once('close',()=>channel.peers.delete(res));
  });
  constructor(private retention=30*60_000,private live?:LiveFeed,private control?:TabControl){
    if(control)control.onChange=id=>{
      const c=this.channels.get(id);
      if(!c)return;
      const message=this.handoffEvent(id);
      for(const peer of c.peers)if(!peer.write(message))peer.end();
      for(const notify of c.observers)notify(c.latest);
    };
  }
  private handoffEvent(id:string){
    return 'event: handoffs\ndata: '+JSON.stringify(this.control?.summary(id).handoffs??[])+'\n\n';
  }
  private withViewer(p:Progress,payload:object){
    return this.live?{...payload,views:viewsOf(p),canControl:!!this.control,handoffs:this.control?.summary(p.id).handoffs??[]}:payload;
  }
  private listen(){
    return this.opening??=new Promise<void>((resolve,reject)=>{
      this.server.once('error',reject);
      this.server.listen(0,'127.0.0.1',()=>{
        const addr=this.server.address();
        if(addr&&typeof addr==='object')this.origin='http://127.0.0.1:'+addr.port;
        this.server.unref();resolve();
      });
    });
  }
  async url(p:Progress){
    const ended=['FINISHED','STOPPED'].includes(p.status);
    if(ended&&Date.now()-Date.parse(p.updated)>=this.retention)return undefined;
    await this.listen();
    let c=this.channels.get(p.id);
    if(!c){
      c={path:'/progress/'+randomUUID(),latest:structuredClone(p),peers:new Set(),replay:[],observers:new Set(),viewers:new Map()};
      this.channels.set(p.id,c);this.expire(c,p);
    }else if(c.latest.seq<p.seq)this.publish(p);
    return this.origin+c.path;
  }
  private expire(c:Channel,p:Progress){
    if(c.expiry)clearTimeout(c.expiry);
    if(!['FINISHED','STOPPED','PLANNED'].includes(p.status))return;
    c.expiry=setTimeout(()=>{
      for(const stop of c.viewers.keys())stop();
      for(const peer of c.peers)peer.end();
      this.channels.delete(p.id);
    },p.status==='PLANNED'?this.retention:Math.max(1,this.retention-(Date.now()-Date.parse(p.updated)))).unref();
  }
  publish(p:Progress){
    const c=this.channels.get(p.id);
    if(!c||p.seq<=c.latest.seq)return;
    const item={seq:p.seq,body:frame('delta',p.seq,this.withViewer(p,delta(c.latest,p)))};
    c.replay.push(item);
    if(c.replay.length>128)c.replay.shift();
    c.latest=structuredClone(p);
    if(c.viewers.size){
      const allowed=viewsOf(p);
      for(const [stop,account] of c.viewers)if(!allowed.some(v=>v.account===account))stop();
    }
    for(const notify of c.observers)notify(p);
    for(const peer of c.peers)if(!peer.write(item.body))peer.end();
    this.expire(c,p);
  }
  // One bounded MCP call can wait across many browser steps. No polling or browser reads.
  async waitFor(id:string,target:z.infer<typeof milestone>,timeoutMs=45_000){
    const c=this.channels.get(id);
    const reached=(p:Progress)=>!!this.control?.summary(id).handoffs||!['RUNNING','PAUSING','STOPPING'].includes(p.status)||
      (target==='submitted'&&p.evidence.some(e=>e.check==='workflowReceipt'&&e.passed));
    if(!c||reached(c.latest))return;
    return new Promise<void>(resolve=>{
      const done=()=>{clearTimeout(timer);c.observers.delete(notify);resolve()};
      const notify=(p:Progress)=>{if(reached(p))done()};
      const timer=setTimeout(done,timeoutMs);
      c.observers.add(notify);
    });
  }
  close(){
    for(const c of this.channels.values()){
      for(const stop of c.viewers.keys())stop();
      clearTimeout(c.expiry);for(const peer of c.peers)peer.end();
    }
    this.channels.clear();this.server.close();
  }
}
