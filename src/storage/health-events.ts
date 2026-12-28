import type { DiagnosticScope } from './diagnostics.js';
import type { HealthCategory } from './health-types.js';

/** Only an actual UI operation supplies a verification target. Outer phases
 * and read-only Look probes can report a fault, not verify another step. */
export interface HealthScope {
  orgId?:string;page?:string;control?:string;target?:string;write?:boolean;
  taskId?:string;branchId?:string;attemptId?:string;category?:HealthCategory;
  pending?:()=>boolean;verified?:()=>boolean;checkpointId?:()=>string|undefined;
  receipt?:()=>{businessKey?:string;receiptId?:string;result?:string}|undefined;
}

export type HealthSignal=
  | {kind:'observation';entry:Record<string,unknown>;scope?:DiagnosticScope}
  | {kind:'reconciled';runId:string;checkpointId:string;receiptId:string;result:'committed'|'rejected'}
  | {kind:'timeout';id:string}
  | {kind:'recovered';id:string;elapsedMs:number}
  | {kind:'success';scope:DiagnosticScope;began:number};

// One daemon owns the foreground environment. Listener errors must never
// change the outcome of the operation, especially after a business write.
type Listener=(signal:HealthSignal)=>void;
const listeners=new Map<string,Listener>();
export function observeHealth(environment:string,listener:Listener){
  listeners.set(environment,listener);
  return ()=>{if(listeners.get(environment)===listener)listeners.delete(environment)};
}
export function healthEnvironment(){
  if(listeners.size===1)return listeners.keys().next().value;
}
export function reportHealth(environment:string|undefined,signal:HealthSignal){
  if(!environment)return;
  try{listeners.get(environment)?.(signal)}
  catch{console.error('技能健康记录写入失败，请检查本机台账和日志目录')}
}
