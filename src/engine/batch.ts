import { randomUUID } from 'node:crypto';
import { assertAccountAllowed, recipientScope, sameExecutionSettings, type Settings } from '../config.js';
import { Blocked } from '../types.js';
import type { Batch, Identity, Plan } from './model.js';
import { makeVars } from './runner.js';

export function newBatchName(runId: string) {
  return 'CPMTEST-' + new Date().toISOString().slice(0, 10).replaceAll('-', '') + '-' + runId.slice(0, 8).toUpperCase();
}

// Adopt the current authorization and fill only missing defaults. Previously
// captured IDs, values, and the pending receipt still belong to this attempt.
export function resumeSettings(batch:Batch,config:Settings){
  if(!sameExecutionSettings(config,batch.config,Object.keys(batch.sessions))||
      batch.config.look.orgId!=='@login'&&batch.config.look.orgId!==config.look.orgId)
    throw new Blocked('执行范围、机构或已绑定的账号发生变化，请核对原批次');
  for(const session of Object.values(batch.sessions))assertAccountAllowed(config.automation,session.identity);
  batch.vars={...makeVars(batch.batch,batch.id,config.vars),...batch.vars};
  batch.config=recipientScope(config,batch.config);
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
