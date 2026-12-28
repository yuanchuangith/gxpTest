import type { Settings } from '../config.js';
import { checkRmsSeed, readRmsSeed } from '../integrations/rms-seed.js';
import { pageContainer } from '../map/learning.js';
import { sampleMap } from '../plans/samples.js';
import { Blocked, type Step, type UiStep } from '../types.js';
import { isSeedPair, seedKey, type SeedGoal, type SeedRecipe } from './seed-contract.js';

const sides=['Y','N'] as const;
const published=['newDocumentId','newFileCode','newChildYType',...sides.flatMap(side=>
  ['DocumentId','Code','Version','FileId','FileVerId'].map(key=>'newChild'+side+key))];
const source=sides.flatMap(side=>['DocumentId','DocumentFileId','DocumentFileVersionId','Id','Code','Version','Type','FileId','FileVersionId']
  .map(key=>'rmsSource'+side+key));
const detail=(name:string)=>sides.flatMap(side=>['Id','FileId','FileVersionId'].map(key=>name+side+key));
const combination=[...source,'groupId','groupName',...detail('rmsGroup')];
const application=['recordId',...detail('recordDetail')];

// Only these controls have a published component key. A workflow container
// is not a submit button; neither a write nor its receipt is inferred.
function controls(config:Settings,steps:Step[]){
  if(!steps.length)return [];
  const local=config.browser.components;
  const sample=sampleMap({scenario:'rms.record-apply'});
  if(sample.page!=='recordApply'||sample.action!=='M7eIkGdT')throw new Blocked('记录申请样板入口或动作与备样流程不一致');
  const key=(page:string,id:string)=>({scope:pageContainer(page),
    selector:'[data-component-key="'+id+'"],[controlid="'+id+'"]'});
  const defaults:typeof local={
    combinationGrid:key('zuhejilupeizhiweihu','recordinfoTable'),
    recordGrid:key('dayinshenqing','FormTables_tq5v8vydte6'),
    recordCopies:key('dayinshenqing_jiluwenjian','ApplyCopies'),
    recordPaper:key('dayinshenqing_jiluwenjian','PaperSize')
  };
  const missing=new Set<string>();
  for(const step of steps){
    if(step.action==='workflow'||step.action==='open'||step.action==='db')continue;
    const name=step.component;
    if(defaults[name]||sample.controls[name]){
      const published=local[name]?.selector?undefined:defaults[name];
      local[name]={...sample.controls[name],...published,...local[name]};
    }
    const spec=local[name];
    if(!spec?.selector?.trim())missing.add(name);
    if(step.action==='pickRecord'&&!spec?.picker?.dialog)missing.add(name+'.picker.dialog');
  }
  return missing.size?['待标定 RMS 备样控件：'+[...missing].join('、')]:[];
}

const applyGuard=[{component:'applyKey',value:'{{recordId}}'}];
const groupGuard=[{component:'combinationKey',value:'{{groupId}}'},
  {component:'combinationName',value:'{{batch}}-组合'}];
function pick(group:boolean,side:'Y'|'N'):UiStep[]{
  const item={value:'{{rmsSource'+side+'Code}}',version:'{{rmsSource'+side+'Version}}'};
  return [
    {action:'pickRecord',component:group?'addCombinationMember':'addRecord',...item,
      guards:group?groupGuard:applyGuard,write:'save'},
    {action:'assertRow',component:group?'combinationGrid':'recordGrid',...item}
  ];
}

function edit(side:'Y'|'N',legacy:boolean):Step[]{
  const id='recordDetail'+side+'Id';
  const row={component:'recordGrid',value:'{{rmsSource'+side+'Code}}',version:'{{rmsSource'+side+'Version}}'};
  const purpose='{{batch}} {{rmsSource'+side+'Code}} 打印验证',copies=side==='Y'?'1':'2';
  // rmsSelected already bound both row IDs via Look. A new identifier
  // captured after opening a different row must conflict before any edit.
  return [
    {action:'editRow',...row,guards:applyGuard},
    {action:'capture',component:'recordDetailKey',saveAs:id},
    {action:'select',component:'recordRange',value:'all'},
    {action:'fill',component:'recordPurpose',value:purpose},
    {action:'fill',component:'recordCopies',value:copies},
    {action:'select',component:'recordPaper',value:'dustfree'},
    {action:'assertValue',component:'recordRange',value:'all'},
    {action:'assertValue',component:'recordPaper',value:'dustfree'},
    {action:'assertValue',component:'recordCopies',value:copies},
    {action:'assertValue',component:'recordPurpose',value:purpose},
    {action:'click',component:'saveRecord',write:'save',...(!legacy?{receipt:'savedRow' as const}:{}),guards:[
      {component:'recordDetailKey',value:'{{'+id+'}}'},{component:'recordPurpose',value:purpose}]},
    {action:'assertRow',...row},
    ...legacy?[{action:'db' as const,check:side==='Y'?'rmsSavedY':'rmsDraft'}]:[]
  ];
}

/** These recipes prepare two verified members. A legacy SQL NULL needed
 * by a three-state acceptance check must come from separate evidence. */
export async function rmsSeedRecipe(goal:SeedGoal,config:Settings,legacy=false):Promise<SeedRecipe>{
  const {stage,variant}=goal;
  const combo=variant==='combo';
  const recipe=(title:string,steps:Step[],actions:string[],inputs:string[],outputs:string[],primary:string):SeedRecipe=>({
    cases:steps.length?[{id:seedKey(goal),title,role:'drafter',steps,actions}]:[],
    inputs,outputs,primary,gaps:controls(config,steps),
    ...(!legacy&&stage==='S08'?{edit:'S08' as const}:{}),
    read:ctx=>readRmsSeed(goal,ctx,legacy),
    check:(look,name,values)=>checkRmsSeed(goal,{look,config,values,mode:'verify',
      loginAccount:values.loginAccount,batch:values.batch,orgId:config.look.orgId},name)
  });
  if(stage==='S07'&&!combo){
    const inputs=isSeedPair(variant)?[...published,'newChildNType']:published;
    return recipe('核实 DMS 已生效来源及 RMS 记录类型',[],[],inputs,source,'rmsSourceYId');
  }
  if(stage==='S07')return recipe('新建本批独立组合并核对原始版本和副本',[
    {action:'open',component:'zuhejilupeizhiweihu'},
    {action:'assertEmpty',component:'combinationName'},
    {action:'capture',component:'combinationKey',saveAs:'groupId'},
    {action:'db',check:'rmsGroupEmpty'},
    {action:'fill',component:'combinationName',value:'{{batch}}-组合'},
    {action:'capture',component:'combinationName',saveAs:'groupName'},
    ...pick(true,'Y'),...pick(true,'N'),
    {action:'click',component:'saveCombination',write:'save',guards:groupGuard}
  ],['asL9Q6vH'],source,combination,'groupId');
  const inputs=combo?combination:source;
  const draft=[...inputs,...application];
  if(stage==='S08'){
    const selections:UiStep[]=combo?[{action:'pickRecord',component:'addCombination',value:'{{groupId}}',
      recordName:'{{groupName}}',guards:applyGuard,write:'save'}]:[...pick(false,'Y'),...pick(false,'N')];
    return recipe('仅保存本批记录申请的两条明细，不发起',[
      {action:'open',component:'recordApply'},
      {action:'capture',component:'applyKey',saveAs:'recordId'},
      {action:'db',check:'rmsApplyEmpty'},
      ...selections,{action:'db',check:'rmsSelected'},
      ...edit('Y',legacy),...edit('N',legacy)
    ],['M7eIkGdT','t1XGYIgM','F6mCh4SY'],inputs,draft,'recordId');
  }
  if(stage==='S09')return recipe('按原申请主键发起并核对获准审批节点、办结回执及可见明细',[
    {action:'assertValue',component:'applyKey',value:'{{recordId}}'},
    {action:'db',check:legacy?'rmsDraft':'rmsUnsubmitted'},
    ...legacy?[
      {action:'click',component:'submitRecordApply',write:'submit',guards:applyGuard},
      {action:'capture',component:'applyInstance',saveAs:'applyInstance'},
      {action:'db',check:'rmsSubmitted'}
    ] as Step[]:[{action:'click',component:'submitRecordApply',write:'submit',guards:applyGuard,
      receipt:'recordLaunch',flow:'recordApply',saveAs:'applyInstance'} as UiStep],
    {action:'workflow',flow:'recordApply',instance:'applyInstance'}
  ],['M7eIkGdT'],draft,[...draft,'applyInstance','recordInstance',...variant==='template'?['recordSeedBatch']:[]],'recordInstance');
  throw new Blocked('未登记的 RMS 备样阶段：'+stage);
}
