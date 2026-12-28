import { randomUUID } from 'node:crypto';
import { createServer,type IncomingMessage,type ServerResponse } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { accountKey, home, version } from '../config.js';
import { Blocked,key } from '../types.js';
import type { Batch, Plan } from '../engine/model.js';
import type { LiveFeed } from '../browser/live.js';
import type { SessionEvent } from '../browser/lifecycle.js';
import { monitor, signalFor, type Signal } from './monitor.js';
import { commandSchema, InputRejected, type TabControl } from '../browser/control.js';
import type { Store } from '../storage/index.js';
import type { DiagnosticRef } from '../storage/diagnostics.js';
import type { Activity, Cause, Dependency, breakdown } from '../acceptance/causes.js';
import type { preparation } from '../acceptance/state.js';
import { dashboard } from './dashboard.js';
import { taskDashboard } from './task-dashboard.js';
import { dashboardIcon, dashboardManifest, dashboardPath } from './dashboard-access.js';
import { dashboardApp } from './dashboard-app.js';
import { healthRequest,type DashboardHealth } from './dashboard-health-api.js';
import type { FleetSnapshot } from './fleet.js';
import { bindingKey, boundInstance, dashboardOrder, fleetSummary } from './dashboard-fleet.js';

const states=['PASSED','FAILED','BLOCKED','UNVERIFIED','SKIPPED','PENDING'] as const;
const phases=['前置核对','选入业务对象','填写基础字段','保存分发单位','编辑申请明细','填写审批矩阵','发起并核对回执',
  '审批','核对已办','办结核数','登记问题','结束'] as const;
export const observe=z.object({planId:z.string().uuid()}).strict();
export const milestone=z.enum(['submitted','settled']);
export const nativeProgress=z.object({traceId:z.string().uuid(),caseId:key,phase:z.enum(phases),
  outcome:z.enum(['PASSED','FAILED','BLOCKED','UNVERIFIED','SKIPPED']).optional(),finish:z.boolean().optional()}).strict();
type Context=z.infer<typeof nativeProgress>;
type Case={id:string;title:string;status:typeof states[number];step:number;total:number;
  cause?:Cause;activity?:Activity;blockedBy?:Dependency;
  lane?:string;diagnostic?:DiagnosticRef;
  itemId?:string;itemIds?:string[];byItem?:Record<string,string>;
  reason?:string;mode?:string;routeReason?:string;reused?:boolean;evidence?:string;attempts?:number};
type Line={at:string;name:string;caseId:string;ms?:number;ok:boolean};
type Breakdown=ReturnType<typeof breakdown>;
export type Progress={
  planId?:string;
  routeReason?:string;
  hasPending?:boolean;
  lanes?:Array<{id:string;accounts:string[];branchId:string;step:string;runId?:string;
    mode?:string;role?:string;routeReason?:string;ready?:boolean;pending?:string}>;
  checklist?:{items:{id:string;title:string;status:string;baseline?:string}[];totals:Record<string,number>;
    breakdown?:Pick<Breakdown,'activity'|'causes'|'blockers'>&Partial<Pick<Breakdown,'rootBlockers'|'cascaded'|'topBlockers'>>;
    preparation?:ReturnType<typeof preparation>;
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
  const title=plan.smoke?'快测 · '+plan.smoke.title+(plan.action?' · '+plan.action:''):
    p?.scenario==='dms.reissue'?'DMS 文件补发':p?'RMS 记录使用申请':plan.suite;
  const object=p?.scenario==='dms.reissue'?p.objects.length+' 个对象 · '+p.distributions.length+' 个分发单位':
    p?'3 条明细 · Y / N / NULL':'';
  const routeReason=plan.executionMode==='native'?(plan.nativeRequested?'明确指定原生浏览器':'原生计划只同步观察进度'):
    plan.executionMode==='assisted'?'由专用浏览器执行本机操作组':plan.smoke?'已标定快测入口，按地图核实页面与数据':undefined;
  return {id,host:plan.host??'cli',mode:plan.executionMode??'dedicated',routeReason,title,object,started:at};
}
export function projectPlan(plan:Plan,status='PLANNED'):Progress {
  const cases:Case[]=plan.cases.map(c=>({id:c.id,title:c.title,status:'PENDING',step:0,total:c.steps.length}));
  const reason=status==='STOPPED'?undefined:plan.executionMode==='native'&&!plan.nativeRequested?
    '旧原生计划须本人明确指定后续接':plan.smoke&&plan.gaps.length?plan.gaps.join('；'):undefined;
  const info=base(plan,plan.id,plan.createdAt);
  const phase=status==='NEEDS_BATCH'?'等待快测操作组':status==='NEEDS_NATIVE'?'等待原生观察':
    status==='STOPPED'?'计划已停止':'等待启动';
  return {...info,planId:plan.id,status:reason?'BLOCKED':status,phase:reason??phase,routeReason:reason??info.routeReason,
    updated:plan.createdAt,seq:reason||status==='PLANNED'?0:status==='NEEDS_BATCH'?1:2,
    cases,counts:totals(cases),metrics:{},lanes:[],lines:[],issues:[],evidence:[]};
}
export function projectRun(b:Batch):Progress {
  const accounts=[...new Set(Object.values(b.sessions).map(s=>accountKey(s.identity)))];
  const cases:Case[]=b.plan.cases.map((c,i)=>{
    const r=b.results.find(r=>r.id===c.id);
    return {id:c.id,title:c.title,status:r?.status??'PENDING',total:c.steps.length,step:r?.step??(i===b.caseIndex?b.stepIndex:0),
      lane:b.lane,diagnostic:r?.diagnostic??(i===b.caseIndex?b.diagnostic:undefined)};
  });
  return {...base(b.plan,b.id,b.startedAt??b.createdAt),status:b.status,phase:b.phase??'等待本人确认',
    hasPending:!!b.pending,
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

// A large checklist can exceed the socket high-water mark on its own.
// write(false) accepted the event. While it drains, retain only the latest
// binding and recent list, and rebuild one snapshot instead of queuing deltas.
class ProgressStream {
  private busy=false;
  private refresh=false;
  private binding='';
  private recent='';
  constructor(private res:ServerResponse,snapshot:()=>string){
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'});
    res.on('drain',()=>{
      this.busy=false;
      if(this.closed)return;
      const data=this.binding+(this.refresh?snapshot():'')+this.recent;
      this.binding=this.recent='';
      this.refresh=false;
      if(data)this.send(data);
    });
  }
  get closed(){return this.res.writableEnded||this.res.destroyed}
  send(data:string,kind:'state'|'binding'|'recent'='state'){
    if(this.closed)return;
    if(!this.busy){
      this.busy=!this.res.write(data);
    }else if(kind==='binding'){
      this.binding=data;
      this.refresh=false;
    }else if(kind==='recent'){
      this.recent=data;
    }else this.refresh=true;
  }
  end(){if(!this.closed)this.res.end()}
}

interface Channel {
  sessions:Map<string,Signal>;
  viewKey?:string;
  planSequence?:number;
  path:string; latest:Progress; peers:Set<ProgressStream>; replay:Array<{seq:number;body:string}>;
  viewers:Map<()=>void,{account:string;binding?:string}>;
  observers:Set<(p:Progress)=>void>;
  expiry?:NodeJS.Timeout;
}
interface AppViewer {
  pinned?:string;
  channel?:Channel;
  bound?:string|null;
}

const priority=(p:Progress)=>{
  switch(p.status){
    case 'RUNNING':case 'NEEDS_BATCH':case 'NEEDS_NATIVE':case 'OBSERVING':
    case 'PAUSING':case 'STOPPING':return 2;
    case 'PAUSED':case 'AWAITING_CONFIRMATION':return 1;
    default:return 0;
  }
};
function viewsOf(p:Progress,sessions:Map<string,Signal>){
  const views:Array<{account:string;lane:string;readOnly?:boolean}>=[];
  if(p.mode==='native'||!['RUNNING','NEEDS_BATCH','PAUSING','STOPPING'].includes(p.status))return views;
  // Only legacy snapshots lack a lane list; an empty list revokes all subscriptions.
  const lanes=p.lanes??[{id:'',accounts:['yuan1','yuan2'],branchId:p.current}];
  for(const lane of lanes){
    const mode=p.cases.find(c=>c.id===lane.branchId)?.mode;
    if(mode==='native'||mode==='report')continue;
    for(const id of lane.accounts){
      const account=accountKey(id);
      if(account==='yuan'||!/^[a-z0-9_.-]{1,100}$/.test(account)||account.endsWith('.')||views.some(v=>v.account===account))continue;
      const state=sessions.get(account);
      if(state&&state.stage!=='ready'&&state.stage!=='visible')continue;
      views.push({account,lane:lane.id,...(state&&!state.headless?{readOnly:true}:{})});
    }
  }
  return views;
}

// Pictures are never part of the progress snapshot, event history or saved report.
function subscribe(channel:Channel,identity:string,res:ServerResponse,live:LiveFeed,control?:TabControl,binding?:string){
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
    if(res.destroyed||res.writableEnded||(res.writableNeedDrain&&message.state==='frame'))return;
    res.write('data: '+JSON.stringify(message)+'\n\n');
  });
  const stop=()=>{
    if(!channel.viewers.delete(stop))return;
    viewer?.close();
    unsubscribe();
    if(!res.writableEnded&&!res.destroyed)res.end();
  };
  channel.viewers.set(stop,{account:identity,binding});
  res.once('close',stop);
  return stop;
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
  private apps=new Map<ProgressStream,AppViewer>();
  private fleetSource?:()=>FleetSnapshot;
  private health?:DashboardHealth;
  private fleetPeers=new Set<ProgressStream>();
  private following=new Map<()=>void,Channel>();
  private appPath?:string;
  private origin='';
  private opening?:Promise<void>;
  private server=createServer((req,res)=>{
    // A failed dashboard connection must not bring down the browser daemon.
    res.on('error',()=>res.destroy());
    res.setHeader('Cache-Control','no-store, max-age=0');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; manifest-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const reject=()=>res.writeHead(404).end();
    const site=req.headers['sec-fetch-site'];
    if('http://'+req.headers.host!==this.origin||
      (req.headers.origin!==undefined&&req.headers.origin!==this.origin))return reject();
    if(this.appPath&&this.health&&req.url?.startsWith(this.appPath+'/health')){
      void healthRequest(req,res,this.origin,req.url.slice(this.appPath.length+'/health'.length),this.health);
      return;
    }
    // Match the raw path. Never normalize a different capability, traversal
    // or an arbitrary query string to a permitted route.
    const match=req.url?.match(/^(\/(?:app|progress)\/[a-f0-9-]+)(\/events|\/fleet|\/manifest\.webmanifest|\/icon\.svg|\/(?:live|thumb)\/([a-z0-9_.-]{1,100})(\/control)?)?(?:\?task=([a-zA-Z0-9_.-]{1,128}))?$/);
    if(!match)return reject();
    const [,base,route,account,control,task]=match;
    const app=base===this.appPath;
    if(task&&(!app||(!account&&route!=='/events')))return reject();
    if(app){
      if(site&&site!=='same-origin'&&site!=='none')return reject();
      if(req.method==='GET'){
        if(!route)return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(dashboardApp(base,version,!!this.fleetSource,!!this.health));
        if(route==='/manifest.webmanifest')return res.writeHead(200,{'Content-Type':'application/manifest+json; charset=utf-8'}).end(JSON.stringify(dashboardManifest(base)));
        if(route==='/icon.svg')return res.writeHead(200,{'Content-Type':'image/svg+xml'}).end(dashboardIcon);
        if(route==='/events')return this.connectApp(res,task);
        if(route==='/fleet'&&this.fleetSource)return this.connectFleet(res);
      }
    }
    const channel=app?(task?this.channels.get(task):this.currentChannel()):[...this.channels.values()].find(c=>c.path===base);
    if(!channel)return reject();
    const view=account&&this.views(channel).find(v=>v.account===account);
    if(route?.startsWith('/thumb/')){
      if(!app||!task||!view||!view.binding||control||req.method!=='GET'||!this.live?.thumbnail)return reject();
      void this.live.thumbnail(task,account).then(message=>{
        if(res.destroyed)return;
        // A task can rebind the same account while CDP is still encoding.
        if(this.channels.get(task)!==channel||!this.views(channel).some(v=>v.binding===view.binding))return reject();
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(message));
      }).catch(reject);
      return;
    }
    if(control){
      const sameOrigin=req.headers.origin===this.origin&&(site==='same-origin'||(!app&&!site));
      if(req.method!=='POST'||!sameOrigin||!this.control||!this.live||
          req.headers['content-type']?.split(';')[0].trim()!=='application/json'||
          !view||view.readOnly)return reject();
      void controlRequest(req,res,this.control,channel.latest.id,account);
      return;
    }
    if(req.method!=='GET')return reject();
    if(account){
      if(!this.live||!view)return reject();
      if(this.control&&!this.control.canView(channel.latest.id,account)){res.writeHead(409).end();return}
      const stop=subscribe(channel,account,res,this.live,view.readOnly?undefined:this.control,view.binding);
      if(app&&!task){
        this.following.set(stop,channel);
        res.once('close',()=>this.following.delete(stop));
      }
      return;
    }
    if(!route){
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end(channel.latest.checklist?taskDashboard():dashboard());return;
    }
    if(route!=='/events')return reject();
    const peer=new ProgressStream(res,()=>this.snapshot(channel));
    channel.peers.add(peer);
    res.once('close',()=>channel.peers.delete(peer));
    const last=Number(req.headers['last-event-id']);
    if(Number.isSafeInteger(last)&&last>(channel.planSequence??0)&&last<=channel.latest.seq&&last>=(channel.replay[0]?.seq??Infinity)-1){
      for(const item of channel.replay)if(item.seq>last)peer.send(item.body);
      if(this.control)peer.send(this.handoffEvent(channel.latest.id));
      peer.send(this.monitorEvent(channel));
      peer.send(': connected\n\n');
    } else peer.send(this.snapshot(channel));
  });
  constructor(private retention=30*60_000,private live?:LiveFeed,private control?:TabControl,
              private available?:(id:string,account:string)=>boolean,
              private preferredPort=0,private dashboardHome=home){
    if(control)control.onChange=id=>{
      const c=this.channels.get(id);
      if(!c)return;
      const message=this.handoffEvent(id);
      for(const peer of c.peers)peer.send(message);
      this.updateApps();
      for(const notify of c.observers)notify(c.latest);
    };
  }
  async dashboard(){
    this.appPath??=dashboardPath(this.dashboardHome);
    await this.listen();
    return {dashboardUrl:this.origin+this.appPath,
      dashboardPortFallback:this.preferredPort!==0&&this.origin!=='http://127.0.0.1:'+this.preferredPort};
  }
  setFleetSource(source:()=>FleetSnapshot){
    this.fleetSource=source;
    this.refreshFleet();
  }
  setHealth(health:DashboardHealth){
    this.health=health;
  }
  private fleetEvent(state=this.fleetSource!()){
    const summary=fleetSummary(state,[...this.channels.values()].map(c=>c.latest),
      p=>this.views(this.channels.get(p.id)!,state).map(v=>v.account),this.control);
    return 'event: fleet\ndata: '+JSON.stringify(summary)+'\n\n';
  }
  private connectFleet(res:ServerResponse){
    const peer=new ProgressStream(res,()=>this.fleetEvent());
    this.fleetPeers.add(peer);
    res.once('close',()=>this.fleetPeers.delete(peer));
    peer.send(this.fleetEvent());
  }
  refreshFleet(){
    if(!this.fleetSource)return;
    let state:FleetSnapshot|undefined;
    for(const c of this.channels.values())if(c.peers.size||c.viewers.size){
      state??=this.fleetSource();
      const views=this.views(c,state);
      if(c.viewers.size)this.revokeViewers(c,views);
      // A lease can move or expire without another task step. Invalidate
      // the picker as well as the stream, including on a single-task URL.
      if(c.peers.size&&c.viewKey!==JSON.stringify(views)){
        const message=this.monitorEvent(c);
        for(const peer of c.peers)peer.send(message);
      }
    }
    if(!this.fleetPeers.size)return;
    const event=this.fleetEvent(state);
    for(const peer of this.fleetPeers)peer.send(event);
  }
  progressUrl(host?:string,id?:string){
    const channel=id?this.channels.get(id):this.currentChannel();
    if(channel&&(!host||host===channel.latest.host))return this.origin+channel.path;
  }
  private currentChannel(){
    // Stay on the tab awaiting a human. Equally active tasks follow start
    // order, not the last step, so parallel jobs don't fight for the screen.
    let current:Channel|undefined;
    for(const c of this.channels.values()){
      if(this.control?.summary(c.latest.id).handoffs?.length)return c;
      const score=priority(c.latest);
      if(score&&(!current||score>=priority(current.latest)))current=c;
    }
    return current;
  }
  private snapshot(channel:Channel){
    return frame('snapshot',channel.latest.seq,this.withViewer(channel,channel.latest));
  }
  private connectApp(res:ServerResponse,pinned?:string){
    const viewer:AppViewer={pinned};
    const peer=new ProgressStream(res,()=>viewer.channel?this.snapshot(viewer.channel):'');
    this.apps.set(peer,viewer);
    res.once('close',()=>{viewer.channel?.peers.delete(peer);this.apps.delete(peer)});
    this.updateApps(peer);
  }
  private updateApps(only?:ProgressStream){
    if(!only)this.refreshFleet();
    if(!this.apps.size&&!this.following.size)return;
    const current=this.currentChannel();
    for(const [stop,channel] of this.following){
      if(channel!==current){
        this.following.delete(stop);
        stop();
      }
    }
    if(!this.apps.size)return;
    const recent=[...this.channels.values()].reverse().map(c=>c.latest);
    const top=dashboardOrder(recent);
    for(const [peer,viewer] of this.apps){
      if((only&&peer!==only)||peer.closed)continue;
      if(viewer.pinned&&!this.channels.has(viewer.pinned))viewer.pinned=undefined;
      const next=viewer.pinned?this.channels.get(viewer.pinned):current;
      const id=next?.latest.id??null;
      if(viewer.bound!==id){
        viewer.channel?.peers.delete(peer);
        viewer.bound=id;viewer.channel=next;
        peer.send('event: switch\ndata: '+JSON.stringify(viewer.pinned?{id,pinned:true}:{id})+'\n\n','binding');
        if(next){
          next.peers.add(peer);
          peer.send(this.snapshot(next));
        }
      }
      const selected=viewer.pinned&&recent.find(item=>item.id===id);
      const list=(selected&&!top.includes(selected)?[...top,selected]:top)
        .map(({id,title,status,updated})=>({id,title,status,updated}));
      peer.send('event: recent\ndata: '+JSON.stringify(list)+'\n\n','recent');
    }
  }
  private handoffEvent(id:string){
    return 'event: handoffs\ndata: '+JSON.stringify(this.control?.summary(id).handoffs??[])+'\n\n';
  }
  private views(c:Channel,state=this.fleetSource?.()):Array<{account:string;lane:string;readOnly?:boolean;binding?:string}>{
    const p=c.latest;
    if(!this.live)return [];
    const views=viewsOf(p,c.sessions);
    // Legacy snapshots offer both waiting slots. The live resolver still
    // requires a bound account before it can supply a page or accept input.
    const available=this.available;
    const eligible=p.lanes&&available?views.filter(v=>available(p.id,v.account)):views;
    if(!state||!p.lanes)return eligible;
    return eligible.flatMap(v=>{
      const instance=boundInstance(state,p,v.account);
      return instance?[{...v,readOnly:v.readOnly||!instance.headless||instance.stage==='visible',binding:bindingKey(instance)}]:[];
    });
  }
  private revokeViewers(c:Channel,allowed=this.views(c)){
    for(const [stop,{account,binding}] of c.viewers)
      if(!allowed.some(v=>v.account===account&&v.binding===binding))stop();
  }
  private withViewer(c:Channel,payload:object){
    const p=c.latest,state=this.fleetSource?.(),views=this.views(c,state);
    c.viewKey=JSON.stringify(views);
    const signals=new Map(c.sessions);
    for(const {account,progressId,stage,headless,branch,lane} of state?.instances??[]){
      if(progressId!==p.id)continue;
      const old=signals.get(account);
      if(!old||['ready','visible'].includes(old.stage))signals.set(account,{account,stage,headless,branch,lane});
    }
    return {...payload,monitor:monitor(p,signals.values(),views),views:views.map(({binding,...v})=>v),canControl:!!this.control,
      handoffs:this.control?.summary(p.id).handoffs??[]};
  }
  private monitorEvent(c:Channel){
    const {views,monitor}=this.withViewer(c,{});
    return 'event: monitor\ndata: '+JSON.stringify(monitor)+'\n\nevent: views\ndata: '+JSON.stringify(views)+'\n\n';
  }
  session(id:string,event:SessionEvent,branch?:string,lane?:string){
    const c=this.channels.get(id);
    if(!c||['FINISHED','STOPPED','PAUSED','NEEDS_NATIVE'].includes(c.latest.status))return;
    const s=signalFor(event,branch,lane),key=s.account??event.role;
    const old=c.sessions.get(key);
    if(isDeepStrictEqual(old,s))return;
    c.sessions.set(key,s);
    for(const [stop,{account}] of c.viewers)
      if(account===key&&(old?.headless!==s.headless||!['ready','visible'].includes(s.stage)))stop();
    const message=this.monitorEvent(c);
    for(const peer of c.peers)peer.send(message);
    this.refreshFleet();
  }
  // A plan owns a single local link. Promote that link to the actual execution
  // once; a second run may never inherit an earlier run's subscription.
  attach(planId:string,p:Progress){
    const c=this.channels.get(planId);
    if(!c?.latest.planId||this.channels.has(p.id))return;
    this.channels.delete(planId);
    // A reconnecting client may have missed the transition from the plan's
    // independent sequence to the batch. Send a snapshot on overlapping IDs.
    c.planSequence=c.latest.seq;
    c.latest=structuredClone(p);
    c.replay=[];
    this.channels.set(p.id,c);
    this.expire(c,p);
    const body=this.snapshot(c);
    for(const peer of c.peers){
      const app=this.apps.get(peer);
      if(app){
        if(app.pinned===planId)app.pinned=p.id;
      }else peer.send(body);
    }
    this.updateApps();
  }
  private listen(){
    return this.opening??=new Promise<void>((resolve,reject)=>{
      let port=this.preferredPort;
      const failed=(error:NodeJS.ErrnoException)=>{
        if(port&&error.code==='EADDRINUSE'){
          port=0;
          this.server.listen(port,'127.0.0.1');
        }else reject(error);
      };
      this.server.on('error',failed);
      this.server.once('listening',()=>{
        this.server.off('error',failed);
        const addr=this.server.address();
        if(addr&&typeof addr==='object')this.origin='http://127.0.0.1:'+addr.port;
        this.server.unref();resolve();
      });
      this.server.listen(port,'127.0.0.1');
    });
  }
  register(p:Progress){
    const ended=!p.hasPending&&['FINISHED','STOPPED'].includes(p.status);
    if(ended&&Date.now()-Date.parse(p.updated)>=this.retention)return undefined;
    let c=this.channels.get(p.id);
    if(!c){
      c={path:'/progress/'+randomUUID(),latest:structuredClone(p),peers:new Set(),replay:[],observers:new Set(),viewers:new Map(),sessions:new Map()};
      this.channels.set(p.id,c);this.expire(c,p);
      this.updateApps();
    }else if(c.latest.seq<p.seq)this.publish(p);
    return c.path;
  }
  async url(p:Progress){
    const route=this.register(p);
    if(!route)return;
    await this.listen();
    return this.origin+route;
  }
  private expire(c:Channel,p:Progress){
    if(c.expiry)clearTimeout(c.expiry);
    if(p.hasPending||!['FINISHED','STOPPED','PLANNED'].includes(p.status))return;
    c.expiry=setTimeout(()=>{
      for(const stop of c.viewers.keys())stop();
      for(const peer of c.peers)if(!this.apps.has(peer))peer.end();
      this.channels.delete(p.id);
      this.updateApps();
    },p.status==='PLANNED'?this.retention:Math.max(1,this.retention-(Date.now()-Date.parse(p.updated)))).unref();
  }
  publish(p:Progress){
    const c=this.channels.get(p.id);
    if(!c||p.seq<=c.latest.seq)return;
    const changes=delta(c.latest,p);
    if(priority(p)>priority(c.latest)){
      this.channels.delete(p.id);
      this.channels.set(p.id,c);
    }
    for(const [key,s] of c.sessions){
      if(p.status==='PAUSED'&&p.phase==='等待本人登录')continue;
      const leftBranch=s.branch?s.branch!==p.current&&!p.lanes?.some(l=>l.branchId===s.branch)
        :p.current!==c.latest.current&&p.mode==='task';
      if(leftBranch||['PAUSED','STOPPED','NEEDS_NATIVE','FINISHED'].includes(p.status))c.sessions.delete(key);
    }
    c.latest=structuredClone(p);
    const item={seq:p.seq,body:frame('delta',p.seq,this.withViewer(c,changes))};
    c.replay.push(item);
    if(c.replay.length>128)c.replay.shift();
    if(c.viewers.size&&!this.fleetSource)this.revokeViewers(c);
    for(const notify of c.observers)notify(p);
    for(const peer of c.peers)peer.send(item.body);
    this.expire(c,p);
    this.updateApps();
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
    for(const peer of this.fleetPeers)peer.end();
    this.fleetPeers.clear();
    for(const [peer,viewer] of this.apps){
      viewer.channel?.peers.delete(peer);
      peer.end();
    }
    this.apps.clear();
    this.following.clear();
    for(const c of this.channels.values()){
      for(const stop of c.viewers.keys())stop();
      clearTimeout(c.expiry);for(const peer of c.peers)peer.end();
    }
    this.channels.clear();this.server.close();
  }
}
