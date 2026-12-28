import { accountKey, canSelfReview, checkedError, type Settings } from '../config.js';
import { executionAborted, HangTimeout } from '../storage/diagnostics.js';
import type { BrowserDriver } from '../browser/index.js';
import { ensureSession } from '../browser/login.js';
import { auditRoles } from '../adapters/business.js';
import { Blocked } from '../types.js';
import type { LookClient } from '../integrations/index.js';
import type { BusinessMapEngine, PrerequisiteCheckResult, SeedCase } from '../map/resolver.js';
import type { Host } from '../plans/scenario.js';
import type { Store } from '../storage/index.js';
import { assign, type Batch, type Identity, type Vars } from './model.js';
import { createBatch } from './batch.js';
import { prepareSeed } from './planner.js';
import { runBatch } from './runner.js';
import { changeControls } from '../browser/change.js';
import { hasChangeLaunch } from './change-launch.js';
import { seedKey, seedPath, seedScopeSchema, type EditBinding, type SeedChain, type SeedGoal, type SeedScope } from './seed-contract.js';
import { chainRequirements } from './seed-recipes.js';
import { ensureSeedChain } from './seed-chain.js';
import { seedPool } from './seed-runtime.js';
import { calibrateWorkflow } from '../workflow/calibration.js';
import { discoverParameters, type ParameterEvidence } from '../workflow/parameters.js';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export type SeedTarget={
  module:string;targetNodeId:string;autoSeed:boolean;
  upstream:{nodeId:string;adminRequired:boolean;cases:string[]}[];
  chain?:SeedChain;
};
export type SeedSummary={
  edit?:EditBinding;
  /** This branch's committed reservation, including unstarted downstream
   * creations. A resumed journal retains its original claim. */
  reservedCreates?:number;
  journalId?:string;
  targetNodeId:string;status:'CHECKING'|'READY'|'BLOCKED';
  reused:string[];created:string[];auditCount:number;exports:string[];
  approvals?:{agreed:number;returned:number;pending?:string};
  progress?:{stage:string;index:number;total:number};
  timings:{probeMs:number;seedMs:number;verifyMs:number};
  evidence:{nodeId:string;rows:number;stage:'probe'|'verify'}[];
  parameterEvidence?:ParameterEvidence[];
  warnings?:string[];
  batches:{nodeId:string;batch:string;caseId:string;recordId?:string;creates?:number}[];
  blocked?:{nodeId:string;reason:string;screenshot?:string;sharedMiss?:boolean};
};
export interface SeedContext {
  prefix?:string;
  restartJournal?:string;
  matrixEdit?:EditBinding;
  probe?:Parameters<BusinessMapEngine['resolvePrerequisites']>[1]['probe'];
  target:SeedTarget; maps:BusinessMapEngine; driver:BrowserDriver; look:LookClient; store:Store;
  config:Settings; host:Host; role:string; session:Identity; runId:string; dir:string;
  running:()=>boolean;
  update:(summary:SeedSummary,pending?:Batch['pending'])=>void;
  bind?:(role:string,identity:Identity)=>void;
}

export function seedPreview(targets:SeedTarget[]){
  const candidates=targets.filter(t=>t.autoSeed).flatMap(t=>t.upstream.filter(n=>n.cases.length).map(n=>n.nodeId));
  return {status:'PLANNED' as const,planned:[...new Set(candidates)],reused:[],created:[],auditCount:0,
    timings:{probeMs:0,seedMs:0,verifyMs:0}};
}

/** Show conditional gaps without blocking the faster reuse path. Compile
 * each distinct recipe once, even when many branches share the same input. */
export async function seedRequirements(config:Settings,host:Host,targets:SeedTarget[]){
  const distinct=new Map(targets.filter(t=>t.autoSeed&&!t.chain).flatMap(t=>t.upstream.map(n=>[n.nodeId,n] as const)));
  const recipes=await chainRequirements(config,host,targets.flatMap(t=>t.autoSeed&&t.chain?[t.chain]:[]));
  for(const {nodeId,cases} of distinct.values()){
    for(const caseId of cases){
      const {roles,writes,gaps,warnings}=await prepareSeed(config,host,nodeId,caseId);
      recipes.push({nodeId,caseId,roles,writes,gaps,...(warnings?.length?{warnings}:{})});
    }
  }
  return recipes;
}

/** The stage graph is fixed in the plugin and cannot be extended by a
 * checklist, a learned menu or an imported business-map action. */
export function chainTarget(branchId:string,goal:SeedGoal,scope:SeedScope):SeedTarget{
  const grant=seedScopeSchema.parse(scope);
  const path=seedPath(goal);
  const targetNodeId={
    S01:'dms.doc_change_new',S02:'dms.doc_new',S03:'dms.doc_new',S04:'dms.doc_new',
    S05:'dms.doc_revision',S06:'dms.doc_revision',
    S07:goal.variant==='combo'?'rms.combination_record':'rms.record_template',
    S08:'rms.record_apply',S09:'rms.record_approval'
  }[goal.stage];
  return {module:targetNodeId.split('.')[0],targetNodeId,autoSeed:true,
    chain:{branchId,scope:grant,goal:{...goal}},
    upstream:path.map(s=>({nodeId:seedKey(s),adminRequired:false,
      cases:grant.stages.includes(s.stage)&&(s.stage!=='S07'||s.variant==='combo')?[seedKey(s)]:[]}))};
}

export function seedTarget(maps:BusinessMapEngine,module:string,targetNodeId:string,autoSeed:boolean):SeedTarget{
  const map=maps.getMap(module);
  const trace=maps.traceFlow({module,targetNodeId});
  if(!trace.flowOrder)throw new Blocked('未找到业务地图前置：'+targetNodeId);
  const required=new Set([targetNodeId]);
  for(const node of trace.flowOrder.toReversed()){
    if(required.has(node.id))for(const dep of node.requires)if(!dep.optional)required.add(dep.nodeId);
  }
  return {module,targetNodeId,autoSeed,upstream:trace.flowOrder
    .filter(node=>node.id!==targetNodeId&&required.has(node.id))
    .map(({id})=>{
      const {adminRequired,supported,steps}=map.nodes[id].autoSeed;
      const cases=supported&&!adminRequired?steps.flatMap(s=>s.action==='runCase'?[s.caseId]:[]):[];
      return {nodeId:id,adminRequired,cases};
    })};
}

type Attempt={batch:string;pending?:Batch['pending'];values?:Vars;auditCount:number};
async function calibratedBatch(ctx:SeedContext,seed:SeedCase,values:Vars,summary:SeedSummary){
  const {driver,host,look,role,session,target}=ctx;
  const config=structuredClone(ctx.config);
  const seedAccounts=seedPool(config);
  const node=target.upstream.find(n=>n.nodeId===seed.nodeId);
  const step=seed.steps[0];
  if(!target.autoSeed||!config.isolated||!node||node.adminRequired||seed.steps.length!==1||
    step.action!=='runCase'||!node.cases.includes(step.caseId))
    throw new Blocked('当前计划没有可执行的已标定造数路径');
  calibrateWorkflow(config);
  const plan=await prepareSeed(config,host,node.nodeId,step.caseId);
  plan.gaps=await discoverParameters(config,plan.gaps,look,plan,hasChangeLaunch(plan));
  if(plan.parameterEvidence?.length)summary.parameterEvidence=plan.parameterEvidence;
  if(plan.warnings?.length)summary.warnings=plan.warnings;
  if(plan.gaps.length)throw new Blocked(plan.gaps.join('；'));
  const sessions:Record<string,Identity>={};
  for(const name of plan.roles){
    const expected=config.browser.roles[name].identity;
    if(expected!=='@login'&&!seedAccounts.includes(accountKey(expected)))
      throw new Blocked('造数角色必须绑定本泳道允许的测试账号：'+name);
    // A checklist context also holds origin, role and a Look-resolved org ID.
    // The runner pins the actual browser identity, not the enclosing context.
    const identity=name===role?await driver.session(name,true):await ensureSession(driver,name,config.automation);
    if(name===role&&accountKey(identity.identity)!==accountKey(session.identity))
      throw new Blocked('当前测试账号与备样前绑定不一致');
    if(!seedAccounts.includes(accountKey(identity.identity))||!driver.isHeadless(name))
      throw new Blocked('自动造数仅限本泳道允许的无头测试会话：'+name);
    const orgId=identity.orgId??(name===role?session.orgId:undefined)??await look.resolveOrgByName(identity.orgName);
    if(orgId!==config.look.orgId||identity.orgName!==session.orgName)
      throw new Blocked('造数角色与当前机构不一致：'+name);
    await driver.assertClean(name);
    ctx.bind?.(name,identity);
    sessions[name]=identity;
  }
  const maker=sessions[seed.role]?.identity;
  if(!maker||seed.role!==plan.cases[0].role)throw new Blocked('造数发起角色不符');
  for(const [node,stage] of Object.entries(config.workflow.change.nodes)){
    if(!stage.roles.some(r=>sessions[r]&&(accountKey(sessions[r].identity)!==accountKey(maker)||
        canSelfReview(config,r,maker,'change',node,sessions[r].orgId))))
      throw new Blocked('变更审批节点未授权当前账号自审：'+node);
  }
  const child=createBatch(plan,config,sessions,[],{id:ctx.runId,branchId:seed.id},undefined,ctx.prefix);
  assign(child.vars,'loginAccount',maker);
  for(const [key,value] of Object.entries(values))assign(child.vars,key,value);
  return child;
}

/** A node may dispatch writes once per parent run, regardless of retries or
 * restarts. Only an exact, scoped read-back releases the newly created keys. */
export async function ensurePrerequisites(ctx:SeedContext):Promise<{
  summary:SeedSummary;values:Vars;checks:PrerequisiteCheckResult[];
}>{
  const {target,maps,driver,look,config,store,runId,dir,session}=ctx;
  if(target.chain)return ensureSeedChain(ctx);
  const seedAccounts=seedPool(config);
  const {module,targetNodeId,autoSeed}=target;
  const scope={orgId:config.look.orgId,loginAccount:session.identity};
  const values:Vars={};
  const summary:SeedSummary={targetNodeId,status:'CHECKING',reused:[],created:[],auditCount:0,exports:[],
    timings:{probeMs:0,seedMs:0,verifyMs:0},evidence:[],batches:[]};
  let current=targetNodeId,pending:Batch['pending'],screenshot:string|undefined;
  let checks:PrerequisiteCheckResult[]=[];
  const update=()=>{if(!executionAborted())ctx.update(summary,pending)};
  const key=(id:string)=>JSON.stringify([runId,id]);
  const previous=(id:string)=>store.find<Attempt>('seed-attempt',key(id));
  const exportKeys=(vars:Vars)=>{
    for(const [name,value] of Object.entries(vars)){
      if(['orgId','loginAccount','batch','runId','__proto__','constructor','prototype'].includes(name))
        throw new Blocked('不允许覆盖运行范围：'+name);
      assign(values,name,value);
    }
    summary.exports=Object.keys(values);
  };
  const started=Date.now();
  try{
    if(!scope.orgId||scope.orgId==='@login'||session.orgId&&scope.orgId!==session.orgId)
      throw new Blocked('未绑定本次造数的测试机构');
    const map=maps.getMap(module);
    const pinnedIds:Vars={};
    for(const n of target.upstream){
      const prior=previous(n.nodeId);
      if(!prior)continue;
      current=n.nodeId;
      pending=prior.pending;
      const id=Object.entries(map.nodes[current].dataCheck?.exportMap??{}).find(([,c])=>c==='id');
      if(!id||!prior.values?.[id[0]]||pending)throw new Blocked('本节点已尝试造数，请核对原批次：'+prior.batch);
      pinnedIds[current]=prior.values[id[0]];
    }
    current=targetNodeId;
    update();
    const resolved=await maps.resolvePrerequisites(look,{module,targetNodeId,vars:scope,pinnedIds,
      probe:ctx.probe,onProbe:id=>{current=id}});
    summary.timings.probeMs=Date.now()-started;
    checks=resolved.checks;
    for(const check of checks){
      current=check.nodeId;
      summary.evidence.push({nodeId:current,rows:check.matchedRows,stage:'probe'});
      if(check.status!=='REUSED')continue;
      const prior=previous(current);
      if(prior?.values){
        for(const [k,v] of Object.entries(prior.values))
          if(check.exportedVars[k]!==v)throw new Blocked('原批次造数回执已变化：'+k);
      }
      summary.reused.push(current);
      exportKeys(check.exportedVars);
    }
    const missing=checks.find(c=>c.status==='ADMIN_GAP'||c.status==='MANUAL_NEEDED'||
      (!autoSeed&&c.status==='AUTO_SEED'));
    if(missing){
      current=missing.nodeId;
      const reason=missing.blockerHint??('缺少前置：'+missing.name+'，本计划未启用 autoSeed');
      if(autoSeed)throw new Blocked(reason);
      summary.status='BLOCKED';
      summary.blocked={nodeId:current,reason};
      update();
      return {summary,values,checks};
    }

    for(const seed of resolved.seedCases){
      current=seed.nodeId!;
      const check=map.nodes[current].dataCheck;
      const id=Object.entries(check?.exportMap??{}).find(([,c])=>c==='id');
      if(!check?.table||check.mode!=='records'||!check.includeOrgScope||!id)
        throw new Blocked('造数缺少机构范围和业务主键核对');
      const begin=Date.now();
      const child=await calibratedBatch(ctx,seed,values,summary);
      const audits=auditRoles(child.sessions,config.automation);
      const parentCount=summary.auditCount;
      for(const audit of audits.values()){
        audit.dualSignAccounts=audit.dualSignAccounts?.filter(a=>seedAccounts.includes(accountKey(a)));
        audit.running=()=>ctx.running()&&child.status==='RUNNING';
        audit.onConfirmed=slots=>{summary.auditCount+=slots;save()};
      }
      const controls=hasChangeLaunch(child.plan)?changeControls(child.config.browser.components):config.browser.components;
      const executor=driver.forTask(controls,audits);
      const subdir=path.join(dir,seed.id);
      const save=(verified?:Vars)=>{
        if(executionAborted())return;
        pending=child.pending;
        const receipt:Attempt={batch:child.batch,pending,values:verified,auditCount:summary.auditCount-parentCount};
        store.put('seed-attempt',key(current),receipt);
        update();
      };
      if(!ctx.running())throw new Blocked('造数已中止');
      if(previous(current))throw new Blocked('本批已尝试造数，请核对原回执');
      const receipt:SeedSummary['batches'][number]={nodeId:current,batch:child.batch,caseId:child.plan.cases[0].id};
      summary.batches.push(receipt);
      save();
      try{
        await runBatch(child,executor,look,critical=>{if(critical!==false)save()},subdir,undefined,ctx.running);
      }finally{summary.timings.seedMs+=Date.now()-begin}
      if(child.status!=='FINISHED'||child.pending||!child.results.length||child.results.some(r=>r.status!=='PASSED')){
        const file=child.results.find(r=>r.status!=='PASSED')?.screenshot;
        if(file)screenshot=path.join(subdir,file);
        throw new Blocked(child.message||'造数未确认完成，保留原现场');
      }
      const primary=child.vars[id[0]];
      if(!primary)throw new Blocked('缺少本批次业务主键：'+id[0]);
      receipt.recordId=primary;
      const since=Date.now();
      try{
        const probe=await look.probeDataCheck({...check,filters:[...check.filters??[],
          {field:id[1],operator:'eq',value:primary}]},{...child.vars,...scope});
        summary.evidence.push({nodeId:current,rows:probe.rowCount,stage:'verify'});
        if(!probe.found||probe.rowCount!==1||probe.exported[id[0]]!==primary)
          throw new Blocked('Look 未命中本批次唯一的造数记录');
        for(const name of Object.keys(check.exportMap)){
          if(!probe.exported[name]||child.vars[name]&&child.vars[name]!==probe.exported[name])
            throw new Blocked('Look 与本批造数回执不一致：'+name);
        }
        exportKeys(probe.exported);
        const item=checks.find(c=>c.nodeId===current)!;
        item.exportedVars=probe.exported;
        item.matchedRows=probe.rowCount;
        summary.created.push(current);
        save(probe.exported);
      }finally{summary.timings.verifyMs+=Date.now()-since}
    }
    summary.status='READY';
    update();
    return {summary,values,checks};
  }catch(error){
    if(error instanceof HangTimeout||executionAborted())throw error;
    if(!checks.length)summary.timings.probeMs=Date.now()-started;
    if(autoSeed&&!screenshot){
      try{
        mkdirSync(dir,{recursive:true});
        const file=path.join(dir,'seed-blocked.png');
        await driver.screenshot(pending?.role??ctx.role,file);
        screenshot=file;
      }catch{/* A closed authentication page must not be reopened for evidence. */}
    }
    const reason=error instanceof Blocked?checkedError(error):'Look 或专用浏览器未能核实本次前置';
    summary.status='BLOCKED';
    summary.blocked={nodeId:current,reason,screenshot};
    update();
    throw new Blocked('前置 '+current+'：'+reason);
  }
}
