import { isDeepStrictEqual } from 'node:util';
import { accountKey, canSelfReview, laneAllowsRole, laneConfig, lanesFor, maySelfReview, type Lane, type Settings } from '../config.js';
import type { AccountLeasePool } from '../browser/pool.js';
import { allowedDualSignAccounts } from '../adapters/business.js';
import { ensurePrerequisites, type SeedContext, type SeedTarget } from '../engine/seeder.js';
import type { Vars } from '../engine/model.js';
import { Blocked } from '../types.js';
import { sameSession, taskRoles } from './native.js';
import { entryGate, sharedFailure, sharedGate, type Dependency } from './causes.js';
import type { Assignment, ChecklistPlan } from './planner.js';
import type { Outcome } from './results.js';
import { matrixEdit, type Current, type Row, type TaskState } from './state.js';

const exclusive=/Dms_AdvancePrint|Dms_RecoveryPeriod|TC[-_ ]?066\b|共享字典|全局(?:系统)?参数|在途冻结/i;

export function isSerial(job:Assignment){
  const {branch,plan}=job;
  const cases=plan?.cases??branch.cases??[];
  return !!(branch.serial||branch.original||job.seedTarget?.chain?.goal.isolated||cases.some(c=>c.serial)||
    exclusive.test(JSON.stringify([branch.id,branch.title,branch.actions,branch.writes,branch.procedure,cases])));
}

/** No writes is not enough: some branches edit a form without saving it.
 * Assisted observations are also checked against each incoming group. */
export function readOnlyJob(job:Assignment){
  const {plan,branch}=job;
  if(job.samplePlan||job.seedTarget?.autoSeed||branch.writes.length||isSerial(job))return false;
  if(job.mode==='assisted')return !!branch.observationOnly&&!plan&&!branch.cases?.length;
  return job.mode==='dedicated'&&!!plan&&plan.cases.length>0&&
    !plan.writes.length&&plan.roles.length===1&&plan.roles[0]===branch.role&&
    plan.cases.every(c=>c.role===branch.role&&c.steps.every(s=>s.action==='db'||s.action!=='workflow'&&
      !s.write&&!s.handoff&&(s.action.startsWith('assert')||['open','wait','capture','selectRow','preview'].includes(s.action))));
}

/** Unknown write paths take a complete signer pool. Only explicitly single
 * recipes may use the one-account fast path for an actual business write. */
export function needsPair(job:Assignment,prepared=false){
  const {branch,plan,seedTarget}=job;
  if(!prepared&&seedTarget?.autoSeed&&seedTarget.upstream.some(n=>n.cases.length))return true;
  if(job.mode!=='dedicated'&&branch.writes.length)return true;
  const cases=plan?.cases??branch.cases??[];
  if(branch.dualSign||cases.some(c=>c.dualSign||c.steps.some(s=>s.action==='workflow'))||(plan?.roles.length??0)>1)return true;
  const writes=cases.filter(c=>c.steps.some(s=>s.action==='workflow'||s.action!=='db'&&s.write));
  if(writes.length)return writes.some(c=>(c.dualSign??branch.dualSign)!==false);
  return !!(branch.writes.length||plan?.writes.length)&&branch.dualSign!==false;
}

export function requiredAccounts(job:Assignment,config:Settings,prepared=false){
  const roles=job.mode==='dedicated'?job.plan?.roles??[]:taskRoles(job,config);
  const pool=allowedDualSignAccounts(config.automation);
  const names=[...new Set([job.branch.role,...roles,...(prepared?[]:job.seedRoles??[])])].flatMap(role=>{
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
                          roles:Record<string,{identity:string;orgId?:string}>=config.browser.roles){
  const maker=roles.drafter?.identity;
  if(!maker||maker==='@login')return true;
  return !plan?.cases.some(c=>c.steps.some(step=>{
    if(step.action!=='workflow')return false;
    const nodes=config.workflow[step.flow]?.nodes??{};
    return Object.entries(nodes).some(([key,node])=>{
      const reviewers=step.returnAt?node.roles.filter(r=>r===step.returnAt):node.roles;
      return reviewers.length&&reviewers.every(role=>{
        if(accountKey(roles[role]?.identity??'')!==accountKey(maker))return false;
        const orgId=roles[role].orgId??roles.drafter.orgId;
        return !(orgId?canSelfReview(config,role,maker,step.flow,key,orgId):maySelfReview(config,role,maker,step.flow,key));
      });
    });
  }));
}

export type Slot={job:Assignment;row:Row;lane:Lane;accounts:string[];resume?:Current;preparing?:boolean;sharedProof?:Vars;
  blocked?:string;blockedBy?:Dependency};
export type Dispatch=Slot&{current:Current};

function allowsJob(config:Settings,lane:Lane,job:Assignment){
  // A4 probes an existing change first. An unavailable T01 creation grant
  // must not disqualify a valid read/reuse path.
  const candidate=job.samplePlan&&!job.samplePlan.gaps.length?job.samplePlan:job.plan;
  return [job.branch.role,...candidate?.roles??[],...job.seedRoles??[]]
    .every(role=>laneAllowsRole(config,lane,role));
}

/** Validate all interrupted lanes before launching the first one. Concurrency
 * caps limit new assignments, not the identity of an existing attempt. */
export function resumeLane(t:TaskState,config:Settings,job:Assignment,c:Current){
  const lane=lanesFor(config,c.lane?.dualSignAccounts.length===1,true).find(l=>isDeepStrictEqual(l,c.lane));
  if(!lane||!allowsJob(config,lane,job))throw new Blocked('泳道配置或角色授权与原断点不一致，不能切换账号恢复');
  const scoped=laneConfig(config,lane);
  if(c.context)sameSession(t,c.context,scoped,c);
  const accounts=requiredAccounts(job,scoped,!!c.prepared||!!c.sharedProof);
  if(!c.accounts||!isDeepStrictEqual(accounts.sort(),[...c.accounts].sort()))
    throw new Blocked('账号配置与原断点不一致，不能切换账号恢复');
  return lane;
}

/** Headless workers may run independently. Native steps and the final report
 * stay outside the DAG, after all active workers have drained. */
export function nextSlot(t:TaskState,plan:ChecklistPlan,config:Settings,samples?:SharedSamples,leases?:AccountLeasePool):Slot|undefined{
  const slots=t.running??[];
  const active=slots.filter(c=>c.active);
  const enabled=lanesFor(config).length>0;
  if(!enabled&&!slots.length||active.length>=(config.automation?.parallel?.maxConcurrency??1))return;
  const index=new Map(plan.jobs.map(j=>[j.branch.id,j]));
  const rows=new Map(t.rows.map(r=>[r.id,r]));
  if(active.some(c=>isSerial(index.get(c.id)!)))return;
  const occupied=new Set(active.flatMap(c=>c.accounts!));
  const held=slots.filter(c=>!c.active&&matrixEdit(t,c));
  const free=(job:Assignment,lane:Lane,accounts:string[])=>!active.some(c=>c.lane!.id===lane.id)&&
    !accounts.some(id=>occupied.has(id))&&
    !held.some(c=>c.id!==job.branch.id&&accounts.includes(accountKey(c.lane!.drafter))&&!readOnlyJob(job));
  const ready=plan.jobs.filter(job=>(job.mode==='dedicated'&&job.plan||job.mode==='assisted')&&!job.gaps.length&&
    (enabled||slots.some(c=>c.id===job.branch.id))&&
    rows.get(job.branch.id)?.status==='PENDING'&&!slots.some(c=>c.id===job.branch.id&&(c.active||c.matrixWaiting))&&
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
  // Only conflicting inputs wait for a provider. An unrelated read or a
  // different seed variant can proceed while that provider is in flight.
  const inputs=(job:Assignment)=>{
    const target=job.seedTarget;
    if(!target||proofs.has(job)||slots.some(c=>c.id===job.branch.id&&(c.seedValues||c.recovery&&!c.preparing)))return [];
    if(target.chain){
      const gate=sharedGate(job);
      return gate?[gate]:[];
    }
    return target.upstream.map(n=>target.module+':'+n.nodeId);
  };
  const inflight=new Set([...active,...held.filter(c=>c.matrixWaiting)].flatMap(c=>inputs(index.get(c.id)!)));
  const available=independent.filter(job=>!inputs(job).some(node=>inflight.has(node)));
  const nodes=available.flatMap(inputs);
  const shared=new Set(nodes.filter((id,i)=>nodes.indexOf(id)!==i));
  const preparation=available.filter(job=>inputs(job).some(node=>shared.has(node)));
  // Prefer an authorized provider over a consumer. If that provider's
  // lane is busy, other independent providers can still take a free lane.
  const providers=new Set<Assignment>();
  const reserved=new Set<string>();
  for(const job of preparation.sort((a,b)=>Number(!!b.seedTarget?.autoSeed)-Number(!!a.seedTarget?.autoSeed))){
    const keys=inputs(job);
    if(keys.some(key=>reserved.has(key)))continue;
    providers.add(job);
    keys.forEach(key=>reserved.add(key));
  }
  const candidates=providers.size?[...providers,...available.filter(job=>!preparation.includes(job))]:
    independent.length?available:active.length?[]:ready.slice(0,1);
  const snapshot=leases?.snapshot();
  const busy=[...snapshot?.held.map(a=>a.account)??[],...snapshot?.waiting.flatMap(w=>w.accounts)??[]];
  for(const job of candidates){
    const resume=slots.find(c=>c.id===job.branch.id);
    const sharedProof=resume?.sharedProof??proofs.get(job);
    const row=rows.get(job.branch.id)!;
    const availableLanes=lanesFor(config,!needsPair(job,!!sharedProof));
    const lanes=row.restartJournal?availableLanes.filter(l=>l.id===row.attempts.at(-1)?.lane):availableLanes;
    if(row.restartJournal&&!lanes.length)throw new Blocked('原变更起草泳道不可用，不能换号重开空表');
    const candidate=job.samplePlan&&!job.samplePlan.gaps.length?job.samplePlan:job.plan;
    const allowed=(lane:Lane)=>allowsJob(config,lane,job);
    if(resume){
      const lane=resumeLane(t,config,job,resume);
      // Once the exclusive preparation has finished a single-person recipe
      // no longer needs to hold the co-signer's lease.
      const accounts=resume.preparing&&resume.seedValues?requiredAccounts(job,laneConfig(config,lane),true):resume.accounts!;
      if(!free(job,lane,accounts))continue;
      return {job,row:rows.get(job.branch.id)!,lane,accounts,resume,preparing:providers.has(job)};
    }
    const options=lanes.map(lane=>{
      const scoped=laneConfig(config,lane);
      const accounts=requiredAccounts(job,scoped,!!sharedProof);
      const load=busy.filter(id=>accounts.includes(id)).length;
      const pinned=slots.filter(c=>c.lane!.id===lane.id).length;
      return {lane,scoped,accounts,load,pinned};
    }).sort((a,b)=>a.load-b.load||a.pinned-b.pinned);
    const eligible=options.filter(({lane,scoped})=>allowed(lane)&&canReview(candidate,scoped))
      .map(option=>({...option,blockedBy:samples?.dependency(t,job,row,option.scoped,option.lane.prefix)}));
    // An actor-specific miss cannot prevent a different account from
    // probing its own samples. Never acquire a lease for a cascade.
    const usable=eligible.filter(option=>!option.blockedBy);
    if(eligible.length&&!usable.length){
      const {lane,blockedBy}=eligible[0];
      return {job,row,lane,accounts:[],blockedBy};
    }
    // If no path is authorized, give the branch a deterministic BLOCKED
    // result, rather than silently falling through to a different browser.
    for(const {lane,accounts} of eligible.length?usable:options.slice(0,1)){
      const blocked=eligible.length?undefined:allowed(lane)?'本泳道的审批人未获自审授权':'没有获准执行本分支角色的独立泳道';
      if(free(job,lane,accounts))return {job,row,lane,accounts,preparing:providers.has(job),sharedProof,blocked};
    }
  }
}

/** Completion has one consumer. Browser/Look work can overlap, but a second
 * branch cannot mutate the ledger until the first atomic write finishes. */
export async function runDag(t:TaskState,plan:ChecklistPlan,config:Settings,callbacks:{
  samples?:SharedSamples;
  leases?:AccountLeasePool;
  stop?:()=>void;
  cascade:(row:Row,dependency:Dependency)=>void;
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
      while((slot=nextSlot(t,plan,config,callbacks.samples,callbacks.leases))){
        if(slot.blockedBy){callbacks.cascade(slot.row,slot.blockedBy);continue}
        const current=callbacks.start(slot);
        const running={...slot,current};
        workers.set(current.runId,callbacks.run(running).then(
          result=>({slot:running,result}),error=>({slot:running,error})));
      }
    }catch(error){failure=error;callbacks.stop?.()}
    if(!workers.size)break;
    const {slot,result,error}=await Promise.race(workers.values());
    workers.delete(slot.current.runId);
    if(error){failure??=error;callbacks.stop?.();continue}
    try{await callbacks.finish(slot,result)}catch(e){failure??=e;callbacks.stop?.()}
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
  private readonly failures=new Map<string,Dependency>();
  constructor(private readonly maps?:SeedContext['maps']){}

  private key(t:TaskState,job:Assignment,config:Settings,gate:string,prefix?:string,organizationOnly=false){
    if(!t.scope||config.look.orgId!=='@login'&&config.look.orgId!==t.scope.orgId)return;
    const scope=[t.id,config.environment,config.browser.baseUrl,config.look.projectId,config.look.appId,
      t.scope.orgId,job.branch.role,gate];
    if(gate.startsWith('seed:'))scope.push(JSON.stringify(job.seedTarget!.chain!.scope));
    if(organizationOnly)return JSON.stringify(scope);
    const role=job.branch.role;
    const binding=config.browser.roles[role];
    const identity=binding?.identity==='@login'?t.identities[role]?.identity:binding?.identity;
    if(!identity||identity.startsWith('@'))return;
    return JSON.stringify([...scope,binding.account,accountKey(identity),prefix]);
  }

  /** Called by the single ledger writer, never from a partially completed
   * worker. Only the org-level field probe precedes every sample lookup. */
  observe(t:TaskState,job:Assignment,c:Current,config:Settings){
    const row=t.rows.find(r=>r.id===c.id)!;
    const attempt=row.attempts.at(-1);
    if(!attempt||attempt.id!==c.runId||!c.context||c.context.orgId!==t.scope?.orgId||
        c.context.role!==job.branch.role||c.pending||c.receipts.length||c.device)return;
    const scoped=c.lane?laneConfig(config,c.lane):config;
    const actor=scoped.browser.roles[job.branch.role]?.identity;
    if(!actor||actor!=='@login'&&accountKey(c.context.identity)!==accountKey(actor))return;
    const failure=sharedFailure(job,row);
    for(const gate of [sharedGate(job),entryGate(job)]){
      if(!gate)continue;
      const personal=this.key(t,job,scoped,gate,c.lane?.prefix);
      const org=this.key(t,job,scoped,gate,undefined,true);
      if(gate===failure){
        const noField=gate==='seed:S07.inspectionRecord'&&attempt.seed?.evidence.some(e=>
          e.stage==='probe'&&e.nodeId==='S07.inspectionRecord.batch_no'&&e.rows===0);
        const key=noField?org:personal;
        if(key)this.failures.set(key,{branchId:row.id,gate});
      }else if(gate.startsWith('seed:')?attempt.seed?.status==='READY':attempt.openedEntry){
        if(personal)this.failures.delete(personal);
        if(org)this.failures.delete(org);
      }
    }
  }

  dependency(t:TaskState,job:Assignment,row:Row,config:Settings,prefix?:string){
    if(!this.failures.size||row.attempts.length||row.status!=='PENDING'||job.mode==='native'||job.mode==='report')return;
    for(const gate of [sharedGate(job),entryGate(job)]){
      if(!gate)continue;
      for(const org of [true,false]){
        const key=this.key(t,job,config,gate,prefix,org);
        const dep=key&&this.failures.get(key);
        if(dep&&dep.branchId!==row.id&&t.rows.some(r=>r.id===dep.branchId&&r.status==='BLOCKED'))return dep;
      }
    }
  }

  /** Node-level cache hits can be partial. A narrower lease, by contrast,
   * needs a complete, institution-scoped proof independent of the signer. */
  private path(runId:string,config:Settings,orgId:string,target:SeedTarget){
    if(!this.maps||target.chain)return;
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
    if(!this.maps||target.chain)return ensurePrerequisites(ctx);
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
