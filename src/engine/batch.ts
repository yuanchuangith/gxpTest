import { randomUUID } from 'node:crypto';
import type { Settings } from '../config.js';
import type { Batch, Identity, Plan } from './model.js';
import { makeVars } from './runner.js';

export function newBatchName(runId: string) {
  return 'CPMTEST-' + new Date().toISOString().slice(0, 10).replaceAll('-', '') + '-' + runId.slice(0, 8).toUpperCase();
}

export function createBatch(plan:Plan,config:Settings,sessions:Record<string,Identity>,publication:unknown,
                            task?:Batch['task'],id:string=randomUUID(),prefix=''):Batch {
  const batch=prefix+newBatchName(id);
  const at=new Date().toISOString();
  return {
    host:plan.host,executionMode:plan.executionMode,scenario:plan.parameters?.scenario,task,prefix:prefix||undefined,
    phase:task?'核对任务范围':'等待本人确认',metrics:{},id,plan,config,batch,
    status:task?'RUNNING':'AWAITING_CONFIRMATION',createdAt:at,updatedAt:at,caseIndex:0,stepIndex:0,
    events:[],results:[],vars:makeVars(batch,id,config.vars),tasks:{},sessions,publication
  };
}
