import type { Frame, Locator } from 'playwright';
import { Blocked } from '../types.js';
import { one, quoted } from './dom.js';

type Verify=()=>Promise<void>;
const tagSelector='.inbiz-MemberSelectTag,.inbiz-EformMemberSelect-inlineTag,.inbiz-EformMemberSelect-multiple-member';
const activeModal='.ant-modal:visible';
const footer='.inbiz-MemberSelect-modalFooter';

/** The inline suggestion and tag can show only position/name. The GXP
 * custom-members dialog exposes both name(account) and a stable user row.
 * Reopen the same field to prove the committed selection, not search text. */
export async function matrixDialog(frame:Frame,target:Locator,id:string,timeout:number){
  const opener=target.locator('.inbiz-EformSelectMember-SelectExtend-addonBefore-us:visible');
  if(!await opener.count())return;
  const tags=target.locator(tagSelector).filter({visible:true});
  const modal=frame.locator(activeModal).filter({has:frame.locator(footer)})
    .filter({has:frame.getByText('成员选择',{exact:true})});
  const count=modal.locator('.inbiz-MemberSelect-selectedCountBtn .inbiz-MemberSelect-primaryText:visible');
  const confirm=modal.locator(footer+' button').filter({hasText:/^\s*确\s*定\s*$/});
  const cancel=modal.locator(footer+' button').filter({hasText:/^\s*取\s*消\s*$/});
  const literal=id.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&');
  const full=new RegExp('^\\s*([^()（）,，;；\\n]+?)\\s*[（(]'+literal+'[）)]\\s*$','i');
  const rows=modal.locator('tr[data-row-key^="custom-user-"]:visible');
  const matched=rows.filter({has:frame.locator('td').filter({hasText:full})});
  let discard:(()=>Promise<void>)|undefined;
  async function open(verify:Verify){
    if(await frame.locator('.ant-modal:visible,.ant-select-dropdown:visible,.layui-layer:visible').count())
      throw new Blocked('已有弹窗或下拉框，不能确认审批选人归属');
    await verify();
    const add=await one(opener,'人员栏的从组织添加按钮',timeout);
    if(await add.evaluate(n=>n.matches('.disabled,[aria-disabled=true]')))throw new Blocked('审批人员栏尚不可编辑');
    await add.click();
    await one(modal,'本栏成员选择窗口',timeout);
    const opened=await modal.elementHandle({timeout});
    discard=async()=>{
      discard=undefined;
      if(await modal.count()!==1||!await modal.evaluate((n,original)=>n===original,opened))
        throw new Blocked('成员窗口已变化，无法确认本栏选人');
      await verify();
      await (await one(cancel,'关闭成员选择窗口',timeout)).click();
      await modal.waitFor({state:'hidden',timeout});
    };
    const search=await one(modal.locator('.inbiz-MemberSelect input:visible:not([type=checkbox],[type=radio])'),
      '自定义成员搜索框',timeout);
    await search.fill(id);
    await search.press('Enter');
    const row=await one(matched,'本机构完整审批账号 '+id,timeout);
    const key=await row.getAttribute('data-row-key');
    const label=await one(row.locator('td').filter({hasText:full}),'姓名与完整账号列',timeout);
    const name=full.exec(await label.innerText())?.[1].trim();
    if(!key||!/^custom-user-\d+$/.test(key)||!name)throw new Blocked('审批成员行缺少可核实的人员标识');
    return {row,key,name};
  }
  async function selected(key:string){
    await one(count.filter({hasText:/^\s*1\s*$/}),'唯一已选成员计数',timeout);
    const checked=modal.locator('tbody tr input:checked');
    if(await checked.count()!==1||await matched.count()!==1||
       await matched.getAttribute('data-row-key')!==key||await matched.locator('input:checked').count()!==1)
      throw new Blocked('已选成员与本栏唯一完整账号不符，不覆盖');
  }
  async function choose(verify:Verify){
    const {row,key,name}=await open(verify);
    if((await (await one(count,'已选成员计数',timeout)).innerText()).trim()!=='0'||
      await modal.locator('tbody tr input:checked').count()||await tags.count())
      throw new Blocked('审批栏已有选人，不覆盖');
    await verify();
    const pick=await one(row.locator('.ant-checkbox-wrapper:visible,.ant-radio-wrapper:visible'),'审批成员勾选框',timeout);
    if(await row.getAttribute('data-row-key')!==key)throw new Blocked('审批候选成员行已变化');
    await pick.click();
    await selected(key);
    await verify();
    discard=undefined;
    await (await one(confirm,'确认成员',timeout)).click();
    const position=frame.locator(activeModal).filter({has:frame.locator('.memberSelector-positionSelector')});
    await Promise.race([modal.waitFor({state:'hidden',timeout}),position.waitFor({state:'visible',timeout})]);
    if(await position.isVisible()){
      const owner=await one(position.locator('label[for='+quoted('positionSelector_'+key)+']'),'本次已选人员的职位栏',timeout);
      if((await owner.innerText()).trim()!==name)throw new Blocked('职位选择与已核实的审批人不符');
      const main=await one(position.locator('label.ant-radio-wrapper:visible').filter({hasText:/[（(]主[）)]\s*$/}),
        '本次审批人的唯一主职',timeout);
      await verify();
      if(!await main.locator('input[type=radio]').isChecked())await main.click();
      if(!await main.locator('input[type=radio]').isChecked())throw new Blocked('主职未选中');
      await (await one(position.locator('button').filter({hasText:/^\s*确\s*定\s*$/}),'确认主职',timeout)).click();
      await position.waitFor({state:'hidden',timeout});
    }
    await modal.waitFor({state:'hidden',timeout});
    return {key,name};
  }
  async function prove(existing:boolean,verify:Verify){
    const chosen=existing?undefined:await choose(verify);
    const tag=await one(tags,'本栏已选成员标签',timeout);
    const text=(await tag.innerText()).trim();
    const handle=await tag.elementHandle({timeout});
    const {key,name}=await open(verify);
    await selected(key);
    if(chosen&&(chosen.key!==key||chosen.name!==name)||!text||text!==name&&!text.endsWith('/'+name)&&!full.test(text))
      throw new Blocked('人员标签与选中账号回读不一致');
    await discard!();
    // A later guard may run at the write boundary. Never reopen a dialog
    // then: a replaced tag needs a fresh, pre-submit identity check.
    return async()=>{
      if(await tags.count()!==1||!await tags.evaluate((node,prior)=>node===prior&&node.isConnected,handle)||
         (await tags.innerText()).trim()!==text)throw new Blocked('已核实的审批成员标签已变化');
    };
  }
  return async(existing:boolean,verify:Verify)=>{
    try{return await prove(existing,verify)}
    catch(error){
      // Never cancel a pre-existing dialog or a confirmation already sent.
      if(discard)await discard();
      throw error;
    }
  };
}
