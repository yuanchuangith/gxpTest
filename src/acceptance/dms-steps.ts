import { readFile } from 'node:fs/promises';
import { Blocked, caseSchema, type Step, type TestCase, type UiStep } from '../types.js';
import { options } from './dms-b.js';

const guard = (component:string,value:string) => [{component,value}];
const draft = guard('recordId','{{newRecordId}}');

function child(ordinal:1|2,fill:boolean):UiStep[] {
  const key=ordinal===1?'a4First':'a4Second';
  const code='{{'+key+'Code}}', name='{{'+key+'Name}}';
  const guards=[...guard('childCode',code),...guard('childName',name)];
  const steps:UiStep[]=[
    {action:'selectRow',component:'formList',value:code,ordinal},
    {action:'click',component:'editChild'},
    {action:'assertValue',component:'childName',value:name},
    {action:'assertValue',component:'childCode',value:code},
    {action:'assertValue',component:'childType',value:'pageRecord'},
    {action:'assertValue',component:'childLevel',value:'A'},
    {action:'assertEmpty',component:'childEdit'}
  ];
  if (fill) {
    steps.push({action:'select',component:'childEdit',value:'Y'},
      {action:'assertValue',component:'childEdit',value:'Y'});
  } else {
    steps.push({action:'upload',component:'childUpload',write:'upload',guards,
      value:ordinal===1?'{{childYFile}}':'{{childNFile}}'},
      {action:'assertEmpty',component:'childEdit'});
  }
  return [...steps,{action:'click',component:'saveChild',write:'save',guards},
    {action:'assertMessage',component:'formList',value:name}];
}

function reject(first:boolean,draftTests:boolean):Step[] {
  const side=first?'a4First':'a4Second';
  const guards=draftTests?draft:guard('fileCode','{{newFileCode}}');
  const owner:UiStep={action:'assertValue',...guards[0]};
  const check=draftTests?(first?'dms.a4.bothRejected':'dms.a4.secondRejected')
    :(first?'dms.a4.directFirstRejected':'dms.a4.directSecondRejected');
  return [
    owner,
    {action:'assertValue',component:'allow_extend_edit',value:'N'},
    {action:'assertVisible',component:'submitNew'},
    {action:'click',component:'submitNew',write:'submit',guards,
      rejection:{component:'validationMessage',contains:['选择是否允许扩展编辑','{{'+side+'Name}}','{{'+side+'Code}}'],
        check}},
    {...owner},
    {action:'assertVisible',component:'submitNew'}
  ];
}

// Derive only the two setup operations. T03–T08 select pageRecord or fill both rows;
// T09 submits the document and must never be a dependency of this negative case.
export async function dmsSteps(draftTests=false) {
  const url=new URL('../../cases/workflow/dms-full.json',import.meta.url);
  const fixed=caseSchema.array().parse(JSON.parse(await readFile(url,'utf8')));
  const pick=(id:string)=>structuredClone(fixed.find(c=>c.id===id)!);
  const setup=pick('T01');
  setup.title='为 A4 新建变更：受控主件预挂两条 A 级页记录并办结变更';
  for (const step of setup.steps) {
    if (step.action==='fill' && (step.component==='changeFileCode'||step.component==='changeChildCode'))
      step.value='UAT-'+step.value;
    if (step.action==='select' && step.component==='changeChildLevel') step.value='A';
  }
  const source:TestCase={
    id:'A4.source',title:'锁定同账号未占用的待执行变更和两条来源行',role:'drafter',
    actions:['AggCsXzX','FuVIZrQG'],dependsOn:['T01'],steps:[{action:'db',check:'dms.a4.source'}]
  };
  const load=pick('T02');
  load.dependsOn=[source.id];
  const negative:TestCase={
    id:'A4.children',title:'主件否：双空、仅乙空分别发起，核对两次拦截后停止',role:'drafter',
    actions:['UnhVyDLx','aI0sWVQt','P8SLZAeQ','CdeJBste','T59xSe8b'],dependsOn:['T02'],
    steps:[
      {action:'select',component:'FormType',value:'documentRecord'},
      {action:'assertValue',component:'FormType',value:'documentRecord'},
      {action:'assertValue',component:'RiskLevel',value:'B'},
      {action:'assertEmpty',component:'allow_extend_edit'},
      {action:'select',component:'allow_extend_edit',value:'N'},
      {action:'assertValue',component:'allow_extend_edit',value:'N'},
      {action:'upload',component:'mainUpload',value:'{{mainFile}}',write:'upload',
        guards:guard('fileCode','{{newFileCode}}')},
      ...child(1,false), ...child(2,false),
      ...draftTests?[
        {action:'click',component:'saveNew',write:'save',guards:guard('fileCode','{{newFileCode}}')},
        {action:'capture',component:'recordId',saveAs:'newRecordId'},
        {action:'db',check:'dms.a4.bothBlank'}
      ] satisfies Step[]:[],
      ...reject(true,draftTests),
      ...child(1,true),
      ...draftTests?[
        {action:'click',component:'saveNew',write:'save',guards:draft},
        {action:'db',check:'dms.a4.onlySecond'}
      ] satisfies Step[]:[],
      ...reject(false,draftTests)
    ]
  };
  // Only reuse the post-save, read-only portion. Upgrading the other child
  // (B6) and actually returning a task (T15) are separate business operations.
  const reopen:Step[]=[];
  if(draftTests){
    const t14=pick('T14');
    const begin=t14.steps.findIndex(s=>s.action==='open'&&s.component==='draftList');
    if(begin<0||t14.steps.slice(begin).some(s=>s.action==='workflow'||s.action==='db'||s.write))
      throw new Blocked('原修订重开步骤不再是只读路径');
    reopen.push(...t14.steps.slice(begin));
  }
  const released=pick('T16');
  released.dependsOn=[];
  released.steps.unshift({action:'db',check:'dms.b7.originals'});
  const request:TestCase={
    id:'B1.1.request',role:'drafter',title:'读取记录申请信息新增完整下拉列表并取消',actions:['wfMprIEx'],
    steps:[
      {action:'open',component:'recordApplicationInfo'},
      {action:'assertVisible',component:'recordInfoAdd'},
      {action:'click',component:'recordInfoAdd'},
      {action:'assertVisible',component:'recordApplicationType'},
      {action:'assertChoices',component:'recordApplicationType',choices:options.map(([value,label])=>({value,label}))},
      {action:'click',component:'recordInfoCancel'},
      {action:'assertHidden',component:'recordApplicationType'}
    ]
  };
  const lineage:TestCase={
    id:'B4.lineage',role:'drafter',title:'逐行核对原件、变更、修订三份只读来源',actions:['AggCsXzX','FuVIZrQG','cmhMQ2ss'],
    steps:[{action:'db',check:'dms.b4.lineage'}]
  };
  const sameSource:TestCase={
    id:'B5.reopen',role:'drafter',title:'按修订草稿主键重开核对甲乙和旧版',actions:['VNki5Sut','cmhMQ2ss','CdeJBste','illYsfrL'],
    steps:[{action:'db',check:'dms.b5.reopen'},...reopen,{action:'db',check:'dms.b5.unchanged'}]
  };
  return {
    'A4.children':[setup,source,load,negative],
    'B1.1.request':[request],
    'B2.switch':['T01','T02','T03','T04'].map(pick),
    'B4.lineage':[lineage],
    'B5.reopen':[sameSource],
    'B7.released':[released]
  };
}
