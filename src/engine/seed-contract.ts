import { z } from 'zod';
import { Blocked, type TestCase } from '../types.js';
import type { Settings } from '../config.js';
import type { LookClient } from '../integrations/index.js';
import type { Identity, Vars } from './model.js';

export const seedStages=['S01','S02','S03','S04','S05','S06','S07','S08','S09'] as const;
export type SeedStage=typeof seedStages[number];
export type EditBinding={
  stage:'S01'|'S02'|'S05'|'S08';role:'drafter';page:string;component:string;value:string;tabId:string;
};

// Only the checklist planner accepts this additional grant. Missing stages
// can satisfy a read, never a write; the limit covers the entire task.
export const seedScopeSchema=z.object({
  stages:z.array(z.enum(seedStages)).min(1).max(seedStages.length)
    .refine(stages=>new Set(stages).size===stages.length,'备样阶段不能重复'),
  maxCreates:z.number().int().nonnegative().safe()
}).strict();
export type SeedScope=z.infer<typeof seedScopeSchema>;
// A pair for one field-specific validation uses the same type on both
// sides. A mixed template/page pair has its own, separate recipe.
export const pairTypes=['inspectionRecord','documentRecord','batchPackagingRecord'] as const;
export type SeedPair=typeof pairTypes[number];
export function isSeedPair(variant?:string):variant is SeedPair{
  return pairTypes.some(type=>type===variant);
}
export interface SeedGoal {
  stage:SeedStage;
  variant?:'qa'|'returned'|'resubmitted'|'change'|'template'|'combo'|SeedPair;
  isolated?:boolean;
}
export type SeedChain={branchId:string;scope:SeedScope;goal:SeedGoal};
export interface SeedRead {
  look:LookClient;
  config:Settings;
  orgId:string;
  loginAccount:string;
  sessions?:Readonly<Record<string,Identity>>;
  batch:string;
  values:Vars;
  mode:'probe'|'verify';
  /** Rechecking an exact, previously probed read-only object after restart. */
  reused?:boolean;
}
export interface SeedRecipe {
  edit?:Exclude<EditBinding['stage'],'S01'>;
  cases:TestCase[];
  inputs:string[];
  outputs:string[];
  primary:string;
  /** A read must match exactly one object in the requested state. Only
   * a genuine miss may return undefined; ambiguous reads must block. */
  read:(ctx:SeedRead)=>Promise<Vars|undefined>;
  check?:(look:LookClient,name:string,values:Vars)=>Promise<Vars|void>;
  gaps?:string[];
  creates?:number;
}

export function seedKey(goal:SeedGoal){
  return goal.variant?goal.stage+'.'+goal.variant:goal.stage;
}

// Only packaged recipes may become providers. A learned page, action or
// external checklist cannot change a stage's ancestry or its stopping point.
const routes:Record<SeedStage,string[]>={
  S01:['template',...pairTypes],S02:['template',...pairTypes],S03:['qa','returned','resubmitted','template',...pairTypes],S04:['template',...pairTypes],
  S05:['change'],S06:['qa','returned','resubmitted'],
  S07:['template','combo',...pairTypes],S08:['template','combo'],S09:['template','combo']
};

export function seedPath(goal:SeedGoal):SeedGoal[]{
  const {stage,variant}=goal;
  if(!Object.hasOwn(routes,stage)||variant!==undefined&&!routes[stage].includes(variant))
    throw new Blocked('没有已标定的备样场景：'+seedKey(goal));
  const path:SeedGoal[]=[];
  const add=(s:SeedStage,v?:SeedGoal['variant'])=>{
    path.push(v?{stage:s,variant:v}:{stage:s});
  };
  const source=isSeedPair(variant)?variant:variant==='template'||variant==='combo'?'template':undefined;
  const review=(s:'S03'|'S06')=>{
    add(s,'qa');
    if(stage===s&&(variant==='returned'||variant==='resubmitted')){
      add(s,'returned');
      if(variant==='resubmitted')add(s,'resubmitted');
    }
  };
  add('S01',source);
  if(stage==='S01')return path;
  add('S02',source);
  if(stage==='S02')return path;
  if(source)add('S03',source);else review('S03');
  if(stage==='S03')return path;
  add('S04',source);
  if(stage==='S04')return path;
  if(stage==='S05'||stage==='S06'){
    add('S05','change');
    if(stage==='S05'&&variant==='change')return path;
    add('S05');
    if(stage==='S06'){
      review('S06');
      if(!variant)add('S06');
    }
    return path;
  }
  add('S07',source);
  if(variant==='combo')add('S07','combo');
  if(stage==='S07')return path;
  add('S08',variant);
  if(stage==='S09')add('S09',variant);
  return path;
}

export function seedCreates(goal:SeedGoal){
  return Number(['S01','S02','S05','S08'].includes(goal.stage)||seedKey(goal)==='S07.combo');
}

// Share the probe boundary with the planner: a conditional ancestor must
// never prevent a read-only hit, nor may it stand in for a mutable draft.
export function canProbeSeed(goal:SeedGoal,stage:SeedGoal,last:boolean){
  if(stage.stage==='S02'||stage.stage==='S08'||stage.stage==='S05'&&stage.variant!=='change')return false;
  if(last)return !goal.isolated;
  if(goal.isolated&&goal.stage==='S09'&&goal.variant==='combo')return false;
  return stage.stage==='S07';
}
