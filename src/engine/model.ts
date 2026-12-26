import { Blocked, type TestCase, type UiStep, type FlowStep, type Imported } from '../types.js';
import type { Settings } from '../config.js';
import type { BrowserDriver } from '../browser/index.js';
import type { DiagnosticRef } from '../storage/diagnostics.js';
import type { LookClient } from '../integrations/index.js';
import type { Scenario, Host, PlanMode } from '../plans/scenario.js';
import type { SmokeTarget, SmokeResult } from '../plans/smoke.js';
import type { Ledger } from '../importer/acceptance.js';

export type Driver=Pick<BrowserDriver,'execute'|'screenshot'|'session'|'readTasks'|'executeBatch'> &
  Partial<Pick<BrowserDriver,'diagnosticPage'|'abortLane'|'requestHuman'|'waitForHandback'>>;
export type Approval={taskId:string;instanceId:string;node:string;returning:boolean};
export type Look=Pick<LookClient,'verifyPublication'|'check'|'verifyScope'> & Partial<Pick<LookClient,'assertDb'>>;
export type Verdict='PASSED'|'FAILED'|'BLOCKED'|'UNVERIFIED'|'SKIPPED';
export type Vars=Record<string,string>;
export interface CaseResult {id:string;title:string;status:Verdict;step:number;message?:string;screenshot?:string;durationMs:number;issueId?:string;diagnostic?:DiagnosticRef}
export interface Plan {
 host?:Host;executionMode?:PlanMode;parameters?:Scenario;
 smoke?:SmokeTarget;
 id:string;suite:string;action?:string;createdAt:string;cases:TestCase[];actions:string[];
 importId?:string;needed:string[];roles:string[];writes:string[];gaps:string[]; targets:unknown[];
}
export interface Batch {
 lane?:string;
 prefix?:string;
 diagnostic?:DiagnosticRef;
 smoke?:SmokeResult;
 task?:{id:string;branchId:string};
 switchStates?:Array<{type:string;flag:string;visible:boolean}>;
 receipts?:Array<{at:string;control:string;objectId:string;detail:string;role:string}>;
 automaticPilot?:boolean;
 rejections?:Array<{at:string;caseId:string;step:number;check:string;message:string;picture?:string;verified:boolean}>;
 choices?:Array<{caseId:string;component:string;values:{value:string;label:string;disabled:boolean}[];picture:string}>;
 evidence?:Array<{check:string;at:string;values:Record<string,number>;passed:boolean}>;
 reviewedNodes?:Record<string,string[]>;customAudit?:boolean;
 phase?:string;eventSeq?:number;startedAt?:string;stepStartedAt?:string;
 metrics?:Record<string,number>;host?:Host;executionMode?:PlanMode;scenario?:string;
 id:string;plan:Plan;config:Settings;batch:string;createdAt:string;updatedAt:string;
 status:'AWAITING_CONFIRMATION'|'RUNNING'|'PAUSING'|'PAUSED'|'STOPPING'|'STOPPED'|'FINISHED'|'BLOCKED';
 caseIndex:number;stepIndex:number;results:CaseResult[];events:Event[];vars:Vars;
 sessions:Record<string,Identity>;publication:unknown;message?:string;
 issueId?:string;
 pending?:{label:string;role:string;objectId?:string;control?:string}&Partial<Approval>;
 returned?:Record<string,string>;
 tasks:Record<string,string[]>; workflowStarted?:number;
}
export interface Identity {identity:string;orgName:string;orgId?:string}
export interface Event {at:string;caseId:string;step:number;name:string;role:string;ms:number;outcome:string}
export interface ImportSet {id:string;rows:Imported[];ledger?:Ledger}
export type WorkflowContext={
 driver:Driver; batch:Batch; step:FlowStep; save:()=>void; interrupted:()=>boolean;
 ui:(role:string,step:UiStep,task?:Approval)=>Promise<void>;
 verifyTask?:(task:Approval,role:string)=>Promise<void>;
 phase?:(name:string)=>void;
};
export function render(s:string,vars:Vars):string{
  return s.replace(/\{\{([\w.:-]+)\}\}/g,(_,name:string)=>{
    if(!Object.hasOwn(vars,name)||!vars[name])throw new Blocked('缺少运行变量：'+name);
    return vars[name];
  });
}
export function resolveStep(step:UiStep,vars:Vars):UiStep{
  return {...step,value:step.value===undefined?undefined:render(step.value,vars),
    ...(step.rejection?{rejection:{...step.rejection,contains:step.rejection.contains.map(text=>render(text,vars))}}:{}),
    guards:step.guards?.map(g=>({...g,value:render(g.value,vars)}))};
}
export function assign(vars:Vars,name:string,value:string) {
  if(!value?.trim()) throw new Blocked('未取得 '+name);
  if(Object.hasOwn(vars,name)&&vars[name]!==value)throw new Blocked('已绑定的业务标识发生变化：'+name);
  vars[name]=value;
}
