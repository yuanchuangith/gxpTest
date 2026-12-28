import type { Settings } from '../config.js';
import { Blocked, type TestCase, type UiStep } from '../types.js';

/** Compile only the packaged positive cases. Imported cases and saved runs
 * keep their original steps. A changed anchor must never move a write. */
export function planDirect(c:TestCase,cfg:Settings){
  const {steps,id}=c;
  if(steps.some(s=>s.action==='click'&&(s.receipt==='changeLaunch'||s.receipt==='directLaunch')))return;
  const at=(action:UiStep['action'],component:string)=>{
    const index=steps.findIndex(s=>s.action===action&&s.component===component);
    if(index<0)throw new Blocked('直发缺少固定步骤：'+id+' / '+component);
    return index;
  };
  const key={component:'fileCode',value:'{{newFileCode}}'};
  const start=(component:string,flow:'change'|'new'|'revision',prefix:string,guards:NonNullable<UiStep['guards']>,from?:number)=>{
    const i=at('click',component),[submit,instance,next]=steps.slice(i,i+3);
    if(submit.action!=='click'||submit.write!=='submit'||instance?.action!=='capture'||
       instance.component!=='submittedInstance'||instance.saveAs!==prefix+'Instance'||
       next?.action!=='workflow'||next.flow!==flow||next.instance!==instance.saveAs)
      throw new Blocked('发起与原单回执不匹配：'+id);
    const first=from??i;
    steps.splice(first,i-first+2,{...submit,flow,guards,saveAs:instance.saveAs,receipt:'directLaunch'});
  };
  switch(id){
    case 'T01':
    case 'T12':{
      const i=at('click','saveChange'),prefix=id==='T01'?'changeNew':'changeRevision';
      const [save,capture]=steps.slice(i,i+2);
      if(save.action!=='click'||save.write!=='save'||!save.guards?.length||capture?.action!=='capture'||
          capture.saveAs!==prefix+'RecordId'||at('click','submitChange')!==i+2)
        throw new Blocked('变更暂存与原单键不匹配：'+id);
      start('submitChange','change',prefix,save.guards,i);
      steps.splice(i,0,...cfg.extraFields.saveChange??[]);
      break;
    }
    case 'T06':{
      const first=at('click','saveNew'),submit=at('click','submitNew');
      const button=steps[submit],message=steps[submit+1];
      if(first>=submit||button.action!=='click'||button.write!=='submit'||message?.action!=='assertMessage'||!message.value)
        throw new Blocked('漏选拦截缺少独立提示或发起按钮');
      steps.splice(first,steps.length-first,
        ...cfg.extraFields.saveNew??[],
        {action:'assertValue',...key},{action:'assertEmpty',component:'allow_extend_edit'},
        {...button,guards:[key],rejection:{component:message.component,contains:[message.value],check:'newNotLaunched'}},
        {action:'assertValue',...key},{action:'assertVisible',component:'submitNew'});
      c.title='在新增页上传正文，验证漏选阻止发起';
      break;
    }
    case 'T07':
      steps.splice(at('click','saveNew'));
      c.title='主记录 N，甲 Y 乙 N，分别保存并核对两条明细';
      break;
    case 'T08':
      steps.splice(0,at('assertValue','fileCode'));
      c.title='在原编辑页核对受控主文件与显式 N';
      break;
    case 'T10':
      steps.splice(0,steps.length,{action:'assertValue',...key},{action:'preview',component:'previewMain',guards:[key]});
      break;
    case 'T09':
      start('submitNew','new','new',[key,{component:'allow_extend_edit',value:'N'}]);
      break;
    case 'T14':{
      const i=at('click','saveRevision'),end=at('assertValue','fileCode');
      if(end<=i)throw new Blocked('修订正文与同单回读顺序变化');
      steps.splice(i,end-i,...cfg.extraFields.saveRevision??[]);
      const first=at('click','saveChild'),save=steps[first],message=steps[first+1];
      if(save.action!=='click'||save.write!=='save'||message?.action!=='assertMessage'||!message.value)
        throw new Blocked('未识别原修订未升版拦截步骤');
      steps.splice(first,2,{...save,rejection:{component:message.component,check:'dms.b6.directRejected',contains:[message.value]}});
      c.title='核对乙 N→Y 的升版拦截，更新本行正文后在原页回读';
      break;
    }
    case 'T15':
      start('submitRevision','revision','revision',[key,{component:'allow_extend_edit',value:'N'}]);
      steps.unshift({action:'preview',component:'previewMain',guards:[key]});
      break;
  }
  for(const step of steps)if(step.action==='click'&&step.write==='save'&&!step.rejection&&
    ['saveChangeChild','saveChangeDetail','saveChild'].includes(step.component))step.receipt='savedRow';
}
