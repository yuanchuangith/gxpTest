import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { home } from '../config.js';
import { taskDashboard } from '../daemon/task-dashboard.js';
import type { Progress } from '../daemon/progress.js';
import type { Verdict } from '../engine/model.js';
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
  proof?:Extract<BatchStep,{action:'write'}>['receipt'] & {before?:string};
  planStarted?:boolean; childMetrics?:Record<string,number>; loginSince?:number;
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
  status:Verdict|'PENDING'; reason?:string; issueId?:string;
};
export type TaskState = {
  id:string; planId:string; host:Host; environment:string; label:string;
  status:'PLANNED'|'RUNNING'|'NEEDS_NATIVE'|'NEEDS_BATCH'|'PAUSING'|'PAUSED'|'STOPPING'|'STOPPED'|'FINISHED'|'BLOCKED';
  phase:string; seq:number; started?:string; created:string; updated:string; current?:Current;
  items:Array<{id:string;title:string;status:string;baseline:string}>; rows:Row[];
  lines:Progress['lines']; metrics:Record<string,number>; evidence:Progress['evidence'];
  coverage:ChecklistPlan['coverage']; traceability:ChecklistPlan['traceability']; writeError?:string; pendingChanges:LedgerChange[];
  recipes:NonNullable<Progress['checklist']>['recipes'];
  identities:Record<string,Context>; message?:string;
  interrupted?:boolean; measuredSegments?:string[];ended?:string;
};

export function initialState(plan:ChecklistPlan,environment:string,label:string):TaskState {
  return {id:randomUUID(),planId:plan.id,host:plan.request.host,environment,label,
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
export function overview(t:TaskState) {
  const row=t.rows.find(r=>r.id===t.current?.id);
  return {taskId:t.id,planId:t.planId,status:t.status,host:t.host,phase:t.phase,updated:t.updated,eventSeq:t.seq,
    current:t.current?.id,runId:t.current?.runId,mode:row?.mode,
    pending:t.current?.pending?.operation??t.current?.device??row?.attempts.at(-1)?.pending,
    items:taskCounts(t),branches:totals(t.rows),
    reused:t.rows.filter(r=>r.attempts.at(-1)?.reused).length,
    interrupted:t.interrupted,message:t.message,writeError:t.writeError,metrics:t.metrics};
}

export function projection(t:TaskState):Progress {
  const cases=t.rows.map(r=>{
    const attempt=r.attempts.at(-1);
    return {id:r.id,title:r.title,status:r.status,step:attempt?.step??0,total:attempt?.total??0,
      itemId:r.itemId,itemIds:r.itemIds,byItem:r.byItem,reason:r.reason,mode:r.mode,reused:!!attempt?.reused,
      evidence:attempt?.evidence,attempts:r.attempts.length};
  });
  return {id:t.id,host:t.host,title:t.label,mode:'task',status:t.status,seq:t.seq,phase:t.phase,
    started:t.started??t.created,updated:t.updated,cases,current:t.current?.id,counts:totals(t.rows),
    lines:t.lines,evidence:t.evidence,metrics:t.metrics,object:t.message??'',
    issues:t.rows.filter(r=>['FAILED','BLOCKED','UNVERIFIED'].includes(r.status)).map(r=>({
      caseId:r.id,status:r.status,index:r.issueId,picture:false})),
    checklist:{items:t.items,totals:taskCounts(t),summary:t.coverage,warning:t.writeError,recipes:t.recipes,
      pending:t.current?.pending?.operation??t.current?.device??
        t.rows.find(r=>r.id===t.current?.id)?.attempts.at(-1)?.pending}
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
