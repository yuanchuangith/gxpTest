import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fixtureFile } from '../browser/fixture.js';
import { LoginRequired } from '../browser/login.js';
import { checkedError, recipientScope, sameExecutionSettings, type Settings } from '../config.js';
import { executionAborted, HangTimeout } from '../storage/diagnostics.js';
import { Blocked, key, type FlowStep } from '../types.js';
import type { PrerequisiteCheckResult } from '../map/resolver.js';
import type { LookClient } from '../integrations/index.js';
import { sameRelease } from '../integrations/catalog.js';
import { isPluginHost } from '../plans/scenario.js';
import { calibrateWorkflow, canDiscoverResult, discoverWorkflow, requiredCalibration } from '../workflow/calibration.js';
import { discoverParameters } from '../workflow/parameters.js';
import { hasChangeLaunch, unsavedChangeForm, verifyUnusedChange } from './change-launch.js';
import { assign, render, type Batch, type Identity, type Vars } from './model.js';
import { createBatch, newBatchName, resumeSettings } from './batch.js';
import { makeVars, runBatch } from './runner.js';
import { canProbeSeed, seedKey, seedPath, seedScopeSchema, type SeedChain, type SeedRead, type SeedScope } from './seed-contract.js';
import { provider, type Provider } from './seed-recipes.js';
import { bindSeedRole, checkApprovers, seedBrowser, seedLook } from './seed-runtime.js';
import type { SeedContext, SeedSummary } from './seeder.js';

type Pins=Awaited<ReturnType<LookClient['verifyPublication']>>;
type Ledger={
  direct?:true;
  chain:SeedChain;id:string;batch:string;source:Settings;config:Settings;
  host:SeedContext['host'];role:string;prefix?:string;
  sessions:Record<string,Identity>;pins:Pins;manifest:unknown;
  next:number;values:Vars;reused:number;active?:Batch;
  summary:SeedSummary;decisions:{agreed:number;returned:number};
  restart?:Pick<Batch,'stepIndex'|'results'|'message'|'diagnostic'|'receipts'>&{at:string;eventCount:number};
};
type Budget={scope:SeedScope;claims:Record<string,{id:string;count:number}>};

// Only the pre-dispatch picker has a reversible checkpoint. A saved detail
// alone never authorizes re-opening the form or repeating a business step.
function canResumeMatrix(ctx:SeedContext,ledger:Ledger){
  const {active:b,summary,chain,id,batch}=ledger;
  const mark=b?.matrixCheckpoint,edit=b?.edit;
  if(!b||!mark||edit?.stage!=='S01'||!ledger.direct||ledger.next!==0||ledger.reused!==0||
     b.id!==id||b.batch!==batch||b.task?.id!==ctx.runId||b.task.branchId!==chain.branchId||
     b.pending||b.vars.changeNewInstance||b.workflowStarted||Object.keys(b.tasks).length||
     !isDeepStrictEqual(ledger.sessions,b.sessions)||!isDeepStrictEqual(summary.edit,edit)||
     !isDeepStrictEqual(ctx.matrixEdit,edit)||edit.value!==batch+'-新增'||summary.journalId!==id||
     mark.step!==b.stepIndex||mark.recordId!==b.vars.changeNewRecordId||mark.detailId!==b.vars.changeNewDetailId||
     !mark.recordId||!mark.detailId||!mark.assessmentRows)return false;
  const test=b.plan.cases[b.caseIndex],step=test?.steps[b.stepIndex];
  const receipts=b.receipts??[];
  return test?.role==='drafter'&&/^S01(?:\.|$)/.test(test.id)&&step?.action==='click'&&
    step.write==='submit'&&step.component==='submitChange'&&step.receipt==='changeLaunch'&&
    receipts.at(-1)?.control==='saveChangeDetail'&&receipts.filter(r=>r.control==='saveChangeChild').length===2&&
    !receipts.some(r=>r.control==='submitChange'||r.control==='saveChange');
}

function beforeBusinessWrite(b:Batch){
  if(b.rejections?.length||b.evidence?.length||b.choices?.length||b.switchStates?.length||
      b.workflowStarted||Object.keys(b.tasks).length||Object.keys(b.returned??{}).length||Object.keys(b.reviewedNodes??{}).length||
      !isDeepStrictEqual(b.seedInputs,{})||!isDeepStrictEqual(b.vars,{
        ...makeVars(b.batch,b.id,b.config.vars),loginAccount:b.sessions.drafter.identity}))return false;
  return unsavedChangeForm(b);
}

function unusedStart(store:SeedContext['store'],runId:string,chain:SeedChain,ledger:Ledger){
  const {active,summary,id,batch}=ledger;
  const budget=store.find<Budget>('seed-budget',runId);
  const claim=budget?.claims[chain.branchId];
  if(!active||ledger.restart||!isDeepStrictEqual(ledger.chain,chain)||ledger.next!==0||ledger.reused!==0||
     !isDeepStrictEqual(ledger.values,{})||active.task?.id!==runId||active.task.branchId!==chain.branchId||
     active.id!==id||active.batch!==batch||!isDeepStrictEqual(ledger.sessions,active.sessions)||
     !budget||!isDeepStrictEqual(budget.scope,chain.scope)||claim?.id!==id||claim.count<1||
     store.find('seed-stage',JSON.stringify([runId,chain.branchId,'S01']))||
     summary.journalId!==id||summary.auditCount!==0||summary.approvals?.agreed!==0||
     summary.approvals.returned!==0||summary.approvals.pending||ledger.decisions.agreed||ledger.decisions.returned||
     summary.created.length||summary.reused.length||summary.exports.length||summary.batches.length!==1||
     summary.batches[0].nodeId!=='S01'||summary.batches[0].batch!==batch||summary.batches[0].recordId)return false;
  return beforeBusinessWrite(active);
}

// A finished phase may be re-verified normally. A blocked direct launch
// requires its original journal, reserved budget and unchanged task snapshot.
export function changeRestart(store:SeedContext['store'],runId:string,chain:SeedChain,seed:SeedSummary){
  const ledger=store.find<Ledger>('seed-chain',JSON.stringify([runId,chain.branchId]));
  if(!ledger||ledger.id!==seed.journalId)return false;
  if(ledger.active?.status!=='BLOCKED'||!hasChangeLaunch(ledger.active.plan))return;
  // Optional pending is absent after SQLite JSON round-tripping.
  const work=(s:SeedSummary)=>({...s,blocked:undefined,status:undefined,approvals:{pending:undefined,...s.approvals}});
  return unusedStart(store,runId,chain,ledger)&&isDeepStrictEqual(work(ledger.summary),work(seed));
}

// Only a verified miss followed by a common limit or configuration gap
// can stop siblings. Identity, stale publication and UI errors are local.
class SeedRequirement extends Blocked {}

// The published detail form hides batch_no when the organization's label
// is blank. Check it before preparing two documents, not after submission.
async function batchField(ctx:SeedContext,summary:SeedSummary){
  const start=Date.now();
  try{
    const result=await ctx.look.readRaw('readonly_sql',{
      sql:`SELECT CASE WHEN TRIM(COALESCE(reviewer_name_cn,''))='' THEN 0 ELSE 1 END AS has_label
        FROM gxp_rms_sys_application_info
        WHERE orgId=%(orgId)s AND isDeleted=0 AND form_type_id=%(kind)s AND field_name='batch_no' LIMIT 2`,
      params:{orgId:ctx.config.look.orgId,kind:'inspectionRecord'},max_rows:2,
      reason:'按当前机构核对检验记录的批号字段是否配置中文名称'
    });
    if(result.truncated!==false||!Array.isArray(result.rows)||
       result.row_count!==undefined&&result.row_count!==result.rows.length)
      throw new Blocked('机构批号配置回读不完整');
    const visible=result.rows.length===1&&result.rows[0]?.has_label===1;
    summary.evidence.push({nodeId:'S07.inspectionRecord.batch_no',stage:'probe',rows:visible?1:0});
    if(!visible)throw new SeedRequirement('检验记录的批号字段没有唯一有效的中文名称，不创建无效对照样本');
  }finally{summary.timings.probeMs+=Date.now()-start}
}

// The daemon owns one synchronous store. Reserve all required forms together
// so parallel branches cannot each spend the same remaining allowance.
function budget(ctx:SeedContext,chain:SeedChain,id:string,count:number,commit:boolean){
  const {store,runId}=ctx;
  const ledger=store.find<Budget>('seed-budget',runId)??{scope:chain.scope,claims:{}};
  if(!isDeepStrictEqual(ledger.scope,chain.scope))throw new Blocked('本任务的备样授权已变化');
  const prior=ledger.claims[chain.branchId];
  if((ctx.restartJournal||ctx.matrixEdit)&&!prior)throw new Blocked('原备样数量登记已丢失，不能重新分配额度');
  if(prior){
    if(prior.id!==id||prior.count<count)throw new Blocked('备样分支与原数量登记不一致');
    return prior.count;
  }
  const remaining=chain.scope.maxCreates-Object.values(ledger.claims).reduce((n,r)=>n+r.count,0);
  if(count>remaining)throw new SeedRequirement('备样需新建 '+count+' 单，本任务剩余 '+remaining+' 单');
  if(commit){
    ledger.claims[chain.branchId]={id,count};
    store.put('seed-budget',runId,ledger);
  }
  return count;
}

function checkPath(chain:SeedChain,providers:Provider[],from:number,values:Vars,focus:(stage:Provider)=>void){
  const supplied=new Set(Object.keys(values));
  let count=0;
  for(const stage of providers.slice(from)){
    focus(stage);
    const {nodeId,recipe,goal,creates,plan}=stage;
    if((plan?.writes.length||creates)&&!chain.scope.stages.includes(goal.stage))
      throw new SeedRequirement('缺少可复用样本，未授权写入阶段：'+nodeId);
    for(const name of recipe.inputs)if(!supplied.has(name))throw new Blocked(nodeId+' 缺少已核实的上游值：'+name);
    recipe.outputs.forEach(name=>supplied.add(name));
    count+=creates;
  }
  return count;
}

function manifest(providers:Provider[]){
  return providers.map(({nodeId,recipe,creates,plan})=>({
    nodeId,inputs:recipe.inputs,outputs:recipe.outputs,primary:recipe.primary,creates,cases:plan?.cases??[]
  }));
}

type Preparation=Pick<Ledger,'chain'|'id'|'batch'|'config'|'sessions'|'next'|'values'|'summary'>&{
  providers:Provider[];focus:(stage:Provider)=>void;previous?:Ledger;
};
async function prepare(ctx:SeedContext,request:Preparation){
  const {chain,id,batch,config,sessions,providers,next,values,focus,previous,summary}=request;
  const required=checkPath(chain,providers,next,values,focus);
  budget(ctx,chain,id,required,false);
  const remaining=providers.slice(next);
  const gaps=remaining.flatMap(p=>p.gaps);
  const launch=remaining.some(stage=>stage.plan&&hasChangeLaunch(stage.plan));
  if(!previous&&(gaps.length||launch)){
    const unresolved=await discoverParameters(config,gaps,ctx.look,summary,launch);
    const flows=new Set(unresolved.filter(g=>canDiscoverResult(config,g)).map(g=>g.split('.')[1] as FlowStep['flow']));
    const references=flows.size&&!requiredCalibration(config,unresolved).length;
    if(references)for(const flow of flows)await discoverWorkflow(config,flow,ctx.look,ctx.driver,sessions.drafter);
    if(references||unresolved.length!==gaps.length){
      for(let i=next;i<providers.length;i++)providers[i]=await provider(config,ctx.host,providers[i].goal);
      if(checkPath(chain,providers,next,values,focus)!==required)throw new Blocked('标定结果改变了备样数量');
    }
  }
  const warnings=new Set([...summary.warnings??[],...providers.slice(next).flatMap(p=>p.plan?.warnings??[])]);
  if(warnings.size)summary.warnings=[...warnings];
  const invalid=providers.slice(next).find(stage=>stage.gaps.length);
  if(invalid){
    focus(invalid);
    throw new SeedRequirement(invalid.nodeId+'：'+invalid.gaps.join('；'));
  }
  const initial=makeVars(batch,id,config.vars);
  for(const stage of providers.slice(next)){
    focus(stage);
    if(!stage.plan)continue;
    for(const role of stage.plan.roles)sessions[role]??=await bindSeedRole(ctx,role);
    checkApprovers(stage.plan,config,sessions);
    for(const c of stage.plan.cases)for(const s of c.steps)if(s.action==='upload'){
      if(!s.value||s.write!=='upload')throw new Blocked('备样上传缺少授权附件：'+s.component);
      try{await fixtureFile(config.browser.fixtureDir,render(s.value,initial))}
      catch{throw new Blocked('备样附件不在允许目录或不存在：'+s.component)}
    }
  }
  if(!previous&&remaining.some(p=>p.goal.stage==='S01')){
    focus(remaining[0]);
    const check=ctx.maps.getMap('dms').nodes['dms.org_level_config']?.dataCheck;
    if(!check?.includeOrgScope)throw new Blocked('机构记录等级核对缺少机构范围');
    const level=await ctx.look.probeDataCheck(check,{orgId:config.look.orgId,loginAccount:sessions.drafter.identity});
    if(!level.found||level.exported.configOrgId!==config.look.orgId)throw new SeedRequirement('当前机构缺少记录等级配置');
  }
  const actions=[...new Set(providers.slice(previous?.reused??next).flatMap(p=>p.plan?.actions??[]))];
  const pins=actions.length?await ctx.look.verifyPublication(actions,'current_published'):[];
  if(actions.some(code=>pins.filter(p=>p.code===code&&p.refId&&p.designId).length!==1))
    throw new Blocked('备样发布版未唯一匹配');
  if(previous&&(!sameRelease(pins,previous.pins)||!sameExecutionSettings(config,previous.config)||
      !isDeepStrictEqual(manifest(providers),previous.manifest)))
    throw new Blocked('备样的发布版、角色或操作与原批次不一致');
  const active=previous?.active;
  if(active&&(active.id!==id||active.batch!==batch||active.task?.id!==ctx.runId||
      active.task.branchId!==chain.branchId||!sameExecutionSettings(config,active.config)||
      !isDeepStrictEqual(active.sessions,sessions)||!isDeepStrictEqual(active.seedInputs,values)||
      !isDeepStrictEqual(active.plan.cases,providers[next]?.plan?.cases)))
    throw new Blocked('备样断点与原任务或已核实的业务键不一致');
  return {pins,required};
}

function claim(ctx:SeedContext,chain:SeedChain,stage:Provider,values:Vars,id:string,mode:SeedRead['mode']){
  const {store,config}=ctx;
  const scope=[config.environment,new URL(config.browser.baseUrl).origin,config.look.projectId,
    config.look.appId,config.look.orgId];
  const owner=JSON.stringify([ctx.runId,chain.branchId,id]);
  const keys=new Set<string>();
  for(const [name,value] of Object.entries(values)){
    // RMS aliases point at DMS child document IDs. A claim must survive
    // that change of field name, but not conflate a file or attachment ID.
    const document=name.endsWith('DocumentId')||/^rmsSource[YN]Id$/.test(name)&&
      values[name.slice(0,-2)+'Type']==='pageRecord';
    if(!document&&name!==stage.recipe.primary&&name!=='groupId')continue;
    const key=JSON.stringify([...scope,document?'document':name,value]);
    const current=store.find<string>('seed-claim',key);
    if(current&&current!==owner){
      if(mode==='probe')return false;
      throw new Blocked('业务键已由其他备样分支独占：'+name);
    }
    // A private draft may still reference a shared read-only source. Earlier
    // stages own their outputs; a consumer cannot claim its inputs again.
    if(!stage.recipe.inputs.includes(name))keys.add(key);
  }
  if(mode==='verify'&&chain.goal.isolated)
    for(const key of keys)store.put('seed-claim',key,owner);
  return true;
}

function verified(stage:Provider,observed:Vars,expected:Vars){
  const result:Vars={};
  for(const name of stage.recipe.outputs){
    const value=observed[name];
    if(typeof value!=='string'||!value.trim())throw new Blocked('备样缺少完整核验值：'+name);
    if(Object.hasOwn(expected,name)&&expected[name]!==value)throw new Blocked('备样与已绑定业务键不一致：'+name);
    assign(result,name,value);
  }
  return result;
}

export async function ensureSeedChain(ctx:SeedContext){
  const {store,runId,look,host,prefix,role}=ctx;
  const target=structuredClone(ctx.target),chain=target.chain!;
  const source=structuredClone(ctx.config),session=structuredClone(ctx.session);
  const authorized=()=>{
    if(!ctx.running()||executionAborted())throw new Blocked('备样已中止');
    if(ctx.runId!==runId||ctx.host!==host||ctx.prefix!==prefix||ctx.role!==role||
       !isDeepStrictEqual(ctx.target,target)||!isDeepStrictEqual(ctx.session,session)||
       look.getOrgId()!==source.look.orgId||!isDeepStrictEqual(ctx.config,source))
      throw new Blocked('备样授权、身份或环境已变化，不能继续写入');
  };
  const journal=JSON.stringify([runId,chain.branchId]);
  let ledger=store.find<Ledger>('seed-chain',journal);
  const summary:SeedSummary=ledger?.summary??{targetNodeId:target.targetNodeId,status:'CHECKING',reused:[],created:[],
    auditCount:0,exports:[],timings:{probeMs:0,seedMs:0,verifyMs:0},evidence:[],batches:[],
    approvals:{agreed:0,returned:0}};
  summary.status='CHECKING';
  delete summary.blocked;
  const checks:PrerequisiteCheckResult[]=[];
  let current=summary.progress?.stage??target.targetNodeId,screenshot:string|undefined;
  const update=()=>{if(!executionAborted())ctx.update(summary,ledger?.active?.pending)};
  const save=()=>{
    if(executionAborted()||!ledger)return;
    const active=ledger.active;
    if(active?.edit?.stage==='S01')summary.edit=active.edit;
    else if(summary.edit?.stage==='S01')delete summary.edit;
    const verified=(prefix:string)=>active?.events.filter(e=>e.outcome==='ok'&&e.name.startsWith(prefix)).length??0;
    summary.approvals={agreed:ledger.decisions.agreed+verified('approveVerified:'),
      returned:ledger.decisions.returned+verified('returnVerified:'),pending:active?.pending?.node};
    store.put('seed-chain',journal,ledger);
    update();
  };
  try{
    if(!target.autoSeed||!isPluginHost(ctx.host)||!ctx.config.isolated||!key.safeParse(chain.branchId).success||
        !seedScopeSchema.safeParse(chain.scope).success)throw new Blocked('备样需要本插件清单的分支和明确授权');
    if(ctx.restartJournal&&ctx.restartJournal!==ledger?.id)
      throw new Blocked('首写前恢复许可不属于当前备样流水');
    const orgId=ctx.config.look.orgId;
    if(!orgId||orgId==='@login'||orgId!==ctx.session.orgId||orgId!==look.getOrgId())
      throw new Blocked('备样未绑定本次测试机构');
    if(ledger&&(!isDeepStrictEqual(chain,ledger.chain)||!sameExecutionSettings(ctx.config,ledger.source,Object.keys(ledger.sessions))||
       ledger.host!==host||ledger.role!==role||ledger.prefix!==prefix))
      throw new Blocked('备样授权、环境或泳道与原批次不同');
    if(ledger?.active?.pending&&!ledger.active.pending.taskId)
      throw new Blocked('备样有待核写入，禁止重放：'+ledger.active.pending.label);
    if((ctx.matrixEdit||ledger?.active?.matrixCheckpoint||ledger?.active?.edit?.stage==='S01')&&
       (!ledger||!canResumeMatrix(ctx,ledger)))
      throw new Blocked('审批选人断点与原流水、明细或发起步骤不一致，保留原页');
    if(!ctx.running())throw new Blocked('备样已中止');
    update();
    await look.verifyScope();
    const config=structuredClone(ledger?.config??source);
    if(ledger){
      const approved=recipientScope(source,ledger.source);
      config.automation=source.automation;
      config.recipients=approved.recipients;
      config.recipientControls=approved.recipientControls;
      for(const [name,value] of Object.entries(source.vars))config.vars[name]||=value;
      for(const [flow,route] of Object.entries(source.workflow)){
        const saved=config.workflow[flow as FlowStep['flow']];
        if(!saved||!route)continue;
        saved.nodes=route.nodes;
        saved.approveResult||=route.approveResult;
        saved.returnResult||=route.returnResult;
      }
    }
    if(!ledger)calibrateWorkflow(config);
    const sessions:Ledger['sessions']={};
    for(const role of new Set([ctx.role,'drafter',...Object.keys(ledger?.sessions??{})]))
      sessions[role]=await bindSeedRole(ctx,role,ledger?.active?ledger.active.edit:summary.edit);
    if(ledger&&!isDeepStrictEqual(sessions,ledger.sessions))throw new Blocked('备样账号或机构与原批次不同');
    const loginAccount=sessions.drafter.identity;
    const id=ledger?.id??randomUUID();
    const batch=ledger?.batch??(ctx.prefix??'')+newBatchName(id);
    const providers:Provider[]=[];
    // A ledger predating direct submission retains its original draft
    // recipe, manifest and primary keys. Never migrate it to a new form.
    for(const stage of seedPath(chain.goal))providers.push(await provider(config,ctx.host,stage,!!ledger&&!ledger.direct));
    const reserved=['loginAccount','batch','runId','orgId',...providers.flatMap(p=>p.recipe.outputs)];
    for(const name of reserved)if(Object.hasOwn(config.vars,name))throw new Blocked('禁止预置备样标识：'+name);
    const focus=(stage:Provider)=>{
      current=stage.nodeId;
      summary.progress={stage:current,index:providers.indexOf(stage)+1,total:providers.length};
    };
    const values:Vars={...ledger?.values};
    const read=async(stage:Provider,mode:SeedRead['mode'],expected:Vars)=>{
      focus(stage);
      const start=Date.now();
      try{
        if(!ctx.running()||executionAborted())throw new Blocked('备样已中止');
        if(look.getOrgId()!==orgId||!isDeepStrictEqual(await ctx.driver.session('drafter',true),sessions.drafter))
          throw new Blocked('核对备样时起草人或机构已变化');
        const reused=mode==='verify'&&ledger?.reused===providers.indexOf(stage)+1;
        const record=await stage.recipe.read({config,look,mode,reused,loginAccount,sessions,orgId,batch,values:{...expected}});
        authorized();
        summary.evidence.push({nodeId:current,rows:record?1:0,stage:mode});
        if(!record){
          if(mode==='verify')throw new Blocked('未核实原批次唯一业务记录：'+current);
          return false;
        }
        const exportedVars=verified(stage,record,expected);
        if(!claim(ctx,chain,stage,exportedVars,id,reused?'probe':mode)){
          if(reused)throw new Blocked('原复用来源已由其他备样分支独占');
          return false;
        }
        for(const [name,value] of Object.entries(exportedVars))assign(values,name,value);
        checks.push({nodeId:current,name:current,status:mode==='probe'?'REUSED':'AUTO_SEED',
          matchedRows:1,exportedVars,reason:'已核实机构、起草人及业务状态'});
        return true;
      }finally{summary.timings[mode==='probe'?'probeMs':'verifyMs']+=Date.now()-start}
    };
    let next=ledger?.next??0;
    if(!ledger){
      if(chain.goal.stage==='S07'&&chain.goal.variant==='inspectionRecord'){
        focus(providers.at(-1)!);
        await batchField(ctx,summary);
        authorized();
      }
      for(let i=providers.length-1;i>=0;i--){
        const stage=providers[i];
        if(!stage.recipe.edit&&canProbeSeed(chain.goal,stage.goal,i===providers.length-1)&&await read(stage,'probe',{})){
          summary.reused.push(stage.nodeId);next=i+1;break;
        }
      }
    }else if(next&&!ledger.active){
      const last=providers[next-1];
      if(last.recipe.edit&&!summary.edit)throw new Blocked('备样原编辑页绑定已丢失，禁止重新创建');
      await read(last,'verify',values);
    }
    const {pins,required}=await prepare(ctx,{chain,id,batch,config,sessions,providers,next,values,focus,summary,previous:ledger});
    authorized();
    if(ctx.restartJournal&&ledger&&!ledger.restart){
      const child=ledger.active;
      if(!child||!unusedStart(store,runId,chain,ledger)||
         store.get<Budget>('seed-budget',runId).claims[chain.branchId]?.count!==required)
        throw new Blocked('原备样记录不能证实停在变更首写之前，禁止重放');
      await verifyUnusedChange(look,child);
      const actor=await ctx.driver.session('drafter',true);
      authorized();
      const frozen=store.get<Ledger>('seed-chain',journal);
      if(!isDeepStrictEqual(actor,sessions.drafter)||!unusedStart(store,runId,chain,frozen)||
         !isDeepStrictEqual(frozen.active,child)||!isDeepStrictEqual(frozen.pins,ledger.pins))
        throw new Blocked('核对空表期间原身份、发布版或备样断点已变化');
      // Keep the old evidence and cumulative event history. The checkpoint
      // before runBatch persists this one-use marker and the cursor together.
      ledger.restart={at:new Date().toISOString(),eventCount:child.events.length,stepIndex:child.stepIndex,
        results:child.results,message:child.message,diagnostic:child.diagnostic,receipts:child.receipts};
      child.status='RUNNING';
      child.stepIndex=0;
      child.results=[];
      delete child.receipts;
      delete child.diagnostic;
      delete child.message;
    }
    summary.reservedCreates=budget(ctx,chain,id,required,true);
    if(!ledger){
      if(store.find('seed-chain',journal))throw new Blocked('本分支已开始备样，请核对原批次');
      summary.journalId=id;
      ledger={direct:true,id,batch,chain,source,config,sessions,pins,host,role,prefix,manifest:manifest(providers),values,next,reused:next,
        summary,decisions:{agreed:0,returned:0}};
      if(providers[next])focus(providers[next]);
      save();
    }
    for(const stage of providers.slice(next)){
      focus(stage);
      const {plan,recipe,creates}=stage;
      const expected={...values};
      let confirm:(()=>void)|undefined;
      if(plan){
        const stagePins=pins.filter(p=>plan.actions.includes(p.code));
        const child=ledger.active??createBatch(plan,config,sessions,stagePins,
          {id:runId,branchId:chain.branchId},id,ctx.prefix);
        if(ledger.active)resumeSettings(child,config);
        else{
          child.batch=batch;
          child.vars=makeVars(batch,id,config.vars);
          assign(child.vars,'loginAccount',loginAccount);
          for(const [name,value] of Object.entries(values))assign(child.vars,name,value);
          child.seedInputs={...values};
          if(recipe.edit)child.editStage=recipe.edit;
          const prior=providers[ledger.next-1]?.recipe.edit;
          if(prior){
            const edit=summary.edit;
            if(!edit||edit.stage!==prior||edit.value!==values[prior==='S08'?'recordId':'newFileCode'])
              throw new Blocked('原编辑页与上游业务键不符，禁止发起');
            await ctx.driver.assertEdit(edit);
            child.edit=edit;
          }
          ledger.active=child;
        }
        const receipt=summary.batches.find(r=>r.nodeId===current)??
          {nodeId:current,batch,caseId:plan.cases[0].id,creates};
        if(!summary.batches.includes(receipt))summary.batches.push(receipt);
        if(child.status!=='FINISHED'){
          if(child.status==='BLOCKED'&&!child.pending?.taskId&&!child.matrixCheckpoint)
            throw new Blocked('本阶段已执行，禁止重放：'+(child.message??current));
          authorized();
          child.status='RUNNING';
          delete child.message;
          const runtime=seedBrowser(ctx,child,stagePins,n=>{summary.auditCount+=n;save()},authorized);
          const dir=path.join(ctx.dir,current);
          const start=Date.now();
          save();
          try{
            await runBatch(child,runtime.browser,seedLook(look,recipe,stagePins),
              critical=>{if(critical!==false)save()},dir,undefined,ctx.running);
          }finally{summary.timings.seedMs+=Date.now()-start;save()}
          const file=child.results.find(r=>r.status!=='PASSED')?.screenshot;
          if(file)screenshot=path.join(dir,file);
          confirm=runtime.save;
        }
        if(child.status!=='FINISHED'||child.pending||child.results.length!==plan.cases.length||
            child.results.some(r=>r.status!=='PASSED'))throw new Blocked(child.message||'备样操作未确认完成');
        for(const name of recipe.outputs)if(child.vars[name])assign(expected,name,child.vars[name]);
        if(recipe.edit){
          if(child.edit?.stage!==recipe.edit||child.edit.value!==expected[recipe.edit==='S08'?'recordId':'newFileCode'])
            throw new Blocked('未取得本批原编辑页和唯一业务键，不能继续');
          await ctx.driver.assertEdit(child.edit);
          summary.edit=child.edit;
        }else if(summary.edit){
          if(child.edit)throw new Blocked('原编辑页没有取得发起回执');
          delete summary.edit;
        }
        await read(stage,'verify',expected);
        if(!recipe.edit||recipe.edit==='S08')receipt.recordId=values[recipe.primary];
        if(creates)summary.created.push(current);
        store.put('seed-stage',JSON.stringify([runId,chain.branchId,current]),child);
        confirm?.();
      }else await read(stage,'verify',expected);
      ledger.values=values;
      ledger.next++;
      ledger.decisions={agreed:summary.approvals!.agreed,returned:summary.approvals!.returned};
      delete ledger.active;
      save();
    }
    summary.status='READY';
    summary.exports=Object.keys(values);
    save();
    return {summary,values,checks};
  }catch(error){
    if(error instanceof HangTimeout||error instanceof LoginRequired||executionAborted()||
        !ctx.running()&&!ledger?.active?.pending)throw error;
    summary.status='BLOCKED';
    const reason=error instanceof Blocked?checkedError(error):'未能核实备样流程或业务回执';
    const sharedMiss=error instanceof SeedRequirement&&!ledger&&!chain.goal.isolated&&
      summary.evidence.some(e=>e.stage==='probe'&&e.rows===0&&
        (e.nodeId===seedKey(chain.goal)||e.nodeId==='S07.inspectionRecord.batch_no'));
    summary.blocked={nodeId:current,reason,screenshot,...(sharedMiss?{sharedMiss}:{})};
    update();
    throw new Blocked('前置 '+current+'：'+reason);
  }
}
