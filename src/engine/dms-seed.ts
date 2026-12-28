import type { Settings } from '../config.js';
import { pairCheck } from '../integrations/dms.js';
import { readDmsSeed } from '../integrations/dms-seed.js';
import { buildCases } from '../plans/index.js';
import { Blocked, type Step, type UiStep } from '../types.js';
import { isSeedPair, seedKey, type SeedGoal, type SeedRecipe } from './seed-contract.js';
import { planChange } from './change-launch.js';
import { planDirect } from './direct-launch.js';

const changeKeys=(phase:'New'|'Revision')=>['RecordId','Instance','DetailId'].map(s=>'change'+phase+s);
const formKeys=(phase:'new'|'revision')=>[phase+'RecordId',phase+'ChildYId',phase+'ChildNId'];
const documents=(phase:'new'|'revision')=>['','ChildY','ChildN'].flatMap(label=>
  ['DocumentId','Version','FileId','FileVerId'].map(k=>phase+label+k));
const source=[...changeKeys('New'),'newFileCode'];
const draft=[...source,...formKeys('new'),'newChildYCode','newChildNCode','newChildYType'];
const published=[...draft,'newInstance',...documents('new')];
const revisionChange=[...changeKeys('Revision'),'newFileCode','newDocumentId'];
const revisionDraft=[...revisionChange,...formKeys('revision'),'newChildYCode','newChildNCode','newChildYId','newChildNId'];

// All anchors are named real operations. A missing anchor must not extend
// the slice to include a negative submission or an unrelated write.
function anchor(steps:Step[],action:UiStep['action'],component:string){
  const index=steps.findIndex(s=>s.action===action&&s.component===component);
  if(index<0)throw new Blocked('固定用例缺少备样步骤：'+action+' / '+component);
  return index;
}

/** Reuse the validated positive operations in dms-full. A provider owns just
 * one transition; it never submits an ancestor or executes a negative test. */
export async function dmsSeedRecipe(goal:SeedGoal,cfg:Settings,legacy=false):Promise<SeedRecipe>{
  const fixed=await buildCases({suite:'dms-full',imports:[]});
  const {stage,variant}=goal;
  const template=variant==='template';
  const pair=isSeedPair(variant)?variant:undefined;
  const levelKey=pair&&pair+'Level';
  const level=levelKey&&cfg.vars[levelKey];
  const actions=new Set<string>();
  const edit=!legacy&&(stage==='S02'||stage==='S05'&&variant!=='change')?stage:undefined;
  const take=(id:string)=>{
    const c=fixed.find(c=>c.id===id);
    if(!c)throw new Blocked('缺少 DMS 备样用例：'+id);
    c.actions.forEach(code=>actions.add(code));
    if(!legacy){
      if(id==='T01')planChange(c,cfg);
      planDirect(c,cfg);
    }
    return c.steps;
  };
  const recipe=(title:string,steps:Step[],inputs:string[],outputs:string[],primary:string):SeedRecipe=>({
    cases:[{id:seedKey(goal),title,role:'drafter',actions:[...actions],steps}],
    ...(levelKey&&(!level?.trim()||level.trim()!==level||level.includes('{{')||level.startsWith('@'))
      ?{gaps:['缺少测试参数：'+levelKey]}:{}),
    inputs,outputs,primary,...(edit?{edit}:{}),read:ctx=>readDmsSeed(goal,ctx,!!edit)
  });
  const newDraft=pair?[...draft,'newChildNType']:draft;
  const newPublished=pair?[...published,'newChildNType']:published;
  const newEdit=[...source,'newChildYCode','newChildNCode','newChildYType',...pair?['newChildNType']:[]];
  const revisionEdit=[...revisionChange,'newChildYCode','newChildNCode','newChildYId','newChildNId'];
  const configureChildren=(steps:Step[],kind:string,grade:string)=>{
    if(!template&&!pair)return;
    const types=steps.filter((s):s is UiStep=>(s.action==='select'||s.action==='assertValue')&&s.component===kind);
    const levels=steps.filter((s):s is UiStep=>s.action==='select'&&s.component===grade);
    if(types.length!==2||levels.length!==2||types.some(s=>s.value!=='pageRecord'))
      throw new Blocked('未识别甲乙两行记录类型或等级：'+kind);
    if(pair){
      for(const s of types)s.value=pair;
      for(const s of levels)s.value='{{'+levelKey+'}}';
    }else{
      types[0].value='templateRecord';
      if(cfg.vars.templateLevel?.trim())levels[0].value='{{templateLevel}}';
      else steps.splice(steps.indexOf(levels[0]),1);
    }
  };
  if(stage==='S01'){
    const steps=take('T01');
    for(const step of steps)if(step.action==='fill'&&['changeFileCode','changeChildCode'].includes(step.component))
      step.value='UAT-'+step.value;
    configureChildren(steps,'changeChildType','changeChildLevel');
    if(legacy)planChange(fixed.find(c=>c.id==='T01')!,cfg);
    return recipe('办结受控新增变更并核对两条待选来源',steps,[],source,'changeNewDetailId');
  }
  if(stage==='S02'){
    const save=take('T06'),children=take('T07');
    configureChildren(children,'childType','childLevel');
    const steps:Step[]=[...take('T02'),...take('T03'),
      {action:'select',component:'RiskLevel',value:'{{pageLevel}}'},
      ...save.slice(0,anchor(save,'click','submitNew')),...children];
    if(edit)return recipe('录入文件新增，保存甲 Y、乙 N 明细并保留原编辑页',steps,source,newEdit,'changeNewDetailId');
    for(const s of steps)if(s.action==='db'&&s.check==='newDraft')
      s.check=pair?pairCheck(pair,'draft'):template?'seedTemplateDraft':s.check;
    return recipe('暂存并重开主件 N、甲 Y、乙 N 的文件新增',steps,source,newDraft,'newRecordId');
  }
  if(stage==='S05'){
    const change=take('T12');
    const open=anchor(change,'open','documentreversion');
    if(variant==='change')
      return recipe('只办结指定生效版本的修订变更',change.slice(0,open),published,revisionChange,'changeRevisionDetailId');
    const inspect=take('T13');
    // B6 needs an unmodified pair. Do not make the N → Y change until S06.
    const steps:Step[]=[...change.slice(open),...inspect.slice(0,anchor(inspect,'select','childEdit')),
      {action:'click',component:'closeChild'}];
    if(edit)return recipe('选入本批修订变更，保留甲 Y、乙 N 未修改的原编辑页',steps,
      [...published,...changeKeys('Revision')],revisionEdit,'changeRevisionDetailId');
    const save=take('T14');
    steps.push(...save.slice(anchor(save,'click','saveRevision'),anchor(save,'capture','recordId')+1));
    return recipe('选入本批修订变更，暂存未改动的甲 Y、乙 N',steps,
      [...published,...changeKeys('Revision')],revisionDraft,'revisionRecordId');
  }
  if(!['S03','S04','S06'].includes(stage))throw new Blocked('未登记的 DMS 备样阶段：'+stage);
  const revision=stage==='S06';
  const flow=revision?'revision':'new';
  const instance=flow+'Instance',record=flow+'RecordId';
  const qa=flow+'QaTaskId',returned=flow+'ReturnedTaskId',resubmitted=flow+'ResubmittedTaskId';
  const current=revision?revisionDraft:newDraft;
  const active=[...current,instance,qa];
  const submit=take(revision?'T15':'T09');
  const button=revision?'submitRevision':'submitNew';
  if(variant==='returned'){
    return recipe('仅退回已核实的 QA 待办',[
      {action:'workflow',flow,instance,returnAt:'qaReviewer',taskFrom:qa}
    ],active,[...active,returned],returned);
  }
  if(variant==='resubmitted'){
    const key='{{'+record+'}}',id='{{'+instance+'}}',task='{{'+returned+'}}';
    const guards=[{component:'recordId',value:key},{component:'taskId',value:task},{component:'taskInstance',value:id}];
    const steps:Step[]=[
      {action:'open',component:'returnedList'},{action:'selectRow',component:'returnedTable',value:key},
      {action:'click',component:'returnedOpen'},...guards.map(g=>({action:'assertValue' as const,...g})),
      {action:'assertValue',component:'fileCode',value:'{{newFileCode}}'},
      {action:'assertValue',component:'allow_extend_edit',value:'N'},
      ...revision?[]:take('T10'),
      {action:'click',component:button,write:'submit',guards},
      {action:'assertValue',component:'submittedInstance',value:id},
      {action:'workflow',flow,instance,stopAt:'qaReviewer',saveAs:resubmitted}
    ];
    return recipe('按退回任务重开原单并重提至新 QA 待办',steps,
      [...active,returned],[...active,returned,resubmitted],resubmitted);
  }
  if(stage==='S04'||revision&&!variant){
    const finish=take(revision?'T16':'T11');
    for(const s of finish)if(s.action==='db'&&s.check==='newEffective')
      s.check=pair?pairCheck(pair,'effective'):template?'seedTemplateEffective':s.check;
    const inputs=revision?[...active,...documents('new').filter(k=>k!=='newDocumentId')]:active;
    return recipe('从原 QA 待办继续至正式生效并核实主子版本',[
      {action:'workflow',flow,instance,taskFrom:qa},...finish
    ],inputs,revision?[...current,instance,...documents('revision')]:newPublished,flow+'DocumentId');
  }
  const steps:Step[]=[];
  if(revision){
    const save=take('T14');
    // The reopen of T14 normally checks Y after an upgrade. Stop before
    // that row and inspect the original N with T13 first.
    steps.push(...save.slice(legacy?anchor(save,'open','draftList'):anchor(save,'assertValue','fileCode'),
      anchor(save,'selectRow','revisionFormList')),...take('T13'),
      ...save.slice(anchor(save,'upload','childUpload')));
  }else{
    steps.push(...take('T08'));
    if(pair){
      actions.add('CdeJBste');
      for(const side of ['Y','N']){
        const code='{{newChild'+side+'Code}}';
        steps.push({action:'selectRow',component:'formList',value:code},
          {action:'click',component:'editChild'},
          {action:'assertValue',component:'childCode',value:code},
          {action:'assertValue',component:'childName',value:'{{batch}}-子记录'+side},
          {action:'assertValue',component:'childType',value:pair},
          {action:'assertValue',component:'childLevel',value:'{{'+levelKey+'}}'},
          {action:'assertValue',component:'childEdit',value:side},
          {action:'click',component:'closeChild'});
      }
    }
    steps.push(...take('T10'));
  }
  steps.push(...submit.slice(0,legacy?anchor(submit,'capture','submittedInstance')+1:anchor(submit,'click',button)+1),
    {action:'workflow',flow,instance,stopAt:'qaReviewer',saveAs:qa});
  return legacy?recipe('按本批草稿发起，核实 QA 待办后停留',steps,current,active,qa):
    recipe('从原编辑页发起，核实 QA 待办后停留',steps,revision?revisionEdit:newEdit,active,qa);
}
