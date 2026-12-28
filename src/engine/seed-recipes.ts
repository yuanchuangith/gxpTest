import { Blocked, key } from '../types.js';
import type { Settings } from '../config.js';
import type { Host } from '../plans/scenario.js';
import { calibrateWorkflow } from '../workflow/calibration.js';
import { seedCreates, seedKey, seedPath, type SeedChain, type SeedGoal, type SeedRecipe } from './seed-contract.js';
import { prepareSeedCases } from './planner.js';
import type { Plan } from './model.js';

export type Provider={
  goal:SeedGoal; nodeId:string; recipe:SeedRecipe; plan?:Plan; creates:number; gaps:string[];
};
type Requirement={
  nodeId:string;caseId:string;roles:string[];writes:string[];gaps:string[];
  actions?:string[];allowed?:boolean;creates?:number;warnings?:string[];
};

/** Resolve only packaged stages, never a name, fragment or expression from
 * imported data. No recipe runs a browser or probes business data here. */
export async function provider(config:Settings,host:Host,goal:SeedGoal,legacy=false):Promise<Provider>{
  const nodeId=seedKey(goal);
  const recipe=['S07','S08','S09'].includes(goal.stage)
    ?await (await import('./rms-seed.js')).rmsSeedRecipe(goal,config,legacy)
    :await (await import('./dms-seed.js')).dmsSeedRecipe(goal,config,legacy);
  const {inputs,outputs,primary,cases}=recipe;
  const names=[...inputs,...outputs];
  if(!outputs.includes(primary)||names.some(name=>!key.safeParse(name).success||
      ['orgId','loginAccount','batch','runId'].includes(name)))
    throw new Blocked('备样未声明有效的主键和导出范围：'+nodeId);
  const creates=recipe.creates??seedCreates(goal);
  if(!Number.isSafeInteger(creates)||creates<seedCreates(goal))throw new Blocked('备样创建数量无效：'+nodeId);
  const plan=cases.length?await prepareSeedCases(config,host,cases,inputs):undefined;
  const gaps=new Set([...recipe.gaps??[],...plan?.gaps??[]]);
  for(const name of names)if(Object.hasOwn(config.vars,name))gaps.add('禁止预置本批标识：'+name);
  if((goal.stage!=='S07'||goal.variant==='combo')&&!plan?.writes.length&&!(recipe.edit==='S05'&&plan?.cases.length))
    gaps.add('缺少已标定的备样操作：'+nodeId);
  if(plan?.writes.length&&!plan.actions.length)gaps.add('备样操作缺少发布动作：'+nodeId);
  return {goal,nodeId,recipe,plan,creates,gaps:[...gaps]};
}

export async function chainRequirements(config:Settings,host:Host,chains:SeedChain[]):Promise<Requirement[]>{
  const rows:Requirement[]=[];
  if(!chains.length)return rows;
  const cfg=structuredClone(config);
  calibrateWorkflow(cfg);
  const seen=new Set<string>();
  for(const {scope,goal} of chains)for(const stage of seedPath(goal)){
    const allowed=scope.stages.includes(stage.stage);
    const key=seedKey(stage)+':'+allowed;
    if(seen.has(key))continue;
    seen.add(key);
    const {plan,gaps,creates,nodeId}=await provider(cfg,host,stage);
    rows.push({nodeId,caseId:plan?.cases.map(c=>c.id).join('、')??nodeId,
      roles:[...new Set(['drafter',...plan?.roles??[]])],actions:plan?.actions??[],
      writes:plan?.writes??[],allowed,creates,gaps,...(plan?.warnings?{warnings:plan.warnings}:{})});
  }
  return rows;
}
