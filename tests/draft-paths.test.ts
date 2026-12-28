import { join } from 'node:path';
import { expect, it } from 'vitest';
import { dmsBranches } from '../src/acceptance/dms.js';
import { rmsBranches } from '../src/acceptance/rms.js';
import type { Assignment } from '../src/acceptance/planner.js';
import { preflightSeeds, seedGoal } from '../src/acceptance/seed-goals.js';
import { loadConfig, root } from '../src/config.js';
import { canProbeSeed, seedKey, seedPath, seedStages } from '../src/engine/seed-contract.js';
import { provider, type Provider } from '../src/engine/seed-recipes.js';
import { chainTarget, seedRequirements } from '../src/engine/seeder.js';
import { calibrateWorkflow } from '../src/workflow/calibration.js';

// The original report grouped these under a missing draftList or a failed
// ancestor. Keep the actual branch ids: a renamed or unmapped id must fail.
const direct=[
  'B6.child','E6.2.detail','E6.2.main','E6.3.done','E6.4.empty','E6.4.range','E6.5.cn','E6.5.en',
  'E6.5.spec','E6.5.package','E6.6.qa','E7.NY.same','E10.1.config','E10.1.direct','E10.1.group','E10.1.copy'
];
const downstream=[
  'C1.new','C3.newMain','C3.newChild','C3.revisionMain','C3.revisionChild','C4.new','C4.revision','C5.1.new',
  'C5.1.revision','C5.2.new','E6.3.same','E6.3.running','E6.4.zero','E6.4.missing','E6.6.used','E6.6.apply',
  'E6.6.pages','E6.6.reason','E6.6.departmentReviewer','E7.NY.other','E7.YN.same','E7.YN.other',
  'E7.YY.same','E7.YY.other','E7.NN.same','E7.NN.other'
];

it('42 条历史分支按实际目录和授权路径编译；编辑、待办及可复用来源不再依赖草稿入口',async()=>{
  const cfg=loadConfig(join(root,'config/environments.example.json'));
  Object.assign(cfg.look,{projectId:'offline-project',appId:'offline-app',orgId:'offline-org'});
  calibrateWorkflow(cfg);
  const scope={stages:[...seedStages],maxCreates:12};
  const catalog=[...await dmsBranches(),...await rmsBranches()];
  const groups:Record<string,number>={};
  const jobs:Assignment[]=[];
  const compiled=new Map<string,Provider>();
  let maximum=0,minimum=0,probeFirst=0;
  const draftControl=/draftList|draftTable|draftOpen|newDraft|revisionDraft|rmsDraft|\b(?:saveChange|saveNew|saveRevision)\b/;
  expect([direct.length,downstream.length,new Set([...direct,...downstream]).size]).toEqual([16,26,42]);
  for(const id of [...direct,...downstream]){
    const matched=catalog.filter(b=>b.id===id);
    expect(matched,id).toHaveLength(1);
    const branch=matched[0];
    const goal=seedGoal(branch);
    expect(goal,id).toBeDefined();
    if(!goal)throw Error(id);
    const seedTarget=chainTarget(id,goal,scope);
    jobs.push({branch,seedTarget,mode:'assisted',gaps:[],calibration:[],assertions:[]});
    const terminal=seedKey(goal);
    groups[terminal]=(groups[terminal]??0)+1;
    const available=new Set<string>();
    const path=seedPath(goal);
    const probe=path.findLastIndex((stage,i)=>canProbeSeed(goal,stage,i===path.length-1));
    if(probe>=0)probeFirst++;
    expect(seedTarget.upstream.map(s=>s.nodeId),id).toEqual(path.map(seedKey));
    for(const [i,stage] of path.entries()){
      const key=seedKey(stage);
      if(!compiled.has(key))compiled.set(key,await provider(cfg,'codex',stage));
      const p=compiled.get(key)!;
      expect(p.gaps.join(';'),key).not.toContain('previewMain.readySelector');
      maximum+=p.creates;
      if(i>probe)minimum+=p.creates;
      const {recipe,plan}=p;
      expect(recipe.inputs.filter(name=>!available.has(name)),id+' / '+key).toEqual([]);
      recipe.outputs.forEach(name=>available.add(name));
      expect(plan?.needed.some(k=>/RecordId$|Instance$|DetailId$|TaskId$/.test(k))??false,id+' / '+key).toBe(false);
      expect(JSON.stringify([plan?.cases,p.gaps]),id+' / '+key).not.toMatch(draftControl);
      if(recipe.edit){
        expect(canProbeSeed(goal,stage,i===path.length-1)).toBe(false);
        expect(p.creates).toBe(1);
        expect(plan!.cases.flatMap(c=>c.steps).some(s=>s.action==='workflow'||s.action==='click'&&s.write==='submit')).toBe(false);
      }
    }
  }
  const recipes=await seedRequirements(cfg,'codex',jobs.map(j=>j.seedTarget!));
  preflightSeeds(cfg,jobs,recipes);
  expect(jobs.flatMap(j=>j.gaps).join(';')).not.toMatch(draftControl);
  expect(recipes.map(r=>r.nodeId).sort()).toEqual([...compiled.keys()].sort());
  // Independent candidates, not a request to execute them all: an actual
  // task still shares one atomic maxCreates grant across the branches.
  expect({stages:compiled.size,probeFirst,minimum,maximum}).toEqual({stages:34,probeFirst:23,minimum:64,maximum:112});
  expect(groups).toEqual({
    S02:3,'S03.qa':2,'S03.returned':1,S05:4,'S06.qa':1,S07:10,'S07.inspectionRecord':5,
    'S07.documentRecord':2,'S07.batchPackagingRecord':2,'S07.template':2,'S07.combo':1,'S09.template':1,'S09.combo':8
  });
});
