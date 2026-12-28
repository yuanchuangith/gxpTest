import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { Blocked, key, stepSchema, componentSchema, type UiStep, type Step, type TestCase } from '../types.js';
import { sampleCase, type Scenario } from './scenario.js';
import type { Settings } from '../config.js';

const recipe = z.object({
  action:key, entry:key, title:z.string(), flow:z.enum(['reissue','recordApply']),
  steps:z.array(stepSchema), matrix:z.array(key).min(1), submit:key, instance:key, settle:key
}).strict();
const map = z.object({
  scenario:key, page:key, action:key, menu:z.array(z.string()), controls:z.record(key,componentSchema),
  checks:z.array(key)
}).strict();

function load(folder:'cases'|'modules', p:Pick<Scenario,'scenario'>) {
  const name=p.scenario==='dms.reissue' ? 'dms/reissue' : 'rms/record-apply';
  return JSON.parse(readFileSync(new URL('../../'+folder+'/'+name+'.json',import.meta.url),'utf8'));
}
export function sampleMap(p:Pick<Scenario,'scenario'>) {
  const def=map.parse(load('modules',p));
  if(def.scenario!==p.scenario)throw new Blocked('业务地图与样板不符');
  return def;
}

export function sampleConfig(config:Settings,p?:Scenario):Settings {
  if(!p)return config;
  const out=structuredClone(config);
  const components=out.browser.components;
  for(const [name,defaults] of Object.entries(sampleMap(p).controls)) {
    components[name]={...defaults,...components[name]};
  }
  for(const [name,local] of Object.entries(config.calibrations?.[p.scenario]?.components??{})){
    components[name]={...components[name],...local};
  }
  return out;
}

// Recipes are shipped locally. No selector, action or script comes from the handoff.
export function sampleSteps(p:Scenario):TestCase {
  const r=recipe.parse(load('cases',p));
  if(sampleMap(p).action!==r.action) throw new Blocked('样板与发布动作不一致');
  const origin=p.scenario==='dms.reissue'?'reissueKey':'applyKey';
  const guards=[{component:origin,value:'{{sourceId}}'}];
  const steps:Step[]=[{action:'open',component:r.entry},...r.steps];
  const write=(component:string, receipt:UiStep['receipt'], ordinal?:number):UiStep=>
    ({action:'click',component,write:receipt==='submitted'?'submit':'save',guards,receipt,...(ordinal?{ordinal}:{})});
  if(p.scenario==='dms.reissue') {
    p.objects.forEach((entry,i)=>{
      const component=entry.kind==='document'?'addDocument':'addTemplate';
      steps.push({...write(component,'objects',i+1),action:'pickRecord',value:entry.code,version:entry.version});
    });
    p.distributions.forEach((unit,i)=>{
      const next=unit.next?'Y':'N';
      steps.push({action:'click',component:'addDistribution',guards},
        {action:'select',component:'nextDistribution',value:next},
        {action:'fill',component:'distributionCopies',value:String(unit.copies)},
        {action:'selectDepartment',component:'distributionDepartment',value:unit.department},
        {action:'assertValue',component:'nextDistribution',value:next},
        {action:'assertValue',component:'distributionCopies',value:String(unit.copies)},
        write('saveDistribution','distribution',i+1),
        {action:'assertRow',component:'distributionGrid',value:unit.department});
    });
  } else {
    steps.push({...write('addCombination','combination'),action:'pickRecord',value:p.group});
    p.members.forEach((row,i)=>{
      const purpose='{{batch}} '+row.code+' 打印验证';
      steps.push({action:'editRow',component:'recordGrid',value:row.code,version:row.version,guards},
        {action:'select',component:'recordRange',value:'all'},
        {action:'fill',component:'recordPurpose',value:purpose},
        {action:'fill',component:'recordCopies',value:String(row.copies)},
        {action:'select',component:'recordPaper',value:'dustfree'},
        {action:'assertValue',component:'recordRange',value:'all'},
        {action:'assertValue',component:'recordPaper',value:'dustfree'},
        {action:'assertValue',component:'recordPurpose',value:purpose},
        {action:'assertValue',component:'recordCopies',value:String(row.copies)},
        write('saveRecord','detail',i+1),
        {action:'assertRow',component:'recordGrid',value:row.code,version:row.version});
    });
  }
  for(const component of r.matrix) steps.push({action:'selectMember',component,value:'{{loginAccount}}',guards});
  const submit=write(r.submit,'submitted');
  submit.guards=[...guards,...r.matrix.map(component=>({component,value:'{{loginAccount}}'}))];
  steps.push(submit,{action:'capture',component:r.instance,saveAs:r.instance},
    {action:'workflow',flow:r.flow,instance:r.instance},{action:'db',check:r.settle});
  return {id:sampleCase(p),title:r.title,role:'drafter',actions:[r.action],steps};
}
