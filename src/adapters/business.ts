import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import type { Frame, Locator, Page } from 'playwright';
import { errors } from 'playwright';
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
  '[）)]|[^()（）,，;；\\n]*/'+escape(s)+')(?:\\s*\\(主\\))?\\s*$');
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

async function identityText(frame:Frame,target:Locator,spec:Control){
  const result=spec.valueSelector?frame.locator(spec.valueSelector):target;
  return result.evaluate(el=>{
    const node=el as HTMLInputElement;
    const text=el.matches('input,select,textarea')?node.value:node.innerText;
    return (el.getAttribute('data-value')??text??'').trim();
  });
}
export async function assertMember(frame:Frame,target:Locator,spec:Control,id:string){
  if(!account(id).test(await identityText(frame,target,spec)))throw new Blocked('审批矩阵账号发生变化');
}

/** All member callers use complete IDs. An optional label narrows, never relaxes, the ID match. */
export async function selectIdentity(frame:Frame,target:Locator,spec:Control,id:string,timeout:number,
  verify:Verify,exactLabel?:string,unit=false) {
  if(!id.trim()||id.trim()!==id)throw new Blocked('请选择完整账号或部门路径');
  const defaults=unit?department:member;
  const matches=unit?exact(id):account(id);
  const read=()=>identityText(frame,target,spec);
  const current=await read();
  if(matches.test(current))return;
  const title=spec.picker?.dialog??defaults.dialog;
  const popup=dialog(frame,title);
  const panel=spec.kind==='member'||unit||spec.picker?popup:
    popup.or(frame.locator('.ant-select-dropdown:visible,.ant-popover:visible'));
  if(await panel.count())throw new Blocked('选择器已经打开，无法确认归属');
  await verify();await target.click();
  await one(panel,'人员或部门选择器',timeout);
  const checkedBoxes=panel.locator('input[type=checkbox]:checked');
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
  for(const value of [step.value,step.version,step.recordName]){
    if(value)rows=rows.filter({has:frame.getByText(value,{exact:true}).filter(visible)});
  }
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
    await search(panel,step.value,spec,timeout);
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
  const tools=await one(row.locator(table.tools).filter(visible),'当前行操作菜单',timeout);
  await tools.hover();
  const edit=frame.locator('.ant-dropdown:visible,.ant-popover:visible,[role=menu]:visible')
    .getByText(table.edit,{exact:true}).filter(visible);
  const action=await one(edit,'当前行编辑',timeout);
  await verify();await action.click();
}

export type Audit={identity:{accountId:string;displayName?:string};value:string;dualSignAccounts?:readonly string[];
  onConfirmed?:(slots:number)=>void};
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
export async function auditPresent(page:Page,timeout=0,receipt?:Locator):Promise<boolean> {
  const dialogs=page.frames().map(f=>auditModals(f).first());
  if(!timeout)return (await Promise.all(dialogs.map(d=>d.isVisible()))).some(Boolean);
  try{
    const pending=dialogs.map(d=>d.waitFor({state:'visible',timeout}).then(()=>true));
    if(receipt)pending.push(receipt.first().waitFor({state:'visible',timeout}).then(()=>false));
    return await Promise.any(pending);
  }catch(error){
    // A modal can mount between Playwright's last polling interval and the deadline.
    if(error instanceof AggregateError&&error.errors.every(e=>e instanceof errors.TimeoutError))return auditPresent(page);
    throw error;
  }
}

/** Count slots, not windows: one double dialog and two consecutive single dialogs both use the two slots. */
export async function handleAudit(page:Page,activity:string|undefined,audit:Audit,timeout:number,verify:Verify,
  origin:(url:string)=>void,receipt?:Locator,external?:ReceiptWatch) {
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
        target=await watch.wait(locate());
        if(!target)return false;
        const state=await target.panel.evaluate(readAudit,{accountId,pool,second});
        if(state.state==='authentication')throw new Blocked('登录、验证码或 MFA 需要本人完成');
        if(state.state==='excess')throw new Blocked('超出双签轮次，保留现场核对');
        if(state.state==='unmatched')throw new Blocked('电子签名的完整账号或控件不匹配');
        if(state.state!=='matched')return false;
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
      // A fresh modal can replace its predecessor in the very same render. Wait for
      // the original DOM node, not a locator which would re-resolve to the new one.
      const original=await panel.elementHandle({timeout});
      const pending=receipt&&!await receipt.first().isVisible()?receipt:undefined;
      try{
        const slots=await confirmAudit(panel,accountId,{value,pool,second,timeout,preflight:matchedState,
          messages:frame.locator('[role=alert],.ant-form-item-explain-error,.ant-message-error,.layui-layer-msg,.error'),
          waitClosed:()=>watch.wait(original.waitForElementState('hidden',{timeout})),
          verify:async()=>{
            const current=await locate();
            if(!current||current.frame!==frame||!await original.isVisible())
              throw new Blocked('审计弹窗已变化，未确认');
            await verify();
            watch.beginSignature();
          }});
        used+=slots;
        audit.onConfirmed?.(slots);
      }finally{await original.dispose()}
      const next=await watch.nextDialog(auditPresent(page,Math.min(timeout,500),pending));
      if(!next&&!await auditPresent(page))return;
    }
    throw new Blocked('超出双签轮次，保留现场核对');
  }catch(error){
    if(error instanceof Blocked)throw error;
    throw new Blocked('审计留痕未取得唯一回执，请核对现场，禁止重复确认');
  }finally{if(!external)await watch.close()}
}
