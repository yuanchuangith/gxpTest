import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Blocked, key } from '../types.js';
import { prepare, coverage } from '../engine/planner.js';
import { seedPreview, seedTarget, type SeedTarget } from '../engine/seeder.js';
import type { BusinessMapEngine } from '../map/resolver.js';
import type { Settings } from '../config.js';
import type { ImportSet, Plan } from '../engine/model.js';
import type { Ledger } from '../importer/acceptance.js';
import { isPluginHost, type Host, type Execution } from '../plans/scenario.js';
import type { Branch } from './contract.js';
import { dmsBranches } from './dms.js';
import { rmsBranches } from './rms.js';
import { rmsDeviceGuide } from '../adapters/rms-device.js';
import { compileDrafts, sourceGap, type Assertion, type Draft } from './drafts.js';
export { checkAssertions, draftSchema, draftsSchema, type Draft, type Assertion } from './drafts.js';

export const itemFilter = z.array(key).min(1).max(500);
export type Assignment = {
  branch:Branch; mode:Execution|'assisted'|'report'; gaps:string[]; calibration:string[];
  assertions:Assertion[];
  itemIds?:string[]; aliasAssertions?:Record<string,Assertion[]>;
  plan?:Plan; samplePlan?:Plan; seedTarget?:SeedTarget; seedInputs?:string[];
};
export type Request = {
  host:Host; executionMode?:Execution|'assisted'; itemIds?:string[]; drafts?:Draft[]; autoSeed?:boolean;
};
export type Source = ImportSet & {ledger:Ledger};
export interface ChecklistPlan {
  id:string; importId:string; created:string; request:Request;
  items:Ledger['items']; jobs:Assignment[];
  coverage:ReturnType<typeof coverage> & {requirements:number; rules:number; items:number};
  traceability:ReturnType<typeof traceability>;
}
export const summaryIds = ['F1','F2','F3','F4'];
function summary(item:Ledger['items'][number]):Branch {
  return {id:item.id,itemId:item.id,title:item.title,role:'report',actions:[],rules:[],
    procedure:[],expect:'从当前任务已核实的分支报告汇总',writes:[],facts:{}};
}

function order(jobs:Assignment[]) {
  const open = new Set<string>(),done = new Set<string>();
  const all = new Map(jobs.map(j=>[j.branch.id,j]));
  const result:Assignment[]=[];
  function visit(job:Assignment) {
    const id=job.branch.id;
    if(done.has(id))return;
    if(open.has(id))throw new Blocked('清单依赖循环：'+id);
    open.add(id);
    for(const dep of job.branch.requires??[]){
      const parent=all.get(dep);
      if(!parent)job.gaps.push('缺少选定范围内的依赖：'+dep);
      else visit(parent);
    }
    open.delete(id);
    done.add(id);
    result.push(job);
  }
  // Complete prerequisites before dependants. Summaries never dispatch business actions.
  for(const job of jobs)if(job.mode!=='report')visit(job);
  for(const job of jobs)if(job.mode==='report')visit(job);
  return result;
}

async function assign(config:Settings,data:Source,input:Request,branch:Branch,assertions:Assertion[],extraFacts=false) {
  const gaps:string[]=[];
  const job:Assignment={branch,mode:'native',gaps,calibration:[],assertions};
  if(branch.role==='report'){job.mode='report';return job}
  const {ledger,rows}=data;
  if(branch.hold)return job;
  if(!branch.actions.length)gaps.push('缺少可核对的发布动作');
  if(!branch.procedure.length || !branch.expect || !Object.keys(branch.facts).length)
    gaps.push('缺少操作、独立预期或取证字段');
  for(const rule of branch.rules)if(!ledger.rules[rule])gaps.push('缺少人工验收规则：'+rule);
  const actions=new Set([...branch.actions,...(branch.cases??[]).flatMap(c=>c.actions)]);
  const linked=rows.some(row=>actions.has(row.action));
  if(!linked && !branch.rules.length)gaps.push('无对应交接动作或独立验收规则');
  if(input.executionMode==='native')return job;
  const force=input.executionMode==='dedicated'||input.host==='cli';
  // Device handoffs need their native protocol. A4 can also use its dedicated
  // two-rejection proof, but cannot be emulated with dynamic UI steps.
  if(!force&&rmsDeviceGuide(branch))return job;
  if(!force&&branch.id!=='A4.children')job.mode='assisted';
  if(!branch.cases?.length){
    if(force)gaps.push('该分支需原生操作，未适配专用执行器');
    return job;
  }
  if(assertions.length||extraFacts){
    if(force)gaps.push('补充观测字段需要原生取证');
    return job;
  }
  const request={suite:'acceptance',host:input.host,executionMode:'dedicated' as const};
  const compile=async (cases:NonNullable<Branch['cases']>)=>{
    const plan=await prepare(config,request,data,undefined,cases);
    plan.actions=[...actions];
    return plan;
  };
  job.plan=await compile(branch.cases);
  if(branch.id==='A4.children'){
    const reuse=branch.cases.filter(c=>c.id!=='T01').map(c=>({...c,dependsOn:c.dependsOn?.filter(id=>id!=='T01')}));
    job.samplePlan=await compile(reuse);
  }
  job.calibration=job.plan.gaps;
  if(input.executionMode==='assisted'&&job.mode==='assisted')return job;
  if(!job.plan.gaps.length || (job.samplePlan && !job.samplePlan.gaps.length) || force){
    job.mode='dedicated';
    if(!job.samplePlan || job.samplePlan.gaps.length)gaps.push(...job.plan.gaps);
  }
  return job;
}

const emptyReadiness={ready:0,needsRecipe:0,needsRule:0,needsSource:0,needsDependency:0,
  needsSample:0,needsEnvironment:0,needsCalibration:0,needsNative:0,held:0,report:0};

// Only the first blocking cause is counted; all concrete gaps stay on the assignment.
function readiness(job:Assignment):keyof typeof emptyReadiness {
  if(job.branch.hold)return 'held';
  if(job.mode==='report')return 'report';
  if(!job.gaps.length)return 'ready';
  if(job.branch.role==='unmapped'||job.gaps.some(g=>g.startsWith('缺少操作')))return 'needsRecipe';
  if(job.gaps.some(g=>g.startsWith('缺少人工验收规则')))return 'needsRule';
  if(job.gaps.some(g=>g.startsWith('缺少选定范围内的依赖')))return 'needsDependency';
  if(job.gaps.some(g=>/主项|来源|原始条目|交接|主清单/.test(g)))return 'needsSource';
  if(job.gaps.some(g=>g.includes('需原生')||g.includes('需要原生')))return 'needsNative';
  if(job.gaps.some(g=>/Look|缺少测试角色|未声明测试通知/.test(g)))return 'needsEnvironment';
  if(job.gaps.some(g=>/^缺少测试参数：.*(file|sample|source|fixture|document|recordId|version|code)/i.test(g)))return 'needsSample';
  return 'needsCalibration';
}

function traceability(data:Source,items:Ledger['items'],jobs:Assignment[]) {
  const states={...emptyReadiness};
  const directBranches=new Set<string>(), composedBranches=new Set<string>(), rules=new Set<string>();
  const referenced=new Set<string>();
  const directScenarios=new Set<string>(), directRequirements=new Set<string>();
  const relatedScenarios=new Set<string>(), relatedRequirements=new Set<string>(), offline=new Set<string>();
  const version=(r:{action:string;revision:string})=>r.action+'/'+encodeURIComponent(r.revision);
  const identity=(r:{action:string;revision:string;id:string})=>version(r)+'/'+encodeURIComponent(r.id);
  const scenarios=data.rows.filter(r=>r.kind!=='requirements');
  const paths=new Map(jobs.map(job=>[job,readiness(job)] as const));
  for(const state of paths.values())states[state]++;
  const byItem=items.map(item=>{
    for(const id of item.references)if(Object.hasOwn(data.ledger.rules,id))referenced.add(id);
    const assigned=jobs.filter(j=>(j.itemIds??[j.branch.itemId]).includes(item.id));
    const links=assigned.filter(j=>!['held','report','needsRecipe','needsRule','needsSource'].includes(paths.get(j)!));
    const manual=new Set<string>(), versions=new Set<string>(), direct=new Set<string>(), requirements=new Set<string>();
    const composed:string[]=[];
    for(const job of links){
      const b=job.branch;
      for(const rule of b.rules)manual.add(rule);
      const actions=new Set([...b.actions,...(b.cases??[]).flatMap(c=>c.actions)]);
      for(const r of data.rows)if(actions.has(r.action))versions.add(version(r));
      // A shared action identifies candidates only. Exact importer matches must
      // additionally land on a retained case of this recipe and its own action.
      const matched=scenarios.filter(r=>r.classification==='mapped' &&
        b.cases?.some(c=>r.caseIds.includes(c.id)&&c.actions.includes(r.action)));
      if(matched.length)directBranches.add(b.id);
      else {composedBranches.add(b.id);composed.push(b.id)}
      for(const r of matched){
        direct.add(identity(r));
        for(const id of r.requirementIds)requirements.add(identity({action:r.action,revision:r.revision,id}));
      }
    }
    const candidates=scenarios.filter(r=>versions.has(version(r)));
    const linked=data.ledger.requirements.filter(r=>versions.has(version(r)));
    for(const r of candidates){
      relatedScenarios.add(identity(r));
      if(r.classification==='offline')offline.add(identity(r));
    }
    for(const r of linked)relatedRequirements.add(identity(r));
    for(const id of direct)directScenarios.add(id);
    for(const id of requirements)directRequirements.add(id);
    for(const id of manual)rules.add(id);
    return {id:item.id,references:item.references,rules:[...manual],versions:[...versions],composed,
      related:{scenarios:candidates.length,requirements:linked.length},
      direct:{scenarios:[...direct],requirements:[...requirements]}};
  });
  return {
    related:{requirements:relatedRequirements.size,rules:new Set([...referenced,...rules]).size,scenarios:relatedScenarios.size},
    direct:{items:byItem.filter(i=>i.direct.scenarios.length).length,branches:directBranches.size,
      scenarios:directScenarios.size,requirements:directRequirements.size},
    composed:{items:byItem.filter(i=>i.composed.length).length,branches:composedBranches.size},
    boundRules:rules.size,
    offline:offline.size,readiness:states,
    recheck:items.filter(i=>i.status==='阻塞').map(i=>i.id),
    dedicatedCalibration:jobs.filter(j=>j.calibration.length).map(j=>j.branch.id),
    byItem
  };
}

// The controlled T01 sample cannot stand in for an SOP, a previously released
// record or a named draft. A4 and B2 already own their complete sample chain.
const ownSource=new Set(['A4.children','A5.pairs','B2.switch','B2.child','B4.lineage','B5.reopen','B7.released','B8.attribute','E8.old']);

function attachSeed(job:Assignment,maps:BusinessMapEngine,enabled:boolean){
  const {branch:b,mode}=job;
  if((mode!=='dedicated'&&mode!=='assisted')||b.hold||b.original||b.requires?.length||
    ownSource.has(b.id)||job.samplePlan||!b.actions.length)return;
  // Shared action codes alone are not a page mapping. Every action in the
  // recipe must identify one and the same target for the declared role.
  const actions=[...b.actions,...(b.cases??[]).flatMap(c=>c.actions)];
  const matches=maps.listModules().flatMap(module=>Object.values(maps.getMap(module).nodes))
    .filter(node=>node.role===b.role&&actions.every(code=>node.actions.includes(code)));
  if(matches.length!==1)return;
  const {module,id}=matches[0];
  const allowed=enabled&&b.writes.length>0&&(!job.plan||job.plan.writes.length>0);
  const target=seedTarget(maps,module,id,allowed);
  if(!target.upstream.length||target.upstream.some(n=>n.cases.some(id=>b.cases?.some(c=>c.id===id))))return;
  if(!job.plan){
    if(!job.gaps.length)job.seedTarget=target;
    return;
  }
  // Only declared outputs can replace an otherwise missing input. Runtime
  // still requires the exact value from Look before the child starts.
  const map=maps.getMap(module);
  const keys=new Set(target.upstream.flatMap(n=>Object.keys(map.nodes[n.nodeId].dataCheck?.exportMap??{})));
  const inputs=job.plan.needed.filter(name=>keys.has(name)&&job.plan!.gaps.includes('缺少测试参数：'+name));
  const provided=new Set(inputs.map(name=>'缺少测试参数：'+name));
  if(job.gaps.some(g=>!provided.has(g)))return;
  job.seedTarget=target;
  job.seedInputs=inputs;
  job.plan.gaps=job.plan.gaps.filter(g=>!provided.has(g));
  job.calibration=job.plan.gaps;
  job.gaps=job.gaps.filter(g=>!provided.has(g));
}

export async function buildChecklist(config:Settings,data:Source,input:Request,native?:ReadonlySet<string>,
                                     maps?:BusinessMapEngine):Promise<ChecklistPlan>{
  if(!isPluginHost(input.host)&&input.executionMode==='assisted')throw new Blocked('本机操作组仅适用于插件清单');
  if(input.autoSeed&&(!isPluginHost(input.host)||input.executionMode==='native'))
    throw new Blocked('仅插件的专用执行器或本机操作组可启用自动造数');
  const {ledger}=data;
  const wanted=input.itemIds?new Set(input.itemIds):undefined;
  const items=ledger.items.filter(i=>!wanted||wanted.has(i.id));
  if(!items.length || (wanted && items.length!==wanted.size))throw new Blocked('指定主项不在清单中');
  const catalog=[...await dmsBranches(),...await rmsBranches()];
  const unique=new Set<string>();
  for(const b of catalog){
    if(unique.has(b.id)||!key.safeParse(b.id).success)throw new Blocked('分支编号重复或无效：'+b.id);
    unique.add(b.id);
  }
  const actions=new Set(data.rows.map(r=>r.action));
  const {claims,composed}=compileDrafts(ledger,items,catalog,input.drafts??[],actions);
  const jobs:Assignment[]=[];
  const scheduled=new Set<string>();
  for(const item of items){
    if(summaryIds.includes(item.id)){
      jobs.push(await assign(config,data,input,summary(item),[]));
      continue;
    }
    const definitions=composed.get(item.id)??catalog.filter(b=>b.itemId===item.id);
    if(!definitions.length){
      jobs.push({branch:{...summary(item),role:'unmapped',expect:''},mode:'native',gaps:['没有验证过的可组合操作'],
        calibration:[],assertions:[]});
      continue;
    }
    // An unchanged control (e.g. the old-version print check) can be a sibling
    // of an affected branch, but a wholly unrelated handoff cannot enable the item.
    const related=definitions.some(b=>b.actions.some(code=>actions.has(code)));
    for(const b of definitions){
      // Preserve the recipe's original identity for the verifier, guards, and stopping point.
      if(scheduled.has(b.id))continue;
      scheduled.add(b.id);
      const branch=item.status==='挂起'?{...b,hold:b.hold??'清单已挂起'}:b;
      const {itemIds,assertions,aliasAssertions}=claims.get(b.id)!;
      const extra=Object.keys(aliasAssertions).length>0;
      const gap=branch.hold ? undefined : sourceGap(ledger,item,branch) ??
        (!related ? '主项与本次交接没有关联动作' : undefined);
      const visual=isPluginHost(input.host)&&/previewer\.html|视觉排查|渲染排查|排版排查|版式复验|PDF\s*预览/i
        .test([item.title,branch.title,...branch.procedure].join(' '));
      const request:Request=native?.has(b.id)||visual?{...input,executionMode:'native'}:input;
      const job:Assignment=gap
        ? {branch,mode:'native',gaps:[gap],calibration:[],assertions}
        : await assign(config,data,request,branch,assertions,extra);
      if(itemIds.length!==1||itemIds[0]!==branch.itemId)job.itemIds=itemIds;
      if(extra)job.aliasAssertions=aliasAssertions;
      jobs.push(job);
    }
  }
  const ordered=order(jobs);
  if(maps&&isPluginHost(input.host)){
    for(const job of ordered)attachSeed(job,maps,input.autoSeed===true);
  }
  return {id:randomUUID(),importId:data.id,created:new Date().toISOString(),request:input,items,jobs:ordered,
    traceability:traceability(data,items,ordered),
    coverage:{...coverage(data.rows),requirements:ledger.requirements.length,rules:Object.keys(ledger.rules).length,items:ledger.items.length}};
}

export function planSummary(p:ChecklistPlan,detail=false) {
  const jobs=p.jobs;
  const seedTargets=jobs.flatMap(j=>j.seedTarget&&!j.gaps.length?[{branchId:j.branch.id,...j.seedTarget}]:[]);
  const modes=Object.fromEntries(['dedicated','assisted','native','report'].map(m=>[m,jobs.filter(j=>j.mode===m&&!j.gaps.length&&!j.branch.hold).length]));
  const gaps=jobs.filter(j=>j.gaps.length).map(j=>({id:j.branch.id,gaps:j.gaps}));
  const {byItem,...summary}=p.traceability;
  return {planId:p.id,suite:'acceptance',host:p.request.host,selected:p.items.length,
    autoSeed:p.request.autoSeed===true,seedTargets,seed:seedPreview(seedTargets),
    traceability:detail?{...summary,byItem}:summary,
    branches:jobs.length,coverage:p.coverage,modes,gaps,held:jobs.filter(j=>j.branch.hold).map(j=>j.branch.id),
    calibration:[...new Set(jobs.flatMap(j=>j.calibration))],
    ...(detail?{jobs:jobs.map(({branch,mode,gaps,assertions,calibration,itemIds,aliasAssertions,seedTarget})=>
      ({branch,mode,gaps,assertions,calibration,itemIds,aliasAssertions,seedTarget}))}:{})};
}
