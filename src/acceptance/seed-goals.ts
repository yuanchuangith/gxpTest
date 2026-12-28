import { canProbeSeed, seedKey, seedPath, type SeedGoal } from '../engine/seed-contract.js';
import { requiredCalibration } from '../workflow/calibration.js';
import type { Assignment, ChecklistPlan } from './planner.js';
import type { Settings } from '../config.js';
import type { Branch } from './contract.js';

// The source of a test is not the operation under test. For example the E6
// checks need eligible records, NOT a pre-filled or submitted application.
// Only packaged branch ids can opt into a chain; a shared action says nothing
// about the required state, ownership, type or version of its input.
const goals = new Map<string,SeedGoal>([
  ['B2.switch',{stage:'S01',isolated:true}],
  ['B6.child',{stage:'S05',isolated:true}],
  ['E5.2.n',{stage:'S08',isolated:true}],
  ['E10.1.config',{stage:'S07',variant:'template'}],
  ['E10.1.direct',{stage:'S07',variant:'template'}],
  ['E10.1.group',{stage:'S07',variant:'combo'}],
  ['E10.1.copy',{stage:'S09',variant:'template'}]
]);
export const switchSeedInputs=['changeNewDetailId','newFileCode'];
for(const flow of ['new','revision']){
  const editing=flow==='new'?'S02':'S05';
  const review=flow==='new'?'S03':'S06';
  for(const key of ['Main','Child'])goals.set('C3.'+flow+key,{stage:editing,isolated:true});
  goals.set('C4.'+flow,{stage:editing,isolated:true});
  if(flow==='new')goals.set('C1.new',{stage:review,variant:'qa',isolated:true});
  goals.set('C5.1.'+flow,{stage:review,variant:'qa',isolated:true});
  if(flow==='new')goals.set('C5.2.new',{stage:review,variant:'returned',isolated:true});
}

export function seedGoal(branch:Branch):SeedGoal|undefined{
  if(branch.hold||branch.original||branch.requires?.length||branch.noRetry||!branch.writes.length)return;
  const {id}=branch;
  if(/^E6\.[23]\./.test(id))return {stage:'S07',variant:'inspectionRecord'};
  if(/^E6\.5\.(cn|en)$/.test(id))return {stage:'S07',variant:'documentRecord'};
  if(/^E6\.5\.(spec|package)$/.test(id))return {stage:'S07',variant:'batchPackagingRecord'};
  // A generic page record does not establish the material-code or dynamic
  // field's visibility. Those controls still require independent evidence.
  if(/^E6\.(1|6)\./.test(id)||/^E6\.4\.(empty|range|zero|missing)$/.test(id))return {stage:'S07'};
  if(/^E7\.(NY|YN|YY|NN)\.(same|other)$/.test(id))return {stage:'S09',variant:'combo',isolated:true};
  return goals.get(id);
}

// Work backwards from the latest admissible read. Only steps after that
// point are unconditional. The executor checks the entire remaining cost
// again on a miss, under the task-wide budget, before its first write.
export function preflightSeeds(config:Settings,jobs:Assignment[],recipes:NonNullable<ChecklistPlan['seedRecipes']>){
  const index=new Map(recipes.map(r=>[r.nodeId,r]));
  const roots=new Map<string,string>();
  for(const job of jobs){
    const chain=job.seedTarget?.chain;
    if(!chain)continue;
    const path=seedPath(chain.goal);
    const probe=path.findLastIndex((stage,i)=>canProbeSeed(chain.goal,stage,i===path.length-1));
    const stages=path.map(s=>index.get(seedKey(s))!);
    job.seedRoles=[...new Set(['drafter',...stages.filter(r=>r.allowed).flatMap(r=>r.roles)])];
    const mandatory=stages.slice(probe+1);
    const minimum=mandatory.reduce((sum,r)=>sum+(r.creates??0),0);
    for(const stage of mandatory){
      const gaps=requiredCalibration(config,stage.gaps);
      if(!stage.allowed&&(stage.writes.length||stage.creates))gaps.unshift('未授权写入阶段：'+stage.nodeId);
      if(!gaps.length)continue;
      const key='config:'+stage.nodeId;
      const root=roots.get(key);
      if(root){
        job.blockedBy={branchId:root,gate:key};
        job.gaps.push('前置分支未通过：'+root);
      }else{
        roots.set(key,job.branch.id);
        job.gaps.push(...gaps.map(g=>stage.nodeId+'：'+g));
      }
      break;
    }
    if(!job.gaps.length&&minimum>chain.scope.maxCreates)
      job.gaps.push('备样至少新建 '+minimum+' 单，超过任务上限 '+chain.scope.maxCreates);
  }
}
