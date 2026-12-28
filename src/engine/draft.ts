import type { BrowserDriver } from '../browser/index.js';
import { navigatePage } from '../browser/navigation.js';
import type { Settings } from '../config.js';
import { Blocked, type UiStep } from '../types.js';

type DraftDriver = Pick<BrowserDriver,'visiblePages'|'inspect'|'execute'|'executeBatch'>;

// A bounded preview of T01. No user-provided selectors, arbitrary steps, uploads or saves.
export async function prepareChangeDraft(driver:DraftDriver, batch:string,config?:Settings){
  const start=performance.now();
  const role='drafter';
  const pages=await driver.visiblePages(role);
  const has=(key:string)=>pages.some(p=>p.split('--')[0]==='pageContainer_'+key);
  const detail=has('xinzengwenjianbiangeng');
  const parent=has('wenjianbiangengliucheng');
  if(detail&&!parent)throw new Blocked('请从空白的变更申请打开新增明细');
  if(has('newdocument')||has('documentreversion'))
    throw new Blocked('已有文件草稿打开。请保留当前工作并回到工作台，再试填变更。');

  const fields:string[]=[];
  let fillMs=0,verifyMs=0,locateMs=0;
  const fill=async (values:Record<string,string>)=>{
    const steps:UiStep[]=Object.entries(values).map(([component,value])=>({action:'fill',component,value}));
    const run=await driver.executeBatch(role,steps,{emptyOnly:false});
    if(run.count!==steps.length)throw new Blocked('试填的字段不完整');
    fields.push(...Object.keys(values));
    fillMs+=run.fillMs;
    verifyMs+=run.verifyMs;
    locateMs+=run.ms-run.fillMs-run.verifyMs;
  };
  const click=(component:string)=>driver.execute(role,{action:'click',component});
  if(!parent&&config){
    await navigatePage(driver,config,role,'wenjianbiangengliucheng',{module:'dms'});
  }else if(!parent){
    if(has('workbench'))await click('fileMenu');
    await click('openChange');
  }
  if(!detail){
    const reason=batch+'-新增';
    await fill({changeTitle:reason});
    await driver.execute(role,{action:'click',component:'addChangeDetail',
      guards:[{component:'changeTitle',value:reason}]});
  } else {
    await driver.inspect(role,'changeTitle');
  }
  await driver.execute(role,{action:'assertValue',component:'changeType',value:'fileAddition'});
  await fill({changeFileName:batch+'-主记录',changeEnglishName:batch+'-Main',changeContent:batch+'-文件新增测试'});
  const totalMs=Math.round(performance.now()-start);
  return {status:'UNSAVED',batch,fields,
    timings:{navigationAndChecksMs:Math.max(0,totalMs-fillMs-verifyMs-locateMs),
      locateMs:Math.max(0,locateMs),fillMs,verifyMs,totalMs}};
}
