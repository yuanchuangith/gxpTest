import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { loadConfig, root } from '../src/config.js';
import { BusinessMapEngine } from '../src/map/resolver.js';
import { Store } from '../src/storage/index.js';
import { initialState, overview } from '../src/acceptance/state.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { importAcceptance, parseChecklist } from '../src/importer/acceptance.js';
import { buildChecklist, checkAssertions, draftsSchema, planSummary, type Source } from '../src/acceptance/planner.js';
import { adaptivePlan } from '../src/acceptance/calibration.js';
import { isSerial } from '../src/acceptance/scheduler.js';

const config = loadConfig(join(root,'config/environments.example.json'));
const heading='# 记录类型及限制编辑功能｜关联验证';
const child={recipe:'A4.children',rule:'D-01'};
const toggle={recipe:'B2.switch',rule:'D-02'};
const extra={op:'count',field:'attempts',value:2} as const;
const alias='- [ ] **A7 切换与逐行漏选（D-01、D-02）。**';
const primary='- [~] **A4 空值和否分开测（D-01）。** 原样本 841972';

function source(...lines:string[]):Source {
  const checklistText=[heading,...lines].join('\n');
  const {items,matrix}=parseChecklist(checklistText);
  const rules=Object.fromEntries(['D-01','D-02','Q-01','H-03','R-02','R-08'].map(id=>[id,'人工操作 | 独立预期']));
  return {id:'base',rows:['UnhVyDLx','x3QippJQ','M7eIkGdT'].map(action=>({
    kind:'requirements',id:'requirements',action,title:'需求',source:'source',revision:'r1',
    classification:'unverified',reason:'纯需求',caseIds:[],requirementIds:[],
    publicationTargets:[{action_code:action,ref_id:'r'}]
  })),ledger:{source:'progress',target:'checklist',checklist:'checklist',manual:'manual',manualText:'',
    checklistText,items,matrix,rules,requirements:[]}};
}
function plan(data:Source,drafts:unknown[]=[],itemIds?:string[]){
  return buildChecklist(config,data,{host:'antigravity',drafts:draftsSchema.parse(drafts),itemIds});
}

it('B2 分阶段与自适应规划均剥离 T01；S01 未授权或超限时绝不退回分支建单',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-b2-plan-'));
  const store=new Store(dir);
  try{
    const maps=new BusinessMapEngine(store);
    const cfg=structuredClone(config);
    Object.assign(cfg.look,{projectId:'p',appId:'a'});
    const data=source('- [ ] **B2 切换适用范围（D-02）。**');
    const build=(stage:'S01'|'S02',maxCreates:number)=>buildChecklist(cfg,data,{
      host:'codex',executionMode:'assisted',autoSeed:true,seedScope:{stages:[stage],maxCreates}
    },undefined,maps);
    const job=(await build('S01',1)).jobs.find(j=>j.branch.id==='B2.switch')!;
    expect(job.gaps).toEqual([]);
    expect(job.seedInputs).toEqual(['changeNewDetailId','newFileCode']);
    expect(isSerial(job)).toBe(true);
    expect(job.seedTarget?.chain?.goal).toEqual({stage:'S01',isolated:true});
    for(const plan of [job.plan!,await adaptivePlan(cfg,job,data)]){
      expect(plan.cases.map(test=>test.id)).toEqual(['T02','T03','T04']);
      expect(plan.gaps).toEqual([]);
      expect(plan.writes).toEqual([]);
      expect(plan.cases[0].dependsOn).toEqual([]);
    }
    for(const [stage,limit,reason] of [['S02',1,'未授权写入阶段：S01'],['S01',0,'超过任务上限 0']] as const){
      const denied=(await build(stage,limit)).jobs.find(j=>j.branch.id==='B2.switch')!;
      expect(denied.gaps.join('；')).toContain(reason);
      expect(denied.plan?.cases.some(test=>test.id==='T01')).toBe(false);
    }
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});

it('新任务分阶段授权按分支语义编译；独占样本的确定缺口提前聚合，不创建新尝试',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-plan-'));
  const store=new Store(dir);
  try{
    const maps=new BusinessMapEngine(store);
    const cfg=structuredClone(config);
    cfg.workflow.change.nodes={};
    const data=source('- [ ] **E7 版本刷新（R-08）。**','- [ ] **E1 混选（R-02）。**');
    const seedScope={stages:['S01','S02','S03','S04','S07','S08','S09'] as const,maxCreates:5};
    const request={host:'codex' as const,autoSeed:true,seedScope:{...seedScope,stages:[...seedScope.stages]}};
    const planned=await buildChecklist(cfg,data,request,undefined,maps);
    const summary=planSummary(planned);
    expect(summary.seedTargets).toHaveLength(8);
    expect(summary.seedTargets.every(t=>t.chain?.goal.stage==='S09'&&t.chain.goal.variant==='combo'&&t.chain.goal.isolated)).toBe(true);
    expect(summary.seedTargets.some(t=>t.branchId==='E1.mixed')).toBe(false);
    expect(summary.gaps[0].gaps).toEqual(['S01.template：未绑定 Look 测试项目']);
    expect(summary.seed.recipes?.find(r=>r.nodeId==='S01.template')?.warnings)
      .toContain('按本批实例核实审批节点：workflow.change.nodes');
    expect(summary.warnings.filter(w=>w.includes('workflow.change.nodes'))).toHaveLength(1);
    const task=initialState(planned,'test','清单');
    expect(overview(task).blockers).toMatchObject([{id:'E7.NY.same',affected:7}]);
    expect(task.rows.every(r=>!r.attempts.length)).toBe(true);
    expect(task.rows.find(r=>r.id==='E1.mixed')?.status).toBe('PENDING');
    await expect(buildChecklist(cfg,data,{...request,autoSeed:false},undefined,maps)).rejects.toThrow('autoSeed');
    await expect(buildChecklist(cfg,data,{...request,executionMode:'native'},undefined,maps)).rejects.toThrow('专用执行器');
    const legacy=await buildChecklist(cfg,data,{host:'codex',autoSeed:true},undefined,maps);
    expect(legacy.jobs.some(j=>j.seedTarget?.chain)).toBe(false);
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});

it('以完整分支组合新主项，保持独立断言且不重复执行业务',async()=>{
  const data=source(alias,primary,'- [ ] **B2 切换适用范围（D-02）。**');
  const compose={itemId:'A7',compose:[{...child,assertions:[extra]},toggle,child]};
  const result=await plan(data,[compose,{itemId:'A4',...child,assertions:[{...extra,field:'sourceIds'}]}]);
  const jobs=result.jobs.filter(j=>j.branch.id===child.recipe);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({
    branch:{itemId:'A4',role:'drafter'},itemIds:['A4','A7'],mode:'dedicated',
    gaps:[expect.stringContaining('补充观测字段')],
    assertions:[{...extra,field:'sourceIds'}],aliasAssertions:{A7:[extra]}
  });
  expect(jobs[0].branch.expect).toContain('两次提示');
  expect(jobs[0].branch.procedure.at(-1)).toContain('不得填乙');
  expect(result.jobs.filter(j=>j.branch.id===toggle.recipe).map(j=>j.itemIds)).toEqual([['B2','A7']]);
  const facts={sourceIds:['1','2'],attempts:[{}]};
  expect(()=>checkAssertions(jobs[0].assertions,facts)).not.toThrow();
  expect(()=>checkAssertions(jobs[0].aliasAssertions!.A7,facts)).toThrow('断言未通过');
  expect(()=>checkAssertions(jobs[0].aliasAssertions!.A7,{})).toThrow('缺少草案');

  const only=await plan(data,[compose],['A7']);
  expect(only.jobs.map(j=>j.branch.id)).toEqual(['A4.children','B2.switch']);
  expect(only.jobs.every(j=>j.itemIds?.join(',')==='A7')).toBe(true);
});

it('无原主项时仍沿用 QA 角色；E7 的新关联项不声明回写原矩阵',async()=>{
  const data=source('- [ ] **C8 权限对照（Q-01）。**','- [ ] **E11 版本刷新（R-08）。**');
  const result=await plan(data,[
    {itemId:'C8',compose:[{recipe:'C1.new',rule:'Q-01'}]},
    {itemId:'E11',compose:[{recipe:'E7.NY.same',rule:'R-08'}]}
  ]);
  expect(result.jobs[0]).toMatchObject({branch:{role:'qaReviewer',itemId:'C1'},itemIds:['C8']});
  expect(result.jobs[1]).toMatchObject({branch:{id:'E7.NY.same',itemId:'E7'},itemIds:['E11']});
});

it('未校准同号、主题不符、无对应发布动作或缺失来源均不派发',async()=>{
  const unrelated=source('- [ ] **A4 新业务。**');
  expect((await plan(unrelated)).jobs.every(j=>j.gaps.length>0)).toBe(true);
  const another=source(primary);
  another.ledger.checklistText=another.ledger.checklistText.replace(heading,'# 入库盘点');
  const matched=await plan(another);
  expect(matched.jobs.filter(j=>j.branch.id!=='A4.children').every(j=>j.gaps.length===0)).toBe(true);
  const children=matched.jobs.find(j=>j.branch.id==='A4.children')!;
  expect(children.mode).toBe('dedicated');
  expect(children.gaps).toEqual(expect.arrayContaining([expect.stringMatching(/^复用待执行变更：/),
    expect.stringMatching(/^新建待执行变更：未授权新建 T01/)]));
  expect(children.samplePlan!.cases.map(c=>c.id)).not.toContain('T01');
  const wrong=source(primary);
  wrong.rows=wrong.rows.filter(r=>r.action==='M7eIkGdT');
  expect((await plan(wrong)).jobs.every(j=>j.gaps[0]?.includes('关联动作'))).toBe(true);
  const missing=await plan(source('- [ ] **A4 主件和明细（D-01）。**'));
  expect(missing.jobs.find(j=>j.branch.id==='A4.main')?.gaps).toEqual([]);
});

it('禁止借组合解除挂起、绕过旧单保护、扩到无关动作或跨模块',async()=>{
  const data=source(alias,primary,'- [ ] **A8 原单（D-01）。**','- [ ] **A9 导入（H-03）。**',
    '- [ ] **Z1 混合（D-01、R-02）。**');
  const invalid=[
    {itemId:'A4',compose:[child]},
    {itemId:'A7',compose:[child]},
    {itemId:'A7',compose:[{...child,rule:'D-02'},toggle]},
    {itemId:'A8',compose:[{recipe:'A4.main',rule:'D-01'}]},
    {itemId:'A9',compose:[{recipe:'D4.import',rule:'H-03'}]},
    {itemId:'Z1',compose:[child,{recipe:'E1.mixed',rule:'R-02'}]},
    {itemId:'A8',compose:[{...child,assertions:[{...extra,field:'unknown'}]}]}
  ];
  for(const draft of invalid)await expect(plan(data,[draft])).rejects.toThrow();
  const request={itemId:'A7',compose:[child,toggle]};
  await expect(plan(source(alias,primary.replace('[~]','[挂起]')),[request],['A7'])).rejects.toThrow('挂起');
  data.rows=data.rows.filter(r=>r.action==='M7eIkGdT');
  await expect(plan(data,[request])).rejects.toThrow('关联动作');
  for(const extra of [{selector:'#save'},{script:'submit()'},{action:'foo'},{role:'qaReviewer'},{sql:'SELECT 1'}])
    expect(draftsSchema.safeParse([{...request,compose:[{...child,...extra}]}]).success).toBe(false);
});

it('摘要按版本、动作与用例求交；同动作、不同场景和不同修订都不是直接覆盖',async()=>{
  const data=source('- [ ] **B9 新增切换（D-02）。**','- [ ] **B2 切换适用范围（D-02）。**',
    '- [ ] **Z1 尚无操作。**','- [挂起] **D4 导入（H-03）。**');
  const base={...data.rows[0],kind:'scenario' as const,classification:'mapped' as const};
  data.rows.push(
    {...base,id:'tmpl',caseIds:['T04'],requirementIds:['r1']},
    {...base,id:'savedN',caseIds:['T08'],requirementIds:['r2']},
    {...base,id:'other',caseIds:['T04'],action:'x3QippJQ',requirementIds:[]},
    {...base,id:'illegal',classification:'offline',caseIds:[],requirementIds:['r2']}
  );
  data.ledger.requirements=[
    {id:'r1',revision:'r1',action:'UnhVyDLx',text:'切换'},
    {id:'r2',revision:'r1',action:'UnhVyDLx',text:'保存'},
    {id:'r1',revision:'old',action:'UnhVyDLx',text:'其他修订'}
  ];
  const p=await plan(data,[{itemId:'B9',compose:[toggle]}]);
  const brief=planSummary(p);
  expect(brief.traceability).not.toHaveProperty('byItem');
  expect(brief.traceability).toMatchObject({
    related:{requirements:2,scenarios:4},boundRules:1,
    direct:{branches:1,items:2,requirements:1,scenarios:1},composed:{branches:1,items:1},
    offline:1,readiness:{held:1,needsRecipe:1,ready:1,needsEnvironment:1}
  });
  // Traceability is independent of the test project being configured.
  expect(brief.gaps.find(g=>g.id==='B2.switch')?.gaps).toContain('未绑定 Look 测试项目');
  expect(brief.warnings).toContain('按本批实例核实审批节点：workflow.change.nodes');
  expect(planSummary(p,true).traceability).toMatchObject({byItem:expect.arrayContaining([
    expect.objectContaining({id:'B9',direct:{requirements:['UnhVyDLx/r1/r1'],scenarios:['UnhVyDLx/r1/tmpl']}})
  ])});
});

it.runIf(process.env.CPMTEST_PROGRESS)('只读核对原主清单的手工规则、挂起路径和规划范围',async()=>{
  const manifest=process.env.CPMTEST_PROGRESS!;
  const imported=await importAcceptance(manifest,join(dirname(dirname(manifest)),'记录类型及限制编辑功能-测试全程清单.md'));
  const data={id:'acceptance',...imported};
  const full=await buildChecklist(config,data,{host:'antigravity'});
  const summary=planSummary(full);
  expect(summary.selected).toBe(56);
  expect(new Set(full.jobs.map(j=>j.branch.itemId))).toEqual(new Set(imported.ledger.items.map(i=>i.id)));
  expect(summary.branches).toBe(new Set(full.jobs.map(j=>j.branch.id)).size);
  expect(summary.modes.report).toBe(4);
  expect(summary.modes.native).toBe(0);
  expect(summary.traceability).toMatchObject({
    direct:{scenarios:0,requirements:0},related:{scenarios:160,requirements:59,rules:43},offline:24,
    readiness:{needsRecipe:0,needsRule:0,needsSource:0,held:2,report:4}
  });
  expect(summary.held).toEqual(['B5.reopen','D4.import']);
  expect(summary.omittedDraftChecks.map(check=>check.split('：')[0]).sort()).toEqual(['A4.children','B5.child','B5.main','B5.reopen']);
  expect(summary.gaps.map(g=>g.id)).toEqual(['A4.children','B2.switch','E5.1.word','E5.2.unauthorized',
    'E5.2.readOnly','E8.pdf','E8.pdf.N.after','E8.pdf.Y.before','E8.pdf.Y.after','E8.pdf.edited.before','E8.pdf.edited.after']);
  expect(summary.traceability.readiness.needsNative).toBe(7);
  expect(summary.gaps).toEqual(expect.arrayContaining([
    expect.objectContaining({id:'A4.children',gaps:expect.arrayContaining([
      expect.stringMatching(/^复用待执行变更：/),expect.stringMatching(/^新建待执行变更：/)] )}),
    expect.objectContaining({id:'B2.switch',gaps:expect.arrayContaining(['未绑定 Look 测试项目'])}),
    expect.objectContaining({id:'E5.2.unauthorized',gaps:['缺少测试角色：unauthorized']}),
    expect.objectContaining({id:'E5.2.readOnly',gaps:['缺少测试角色：readOnly']})
  ]));
});
