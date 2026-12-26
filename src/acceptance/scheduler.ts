import { isDeepStrictEqual } from 'node:util';
import { accountKey, allowsSelfReview, laneConfig, lanesFor, type Lane, type Settings } from '../config.js';
import { allowedDualSignAccounts } from '../adapters/business.js';
import { ensurePrerequisites, type SeedContext, type SeedTarget } from '../engine/seeder.js';
import type { Vars } from '../engine/model.js';
import { Blocked } from '../types.js';
import { taskRoles } from './native.js';
import type { Assignment, ChecklistPlan } from './planner.js';
import type { Outcome } from './results.js';
import type { Current, Row, TaskState } from './state.js';

const exclusive=/Dms_AdvancePrint|Dms_RecoveryPeriod|TC[-_ ]?066\b|共享字典|全局(?:系统)?参数|在途冻结/i;

export function isSerial(job:Assignment){
  const {branch,plan}=job;
  const cases=plan?.cases??branch.cases??[];
  return !!(branch.serial||branch.original||cases.some(c=>c.serial)||
    exclusive.test(JSON.stringify([branch.id,branch.title,branch.actions,branch.writes,branch.procedure,cases])));
}

/** Unknown write paths take a complete signer pool. Only explicitly single
 * recipes may use the one-account fast path for an actual business write. */
export function needsPair(job:Assignment,prepared=false){
  const {branch,plan,seedTarget}=job;
  if(!prepared&&seedTarget?.autoSeed&&seedTarget.upstream.some(n=>n.cases.length))return true;
  if(job.mode!=='dedicated'&&branch.writes.length)return true;
  const cases=plan?.cases??branch.cases??[];
  if(branch.dualSign||cases.some(c=>c.dualSign)||(plan?.roles.length??0)>1)return true;
  const writes=cases.filter(c=>c.steps.some(s=>s.action==='workflow'||s.action!=='db'&&s.write));
  if(writes.length)return writes.some(c=>(c.dualSign??branch.dualSign)!==false);
  return !!(branch.writes.length||plan?.writes.length)&&branch.dualSign!==false;
}

export function requiredAccounts(job:Assignment,config:Settings,prepared=false){
  const roles=job.mode==='dedicated'?job.plan?.roles??[]:taskRoles(job,config);
  const pool=allowedDualSignAccounts(config.automation);
  const names=[...new Set([job.branch.role,...roles])].flatMap(role=>{
    const id=config.browser.roles[role]?.identity;
    if(!id)return [];
    if(accountKey(id)==='@login')return config.automation?.allowedAccounts??pool;
    return [id];
  });
  if(needsPair(job,prepared))names.push(...pool);
  return [...new Set(names.map(accountKey))];
}

/** Reject a lane that could only finish a mandatory node by self-reviewing
 * without permission. The workflow executor still verifies the actual task. */
export function canReview(plan:Assignment['plan'],config:Settings,
                          roles:Record<string,{identity:string}>=config.browser.roles){
  const maker=roles.drafter?.identity;
  if(!maker||maker==='@login'||allowsSelfReview(config.automation,maker))return true;
  return !plan?.cases.some(c=>c.steps.some(step=>{
    if(step.action!=='workflow')return false;
    const nodes=config.workflow[step.flow]?.nodes??{};
    return Object.values(nodes).some(node=>{
      const reviewers=step.returnAt?node.roles.filter(r=>r===step.returnAt):node.roles;
      return reviewers.length&&reviewers.every(role=>accountKey(roles[role]?.identity??'')===accountKey(maker));
    });
  }));
}

export type Slot={job:Assignment;row:Row;lane:Lane;accounts:string[];resume?:Current;preparing?:boolean;sharedProof?:Vars};
export type Dispatch=Slot&{current:Current};

/** Only trusted dedicated jobs enter this queue. A human/browser handoff
 * and report aggregation run outside it, after the active workers drain. */
export function nextSlot(t:TaskState,plan:ChecklistPlan,config:Settings,samples?:SharedSamples):Slot|undefined{
  const slots=t.running??[];
  const active=slots.filter(c=>c.active);
  if(!lanesFor(config).length||active.length>=(config.automation?.parallel?.maxConcurrency??1))return;
  const index=new Map(plan.jobs.map(j=>[j.branch.id,j]));
  const rows=new Map(t.rows.map(r=>[r.id,r]));
  if(active.some(c=>c.preparing||isSerial(index.get(c.id)!)))return;
  const occupied=new Set(active.flatMap(c=>c.accounts!));
  const free=(lane:Lane,accounts:string[])=>!active.some(c=>c.lane!.id===lane.id)&&!accounts.some(id=>occupied.has(id));
  const ready=plan.jobs.filter(job=>job.mode==='dedicated'&&job.plan&&!job.gaps.length&&
    rows.get(job.branch.id)?.status==='PENDING'&&!active.some(c=>c.id===job.branch.id)&&
    (job.branch.requires??[]).every(id=>rows.get(id)?.status==='PASSED'));
  const independent=ready.filter(j=>!isSerial(j));
  // A new consumer can bind directly to a single account only after a
  // provider verified its entire upstream. A resumed worker keeps its lane.
  const proofs=new Map<Assignment,Vars>();
  if(samples&&t.scope)for(const job of independent){
    if(!job.seedTarget?.autoSeed||needsPair(job,true)||slots.some(c=>c.id===job.branch.id))continue;
    const proof=samples.proof(t.id,config,t.scope.orgId,job.seedTarget);
    if(proof)proofs.set(job,proof);
  }
  // Resolve shared inputs of this ready frontier before launching any
  // downstream case. Never rebind an interrupted or already-prepared branch.
  const nodes=independent.flatMap(j=>j.seedTarget?.upstream.map(n=>n.nodeId)??[]);
  const shared=new Set(nodes.filter((id,i)=>nodes.indexOf(id)!==i));
  const preparation=independent.filter(job=>!proofs.has(job)&&job.seedTarget?.upstream.some(n=>shared.has(n.nodeId))&&
    !slots.some(c=>c.id===job.branch.id&&(c.seedValues||c.recovery&&!c.preparing)));
  // Run an authorized provider before a read-only consumer of a missing row.
  const setup=preparation.find(job=>job.seedTarget?.autoSeed)??preparation[0];
  if(setup&&active.length)return;
  const candidates=setup?[setup]:independent.length?independent:active.length?[]:ready.slice(0,1);
  for(const job of candidates){
    const resume=slots.find(c=>c.id===job.branch.id);
    const sharedProof=resume?.sharedProof??proofs.get(job);
    const lanes=lanesFor(config,!needsPair(job,!!sharedProof));
    if(resume){
      const lane=lanes.find(l=>isDeepStrictEqual(l,resume.lane));
      if(!lane)throw new Blocked('泳道配置与原断点不一致，不能切换账号恢复');
      const scoped=laneConfig(config,lane);
      if(!isDeepStrictEqual(requiredAccounts(job,scoped,!!resume.prepared||!!sharedProof),resume.accounts))
        throw new Blocked('账号配置与原断点不一致，不能切换账号恢复');
      // Once the exclusive preparation has finished a single-person recipe
      // no longer needs to hold the co-signer's lease.
      const accounts=resume.preparing&&resume.seedValues?requiredAccounts(job,scoped,true):resume.accounts!;
      if(!free(lane,accounts))continue;
      return {job,row:rows.get(job.branch.id)!,lane,accounts,resume,preparing:!!setup};
    }
    const load=(lane:Lane)=>slots.filter(c=>c.lane!.id===lane.id).length;
    const options=lanes.toSorted((a,b)=>load(a)-load(b)).map(lane=>({lane,scoped:laneConfig(config,lane)}));
    const eligible=options.filter(({scoped})=>canReview(job.plan,scoped));
    // If no path is authorized, give the branch a deterministic BLOCKED
    // result, rather than silently falling through to a different browser.
    for(const {lane,scoped} of eligible.length?eligible:options.slice(0,1)){
      const accounts=requiredAccounts(job,scoped,!!sharedProof);
      if(free(lane,accounts))return {job,row:rows.get(job.branch.id)!,lane,accounts,preparing:!!setup,sharedProof};
    }
  }
}

/** Completion has one consumer. Browser/Look work can overlap, but a second
 * branch cannot mutate the ledger until the first atomic write finishes. */
export async function runDag(t:TaskState,plan:ChecklistPlan,config:Settings,callbacks:{
  samples?:SharedSamples;
  start:(slot:Slot)=>Current;
  run:(slot:Dispatch)=>Promise<Outcome|undefined>;
  finish:(slot:Dispatch,result:Outcome|undefined)=>Promise<void>;
}){
  type Done={slot:Dispatch;result?:Outcome;error?:unknown};
  const workers=new Map<string,Promise<Done>>();
  let failure:unknown;
  while(t.status==='RUNNING'||workers.size){
    if(!failure&&t.status==='RUNNING')try{
      let slot:Slot|undefined;
      while((slot=nextSlot(t,plan,config,callbacks.samples))){
        const current=callbacks.start(slot);
        const running={...slot,current};
        workers.set(current.runId,callbacks.run(running).then(
          result=>({slot:running,result}),error=>({slot:running,error})));
      }
    }catch(error){failure=error}
    if(!workers.size)break;
    const {slot,result,error}=await Promise.race(workers.values());
    workers.delete(slot.current.runId);
    if(error){failure??=error;continue}
    try{await callbacks.finish(slot,result)}catch(e){failure??=e}
  }
  if(failure)throw failure;
}

type Probe=Awaited<ReturnType<NonNullable<SeedContext['probe']>>>;
const personalFilter=/loginAccount|creator|accountId|currentUser|userId|assignee|owner|创建人|处理人|登录账号/i;

/** Share only verified map rows, never a writable batch or raw database row.
 * Node keys allow two different targets to share a subset of their ancestry. */
export class SharedSamples {
  private readonly verified=new Map<string,Probe>();
  private readonly complete=new Map<string,Vars>();
  constructor(private readonly maps:SeedContext['maps']){}

  /** Node-level cache hits can be partial. A narrower lease, by contrast,
   * needs a complete, institution-scoped proof independent of the signer. */
  private path(runId:string,config:Settings,orgId:string,target:SeedTarget){
    const nodes=this.maps.getMap(target.module).nodes;
    const direct=nodes[target.targetNodeId].requires.filter(d=>!d.optional).map(d=>d.nodeId);
    const checks=target.upstream.map(n=>nodes[n.nodeId]?.dataCheck);
    if(!direct.length||!checks.length||checks.some(check=>!check?.includeOrgScope||check.mode!=='records'))return;
    const query=JSON.stringify(checks);
    if(personalFilter.test(query)||/\{\{(?!orgId\}\})/.test(query))return;
    const key=JSON.stringify([runId,config.environment,config.browser.baseUrl,config.look.projectId,config.look.appId,
      orgId,target.module,target.upstream,direct,checks]);
    return {key,direct};
  }

  proof(runId:string,config:Settings,orgId:string,target:SeedTarget){
    const path=this.path(runId,config,orgId,target);
    return path&&this.complete.get(path.key);
  }

  async prepare(ctx:SeedContext){
    const {target,config,session}=ctx;
    const nodes=ctx.maps.getMap(target.module).nodes;
    const keys=new Map<string,string>();
    const result=await ensurePrerequisites({...ctx,probe:async(nodeId,check,vars)=>{
      const definition=nodes[nodeId].dataCheck!;
      const query=JSON.stringify(definition);
      const inputs=[...query.matchAll(/\{\{([\w.:-]+)\}\}/g)].map(m=>[m[1],vars[m[1]]]);
      const personal=personalFilter.test(query);
      const key=JSON.stringify([ctx.runId,config.browser.baseUrl,config.look.projectId,config.look.appId,
        config.look.orgId,target.module,nodeId,definition,inputs,personal?accountKey(session.identity):null]);
      keys.set(nodeId,key);
      const known=this.verified.get(key);
      // A recovered batch can add a pinned primary-key filter. A cached row
      // is valid only if it was uniquely verified for exactly that identifier.
      const pinned=check.filters?.slice(definition.filters?.length??0)??[];
      const id=Object.entries(definition.exportMap??{}).find(([,field])=>field==='id')?.[0];
      if(known&&pinned.every(f=>f.field==='id'&&f.operator==='eq'&&id&&known.rowCount===1&&known.exported[id]===f.value))
        return known;
      return ctx.look.probeDataCheck(check,vars);
    }});
    const values=Object.freeze({...result.values});
    if(result.summary.status==='READY'&&ctx.running()){
      for(const check of result.checks){
        const key=keys.get(check.nodeId);
        if(!key||!check.matchedRows)continue;
        this.verified.set(key,{found:true,rowCount:check.matchedRows,exported:Object.freeze({...check.exportedVars})});
      }
      // A reused parent prunes its own ancestors in resolvePrerequisites.
      // A consumer must prove those direct parents, not import extra values
      // (e.g. administrative configuration) needed only to create the sample.
      const path=this.path(ctx.runId,config,config.look.orgId,target);
      if(path){
        const proof:Vars={};
        const complete=path.direct.every(nodeId=>{
          const check=result.checks.find(c=>c.nodeId===nodeId);
          if(check?.matchedRows!==1||!Object.keys(check.exportedVars).length)return false;
          Object.assign(proof,check.exportedVars);
          return true;
        });
        if(complete)this.complete.set(path.key,Object.freeze(proof));
      }
    }
    return {...result,values};
  }
}

/** The plan is already scoped to the original handoff. A changed parent
 * invalidates its dependants even when those cases have no direct action. */
export function affectedBranches(plan:ChecklistPlan,rows:Row[],codes:string[]){
  const changed=new Set(codes);
  const affected=new Set<string>();
  for(const job of plan.jobs){
    const actions=[...job.branch.actions,...(job.plan?.actions??[]),...(job.branch.cases??[]).flatMap(c=>c.actions)];
    if(actions.some(a=>changed.has(a)))affected.add(job.branch.id);
  }
  if(!affected.size)throw new Blocked('指定动作不属于当前清单的可复测分支');
  for(const row of rows)if(['FAILED','BLOCKED','UNVERIFIED'].includes(row.status))affected.add(row.id);
  // Checklist jobs are topologically sorted by the planner.
  for(const {branch} of plan.jobs)if(branch.requires?.some(id=>affected.has(id)))affected.add(branch.id);
  return affected;
}
