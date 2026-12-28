import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import type { Frame, Locator, Page } from 'playwright';
import { executionAborted } from '../storage/diagnostics.js';
import { Blocked, type BrowserOptions, type UiStep } from '../types.js';
import { accountKey, assertAccountAllowed, filterAllowedAccounts, type AccountPolicy } from '../config.js';
import { one, quoted } from './dom.js';
import { confirmAudit, defaultDualSignAccounts, readAudit, type AuditState } from './native-ui.js';
import { watchReceipt, type ReceiptWatch } from '../browser/receipt.js';

type Control=BrowserOptions['components'][string];
type Verify=()=>Promise<void>;
const common=(file:string):Record<string,string>=>JSON.parse(readFileSync(
  new URL('../../modules/common/'+file+'.json',import.meta.url),'utf8'));
const member=common('member-picker'),department=common('department-tree'),table=common('editable-table');
const escape=(s:string)=>s.replace(/[.*+?^$()|[\]\\]/g,'\\$&');
const exact=(s:string)=>new RegExp('^\\s*'+escape(s)+'\\s*$');
const account=(s:string)=>new RegExp('^\\s*(?:'+escape(s)+'|[^()（）,，;；\\n]*[（(]'+escape(s)+
  '[）)]|[^()（）,，;；\\n]*(?:\\(主\\))?/'+escape(s)+')(?:\\s*\\(主\\))?\\s*$');
const visible={visible:true};
const modals='.ant-modal:visible,.layui-layer:visible,[role=dialog]:visible:not(:has(.ant-modal))';

async function settle(probe:()=>Promise<boolean>,timeout:number,reason:string) {
  const until=Date.now()+timeout;
  let delay=15;
  do{
    if(await probe())return;
    await wait(Math.max(0,Math.min(delay,until-Date.now())));
    delay=Math.min(60,delay*2);
  }while(Date.now()<until);
  throw new Blocked(reason);
}
function dialog(frame:Frame,title:string) {
  return frame.locator(modals).filter({has:frame.getByText(title,{exact:true}).filter(visible)});
}
function button(root:Locator,label:string){
  return root.locator('button,[role=button],a.layui-layer-btn0').filter(visible)
    .filter({hasText:new RegExp('^\\s*'+label.split('').map(escape).join('\\s*')+'\\s*$')});
}
async function search(panel:Locator,keyword:string,spec:Control,timeout:number) {
  const field=panel.locator(spec.picker?.search??
    'input[type=search],input[placeholder*="搜索"],input[placeholder*="查找"],input[placeholder*="关键字"]').filter(visible);
  if(spec.picker?.search||await field.count()){
    const input=await one(field,'搜索框',timeout);
    await input.fill(keyword);await input.press('Enter');
  }
  const busy=panel.locator('.ant-spin-spinning,[aria-busy=true]').filter(visible);
  await busy.first().waitFor({state:'hidden',timeout});
}
async function choosePosition(panel:Locator,id:string,timeout:number) {
  await one(panel,'职位选择',timeout);
  const owner=panel.getByText(account(id)).filter(visible);
  const main=panel.locator('label,[role=option],tbody tr,.ant-tree-node-content-wrapper').filter(visible)
    .filter({hasText:new RegExp(escape(member.mainSuffix)+'\\s*$')});
  if(await owner.count()!==1)throw new Blocked('职位选择与当前账号不符');
  const choice=await one(main,'当前账号主职',timeout);
  const radio=choice.locator('input[type=radio]');
  if(await radio.count())await radio.check();else await choice.click();
  await (await one(button(panel,member.confirm),'主职确认',timeout)).click();
  await panel.waitFor({state:'hidden',timeout});
}

export async function identityText(frame:Frame,target:Locator,spec:Control){
  const result=spec.valueSelector?frame.locator(spec.valueSelector):target;
  return result.evaluate(el=>{
    if(el.matches('.inbiz-EformMemberSelect')&&el.querySelector('.ant-select input[role=combobox]')){
      // In multi-select the search field stays empty after selection. Read
      // the tags, never a search string, placeholder or popup candidate.
      const tags=[...el.querySelectorAll<HTMLElement>('.inbiz-MemberSelectTag,.inbiz-EformMemberSelect-inlineTag,'+
        '.inbiz-EformMemberSelect-multiple-member')].filter(n=>n.getClientRects().length);
      if(tags.length)return tags.map(t=>t.innerText.trim()).join(';');
      if(!el.getAttribute('data-value')&&!el.querySelector('.ant-select-selection-item')&&
         el.querySelector('.ant-select-selection-placeholder'))return '';
    }
    const node=el as HTMLInputElement;
    const text=el.matches('input,select,textarea')?node.value:node.innerText;
    return (el.getAttribute('data-value')??text??'').trim();
  });
}
export async function assertMember(frame:Frame,target:Locator,spec:Control,id:string){
  if(!account(id).test(await identityText(frame,target,spec)))throw new Blocked('审批矩阵账号发生变化');
}

export function memberPresent(current:string){
  return !!current.trim()&&!/^(请选择|选择人员|请选择人员)$/.test(current.trim());
}
export function alreadySelected(current:string,id:string,component?:string){
  if(!memberPresent(current))return false;
  if(account(id).test(current))return true;
  throw new Blocked('审批矩阵已有其他选人，不覆盖'+(component?'：'+component:''));
}

/** The GXP member dropdown searches from its owning combobox. Enter in
 * tags mode can commit arbitrary text, so only click an exact result. */
async function pickInlineMember(frame:Frame,target:Locator,input:Locator,id:string,timeout:number,verify:Verify){
  const open=frame.locator('.ant-select-dropdown:visible');
  if(await open.count()||await input.inputValue())throw new Blocked('成员选择器已展开或已有搜索内容，不覆盖');
  const selector=await one(target.locator('.ant-select-selector:visible'),'审批成员搜索框',timeout);
  await verify();
  await selector.click();
  await input.fill(id);
  const panel=await one(open,'审批成员列表',timeout);
  const candidates=panel.locator('.inbiz-EformMemberSelect-DropdownItem:visible');
  const matches=account(id);
  const ours=()=>input.evaluate((el,expected)=>document.activeElement===el&&
    (el as HTMLInputElement).value===expected&&el.getAttribute('aria-expanded')==='true',id);
  let label:Locator;
  try{
    label=await one(candidates.locator(':scope > div[title]').filter({hasText:matches,visible:true}),
      '审批栏完整账号 '+id,timeout);
    await verify();
    if(!matches.test((await label.innerText()).trim())||!matches.test(await label.getAttribute('title')??'')||
       await candidates.and(frame.locator('.active')).count()||
       await target.locator('.inbiz-MemberSelectTag:visible,.inbiz-EformMemberSelect-inlineTag:visible,'+
         '.inbiz-EformMemberSelect-multiple-member:visible').count()||!await ours())
      throw new Blocked('审批搜索目标、选中状态或所属搜索框不符，未选人');
  }catch(error){
    if(await open.count()===1&&await ours()){
      await verify();
      await input.press('Escape');
    }
    throw error;
  }
  await label.click();
}

/** All member callers use complete IDs. An optional label narrows, never relaxes, the ID match. */
export async function selectIdentity(frame:Frame,target:Locator,spec:Control,id:string,timeout:number,
  verify:Verify,exactLabel?:string,unit=false,preserve=false) {
  if(!id.trim()||id.trim()!==id)throw new Blocked('请选择完整账号或部门路径');
  const defaults=unit?department:member;
  const matches=unit?exact(id):account(id);
  const read=()=>identityText(frame,target,spec);
  const current=await read();
  if(preserve?alreadySelected(current,id):matches.test(current))return;
  const title=spec.picker?.dialog??defaults.dialog;
  const popup=dialog(frame,title);
  const panel=spec.kind==='member'||unit||spec.picker?popup:
    popup.or(frame.locator('.ant-select-dropdown:visible,.ant-popover:visible'));
  if(await panel.count())throw new Blocked('选择器已经打开，无法确认归属');
  const inline=target.locator('.ant-select input.ant-select-selection-search-input[role=combobox]:visible');
  if(preserve&&!unit&&!spec.picker&&!exactLabel&&await target.evaluate(n=>n.matches('.inbiz-EformMemberSelect'))&&
     await inline.count()){
    const input=await one(inline,'审批成员搜索框',timeout);
    await pickInlineMember(frame,target,input,id,timeout,verify);
    const position=dialog(frame,member.position);
    await settle(async()=>{
      if(await position.count())await choosePosition(position,id,timeout);
      return !await panel.isVisible()&&matches.test(await read());
    },timeout,'未回显唯一完整审批账号 '+id);
    return;
  }
  await verify();await target.click();
  await one(panel,'人员或部门选择器',timeout);
  const checkedBoxes=panel.locator('input[type=checkbox]:checked');
  if(preserve&&await panel.locator('input:checked,[aria-checked=true]').count())
    throw new Blocked('审批选择器已有选人，不覆盖');
  for(const box of await checkedBoxes.all()) await box.uncheck();
  await search(panel,unit?id.split('/').at(-1)!:id,spec,timeout);
  const direct=panel.getByText(matches).filter(visible);
  const options=spec.picker?.result?panel.locator(spec.picker.result).filter(visible)
    .filter({hasText:matches}):unit?direct.or(panel.locator('[title='+quoted(id)+']').filter(visible)):direct;
  const selected=exactLabel?options.filter({hasText:exact(exactLabel)}):options;
  const item=await one(selected,unit?'完整部门路径':'完整账号',timeout);
  if(!unit&&!matches.test((await item.innerText()).trim()))throw new Blocked('候选账号不符');
  await verify();await item.click();
  const position=dialog(frame,spec.picker?.position??member.position);
  const confirm=button(panel,spec.picker?.confirm??defaults.confirm);
  if(!unit&&await position.count())await choosePosition(position,id,timeout);
  if(await panel.isVisible()&&await confirm.count()){
    const picked=panel.locator('input:is([type=checkbox],[type=radio]):checked,[role=treeitem][aria-checked=true]');
    if(await panel.locator('input[type=radio],input[type=checkbox],[role=treeitem][aria-checked]').count()){
      await one(picked,'唯一选中项',timeout);
    }
    await (await one(confirm,'选择确认',timeout)).click();
  }
  await settle(async()=>{
    if(!unit&&await position.count())await choosePosition(position,id,timeout);
    return !await panel.isVisible()&&matches.test(await read());
  },timeout,unit?'未回显完整部门路径':'未回显唯一完整账号');
}

async function businessRow(root:Locator,frame:Frame,step:UiStep,timeout:number,selector=table.row){
  if(!step.value)throw new Blocked('缺少行定位键');
  let rows=root.locator(selector).filter(visible);
  const byId=step.component==='addCombination'&&!!step.recordName;
  if(byId)rows=rows.and(frame.locator('[data-row-key='+quoted(step.value)+']')).or(rows
    .and(frame.locator(':not([data-row-key])')).filter({has:frame.getByText(step.value,{exact:true}).filter(visible)}));
  for(const value of [byId?undefined:step.value,step.version,step.recordName])
    if(value)rows=rows.filter({has:frame.getByText(value,{exact:true}).filter(visible)});
  return one(rows,'业务明细行 '+step.component,timeout);
}

export async function tableAction(frame:Frame,target:Locator,spec:Control,step:UiStep,timeout:number,verify:Verify){
  if(!step.value)throw new Blocked('未提供业务编号');
  await verify();
  if(step.action==='pickRecord'){
    if(!spec.picker)throw new Blocked('缺少业务选择器标定');
    const panel=dialog(frame,spec.picker.dialog);
    if(await panel.count())throw new Blocked('已有业务选择弹窗');
    await target.click();await one(panel,'业务选择弹窗',timeout);
    const query=step.component==='addCombination'&&step.recordName?step.recordName:step.value;
    await search(panel,query,spec,timeout);
    const row=await businessRow(panel,frame,step,timeout,spec.picker.result);
    if(step.version && !await row.getByText(/^(已生效|生效|effective)$/).filter(visible).count())
      throw new Blocked('未确认所选版本已生效');
    const select=await one(row.getByText(table.choose,{exact:true}).filter(visible),'选入操作',timeout);
    await verify();await select.click();
    if(spec.picker.confirm){
      const confirm=await one(button(panel,spec.picker.confirm),'选入确认',timeout);
      await verify();await confirm.click();
    }
    await panel.waitFor({state:'hidden',timeout});
    return;
  }
  const row=await businessRow(target,frame,step,timeout,spec.picker?.result);
  if(step.action==='assertRow')return;
  if(step.action!=='editRow'||!step.value.trim())throw new Blocked('缺少编辑行业务键');
  const tools=await one(row.locator(table.tools).filter(visible),'当前行操作菜单',timeout);
  const menus=frame.locator('.ant-dropdown:visible,.ant-popover:visible,'+
    '[role=menu]:visible:not(.ant-dropdown *,.ant-popover *)')
    .filter({has:frame.getByText(table.edit,{exact:true}).filter(visible)});
  if(await menus.count())throw new Blocked('已有编辑菜单，不能确认所属业务行');
  const anchor=await tools.elementHandle({timeout});
  try{
    await anchor.hover({timeout});
    const menu=await one(menus,'本行业务菜单',timeout);
    const action=await one(menu.getByText(table.edit,{exact:true}).filter(visible),'当前行编辑',timeout);
    await verify();
    if(await tools.count()!==1||!await tools.evaluate((n,old)=>n===old,anchor)||
        !await menu.evaluate((el,owner)=>{
          const parent=el.closest('tr,[role=row],[data-row-key]');
          if(parent&&!parent.contains(owner))return false;
          const trigger=owner.closest('[aria-controls],[aria-owns],[aria-describedby]');
          if(!trigger)return true;
          return ['aria-controls','aria-owns','aria-describedby'].some(k=>
            trigger.getAttribute(k)?.split(/\s+/).some(id=>{
              const hits=id&&document.querySelectorAll('#'+CSS.escape(id));
              return hits&&hits.length===1&&el.contains(hits[0]);
            }));
        },anchor))throw new Blocked('编辑菜单不属于已核实的业务行');
    const edit=await action.elementHandle({timeout});
    try{
      if(await edit.evaluate(n=>!!n.closest('[data-write],[aria-disabled=true],:disabled,'+
          '.ant-dropdown-menu-item-disabled,button[type=submit],form button:not([type=button])')))
        throw new Blocked('行编辑入口不可操作');
      await edit.click({timeout});
    }finally{await edit.dispose()}
  }finally{await anchor.dispose()}
}

export type Audit={identity:{accountId:string;displayName?:string};value:string;dualSignAccounts?:readonly string[];
  running?:()=>boolean;onConfirmed?:(slots:number)=>void};
export function allowedDualSignAccounts(policy?:AccountPolicy) {
  return filterAllowedAccounts(policy,policy?.dualSignAccounts??defaultDualSignAccounts).filter(id=>accountKey(id)!=='yuan');
}
export function auditRoles(sessions:Record<string,{identity:string}>,policy?:AccountPolicy,value='1'):Map<string,Audit>{
  const dualSignAccounts=allowedDualSignAccounts(policy);
  return new Map(Object.entries(sessions).map(([role,session])=>{
    assertAccountAllowed(policy,session.identity,role+' 留痕');
    return [role,{identity:{accountId:session.identity},value,dualSignAccounts}];
  }));
}
const signature='.ant-modal:visible,.layui-layer:visible';
function auditModals(frame:Frame){
  return frame.locator(signature).filter({has:frame.locator('.ant-modal-title,.layui-layer-title')
    .filter({hasText:/电\s*子\s*签\s*名/})});
}
export async function auditPresent(page:Page):Promise<boolean> {
  return (await Promise.all(page.frames().map(frame=>auditModals(frame).first().isVisible()))).some(Boolean);
}

// A lookup is an independent, read-only hint. It must not append evidence,
// change a checkpoint, navigate the page or trigger another business action.
export type WriteSignal=Locator|(()=>Promise<boolean>)|{lookup:()=>Promise<boolean>};
const ready=(signal:Locator|(()=>Promise<boolean>))=>typeof signal==='function'?signal():signal.first().isVisible();

export function checkAuditActive(audit:Audit){
  if(executionAborted()||audit.running&&!audit.running())
    throw new Blocked('任务已暂停或中止，保留原写入断点，未继续签名');
}

/** One read-only wait per transition. A business-specific signal takes
 * precedence over network hints; the owner still proves the actual write. */
export async function waitForAudit(page:Page,audit:Audit,watch:ReceiptWatch,timeout:number,signal?:WriteSignal,used=0){
  const deadline=performance.now()+timeout;
  const field=signal&&!('lookup' in signal)?signal:undefined;
  let stopped=false;
  async function browser(){
    let delay=20;
    while(!stopped){
      checkAuditActive(audit);
      // Re-enumerate frames: a dialog can mount in a new iframe after validation.
      const [dialog,received]=await Promise.all([auditPresent(page),field&&ready(field)]);
      if(dialog)return true;
      if(received&&!watch.awaitingCompletion)return false;
      const remaining=deadline-performance.now();
      if(remaining<=0){
        if(field||watch.awaitingCompletion){
          const phase=used?'电子签名确认后未等到后续签名或本单回执':'写入后未等到电子签名或本单回执';
          throw new Blocked(phase+'，请核对原回执，禁止重放');
        }
        // The owning workflow still has to verify the original record via Look.
        return false;
      }
      await wait(Math.min(remaining,delay));
      delay=Math.min(150,delay*2);
    }
    return false;
  }
  async function business(lookup:()=>Promise<boolean>,ui:Promise<boolean>){
    // Ignore short-lived UI transitions. A slow Look read must never hide a
    // signature, extend the browser deadline or produce evidence on its own.
    let delay=200;
    while(!stopped){
      await wait(delay);
      if(stopped||performance.now()>=deadline)return ui;
      checkAuditActive(audit);
      if(!watch.awaitingCompletion&&await lookup()&&!watch.awaitingCompletion){
        if(stopped||performance.now()>=deadline)return ui;
        return false;
      }
      delay=Math.min(delay*2,1000);
    }
    return ui;
  }
  try{
    const ui=browser();
    const probe=signal&&'lookup' in signal?Promise.race([ui,business(signal.lookup,ui)]):ui;
    const dialog=await (signal?watch.wait(probe):watch.nextDialog(probe));
    checkAuditActive(audit);
    return dialog||await auditPresent(page);
  }finally{stopped=true}
}

/** Count slots, not windows: one double dialog and two consecutive single dialogs both use the two slots. */
export async function handleAudit(page:Page,activity:string|undefined,audit:Audit,timeout:number,verify:Verify,
  origin:(url:string)=>void,receipt?:WriteSignal,external?:ReceiptWatch) {
  const watch=external??await watchReceipt(page,origin);
  const {identity:{accountId},value,dualSignAccounts:pool=defaultDualSignAccounts}=audit;
  const locate=async()=>{
    const matches=[];
    for(const frame of page.frames()){
      const box=auditModals(frame);
      if(!await box.count())continue;
      origin(frame.url());
      matches.push({frame,panel:await one(box,'审计弹窗',timeout)});
    }
    if(matches.length>1)throw new Blocked('审计弹窗不唯一');
    return matches[0];
  };
  try{
    let used=0;
    while(used<2){
      const second=used===1;
      let target:Awaited<ReturnType<typeof locate>>;
      let matchedState:AuditState|undefined;
      await settle(async()=>{
        checkAuditActive(audit);
        target=await watch.wait(locate());
        if(!target)return false;
        const state=await target.panel.evaluate(readAudit,{accountId,pool,second});
        if(state.state==='authentication')throw new Blocked('登录、验证码或 MFA 需要本人完成');
        if(state.state==='excess')throw new Blocked('超出双签轮次，保留现场核对');
        if(state.state==='unmatched')throw new Blocked('电子签名的完整账号或控件不匹配');
        if(state.state!=='matched'||!state.buttons)return false;
        if(state.buttons!==1)throw new Blocked('电子签名的确认按钮不唯一');
        if(!state.empty)throw new Blocked('审计输入框已有内容，不覆盖');
        matchedState=state;
        return true;
      },timeout,'电子签名未显示完整测试账号或可输入控件');
      const {panel,frame}=target!;
      if(activity&&!second){
        const shown=await panel.innerText();
        if(/审计活动\s*[:：]/.test(shown)&&!new RegExp('审计活动\\s*[:：]\\s*'+escape(activity)+'(?=\\s|$)').test(shown))
          throw new Blocked('弹窗不属于本批指定活动');
      }
      await verify();
      checkAuditActive(audit);
      // A fresh modal can replace its predecessor in the very same render. Wait for
      // the original DOM node, not a locator which would re-resolve to the new one.
      const original=await panel.elementHandle({timeout});
      try{
        const pending=receipt&&('lookup' in receipt||!await ready(receipt))?receipt:undefined;
        checkAuditActive(audit);
        const slots=await confirmAudit(panel,accountId,{value,pool,second,timeout,preflight:matchedState,
          messages:frame.locator('[role=alert],.ant-form-item-explain-error,.ant-message-error,.layui-layer-msg,.error'),
          waitClosed:()=>watch.wait(original.waitForElementState('hidden',{timeout})),
          verify:async()=>{
            const current=await locate();
            if(!current||current.frame!==frame||!await original.isVisible())
              throw new Blocked('审计弹窗已变化，未确认');
            await verify();
            checkAuditActive(audit);
            watch.beginSignature();
          }});
        used+=slots;
        audit.onConfirmed?.(slots);
        if(!await waitForAudit(page,audit,watch,timeout,pending,used))return;
      }finally{await original.dispose()}
    }
    throw new Blocked('超出双签轮次，保留现场核对');
  }catch(error){
    if(error instanceof Blocked)throw error;
    throw new Blocked('审计留痕未取得唯一回执，请核对现场，禁止重复确认');
  }finally{if(!external)await watch.close()}
}
