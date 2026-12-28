import type { Locator } from 'playwright';

export const defaultDualSignAccounts = ['yuan1','yuan2'] as const;

export function pickCoSigner(currentAccountId:string,pool:readonly string[]=defaultDualSignAccounts) {
  const current=currentAccountId.trim().toLowerCase();
  if(current==='yuan')return;
  return pool.find(id=>{
    const candidate=id.trim().toLowerCase();
    return candidate!=='yuan'&&candidate!==current;
  });
}

type AuditScope={accountId:string;pool:readonly string[];second?:boolean};

/** Self-contained locator.evaluate callback. Only read labelled accounts, never return masked input values. */
export function readAudit(panel:HTMLElement,scope:string|AuditScope,pool?:readonly string[]) {
  const accountId=typeof scope==='string'?scope:scope.accountId;
  const second=typeof scope!=='string'&&scope.second;
  if(typeof scope!=='string')pool=scope.pool;
  const visible=(e:Element)=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;
  const text=panel.innerText;
  const login=panel.querySelector('[autocomplete~=one-time-code],[name*=captcha i],input[placeholder*=验证码]');
  if(login||/验证码|动态口令|多因素认证|双因素认证|\b(?:MFA|OTP)\b|登\s*录\s*验证/i.test(text)
    ||[...panel.querySelectorAll<HTMLElement>('button,[role=button]')].some(b=>/^登\s*录$/.test(b.innerText.trim())))
    return {state:'authentication' as const};
  const modern=panel.matches('.ant-modal');
  const title=panel.querySelector<HTMLElement>(modern?'.ant-modal-title':'.layui-layer-title');
  const primary=modern?'input.gxpPassword':'.gui-signature .password input';
  const fallback='input[type=password],.ant-input-password input';
  if(!panel.matches('.ant-modal,.layui-layer')||!title?.innerText.replace(/\s/g,'').includes('电子签名'))
    return {state:'unmatched' as const};
  let selector=primary;
  let fields=[...panel.querySelectorAll<HTMLInputElement>(primary)].filter(visible);
  if(!fields.length){
    const generic=[...panel.querySelectorAll<HTMLInputElement>(fallback)].filter(visible);
    if(generic.length){selector=fallback;fields=generic;}
  }
  if(fields.length>(second?1:2))return {state:'excess' as const};
  if(!fields.length)return {state:'waiting' as const};

  // Ant often uses disabled inputs (absent from innerText). Layui may mix a text ID
  // and an editable account. Pair both with the signature fields in DOM order.
  const inputs=[...panel.querySelectorAll('input')];
  const accounts:{account:string;editable:boolean;accountIndex:number}[]=[];
  const label=/^(?:请输入)?(?:(?:第?[一二12]签|签名人|复核人?|审核人?|操作人)?(?:(?:登录|用户)?[账帐][户号]|登录名|用户名|工号|员工号|(?:login)?account(?:id)?|username|userid)|(?:第?[一二12]签)?(?:签名人|复核人|审核人|操作人))[一二12]?[:：]?$/i;
  for(const [index,el] of inputs.entries()){
    if(!visible(el)||el.matches('input[type=password],.ant-input-password input,input.gxpPassword,.gui-signature .password input,[type=radio],[type=checkbox]'))continue;
    const row=el.closest('.ant-form-item,.layui-form-item,.form-group,tr,label');
    const caption=row?.querySelector<HTMLElement>('label,.ant-form-item-label,th')?.innerText;
    const labels=[caption,el.getAttribute('aria-label'),el.placeholder,el.name,el.id,
      el.closest('label')?.innerText,el.previousElementSibling?.textContent];
    if(!labels.some(s=>s&&label.test(s.replace(/[\s*]/g,'')))&&
      !el.matches('.gui-signature .account input,.gui-signature .username input,input.gxpAccount'))continue;
    accounts.push({account:el.value.trim(),editable:!el.disabled&&!el.readOnly&&
      !el.matches('[aria-readonly=true],[aria-disabled=true]'),accountIndex:index});
  }
  if(accounts.length<fields.length){
    // A rejection mentioning the previous ID is not another account slot.
    let captions=text;
    for(const alert of panel.querySelectorAll<HTMLElement>('[role=alert],.ant-form-item-explain-error,.error')){
      if(alert.innerText)captions=captions.replace(alert.innerText,'');
    }
    const printed=[];
    for(const m of captions.matchAll(/(?:^|\s)(?:第?[一二12]签|签名人|复核人?|审核人?|操作人)?(?:(?:登录|用户)?[账帐]\s*[户号]|登录名|用户名|工号|员工号)[一二12]?(?:[ \t]*[:：]\s*|\s+)([^\s:：]+)/g)){
      if(!/^(姓名|密|密码|审计活动|签名含义|确定|确认|账|帐号|账号|账户|\*)$/.test(m[1]))
        printed.push({account:m[1],editable:false,accountIndex:-1});
    }
    if(accounts.length+printed.length<fields.length){
      for(const m of captions.matchAll(/(?:^|\s)(?:第?[一二12]签)?(?:签名人|复核人|审核人|操作人)[一二12]?(?:[ \t]*[:：]\s*|\s+)([^\s:：]+)/g)){
        if(!/^(姓名|密|密码|审计活动|签名含义|确定|确认|账|帐号|账号|账户|\*)$/.test(m[1]))
          printed.push({account:m[1],editable:false,accountIndex:-1});
      }
    }
    if(accounts.length&&accounts[0].accountIndex>inputs.indexOf(fields[0]))accounts.unshift(...printed);
    else accounts.push(...printed);
  }
  if(accounts.length>fields.length)return {state:'unmatched' as const};
  if(accounts.length<fields.length)return {state:'waiting' as const};
  const slots=[];
  if(accountId.trim().toLowerCase()==='yuan')return {state:'unmatched' as const};
  for(const [i,field] of fields.entries()){
    const entry=accounts[i];
    if(entry.account.trim().toLowerCase()==='yuan')return {state:'unmatched' as const};
    if(!entry.editable&&!entry.account)return {state:'waiting' as const};
    if(second||i===1){
      if(!entry.editable&&(entry.account.trim().toLowerCase()===accountId.trim().toLowerCase()||!pool?.includes(entry.account)))
        return {state:'unmatched' as const};
    }else if(entry.account&&entry.account!==accountId)return {state:'unmatched' as const};
    if((field.disabled||field.readOnly)&&!entry.editable)return {state:'waiting' as const};
    // IAB masks a non-empty value with a fixed-length placeholder.
    slots.push({...entry,fieldIndex:i,empty:field.value===''});
  }
  const confirm=[...panel.querySelectorAll<HTMLElement>('button,[role=button],a.layui-layer-btn0')]
    .filter(b=>visible(b)&&/^\s*确\s*[认定]\s*$/.test(b.innerText));
  return {state:'matched' as const,selector,slots,empty:slots.every(s=>s.empty),buttons:confirm.length};
}

export type AuditState=ReturnType<typeof readAudit>;

type AuditOptions={
  value?:string;pool?:readonly string[];second?:boolean;timeout?:number;preflight?:AuditState;
  verify?:()=>Promise<void>;waitClosed?:()=>Promise<void>;messages?:Locator;
};

/** Confirm one panel. A rejected editable co-signer may be replaced once, never a business write. */
export async function confirmAudit(panel:Locator,accountId:string,{
  value='1',pool=defaultDualSignAccounts,second=false,timeout=20000,preflight,verify,waitClosed,messages
}:AuditOptions={}) {
  // Native hosts can use this module without the daemon's account policy.
  if(accountId.trim().toLowerCase()==='yuan')throw Error('当前账号已被策略排除');
  const checkState=(state:AuditState)=>{
    if(state.state==='authentication')throw Error('登录、验证码或 MFA 需要本人完成');
    if(state.state==='excess')throw Error('超出双签轮次，保留现场核对');
    if(state.state!=='matched'||state.buttons!==1)throw Error('完整测试账号、留痕框或确认按钮未唯一匹配');
    if(state.slots.some(s=>s.account.trim().toLowerCase()==='yuan'))throw Error('留痕账号已被策略排除');
    return state;
  };
  const inspect=async()=>checkState(await panel.evaluate(readAudit,{accountId,pool,second}));
  const start=preflight?checkState(preflight):await inspect();
  if(!start.empty)throw Error('留痕框已有输入，查原回执，不覆盖');
  const co=second||start.slots.length===2?start.slots.at(-1):undefined;
  let candidate=co?.editable?pickCoSigner(accountId,pool):co?.account;
  const alternative=co?.editable?pickCoSigner(accountId,pool.filter(id=>id!==candidate)):undefined;
  const ok=panel.locator('button,[role=button],a.layui-layer-btn0').filter({visible:true,hasText:/^\s*确\s*[认定]\s*$/});
  const inputs=panel.locator(start.selector).filter({visible:true});
  const close=waitClosed??(()=>panel.waitFor({state:'hidden',timeout}));
  const checkShape=(next:typeof start)=>{
    if(next.selector!==start.selector||next.slots.length!==start.slots.length)
      throw Error('留痕弹窗已变化，未确认');
  };
  let state=start;
  for(let attempt=0;attempt<2;attempt++){
    if(co&&(!candidate||!pool.includes(candidate)||candidate.trim().toLowerCase()===accountId.trim().toLowerCase()))
      throw Error('双签缺少不同的测试账号');
    const expected=start.slots.map(slot=>slot===co?candidate!:accountId);
    let changed=false;
    for(const [i,slot] of state.slots.entries()){
      if(slot.account===expected[i])continue;
      if(!slot.editable)throw Error('锁定的测试账号不匹配');
      await panel.locator('input').nth(slot.accountIndex).fill(expected[i],{timeout});
      changed=true;
    }
    if(changed){
      state=await inspect();
      checkShape(state);
      if(state.slots.some((s,i)=>s.account!==expected[i])||(!attempt&&!state.empty))
        throw Error('账号回读不符或留痕框已有输入');
    }
    for(const slot of state.slots){
      if(!slot.empty)continue; // the same rejected dialog can retain our first input
      const input=inputs.nth(slot.fieldIndex);
      await input.click({timeout});
      await input.pressSequentially(second||slot.fieldIndex===1?'1':value,{timeout});
    }
    const after=await inspect();
    checkShape(after);
    if(after.slots.some((s,i)=>s.account!==expected[i]||s.empty))throw Error('留痕账号或输入状态异常，未确认');
    if(verify)await verify();
    if(!attempt&&alternative){
      const errors=messages??panel.locator('[role=alert],.ant-form-item-explain-error,.ant-message-error,.layui-layer-msg,.error');
      const rejected=errors.filter({visible:true,hasText:/无权|没有权限|不可用|无签名权限/});
      if(await rejected.count())throw Error('已有账号错误，保留现场核对');
      await ok.click({timeout});
      // IAB drains outstanding locator waits even after Promise.race resolves. Do
      // not arm an error wait when the click has already closed the dialog.
      if(!await panel.isVisible())return start.slots.length;
      if(!await rejected.count()){
        const closed=await Promise.race([
          close().then(()=>true),rejected.first().waitFor({state:'visible',timeout}).then(()=>false)
        ]);
        if(closed)return start.slots.length;
      }
      const message=(await rejected.first().innerText({timeout})).trim();
      if(!/第二(?:个)?(?:签|账)|二签|复核人|双签账号|^(?:账号|账户)?(?:无权|无权限|不可用)$/.test(message)
        &&!message.split(/[^\w.-]+/).includes(candidate!))throw Error('未明确拒绝第二签，查原回执');
      state=await inspect();
      checkShape(state);
      if(!state.slots.at(-1)?.editable||state.slots.some((s,i)=>s.account&&s.account!==expected[i]))
        throw Error('第二签账号已变化，保留现场核对');
      candidate=alternative;
      continue;
    }
    await ok.click({timeout});
    await close();
    return start.slots.length;
  }
  throw Error('双签账号不可用，保留现场核对');
}

/** Read one open list, including the accessible code/label pairs in Ant's virtual window.
 * Never infer a code from the expected dictionary or treat an unloaded tail as a complete list. */
export function readOptions(panel:HTMLElement) {
  const native=panel.matches('select')?panel as HTMLSelectElement:panel.querySelector('select');
  if(native)return {partial:false,rows:[...native.options].map(o=>({
    label:o.label.trim(),value:o.getAttribute('value'),disabled:o.matches(':disabled,[aria-disabled=true]')||
      !!o.closest('optgroup[disabled],optgroup[aria-disabled=true]')
  }))};
  const ax=new Map<string,string|null>();
  for(const el of panel.querySelectorAll<HTMLElement>('[role=option][aria-label]')){
    const name=el.getAttribute('aria-label')!.trim(),code=el.textContent?.trim();
    if(name&&code&&name!==code)ax.set(name,ax.has(name)?null:code);
  }
  const items=[...panel.querySelectorAll<HTMLElement>('.ant-select-item-option')].filter(n=>n.getBoundingClientRect().width);
  const labels=items.map(option=>(option.querySelector<HTMLElement>('.ant-select-item-option-content')??option).innerText.trim());
  const unique=new Set(labels).size===labels.length;
  const holder=panel.querySelector<HTMLElement>('.rc-virtual-list-holder');
  const partial=!!panel.querySelector('.rc-virtual-list-scrollbar')||!!holder&&holder.scrollHeight>holder.clientHeight+1&&
    (holder.querySelector('.rc-virtual-list-holder-inner')?.getBoundingClientRect().height??0)<holder.scrollHeight-1;
  // rc-select renders a small accessibility list next to its visual list.
  // GXP TextWidget labels are React elements, so those options often have no
  // aria-label. Their IDs still encode the actual position in the flat list.
  const indexed=new Map<number,string>();
  const lists=panel.querySelectorAll<HTMLElement>('[role=listbox][id]');
  if(!partial&&lists.length===1&&!panel.querySelector('.ant-select-item-group')){
    const list=lists[0],prefix=list.id+'_';
    const owners=[...document.querySelectorAll('[role=combobox][aria-expanded=true]')].filter(input=>
      ['aria-controls','aria-owns'].some(name=>input.getAttribute(name)?.split(/\s+/).includes(list.id)));
    if(owners.length===1&&document.querySelectorAll('#'+CSS.escape(list.id)).length===1){
      for(const node of list.querySelectorAll<HTMLElement>(':scope > [role=option][id]')){
        const suffix=node.id.slice(prefix.length);
        if(!node.id.startsWith(prefix)||!/^\d+$/.test(suffix))continue;
        const index=Number(suffix),code=node.textContent?.trim(),label=node.getAttribute('aria-label')?.trim();
        if(index>=items.length||!code||code===labels[index]||node.contains(items[index]))continue;
        if(label&&label!==labels[index]||indexed.has(index))throw new Error('下拉选项索引与显示内容冲突');
        indexed.set(index,code);
      }
    }
  }
  const rows=items.map((option,i)=>{
    const label=labels[i];
    const value=option.getAttribute('data-value')??option.getAttribute('value')??indexed.get(i)??(unique?ax.get(label):null)??null;
    return {label,value,disabled:option.matches('[aria-disabled=true],[disabled],.ant-select-item-option-disabled')};
  });
  return {partial,rows};
}

/** Check the exact account, picker state and selection count in one member-dialog read. */
export function readMember(panel:HTMLElement,accountId:string) {
  const matched=[...panel.querySelectorAll<HTMLElement>('tr,[role=row]')].filter(row=>{
    if(!row.getBoundingClientRect().width)return false;
    return [...row.querySelectorAll<HTMLElement>('td,[role=cell]')].some(cell=>{
      const text=cell.innerText.trim();
      return text===accountId||text.match(/[（(]([^()（）]+)[）)]$/)?.[1]===accountId;
    });
  });
  const controls=matched.length===1?matched[0].querySelectorAll<HTMLInputElement>('input[type=checkbox],input[type=radio]'):[];
  const box=controls.length===1?controls[0]:undefined;
  const count=panel.innerText.match(/已选(?:个数|人数)?\s*[:：]\s*(\d+)/)?.[1];
  return {matches:matched.length,kind:box?.type,checked:box?.checked,disabled:box?.disabled,
    selected:count===undefined?null:Number(count)};
}

/** A single read of the selected business form, not a document dump. */
export function readForm(panel:HTMLElement,labels:string[]) {
  const wanted=new Set(labels);
  const rows=[];
  for(const item of panel.querySelectorAll<HTMLElement>('.ant-form-item,.layui-form-item,.form-group')){
    const name=item.querySelector<HTMLElement>('label,.ant-form-item-label')?.innerText.replace(/^[*\s]+|[\s:：]+$/g,'');
    if(!name||!wanted.has(name)||!item.getBoundingClientRect().width)continue;
    if(item.querySelector('input[type=password],input.gxpPassword,.gui-signature,[autocomplete~=one-time-code]'))continue;
    const selected=[...item.querySelectorAll<HTMLElement>('.ant-select-selection-item,.ant-tag,[aria-selected=true]')]
      .map(e=>e.title||e.innerText.trim());
    const checked=[...item.querySelectorAll<HTMLInputElement>('input:checked')].map(e=>e.value);
    const error=item.querySelector<HTMLElement>('.ant-form-item-explain-error,[role=alert]')?.innerText;
    rows.push({name,selected,checked,error});
  }
  return rows;
}
