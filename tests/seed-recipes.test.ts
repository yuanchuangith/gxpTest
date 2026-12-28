import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { configSchema } from '../src/config.js';
import { Store } from '../src/storage/index.js';
import { BusinessMapEngine } from '../src/map/resolver.js';
import { seedPath, type SeedGoal } from '../src/engine/seed-contract.js';
import { chainRequirements, provider } from '../src/engine/seed-recipes.js';
import { chainTarget, ensurePrerequisites, type SeedContext } from '../src/engine/seeder.js';
import { calibrateWorkflow, requiredCalibration } from '../src/workflow/calibration.js';

it('S01–S04 不预设审批人预览和只读验收；保留起草人预览、QA 待办与实际发布核查',async()=>{
  const cfg=configSchema.parse(JSON.parse(readFileSync('config/environments.example.json','utf8')));
  Object.assign(cfg.look,{projectId:'project',appId:'app'});
  cfg.browser.pages.draftList='/drafts';
  cfg.browser.components={previewMain:{readySelector:'#loaded'}};
  for(const flow of [cfg.workflow.change,cfg.workflow.new]){
    flow.nodes={};flow.approveResult='';flow.returnResult='';
  }
  cfg.recipients=[];cfg.recipientControls={};
  const stages=await chainRequirements(cfg,'codex',[{branchId:'source',goal:{stage:'S04'},
    scope:{stages:['S01','S02','S03','S04'],maxCreates:2}}]);
  expect(stages.map(s=>s.nodeId)).toEqual(['S01','S02','S03.qa','S04']);
  expect(stages[0].gaps).toEqual(expect.arrayContaining(['缺少测试参数：fileCodeStrategy',
    '缺少测试参数：fileType','缺少测试参数：pageLevel']));
  expect(stages[0].warnings).toEqual(expect.arrayContaining(['按本批实例核实审批节点：workflow.change.nodes',
    '缺少收件范围核对：recipientControls.submitChange']));
  for(const stage of stages)expect(requiredCalibration(cfg,stage.gaps),stage.nodeId).toEqual([]);
  expect(stages[2].roles).toContain('qaReviewer');
  const qa=await provider(cfg,'codex',{stage:'S03',variant:'qa'});
  expect(qa.plan?.cases[0].steps).toContainEqual(expect.objectContaining({action:'preview',component:'previewMain'}));
  const finish=await provider(cfg,'codex',{stage:'S04'});
  expect(finish.plan?.cases[0].steps).toEqual([{action:'workflow',flow:'new',instance:'newInstance',
    taskFrom:'newQaTaskId'},{action:'db',check:'newEffective'}]);
});

it('S03 专属停留节点免预览和同意收件预检，混合角色与续办仍严查，退回只查预览',async()=>{
  const cfg=configSchema.parse(JSON.parse(readFileSync('config/environments.example.json','utf8')));
  Object.assign(cfg.look,{projectId:'project',appId:'app'});
  cfg.browser.pages.draftList='/drafts';
  cfg.browser.components={};
  cfg.recipients=['测试组'];
  cfg.recipientControls={submitNew:['group']};
  const review={roles:['departmentReviewer'],fields:[],readOnly:[],agree:'approveDept',sendBack:'returnDept',
    preview:'departmentFile'};
  const qa={...review,roles:['qaReviewer'],preview:'qaFile',agree:'approveQa'};
  cfg.workflow.new.nodes={review,qa};
  const checks=async(goal:SeedGoal)=>(await provider(cfg,'codex',goal)).gaps.filter(g=>/readySelector|recipientControls/.test(g));
  const stop={stage:'S03',variant:'qa'} as const;
  const missing=(key:string)=>'缺少预览完成标识：browser.components.'+key+'.readySelector';
  const recipients=(button:string)=>'缺少收件范围核对：recipientControls.'+button;
  const before=[missing('previewMain'),recipients(review.agree),missing('departmentFile')];
  const decision=[recipients(qa.agree),missing('qaFile')];
  expect(await checks(stop)).toEqual(before);
  expect(await checks({stage:'S03',variant:'returned'})).toEqual([missing('qaFile')]);
  expect(await checks({stage:'S04'})).toEqual(expect.arrayContaining(decision));
  qa.roles.push('departmentReviewer');
  expect(await checks(stop)).toEqual([...before,...decision]);
});

// Check the packaged producers rather than fixture declarations: a phase may
// consume only keys verified by an earlier phase of this exact path.
it.each([
  [{stage:'S06',variant:'resubmitted'},4],
  [{stage:'S09',variant:'combo'},4],
  [{stage:'S07',variant:'inspectionRecord'},2],
  [{stage:'S07',variant:'documentRecord'},2],
  [{stage:'S07',variant:'batchPackagingRecord'},2],
  [{stage:'S08'},3]
] as const)('links declared inputs and chargeable forms for %o',async(goal:SeedGoal,count)=>{
  const cfg=configSchema.parse(JSON.parse(readFileSync('config/environments.example.json','utf8')));
  calibrateWorkflow(cfg);
  const available=new Set<string>();
  let total=0;
  for(const stage of seedPath(goal)){
    const p=await provider(cfg,'codex',stage);
    expect(p.recipe.inputs.filter(k=>!available.has(k)),p.nodeId).toEqual([]);
    expect(p.recipe.outputs).toContain(p.recipe.primary);
    if(p.plan)expect(p.plan.actions.length,p.nodeId).toBeGreaterThan(0);
    if(stage.stage==='S09'){
      expect(p.plan!.cases[0].steps.at(-1)).toMatchObject({flow:'recordApply',instance:'applyInstance'});
      expect(p.recipe.outputs).toEqual(expect.arrayContaining(['recordInstance','applyInstance']));
    }
    p.recipe.outputs.forEach(k=>available.add(k));
    total+=p.creates;
  }
  expect(total).toBe(count);
});

it('reuses a real S07 read at zero quota, pins both IDs and refuses a miss or mid-probe grant change',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'seed-read-'));
  const store=new Store(dir);
  try{
    const config=configSchema.parse(JSON.parse(readFileSync('config/environments.example.json','utf8')));
    config.browser.roles.drafter.identity='yuan1';
    Object.assign(config.look,{orgId:'ORG',projectId:'PR',appId:'APP'});
    const session={identity:'yuan1',orgId:'ORG',orgName:'test'};
    const start=vi.fn();
    const driver={session:async()=>session,assertClean:async()=>{},isHeadless:()=>true,forTask:start};
    const scope={stages:['S08'] as ['S08'],maxCreates:0};
    const target=(name:string)=>chainTarget(name,{stage:'S07'},scope);
    const rows=['Y','N'].map(side=>({main_id:'main',main_code:'UAT-CPMTEST-SOURCE-M',
      file_code:'UAT-CPMTEST-SOURCE-'+side,file_version:'1',doc_id:'d'+side,
      file_id:'f'+side,file_ver_id:'v'+side,form_type:'pageRecord',allow_extend_edit:side}));
    let changeGrant=false;
    const readRaw=vi.fn(async(_name:string,_input:unknown)=>{
      if(changeGrant)ctx.target.chain!.scope.maxCreates=5;
      return {truncated:false,rows};
    });
    const look={verifyScope:async()=>{},getOrgId:()=>'ORG',readRaw};
    const ctx:SeedContext={runId:'task',host:'codex',role:'drafter',target:target('readonly'),session,
      driver:driver as unknown as SeedContext['driver'],look:look as unknown as SeedContext['look'],dir,config,
      store,maps:new BusinessMapEngine(store),running:()=>true,update:()=>{}};
    const first=await ensurePrerequisites(ctx);
    expect(first.summary).toMatchObject({status:'READY',reused:['S07'],created:[],batches:[]});
    expect(first.values).toMatchObject({rmsSourceYId:'dY',rmsSourceNId:'dN'});
    const second=await ensurePrerequisites(ctx);
    expect(second.values).toEqual(first.values);
    expect(readRaw).toHaveBeenLastCalledWith('readonly_sql',expect.objectContaining({
      params:expect.objectContaining({orgId:'ORG',account:'yuan1',Y:'dY',N:'dN'})}));
    rows[1].file_version='2';
    await expect(ensurePrerequisites(ctx)).rejects.toThrow('来源已变化');
    rows.splice(0);
    ctx.target=target('missing');
    await expect(ensurePrerequisites(ctx)).rejects.toThrow('未授权写入阶段：S01');
    changeGrant=true;
    await expect(ensurePrerequisites(ctx)).rejects.toThrow('备样授权、身份或环境已变化');
    expect(start).not.toHaveBeenCalled();
  }finally{
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
