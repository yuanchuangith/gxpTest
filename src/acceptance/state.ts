import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { accountKey, home, type Lane } from '../config.js';
import type { DiagnosticRef } from '../storage/diagnostics.js';
import { taskDashboard } from '../daemon/task-dashboard.js';
import type { Progress } from '../daemon/progress.js';
import type { Batch, Vars, Verdict } from '../engine/model.js';
import type { SeedSummary } from '../engine/seeder.js';
import type { LookClient } from '../integrations/index.js';
import type { LedgerChange } from '../reports/ledger.js';
import type { ChecklistPlan } from './planner.js';
import { isPluginHost, type Host } from '../plans/scenario.js';
import type { BatchStep } from './native.js';

export type Pin = Awaited<ReturnType<LookClient['verifyPublication']>>[number];
export type Context = {identity:string; orgId:string; orgName:string; role:string; origin:string};
export type Attempt = {
  id:string; started:string; mode:'native'|'dedicated'|'assisted'|'report';
  ended?:string; outcome?:Verdict; summary?:string; evidence?:string; issueId?:string;
  reused?:string; pending?:string; caseId?:string; step?:number; total?:number;
  seed?:SeedSummary; seedPending?:Batch['pending'];
  lane?:string; durationMs?:number; diagnostic?:DiagnosticRef;
  byItem?:Record<string,Verdict>;
  category?:'business'|'environment'|'script'|'prerequisite'|'unverified';
  reproduce?:{role:string;steps:string[];expected:string;original?:string};
};
export type Checkpoint = {id:string; operation:string; objectId:string; role:string; identity:string; at:string;
  control?:string;node?:string;taskNumber?:string;effect?:string;flow?:string;recipients:string[];previewed?:boolean;testKey?:string;
  expectedPrint?:Record<string,unknown>};
export type Receipt = Checkpoint & {receiptId:string; result:'committed'|'rejected'; detail:string};
export type Current = {
  id:string; runId:string; context?:Context; pins?:Pin[];
  seedValues?:Vars; sharedProof?:Vars; boundRoles?:string[];
  lane?:Lane; accounts?:string[]; identities?:Record<string,Context>; phase?:string; active?:boolean;
  preparing?:boolean; prepared?:boolean;
  proof?:Extract<BatchStep,{action:'write'}>['receipt'] & {before?:string};
  planStarted?:boolean; childMetrics?:Record<string,number>; childEvents?:number; childChecks?:number;
  loginSince?:number; loginRole?:string;
  optionEntries?:Array<{entry:string;page:string;component:string;openForm?:string;baselineCodes:string[];
    options:[string,string][];disabled:boolean[];picture:string}>;
  pending?:Checkpoint; receipts:Receipt[]; device?:string; deviceResults?:Record<string,unknown>[];
  recovery?:boolean; sampleFile?:string; deviceInput?:Record<string,unknown>;
  a4?:Record<string,string>;
  checks?:Array<{name:string;objectId:string;passed:boolean;rows:number;at:string}>;
};
export type Row = {
  id:string; itemId:string; title:string; mode:Attempt['mode']; attempts:Attempt[];
  itemIds?:string[]; byItem?:Record<string,Verdict>;
  status:Verdict|'PENDING'; reason?:string; issueId?:string; carried?:string;
};
export type TaskState = {
  id:string; planId:string; host:Host; environment:string; label:string;
  status:'PLANNED'|'RUNNING'|'NEEDS_NATIVE'|'NEEDS_BATCH'|'PAUSING'|'PAUSED'|'STOPPING'|'STOPPED'|'FINISHED'|'BLOCKED';
  phase:string; seq:number; started?:string; created:string; updated:string; current?:Current;
  running?:Current[]; scope?:Pick<Context,'orgId'|'orgName'|'origin'>;
  autoSeed?:boolean;
  items:Array<{id:string;title:string;status:string;baseline:string}>; rows:Row[];
  lines:Progress['lines']; metrics:Record<string,number>; evidence:Progress['evidence'];
  coverage:ChecklistPlan['coverage']; traceability:ChecklistPlan['traceability']; writeError?:string; pendingChanges:LedgerChange[];
  recipes:NonNullable<Progress['checklist']>['recipes'];
  identities:Record<string,Context>; message?:string;
  interrupted?:boolean; measuredSegments?:string[];ended?:string;
};

export function initialState(plan:ChecklistPlan,environment:string,label:string):TaskState {
  return {id:randomUUID(),planId:plan.id,host:plan.request.host,environment,label,
    autoSeed:plan.request.autoSeed===true,
    status:'PLANNED',phase:'已生成执行计划',seq:1,created:plan.created,updated:plan.created,
    coverage:plan.coverage,traceability:plan.traceability,identities:{},pendingChanges:[],
    recipes:Object.fromEntries(plan.jobs.map(({branch,calibration})=>[branch.id,
      {role:branch.role,expect:branch.expect,procedure:branch.procedure,calibration}])),
    items:plan.items.map(({id,title,status})=>({id,title,status,baseline:status})),
    rows:plan.jobs.map(({branch:b,mode,gaps,itemIds})=>({
      id:b.id,itemId:itemIds?.[0]??b.itemId,itemIds,title:b.title,mode,attempts:[],
      status:b.hold?'SKIPPED':gaps.length?'BLOCKED':'PENDING',
      reason:b.hold||gaps.join('；')||undefined
    })),metrics:isPluginHost(plan.request.host)?{batchCalls:0,batchSteps:0,mappingHits:0,fallbackCount:0,auditCount:0}:{},
    lines:[],evidence:[]};
}

export function conclusion(rows:Row[]) {
  if(rows.some(r=>r.status==='FAILED'))return '不符合';
  if(rows.length && rows.every(r=>r.status==='PASSED'))return '通过';
  if(rows.some(r=>r.status==='PENDING'))return undefined;
  if(rows.some(r=>r.status==='BLOCKED'))return '阻塞';
  if(rows.every(r=>r.status==='SKIPPED'))return undefined;
  return '证据不足';
}

export function taskCounts(t:TaskState) {
  const counts:Record<string,number>={通过:0,不符合:0,阻塞:0,证据不足:0,未测:0,挂起:0};
  for(const item of t.items)counts[item.status]++;
  return counts;
}
export function totals(rows:Row[]){
  const counts:Record<string,number>={PASSED:0,FAILED:0,BLOCKED:0,UNVERIFIED:0,SKIPPED:0,PENDING:0};
  for(const r of rows)counts[r.status]++;
  return counts;
}

export function currentAttempt(t:TaskState,c=t.current){
  return c&&t.rows.find(r=>r.id===c.id)?.attempts.find(a=>a.id===c.runId);
}

export function bindRole(t:TaskState,context:Context,c=t.current!){
  const {orgId,orgName,origin}=context;
  t.scope??={orgId,orgName,origin};
  const bindings=c.lane?(c.identities??={}):t.identities;
  bindings[context.role]=context;
  const roles=c.boundRoles??=[];
  if(!roles.includes(context.role))roles.push(context.role);
}

export function seedCheckpoint(t:TaskState,summary:SeedSummary,pending?:Batch['pending'],c=t.current!){
  const attempt=currentAttempt(t,c)!;
  const previous=attempt.seed;
  const increment=(key:string,amount:number)=>{t.metrics[key]=(t.metrics[key]??0)+amount};
  increment('auditCount',summary.auditCount-(previous?.auditCount??0));
  for(const key of ['probeMs','seedMs','verifyMs'] as const)
    increment(key,summary.timings[key]-(previous?.timings[key]??0));
  attempt.seed=structuredClone(summary);
  attempt.seedPending=pending;
  attempt.pending=pending?.label;
  const {targetNodeId,blocked}=summary;
  t.phase=c.phase=pending?'备样待核 · '+pending.label:blocked?'前置缺失 · '+blocked.nodeId:
    summary.status==='READY'?'前置已核实 · '+targetNodeId:'核对前置 · '+targetNodeId;
  if(summary.status!=='CHECKING'&&previous?.status!==summary.status){
    const name=blocked?'前置 '+blocked.nodeId+'：'+blocked.reason:
      ['复用：'+(summary.reused.join('、')||'无'),'造数：'+(summary.created.join('、')||'无'),
        '签名 '+summary.auditCount+' 次'].join('；');
    t.lines.push({at:new Date().toISOString(),caseId:c.id,name,ok:!blocked});
  }
}

function seedOverview(t:TaskState){
  const entries=t.rows.flatMap(r=>r.attempts.flatMap(a=>a.seed?[{branchId:r.id,...a.seed}]:[]));
  if(!entries.length)return;
  return {
    reused:[...new Set(entries.flatMap(s=>s.reused))],
    created:[...new Set(entries.flatMap(s=>s.created))],
    batches:entries.flatMap(s=>s.batches??[]),
    exports:[...new Set(entries.flatMap(s=>s.exports))],
    auditCount:entries.reduce((n,s)=>n+s.auditCount,0),
    timings:{probeMs:t.metrics.probeMs,seedMs:t.metrics.seedMs,verifyMs:t.metrics.verifyMs},
    blocked:entries.flatMap(s=>s.blocked?[{branchId:s.branchId,...s.blocked}]:[]),
    current:currentAttempt(t,t.current??t.running?.[0])?.seed
  };
}
export function liveLanes(t:TaskState){
  const current=t.current;
  if(current){
    const mode=t.rows.find(r=>r.id===current.id)?.mode;
    if(mode!=='dedicated'&&mode!=='assisted')return [];
    const ids=current.boundRoles?.map(role=>t.identities[role]?.identity).filter(Boolean).map(accountKey);
    return ids?.length?[{id:'',accounts:[...new Set(ids)],branchId:current.id,step:current.phase??t.phase}]:[];
  }
  return (t.running??[]).filter(c=>c.active&&c.lane).map(c=>({
    id:c.lane!.id,accounts:c.accounts!,branchId:c.id,step:c.phase??c.id
  }));
}

export function pendingLabel(t:TaskState){
  return t.current?.pending?.operation??t.current?.device??currentAttempt(t)?.pending??
    t.running?.map(c=>currentAttempt(t,c)?.pending).find(Boolean);
}

export function overview(t:TaskState) {
  const current=t.current??t.running?.[0];
  const row=t.rows.find(r=>r.id===current?.id);
  const diagnostics=t.rows.flatMap(r=>r.attempts.flatMap(a=>a.diagnostic?[{branchId:r.id,...a.diagnostic}]:[]))
    .sort((a,b)=>b.at.localeCompare(a.at));
  return {taskId:t.id,planId:t.planId,status:t.status,host:t.host,phase:t.phase,updated:t.updated,eventSeq:t.seq,
    current:current?.id,runId:current?.runId,mode:row?.mode,lanes:liveLanes(t),diagnostics:diagnostics.slice(0,10),
    autoSeed:t.autoSeed===true,seed:seedOverview(t),
    pending:pendingLabel(t),
    items:taskCounts(t),branches:totals(t.rows),
    reused:t.rows.filter(r=>r.carried||r.attempts.at(-1)?.reused).length,
    interrupted:t.interrupted,message:t.message,writeError:t.writeError,metrics:t.metrics};
}

export function projection(t:TaskState):Progress {
  const cases=t.rows.map(r=>{
    const attempt=r.attempts.at(-1);
    return {id:r.id,title:r.title,status:r.status,step:attempt?.step??0,total:attempt?.total??0,
      itemId:r.itemId,itemIds:r.itemIds,byItem:r.byItem,reason:r.reason,mode:r.mode,reused:!!(r.carried||attempt?.reused),
      lane:attempt?.lane,diagnostic:attempt?.diagnostic,
      evidence:attempt?.evidence,attempts:r.attempts.length};
  });
  return {id:t.id,host:t.host,title:t.label,mode:'task',status:t.status,seq:t.seq,phase:t.phase,
    started:t.started??t.created,updated:t.updated,cases,current:t.current?.id??t.running?.[0]?.id,counts:totals(t.rows),
    lanes:liveLanes(t),
    lines:t.lines,evidence:t.evidence,metrics:t.metrics,object:t.message??'',
    issues:t.rows.filter(r=>['FAILED','BLOCKED','UNVERIFIED'].includes(r.status)).map(r=>({
      caseId:r.id,status:r.status,index:r.issueId,picture:false,diagnostic:r.attempts.at(-1)?.diagnostic})),
    checklist:{items:t.items,totals:taskCounts(t),summary:t.coverage,warning:t.writeError,recipes:t.recipes,
      pending:pendingLabel(t)}
  };
}

export function taskDir(t:TaskState){
  return path.join(home,'reports',t.environment,'acceptance',t.id);
}
export function taskReport(t:TaskState) {
  const dir=taskDir(t);
  mkdirSync(dir,{recursive:true});
  const html=path.join(dir,'index.html'),json=path.join(dir,'report.json');
  const snapshot=projection(t);
  const view={...overview(t),coverage:t.coverage,traceability:t.traceability,recipes:t.recipes,checklist:t.items,results:t.rows,
    events:t.lines,checks:t.evidence,pendingChanges:t.pendingChanges};
  writeFileSync(json,JSON.stringify(view,null,2));
  writeFileSync(html,taskDashboard(snapshot));
  return {html,json,...overview(t)};
}
