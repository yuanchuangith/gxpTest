import type { FleetInstance,FleetSnapshot } from './fleet.js';
import type { TabControl } from '../browser/control.js';
import type { Progress } from './progress.js';
import { describe } from './monitor.js';
import { accountKey } from '../config.js';

// One account can be in several plans. Only the currently bound attempt can
// publish pixels or accept input, even if another plan has the same lane name.
export function boundInstance(state:FleetSnapshot,p:Progress,account:string){
  const instance=state.instances.find(i=>i.account===account);
  if(!instance?.open||instance.progressId!==p.id||!['ready','visible'].includes(instance.stage))return;
  const lane=p.lanes?.find(l=>l.accounts.some(a=>accountKey(a)===account));
  if(instance.branch&&instance.branch!==(lane?.branchId??p.current))return;
  if(instance.runId&&lane?.runId&&instance.runId!==lane.runId)return;
  return instance;
}

export function bindingKey({progressId,account,runId,branch,lane,headless,stage}:FleetInstance){
  return JSON.stringify([progressId,account,runId,branch,lane,headless,stage]);
}

export function dashboardOrder(records:Progress[]){
  const finished=(p:Progress)=>!p.hasPending&&['FINISHED','STOPPED'].includes(p.status);
  const ordered=records.sort((a,b)=>b.updated.localeCompare(a.updated));
  return [...ordered.filter(p=>!finished(p)),...ordered.filter(finished).slice(0,10)];
}

// This is the complete metadata projection sent to the console. No task
// evidence, input, page text, credentials, profile paths, or image history.
export function fleetSummary(state:FleetSnapshot,progress:Progress[],
    views:(p:Progress)=>string[],control?:TabControl){
  const tasks=dashboardOrder(progress).map(p=>{
    const current=p.cases.find(c=>c.id===p.current);
    return {
      id:p.id,title:p.title,host:p.host,status:p.status,phase:p.phase,started:p.started,updated:p.updated,
      total:p.cases.length,done:p.cases.filter(c=>c.status!=='PENDING').length,
      current:p.current,mode:current?.mode??p.mode,routeReason:current?.routeReason??p.routeReason,hasPending:p.hasPending,
      lanes:p.lanes?.map(({id,accounts,branchId,step,mode,role,routeReason,ready,pending})=>
        ({id,accounts,branchId,step,mode,role,routeReason,ready,pending:!!pending})),
      handoffs:control?.summary(p.id).handoffs
    };
  });
  const instances=state.instances.map(instance=>{
    const {account,role,progressId,stage,headless,open,runId,branch,lane}=instance;
    const task=progress.find(p=>p.id===progressId);
    const canView=!!task&&views(task).includes(account);
    const {label,detail,action}=describe({account,stage,headless},canView);
    return {account,role,progressId,stage,headless,open,runId,branch,lane,label,detail,action,
      canView,canFocus:canView&&(!control||control.canView(task.id,account))};
  });
  return {capacity:state.capacity,instances,tasks,leases:state.leases,queue:state.queue};
}
