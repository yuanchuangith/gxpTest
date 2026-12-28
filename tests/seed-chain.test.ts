import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configSchema } from '../src/config.js';
import { Blocked, type TestCase, type UiStep } from '../src/types.js';
import { BusinessMapEngine } from '../src/map/resolver.js';
import { Store } from '../src/storage/index.js';
import { chainTarget, ensurePrerequisites, seedPreview, seedRequirements, type SeedContext, type SeedSummary } from '../src/engine/seeder.js';
import { changeRestart } from '../src/engine/seed-chain.js';
import { planChange, unsavedChangeForm } from '../src/engine/change-launch.js';
import type { Batch } from '../src/engine/model.js';
import { seedKey, seedPath, seedScopeSchema, seedStages, type SeedGoal, type SeedRecipe, type SeedScope } from '../src/engine/seed-contract.js';

// Substitute the business forms only. The planner, scope checks, scheduler
// journal, runner, approval receipt checks and SQLite restart are real.
const home=await vi.hoisted(async()=>{
  const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'seed-diagnostics-'));
  vi.stubEnv('CPMTEST_HOME',dir);
  return dir;
});
afterAll(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})});
vi.mock('../src/engine/dms-seed.js',()=>({dmsSeedRecipe:recipe}));
vi.mock('../src/engine/rms-seed.js',()=>({rmsSeedRecipe:recipe}));

const cleanup:(()=>void)[]=[];
afterEach(()=>{for(const dispose of cleanup.splice(0))dispose()});
let state:ReturnType<typeof fixture>;
const output=(s:SeedGoal)=>seedKey(s)+'Id';
function recipe(goal:SeedGoal):SeedRecipe{
  const key=seedKey(goal),primary=output(goal);
  const parent=seedPath(goal).at(-2);
  const readOnly=goal.stage==='S07'&&goal.variant!=='combo';
  if(state.editor&&key==='S02')return {
    edit:'S02',inputs:['S01Id'],outputs:['S01Id','newFileCode'],primary:'S01Id',
    cases:[{id:key,title:key,actions:[key],role:'drafter',steps:[
      {action:'capture',component:'fileCode',saveAs:'newFileCode'},
      {action:'assertValue',component:'fileCode',value:'{{newFileCode}}'},
      {action:'click',write:'save',component:'detail',guards:[{component:'fileCode',value:'{{newFileCode}}'}]}
    ]}],
    read:async ctx=>ctx.values
  };
  return {
    cases:readOnly?[]:[{id:key,title:key,actions:[key],role:'drafter',steps:state.launch??[
      {action:'click',write:'save',component:key,guards:[{component:'title',value:state.title}]},
      {action:'capture',component:key,saveAs:primary},
      ...state.approval&&key==='S01'?[{action:'capture' as const,component:'instance',saveAs:'changeNewInstance'},
        {action:'workflow' as const,flow:'change' as const,instance:'changeNewInstance'}]:[]
    ]}],
    gaps:state.gap===key?['未配置预览']:[],
    inputs:parent?[output(parent)]:[],outputs:[primary,key+'Code'],primary,
    async read(ctx){
      state.reads.push([key,ctx.mode,ctx.loginAccount,ctx.orgId]);
      if(ctx.mode==='probe'&&state.existing!==key)return;
      if(ctx.mode==='verify'&&state.missing===key)return;
      if(ctx.mode==='verify'&&parent&&!ctx.values[output(parent)])throw new Blocked('没有上游');
      const id=state.wrong===key?'WRONG':'ID-'+key;
      return state.partial===key?{[primary]:id}:{[primary]:id,[key+'Code']:'CODE-'+key,extra:'NOT-EXPORTED'};
    }
  };
}

function fixture(goal:SeedGoal,scope:SeedScope={stages:[...seedStages],maxCreates:4}){
  const dir=mkdtempSync(join(tmpdir(),'seed-chain-'));
  const store=new Store(dir);
  const config=configSchema.parse(JSON.parse(readFileSync('config/environments.example.json','utf8')));
  config.browser.roles={drafter:{account:'one',identity:'yuan1'},qaReviewer:{account:'two',identity:'yuan2'}};
  config.browser.baseUrl='https://offline.invalid/';
  config.browser.allowedOrigins=[config.browser.baseUrl];
  config.browser.pages={taskMonitor:'/monitor',todo:'/todo'};
  const columns={row:'.r',id:'.id',node:'.node',assignee:'.user',result:'.result'};
  config.browser.components={activeTasks:{taskColumns:columns},completedTasks:{taskColumns:columns}};
  config.navigation={};
  config.vars={};
  config.recipients=['team'];
  config.recipientControls={agree:['notify']};
  config.workflow.change={active:['active'],completed:'done',approveResult:'同意',returnResult:'退回',timeoutMs:1500,
    nodes:{QA:{roles:['qaReviewer'],readOnly:[],fields:[],agree:'agree',sendBack:'return'}}};
  Object.assign(config.look,{orgId:'ORG',projectId:'PR',appId:'APP'});
  const sessions={drafter:{identity:'yuan1',orgId:'ORG',orgName:'TEST'},qaReviewer:{identity:'yuan2',orgId:'ORG',orgName:'TEST'}};
  const writes:string[]=[],updates:SeedSummary[]=[],reads:string[][]=[];
  const task={id:'T1',node:'QA',assignee:'yuan2'};
  const driver={
    session:async(role:keyof typeof sessions)=>({...sessions[role]}),assertClean:async()=>{},
    hasBoundTab:()=>true,isHeadless:()=>true,forTask:()=>driver,
    screenshot:async()=>{},diagnosticPage:async()=>({hidden:true}),
    readTasks:async(_role:string,table:string)=>table==='completedTasks'?[{...task,result:'同意'}]:[task],
    async execute(_role:string,step:UiStep){
      if(step.action==='capture'){
        if(step.component==='processStatus')return writes.includes('agree')?'done':'active';
        if(step.component==='notify')return 'team';
        return 'ID-'+step.component;
      }
      if(step.write){
        writes.push(step.component);
        if(state.interrupt===step.component)throw new Blocked('写入中断');
      }
    }
  };
  const look={
    getOrgId:()=>'ORG',verifyScope:async()=>{},check:async()=>{},
    probeDataCheck:async()=>({found:!state.noLevel,exported:{configOrgId:'ORG'}}),
    verifyPublication:async(actions:string[])=>actions.slice().sort().map(code=>({code,refId:'ref',designId:state.release}))
  };
  const ctx:SeedContext={target:chainTarget('caseA',goal,scope),store,maps:new BusinessMapEngine(store),
    runId:'parent',host:'codex',role:'qaReviewer',session:{...sessions.qaReviewer},config,dir,
    driver:driver as unknown as SeedContext['driver'],look:look as unknown as SeedContext['look'],
    running:()=>true,update:s=>updates.push(structuredClone(s))};
  cleanup.push(()=>{ctx.store.close();rmSync(dir,{recursive:true,force:true})});
  return {ctx,scope,writes,updates,reads,sessions,existing:'',wrong:'',missing:'',partial:'',gap:'',interrupt:'',
    title:'{{batch}}',launch:undefined as TestCase['steps']|undefined,approval:false,noLevel:false,release:'v1',editor:false,
    restart:()=>{ctx.store.close();ctx.store=new Store(dir)}};
}

async function changeSetup(dialog:boolean,site='site'){
  state=fixture({stage:'S01',isolated:true},{stages:['S01'],maxCreates:1});
  const {ctx,sessions}=state;
  // Compile the actual shipped S01 form prefix, including batched text inputs.
  const {dmsSeedRecipe}=await vi.importActual<typeof import('../src/engine/dms-seed.js')>('../src/engine/dms-seed.js');
  const cfg=structuredClone(ctx.config);
  cfg.browser.components.changeTitle={selector:'[data-component-key=ChangeReason]'};
  cfg.browser.components.addChangeDetail={selector:'[data-component-key=DcoumentInfoList] button'};
  const [c]=(await dmsSeedRecipe({stage:'S01'},cfg)).cases;
  planChange(c,cfg);
  const child=c.steps.findIndex(s=>s.action==='click'&&s.component==='addChangeChild');
  const submit=c.steps.find(s=>s.action==='click'&&s.receipt==='changeLaunch')!;
  state.launch=[...c.steps.slice(0,child),submit] as UiStep[];
  ctx.role='drafter';ctx.session=sessions.drafter;
  ctx.config.browser.pages.home='/home';
  ctx.config.navigation.wenjianbiangengliucheng=[{action:'open',component:'home'}];
  ctx.config.vars={fileCodeStrategy:'manual',fileType:'qa',newType:'fileAddition'};
  ctx.config.recipientControls.submitChange=['notify'];
  const progress={blocked:true,forms:0,checks:0,opens:0,modeReads:0};
  const original=ctx.driver.execute.bind(ctx.driver);
  Object.assign(ctx.driver,{
    execute:async(role:string,step:UiStep)=>{
      if(step.action==='open'){
        expect(progress.modeReads).toBeGreaterThan(0);
        progress.opens++;
      }
      if(dialog&&progress.blocked&&step.component==='changeFileType')throw new Blocked('文件类型选项未退场');
      return original(role,step);
    },
    executeBatch:async(_:string,steps:UiStep[])=>({count:steps.length}),
    changeDialog:async()=>undefined,
    checkSubmit:async(role:string,step:UiStep)=>{
      expect(role).toBe('drafter');
      expect(step).toMatchObject({component:'submitChange',receipt:'changeLaunch',write:'submit'});
      expect(step.guards).toContainEqual({component:'notify',value:'team'});
      expect(state.writes).not.toContain('submitChange');
    },
    prepareChange:async(_role:string,step:UiStep,before?:()=>void)=>{
      if(!dialog&&progress.blocked)throw new Blocked('定位失败');
      if(step.receipt==='changeLaunch'){before!();return 2}
    }
  });
  Object.assign(ctx.look,{
    currentScope:async()=>({project_id:'PR',app_id:'APP',site_out_id:site}),
    readRaw:async(_:string,{params,sql}:{params:Record<string,string>;sql:string})=>{
      if(sql.includes('inbiz_appsite')){
        expect(params).toEqual({app:'APP',site:'site'});
        progress.modeReads++;
        return {truncated:false,rows:[{active_page:1,dev_page:1,widget:'["EditableTable"]',
          model:'["gxp_dms_change_assessment_detailed"]',link_field:'["change_doc_id"]',save_mode:'["mainForm"]'}]};
      }
      expect(params.account).toBe('yuan1');
      if(sql.includes('AS retired_duplicates')){
        expect(params.recordId).toBe('R');
        expect(state.writes.at(-1)).toBe('submitChange');
        return {truncated:false,rows:[{total:3,confirmed:2,retired_duplicates:1}]};
      }
      if(sql.includes('AS parents')){
        progress.checks++;
        return {truncated:false,rows:[{parents:0,details:0,forms:progress.forms}]};
      }
      return {truncated:false,rows:[{record_id:'R',detail_id:'D',file_code:params.fileCode,file_name:params.name,
        file_code_strategy_id:'manual',file_type_id:'qa',responsible:1,children:2,instance_id:params.recordId?'I':null}]};
    }
  });
  return {ctx,progress,steps:c.steps};
}

it('S01 选人中断保留原流水和两条子记录；只在原页恢复且不重新占额、重填、重存',async()=>{
  const {ctx,progress,steps}=await changeSetup(false);
  progress.blocked=false;
  state.launch=steps;
  ctx.config.workflow.change.nodes={};
  ctx.config.vars.pageLevel='level';
  let picks=0,edits=0;
  const assertEdit=vi.fn(async(edit:{tabId:string})=>{expect(edit.tabId).toBe('original')});
  Object.assign(ctx.driver,{
    marker:async()=>'',receiptSignal:async()=>async()=>true,
    bindEdit:async(stage:string,value:string)=>({stage,value,role:'drafter',page:'wenjianbiangengliucheng',
      component:'changeTitle',tabId:'original'}),
    assertEdit,releaseEdit:async()=>{},
    prepareChange:async(_:string,step:UiStep,before?:()=>void)=>{
      if(step.receipt==='changeLaunch'){if(!edits){before!();edits++}return 2}
    },
    flowMembers:async()=>{throw new Blocked('QA选人中断 '+(++picks))}
  });
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('QA选人中断 1');
  const original=state.updates.at(-1)!;
  const budget=ctx.store.get('seed-budget',ctx.runId);
  const saved=['addChangeDetail','addChangeChild','saveChangeChild','addChangeChild','saveChangeChild','saveChangeDetail'];
  expect(original.edit).toMatchObject({stage:'S01',tabId:'original'});
  expect(state.writes).toEqual(saved);
  ctx.matrixEdit={...original.edit!,tabId:'unrelated'};
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('断点与原流水');
  ctx.matrixEdit=original.edit;
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('QA选人中断 2');
  expect(assertEdit).toHaveBeenCalledWith(original.edit);
  expect([picks,edits,progress.opens]).toEqual([2,1,1]);
  expect(state.writes).toEqual(saved);
  expect(ctx.store.get('seed-budget',ctx.runId)).toEqual(budget);
  expect(state.updates.at(-1)).toMatchObject({edit:original.edit,journalId:original.journalId});
});

async function blockedStart(dialog=false){
  const {ctx,progress}=await changeSetup(dialog);
  await expect(ensurePrerequisites(ctx)).rejects.toThrow(dialog?'文件类型选项未退场':'定位失败');
  const summary=state.updates.at(-1)!;
  const key=JSON.stringify([ctx.runId,ctx.target.chain!.branchId]);
  const saved=()=>ctx.store.get<{active:Batch;restart?:{eventCount:number;results:Batch['results'];receipts?:Batch['receipts']}}>('seed-chain',key);
  const eligible=()=>changeRestart(ctx.store,ctx.runId,ctx.target.chain!,summary);
  const previous=saved().active;
  expect(previous.events.map(e=>e.name)).toEqual(['assertEmpty:changeTitle','fill:changeTitle',
    ...dialog?['click:addChangeDetail','select:changeType','fill:changeFileName,changeEnglishName,changeContent',
      'select:changeStrategy','fill:changeFileCode','select:changeIsForm','select:changeFileType']:[]]);
  expect(eligible()).toBe(true);
  return {ctx,summary,progress,previous,eligible,saved,key};
}

it('S01 备样经正式 Look 适配器在首写前校验站点，缺失时不打开业务表单',async()=>{
  const {ctx,progress}=await changeSetup(false,'');
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('评估表保存方式未绑定当前应用和站点');
  expect(progress.opens).toBe(0);
  expect(state.writes).toEqual([]);
});

it('仅开主文件空窗后选项中断：同批零核库才重进，保留旧开窗回执、截图、完整事件和额度',async()=>{
  const {ctx,summary,progress,previous,saved}=await blockedStart(true);
  const budget=ctx.store.get('seed-budget',ctx.runId);
  expect(previous.events.at(-1)).toMatchObject({step:12,name:'select:changeFileType',outcome:'interrupted'});
  expect(previous.receipts).toHaveLength(1);
  expect(previous.results[0].screenshot).toBeTruthy();
  state.restart();
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('禁止重放');
  expect(progress.checks).toBe(0);
  ctx.restartJournal=summary.journalId;
  progress.blocked=false;
  const result=await ensurePrerequisites(ctx);
  expect(result.summary).toMatchObject({status:'READY',journalId:summary.journalId,created:['S01']});
  expect(progress).toMatchObject({opens:2,checks:1});
  expect(state.writes).toEqual(['addChangeDetail','addChangeDetail','submitChange']);
  expect(saved().restart).toMatchObject({results:previous.results,receipts:previous.receipts,eventCount:previous.events.length});
  const final=ctx.store.get<Batch>('seed-stage',JSON.stringify([ctx.runId,ctx.target.chain!.branchId,'S01']));
  expect(final.events.slice(0,previous.events.length)).toEqual(previous.events);
  expect(final.batch).toBe(previous.batch);
  expect(final.receipts?.at(-1)).toMatchObject({control:'changeAssessment',objectId:'R'});
  expect(ctx.store.get('seed-budget',ctx.runId)).toEqual(budget);
});

it('开窗恢复拒绝错单、缺失或额外回执、异常事件、待核及子记录操作；核库非零不派发',async()=>{
  const {ctx,summary,previous,progress,saved}=await blockedStart(true);
  for(const change of [
    (b:Batch)=>{delete b.receipts},
    (b:Batch)=>{b.receipts![0].role='qaReviewer'},
    (b:Batch)=>{b.receipts![0].objectId='other'},
    (b:Batch)=>{b.receipts![0].detail='已打开本次明细 · changeChildName'},
    (b:Batch)=>{b.receipts!.push({...b.receipts![0],control:'saveChangeDetail'})},
    (b:Batch)=>{b.pending={role:'drafter',label:'保存'}},
    (b:Batch)=>{b.events.splice(4,1)},
    (b:Batch)=>{b.events[4].name='fill:changeFileName'},
    (b:Batch)=>{b.events.at(-1)!.outcome='ok'},
    (b:Batch)=>{b.events.push({...b.events[2],step:13,name:'click:addChangeChild'})},
    (b:Batch)=>{b.plan.cases[0].steps[9]={action:'click',component:'unknown'}},
    (b:Batch)=>{b.plan.cases[0].steps[11]={action:'click',component:'saveChangeChild',write:'save'}},
    (b:Batch)=>{delete b.results[0].screenshot}
  ]){
    const altered=structuredClone(previous);
    change(altered);
    expect(unsavedChangeForm(altered)).toBe(false);
  }
  ctx.restartJournal=summary.journalId;
  progress.forms=1;
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('子记录均为零');
  expect(saved().active).toEqual(previous);
  expect(progress).toMatchObject({opens:1,checks:1});
  expect(state.writes).toEqual(['addChangeDetail']);
});

it('显式恢复未派发的首写：核库后重开空表，保留原流水、事件、失败结果和唯一额度',async()=>{
  const {ctx,summary,progress,previous,saved}=await blockedStart();
  const budget=ctx.store.get('seed-budget',ctx.runId);
  state.restart();
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('禁止重放');
  expect(progress.checks).toBe(0);
  progress.blocked=false;
  ctx.restartJournal=summary.journalId;
  const result=await ensurePrerequisites(ctx);
  expect(result.summary).toMatchObject({status:'READY',journalId:summary.journalId,created:['S01']});
  expect(progress).toMatchObject({opens:2,checks:1});
  expect(state.writes).toEqual(['addChangeDetail','submitChange']);
  const final=ctx.store.get<Batch>('seed-stage',JSON.stringify([ctx.runId,ctx.target.chain!.branchId,'S01']));
  expect(final.batch).toBe(previous.batch);
  expect(final.events.slice(0,previous.events.length)).toEqual(previous.events);
  expect(saved().restart).toMatchObject({results:previous.results,eventCount:previous.events.length});
  expect(ctx.store.get('seed-budget',ctx.runId)).toEqual(budget);
});

it('首写前重开只有一次，实际重进后再次定位失败也不得重放',async()=>{
  const {ctx,summary,progress,eligible}=await blockedStart();
  ctx.restartJournal=summary.journalId;
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('定位失败');
  state.restart();
  expect(eligible()).toBe(false);
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('禁止重放');
  expect(progress).toMatchObject({opens:2,checks:1});
  expect(state.writes).toEqual([]);
});

it('首写前恢复拒绝版本漂移、非零子记录及已有写入或业务键的流水',async()=>{
  const {ctx,summary,progress,saved,key,eligible}=await blockedStart();
  ctx.restartJournal=summary.journalId;
  state.release='v2';
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('发布版');
  expect(progress.checks).toBe(0);
  state.release='v1';progress.forms=1;
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('子记录均为零');
  const frozen=saved();
  for(const change of [
    (b:Batch)=>{b.pending={label:'保存',role:'drafter'}},
    (b:Batch)=>{b.vars.changeNewRecordId='R'},
    (b:Batch)=>{b.receipts=[{at:'',role:'drafter',control:'addChangeDetail',objectId:'R',detail:'已打开'}]},
    (b:Batch)=>{b.events.push({...b.events[1],step:4,name:'click:addChangeDetail'})},
    (b:Batch)=>{b.stepIndex++}
  ]){
    const altered=structuredClone(frozen);
    change(altered.active);
    ctx.store.put('seed-chain',key,altered);
    expect(eligible()).toBe(false);
    await expect(ensurePrerequisites(ctx)).rejects.toThrow();
  }
  expect(progress).toMatchObject({opens:1,checks:1});
  expect(state.writes).toEqual([]);
});

it('keeps the authorized scope closed and the QA, revision, template and combination stopping points explicit',()=>{
  expect(seedScopeSchema.safeParse({stages:['S01','S01'],maxCreates:1}).success).toBe(false);
  expect(seedScopeSchema.safeParse({stages:['S00'],maxCreates:1}).success).toBe(false);
  expect(seedScopeSchema.safeParse({stages:['S01'],maxCreates:-1}).success).toBe(false);
  expect(seedPath({stage:'S06',variant:'resubmitted'}).map(seedKey)).toEqual(
    ['S01','S02','S03.qa','S04','S05.change','S05','S06.qa','S06.returned','S06.resubmitted']);
  expect(seedPath({stage:'S09',variant:'combo'}).map(seedKey)).toEqual(
    ['S01.template','S02.template','S03.template','S04.template','S07.template','S07.combo','S08.combo','S09.combo']);
  expect(()=>seedPath({stage:'S08',variant:'returned'})).toThrow('没有已标定');
});

it('executes one DMS→RMS branch and re-verifies only its frozen terminal keys after restart',async()=>{
  state=fixture({stage:'S09',variant:'combo',isolated:true});
  state.existing='S07.combo'; // E7 revises the source, so even this combination is not reusable.
  const {ctx,writes,reads}=state;
  const rows=await seedRequirements(ctx.config,ctx.host,[ctx.target,ctx.target]);
  expect(rows).toHaveLength(8);
  expect(rows.reduce((n,s)=>n+(s.creates??0),0)).toBe(4);
  expect(writes).toEqual([]);
  const result=await ensurePrerequisites(ctx);
  expect(result.summary).toMatchObject({status:'READY',created:['S01.template','S02.template','S07.combo','S08.combo'],
    progress:{stage:'S09.combo',index:8,total:8}});
  expect(result.values['S09.comboId']).toBe('ID-S09.combo');
  expect(result.values).not.toHaveProperty('extra');
  expect(writes).toEqual(seedPreview([ctx.target]).planned);
  expect(reads.every(([, ,account,org])=>account==='yuan1'&&org==='ORG')).toBe(true);
  expect(reads.every(([,mode])=>mode==='verify')).toBe(true);
  expect(new Set(result.summary.batches.map(b=>b.batch)).size).toBe(1);
  state.restart();
  const saved=writes.slice(),prior=reads.length;
  const repeated=await ensurePrerequisites(ctx);
  expect(repeated.values).toEqual(result.values);
  expect(repeated.summary.reservedCreates).toBe(4);
  expect(reads.slice(prior)).toEqual([['S09.combo','verify','yuan1','ORG']]);
  expect(writes).toEqual(saved);
  state.release='v2';
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('发布版');
});

it('does not start a partial chain if a stage is missing, unapproved, unconfigured, or over budget',async()=>{
  const goal:SeedGoal={stage:'S09',isolated:true};
  state=fixture(goal,{stages:['S01','S02','S03','S04','S08'],maxCreates:3});
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow(/未授权写入阶段：S09/);
  state.ctx.target=chainTarget('caseA',goal,{stages:[...seedStages],maxCreates:2});
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('需新建 3 单');
  state.ctx.target=chainTarget('caseA',goal,{stages:[...seedStages],maxCreates:3});
  state.gap='S09';
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('未配置预览');
  state.gap='';state.noLevel=true;
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('机构缺少记录等级');
  expect(state.writes).toEqual([]);
});

it('rejects a second branch claiming an isolated key before that branch advances a stage',async()=>{
  state=fixture({stage:'S01',isolated:true});
  await ensurePrerequisites(state.ctx);
  state.ctx.target=chainTarget('caseB',{stage:'S02',isolated:true},state.scope);
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('其他备样分支独占');
  expect(state.writes).not.toContain('S02');
});

it('S01 只在确需建单时探测参数；其他硬缺口不阻止核查，断点复用原选择',async()=>{
  state=fixture({stage:'S01',isolated:true});
  state.title='{{batch}}-{{fileType}}-{{pageLevel}}';
  state.gap='S01';
  const {ctx,writes,updates}=state;
  const readRaw=vi.fn(async()=>({truncated:false,rows:[
    {id:'TYPE1',code:'QA',label:'质量部',orgId:'ORG',enabled:null}
  ]}));
  const recordLevels=vi.fn(async()=>({default_record_levels:'A',optional_record_levels:'A,B'}));
  Object.assign(ctx.look,{readRaw,recordLevels});
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('未配置预览');
  expect(updates.at(-1)?.parameterEvidence?.map(p=>p.value)).toEqual(['A','TYPE1']);
  expect(writes).toEqual([]);
  expect(ctx.config.vars).toEqual({});
  state.gap='';
  const result=await ensurePrerequisites(ctx);
  expect(result.summary.parameterEvidence).toEqual(updates.at(-1)?.parameterEvidence);
  expect(writes).toEqual(['S01']);
  state.restart();
  await ensurePrerequisites(ctx);
  expect(writes).toEqual(['S01']);
  expect(readRaw).toHaveBeenCalledTimes(2);
  expect(recordLevels).toHaveBeenCalledTimes(2);
});

it('rejects actor, organization and reserved key drift before even probing another sample',async()=>{
  state=fixture({stage:'S01'});
  state.existing='S01';
  state.sessions.drafter.identity='yuan2';
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('测试账号');
  state.sessions.drafter.identity='yuan1';state.sessions.drafter.orgId='OTHER';
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('机构不一致');
  state.sessions.drafter.orgId='ORG';state.ctx.config.vars.S01Code='FORGED';
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('禁止预置备样标识');
  expect(state.reads).toEqual([]);
  expect(state.writes).toEqual([]);
});

it('reuses only a complete read-only source without granting any upstream mutation',async()=>{
  state=fixture({stage:'S08',isolated:true},{stages:['S08'],maxCreates:1});
  state.existing='S07';state.partial='S07';
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('完整核验值');
  state.partial='';
  const result=await ensurePrerequisites(state.ctx);
  expect(result.summary.reused).toEqual(['S07']);
  expect(result.summary.reservedCreates).toBe(1);
  expect(state.writes).toEqual(['S08']);
  expect(result.values.S07Id).toBe('ID-S07');
  state.ctx.target=chainTarget('caseB',{stage:'S08',isolated:true},state.scope);
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('本任务剩余 0 单');
  expect(state.writes).toEqual(['S08']);
});

it('编辑态没有主单号仍锁定原份额；同一页面丢失后不重建或挪用另一分支额度',async()=>{
  state=fixture({stage:'S02',isolated:true},{stages:['S01','S02'],maxCreates:2});
  state.editor=true;
  const {ctx}=state;
  const bind=vi.fn(async()=>({role:'drafter' as const,stage:'S02' as const,page:'newdocument',
    component:'fileCode',value:'ID-fileCode',tabId:'bound'}));
  ctx.driver.bindEdit=bind;
  ctx.driver.assertEdit=async edit=>{expect(edit.tabId).toBe('bound')};
  const result=await ensurePrerequisites(ctx);
  expect(result.summary).toMatchObject({reservedCreates:2,created:['S01','S02'],edit:{stage:'S02',tabId:'bound'}});
  expect(result.summary.batches[1]).not.toHaveProperty('recordId');
  expect(result.values).not.toHaveProperty('newRecordId');
  expect(state.updates.find(s=>s.reservedCreates===2)!.created).toEqual([]);
  state.restart();
  ctx.driver.assertEdit=async()=>{throw new Blocked('原编辑页已丢失')};
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('原编辑页已丢失');
  ctx.target=chainTarget('caseB',{stage:'S02',isolated:true},state.scope);
  await expect(ensurePrerequisites(ctx)).rejects.toThrow('本任务剩余 0 单');
  expect(bind).toHaveBeenCalledOnce();
  expect(state.writes).toEqual(['S01','detail']);
});

it('can create an independent combo from a read-only template source while leaving DMS out of scope',async()=>{
  state=fixture({stage:'S07',variant:'combo'},{stages:['S07'],maxCreates:1});
  state.existing='S07.template';
  const result=await ensurePrerequisites(state.ctx);
  expect(result.summary.reused).toEqual(['S07.template']);
  expect(state.writes).toEqual(['S07.combo']);
});

it('retries the original read after mismatched or missing evidence, never the original create',async()=>{
  state=fixture({stage:'S02',isolated:true});
  state.wrong='S01';
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('业务键不一致');
  state.restart();
  state.wrong='';state.missing='S01';
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('未核实原批次');
  state.missing='';
  const result=await ensurePrerequisites(state.ctx);
  expect(result.summary.batches.map(b=>b.nodeId)).toEqual(['S01','S02']);
  expect(state.writes).toEqual(['S01','S02']);
  state.ctx.config.recipients=['other'];
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('环境或泳道');
});

it('pauses after a verified stage and continues with the same quota, actor and batch',async()=>{
  state=fixture({stage:'S02',isolated:true},{stages:['S01','S02'],maxCreates:2});
  state.ctx.config.browser.roles.drafter.identity='@login';
  let running=true;
  state.ctx.running=()=>running;
  state.ctx.update=summary=>{if(summary.created.length===1)running=false};
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('备样已中止');
  expect(state.writes).toEqual(['S01']);
  state.restart();running=true;state.ctx.update=()=>{};
  state.sessions.drafter.identity='yuan2';
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('备样账号或机构与原批次不同');
  expect(state.reads).toHaveLength(1);
  state.sessions.drafter.identity='yuan1';
  const result=await ensurePrerequisites(state.ctx);
  expect(result.summary.created).toEqual(['S01','S02']);
  expect(new Set(result.summary.batches.map(row=>row.batch)).size).toBe(1);
  expect(state.writes).toEqual(['S01','S02']);
});

it('quarantines unconfirmed non-workflow writes across a restart',async()=>{
  state=fixture({stage:'S01',isolated:true});
  state.interrupt='S01';
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('写入中断');
  state.restart();
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('待核写入');
  expect(state.writes).toEqual(['S01']);
});

it('counts only verified approvals and recovers an exact pending task without re-clicking it',async()=>{
  state=fixture({stage:'S01',isolated:true});
  state.approval=true;state.interrupt='agree';
  await expect(ensurePrerequisites(state.ctx)).rejects.toThrow('写入中断');
  expect(state.updates.at(-1)?.approvals).toMatchObject({agreed:0,returned:0,pending:'QA'});
  state.restart();
  const result=await ensurePrerequisites(state.ctx);
  expect(result.summary.approvals).toMatchObject({agreed:1,returned:0});
  expect(result.summary.approvals?.pending).toBeUndefined();
  expect(state.writes).toEqual(['S01','agree']);
});
