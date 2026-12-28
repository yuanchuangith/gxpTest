import type { Locator } from 'playwright';
import { maskedFields } from '../adapters/dom.js';
import { pageContainer } from '../map/learning.js';
import { Blocked, type UiStep } from '../types.js';
import { redact } from './telemetry.js';

export const fieldErrors='.ant-form-item-explain-error,.ant-form-item-has-error .ant-form-item-explain';
export const changeForm=pageContainer('wenjianbiangengliucheng');
export function launchForm(step?:UiStep){
  if(step?.receipt==='changeLaunch')return changeForm;
  if(step?.receipt==='recordLaunch')return pageContainer('dayinshenqing');
  if(step?.receipt==='directLaunch')
    return step.flow==='change'?changeForm:pageContainer(step.flow==='revision'?'documentreversion':'newdocument');
}

/** Inspect the owner of the actual submit button. The change page has
 * several sibling Ant forms, including the independently rendered matrix.
 * Only return labels and validation messages, never input values. */
export async function assertSubmitReady(button:Locator,timeout:number,step?:UiStep){
  const issues=await button.evaluate(async (target,{masked,change,errors,grace,owner})=>{
    const dialog='[role=dialog],.ant-modal-content,.ant-drawer-content,.layui-layer';
    const form=owner?target.closest(owner):null;
    if(owner&&!form)return ['发起按钮不在原编辑页'];
    const root=form??target.closest(dialog)??target.closest(change)??target.closest('form,.ant-form,[role=form]')??
      target.closest('[class^="pageContainer_"],[class*=" pageContainer_"]');
    if(!root)return [];
    const visible=(el:Element)=>!!el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden'&&
      !el.closest('[aria-hidden=true]')&&el.closest(dialog)===root.closest(dialog);
    const itemOf=(el:Element)=>el.closest('.ant-form-item,.inbiz-decorator-container')??el;
    const caption=(item:Element)=>item.querySelector('label')?.textContent?.trim().replace(/^[*＊]\s*|[：:]$/g,'')||
      item.getAttribute('aria-label')||item.getAttribute('name')||'未命名字段';
    const invalid=()=>{
      const messages=new Set<string>();
      const seen=new Set<Element>();
      for(const error of root.querySelectorAll<HTMLElement>(errors)){
        if(!visible(error)||!error.innerText.trim())continue;
        messages.add(error.innerText.trim());
        seen.add(itemOf(error));
      }
      for(const mark of root.querySelectorAll('.ant-form-item-required,[required],[aria-required=true],[aria-invalid=true]')){
        const item=itemOf(mark);
        if(seen.has(item)||!visible(item)||mark.matches(masked)||item.querySelector(masked))continue;
        if(mark.matches('[aria-invalid=true]')&&visible(mark)){
          messages.add(caption(item)+'：校验未通过');
          continue;
        }
        const field=mark.matches('.ant-form-item-required')?item:mark;
        const choice=field.closest('.inbiz-EformMemberSelect')??field.closest('.ant-select')??
          field.querySelector('.inbiz-EformMemberSelect,.ant-select');
        if(choice&&visible(choice)){
          if(choice.matches('.ant-select-disabled,[aria-disabled=true]')||
            [...choice.querySelectorAll('.ant-select-selection-item,.inbiz-MemberSelectTag,'+
              '.inbiz-EformMemberSelect-inlineTag,.inbiz-EformMemberSelect-multiple-member')].some(visible))continue;
          if(choice.querySelector('.ant-select-selection-placeholder,.ant-select-selection-search-input'))
            messages.add(caption(item)+'：必填');
          continue;
        }
        const input='input:not([type=hidden],[type=button],[type=submit]),textarea,select';
        const controls=(field.matches(input)?[field]:[...field.querySelectorAll(input)])
          .filter((el):el is HTMLInputElement=>visible(el)&&!el.matches(':disabled,[aria-disabled=true]'));
        if(!controls.length)continue;
        const group=controls.every(el=>el.matches('[type=radio],[type=checkbox]'));
        if(group?!controls.some(el=>el.checked||el.matches('[type=radio]:valid[required]')):
          controls.some(el=>!el.value.trim()))messages.add(caption(item)+'：必填');
      }
      return [...messages];
    };
    // Ant removes the old error just after the asynchronously loaded tag.
    let result=invalid();
    const deadline=performance.now()+grace;
    while(result.length&&performance.now()<deadline&&root.isConnected){
      await new Promise(resolve=>setTimeout(resolve,40));
      result=invalid();
    }
    return result;
  },{masked:maskedFields,change:changeForm,errors:fieldErrors,grace:Math.min(350,timeout),owner:launchForm(step)});
  if(issues.length)throw new Blocked('发起前校验未通过，未点击发起：'+issues.map(redact).join('；'));
}
