import { errors,type ElementHandle,type Frame,type Locator } from 'playwright';
import { setTimeout as delay } from 'node:timers/promises';
import { Blocked } from '../types.js';
import { one } from './dom.js';
import { readOptions } from './native-ui.js';

type Option=ReturnType<typeof readOptions>['rows'][number];
export type ChoiceSnapshot=(position?:'end')=>Promise<unknown>;

const choicePanels='.ant-select-dropdown,.ant-tree-select-dropdown,.ant-cascader-menus';
const dialogs='dialog,[role=dialog],[role=alertdialog],.ant-modal,.layui-layer,.ant-drawer-content';
type ChoiceAction='read'|{label:string;search:()=>Promise<void>};

async function hidden(panel:ElementHandle<Element>,timeout:number){
  try{await panel.waitForElementState('hidden',{timeout});return true}
  catch(e){if(e instanceof errors.TimeoutError)return false;throw e}
}

// DynamicListTable and tree pickers can keep their portal open after Ant
// has already committed the label. A second selection or Escape is unsafe.
async function dismissPicker(frame:Frame,trigger:ElementHandle<Element>,panel:ElementHandle<Element>,
  priorDialogs:ElementHandle<Element>[],label:string,timeout:number){
  const close=(blur:boolean)=>trigger.evaluateHandle((node,{panel,priorDialogs,choicePanels,dialogs,label,blur})=>{
    const visible=(n:Element)=>{
      const box=n.getBoundingClientRect();
      return n.isConnected&&box.width>0&&box.height>0&&getComputedStyle(n).visibility==='visible';
    };
    if(!visible(panel))return 'closed';
    if(!visible(node)||[...document.querySelectorAll(choicePanels)].some(p=>p!==panel&&visible(p))||
       priorDialogs.some(d=>!visible(d))||
       [...document.querySelectorAll(dialogs)].some(d=>visible(d)&&!priorDialogs.includes(d)))return '弹层或控件已变化';
    const field=node.closest('.ant-select')??node;
    const boxes=field.matches('[role=combobox]')?[field]:[...field.querySelectorAll('[role=combobox]')];
    const owner=boxes[0]??node;
    const ids=['aria-controls','aria-owns'].flatMap(attr=>owner.getAttribute(attr)?.split(/\s+/).filter(Boolean)??[]);
    if(boxes.length>1||ids.some(id=>{
      const list=document.querySelectorAll('#'+CSS.escape(id));
      return list.length>1||list.length===1&&!panel.contains(list[0]);
    }))return '原控件与面板归属不符';
    const picks=[...field.querySelectorAll<HTMLElement>('.ant-select-selection-item,.ant-select-selection-selected-value')]
      .filter(n=>!panel.contains(n)&&visible(n)).map(n=>n.innerText.trim());
    if(!picks.length&&owner instanceof HTMLInputElement&&owner.readOnly&&visible(owner))picks.push(owner.value.trim());
    const cells=[...panel.querySelectorAll<HTMLElement>('tbody td,[role=gridcell],[role=cell],.ant-tree-title,.ant-select-tree-title,[role=treeitem]')]
      .filter(n=>visible(n)&&n.innerText.trim()===label);
    if(cells.filter(n=>!cells.some(other=>n!==other&&n.contains(other))).length!==1||
       picks.length!==1||picks[0]!==label)return '未核实唯一目标和原控件的选中值';
    const active=document.activeElement;
    if(active!==document.body&&(!active||!field.contains(active)&&!panel.contains(active)))return '焦点已移至其他控件';
    if(blur){
      if(active instanceof HTMLElement&&field.contains(active)&&!panel.contains(active))active.blur();
      return 'blurred';
    }
    const item=node.closest('.ant-form-item,.inbiz-decorator-container');
    const modal=node.closest(dialogs);
    const interactive='a,button,input,textarea,select,label[for],[tabindex],[contenteditable],'+
      '[role=button],[role=menuitem],[role=tab],[data-write],[onclick]';
    const captions=[
      ...item?.querySelectorAll<HTMLElement>('.ant-form-item-label,label')??[],
      ...modal?.querySelectorAll<HTMLElement>('.ant-modal-title,.layui-layer-title')??[]
    ];
    return captions.find(n=>visible(n)&&n.closest(dialogs)===modal&&n.innerText.trim()&&!n.onclick&&
      !n.closest(interactive)&&!n.querySelector(interactive)&&!n.contains(node)&&!panel.contains(n)&&
      !(n instanceof HTMLLabelElement&&n.control))??'未找到同窗的非交互标签';
  },{panel,priorDialogs,choicePanels,dialogs,label,blur});
  for(const blur of [true,false]){
    const action=await close(blur);
    try{
      const caption=action.asElement();
      if(caption)await caption.click({timeout});
      else{
        const state=await action.jsonValue();
        if(state==='closed')return;
        if(state!=='blurred')throw new Blocked('表格或树下拉未收起：'+state+'，未重复选择');
        await frame.page().mouse.move(-1,-1);
      }
    }finally{await action.dispose()}
    if(await hidden(panel,blur?Math.min(300,timeout/3):timeout))return;
  }
  throw new Blocked('表格或树下拉失焦后仍未收起，未重复选择，请核对原页');
}

/** Ant removes aria-expanded before its leave animation hides the popup.
 * Escape in that interval would reach the enclosing business dialog. */
async function dismissChoice(frame:Frame,trigger:ElementHandle<Element>,panel:ElementHandle<Element>,
  priorDialogs:ElementHandle<Element>[],timeout:number,mode:ChoiceAction){
  const selected=mode!=='read';
  if(selected&&await hidden(panel,Math.min(320,timeout/3)))return;
  if(selected&&await panel.evaluate(n=>!!n.querySelector('table,[role=grid],[role=tree],.ant-tree,.ant-select-tree')))
    return dismissPicker(frame,trigger,panel,priorDialogs,mode.label,timeout);
  const target=await trigger.evaluateHandle((node,{panel,priorDialogs,choicePanels,dialogs,selected})=>{
    const visible=(n:Element)=>n.isConnected&&n.getClientRects().length&&getComputedStyle(n).visibility==='visible';
    if(!visible(panel))return 'closing';
    if(!visible(node)||[...document.querySelectorAll(choicePanels)].some(p=>p!==panel&&visible(p))||
       [...document.querySelectorAll(dialogs)].some(d=>visible(d)&&!priorDialogs.includes(d)))return 'changed';
    const field=node.closest('.ant-select')??node;
    const boxes=field.matches('[role=combobox]')?[field]:[...field.querySelectorAll('[role=combobox]')];
    if(boxes.length>1)return 'changed';
    const owner=boxes[0]??node;
    const expanded=owner.getAttribute('aria-expanded');
    if(expanded==='false'||panel.getAttribute('aria-hidden')==='true'||
       [...panel.classList].some(name=>name.includes('-leave')))return 'closing';
    // Older controls use a focused button rather than ARIA. Never transfer
    // focus to a selector, or send a page-wide Escape to an unknown overlay.
    if(document.activeElement!==owner)return 'changed';
    const ids=['aria-controls','aria-owns'].flatMap(attr=>owner.getAttribute(attr)?.split(/\s+/).filter(Boolean)??[]);
    if(ids.length&&!ids.some(id=>{
      const list=document.querySelectorAll('#'+CSS.escape(id));
      return list.length===1&&panel.contains(list[0]);
    }))return 'changed';
    if(expanded==='true'||!selected&&!boxes.length&&node instanceof HTMLButtonElement)return owner;
    return 'changed';
  },{panel,priorDialogs,choicePanels,dialogs,selected});
  try{
    const owner=target.asElement();
    if(owner)await owner.press('Escape',{timeout});
    else if(await target.jsonValue()==='changed')throw new Blocked('下拉归属或焦点已变化，未发送 Escape，请核对原页');
    if(!await hidden(panel,timeout))throw new Blocked('原下拉面板未能收起，已保留业务弹窗，请核对原页');
  }finally{await target.dispose()}
}

/** Only a popup opened here may be dismissed here. Keep the actual handles
 * so a replacement panel or control never inherits that permission. */
export async function withNewChoicePanel<T>(trigger:Locator,frame:Frame,timeout:number,
  mode:ChoiceAction,use:(panel:Locator)=>Promise<T>){
  const panel=frame.locator(choicePanels).filter({visible:true});
  if(await panel.count())throw new Blocked('已有下拉弹层，无法确认新面板归属');
  const opener=await trigger.elementHandle({timeout});
  const priorDialogs=await frame.locator(dialogs).filter({visible:true}).elementHandles() as ElementHandle<Element>[];
  try{
    await opener.click({timeout});
    if(mode!=='read')await mode.search();
    const popup=await (await one(panel,'下拉选项面板',timeout)).elementHandle({timeout});
    try{
      let completed=false;
      try{
        const result=await use(panel);
        completed=true;
        return result;
      }
      finally{
        if(completed||mode==='read'){
          await dismissChoice(frame,opener,popup,priorDialogs,timeout,mode);
          if(await panel.count())throw new Blocked('下拉面板已被替换，未操作新的弹层，请核对原页');
        }
      }
    }finally{await popup.dispose()}
  }finally{await Promise.all([opener,...priorDialogs].map(n=>n.dispose()))}
}

// An empty panel (or its first, incomplete render) is common while GXP
// loads the dictionary. Wait on actual rows, including codes and disabled
// flags, not on the expected number of choices.
async function stableOptions(panel:Locator,timeout:number){
  const deadline=Date.now()+timeout;
  const quiet=Math.min(160,Math.max(20,Math.floor(timeout/3)));
  let prior:string|undefined,since=0;
  do{
    const busy=await panel.evaluate(n=>!!n.closest('[aria-busy=true]')||
      [...n.querySelectorAll('[aria-busy=true],.ant-spin-spinning,.ant-select-loading')].some(s=>s.getClientRects().length));
    const state=busy?undefined:await panel.evaluate(readOptions);
    if(!state?.rows.length)prior=undefined;
    else{
      const signature=JSON.stringify(state);
      if(signature!==prior){prior=signature;since=Date.now()}
      else if(Date.now()-since>=quiet)return state;
    }
    await delay(Math.min(50,quiet));
  }while(Date.now()<deadline);
  throw new Blocked('下拉选项未加载或未稳定，不能核对完整列表');
}

/** A handed-back Ant popup is often portalled outside the form. Reuse it
 * only if its unique expanded combobox belongs to the requested control. */
export async function withChoicePanel<T>(root:Locator,frame:Frame,timeout:number,
  read:(panel:Locator)=>Promise<T>){
  const trigger=await one(root.locator(':scope:is(.ant-select-selector),.ant-select-selector:visible'),'下拉框',timeout);
  const panel=frame.locator('.ant-select-dropdown:visible');
  const existing=await panel.count();
  if(existing){
    if(existing!==1)throw new Blocked('已有多个下拉弹层，不能确认归属');
    const original=await panel.elementHandle({timeout});
    try{
      const owns=()=>trigger.evaluate((node,popup)=>{
        if(!popup.isConnected||!popup.getClientRects().length)return false;
        const owners=[...document.querySelectorAll('[role=combobox][aria-expanded=true]')].filter(box=>
          ['aria-controls','aria-owns'].some(attr=>box.getAttribute(attr)?.split(/\s+/).some(id=>{
            if(!id)return false;
            const list=document.querySelectorAll('#'+CSS.escape(id));
            return list.length===1&&popup.contains(list[0]);
          })));
        const [owner]=owners;
        return owners.length===1&&(node.closest('.ant-select')??node).contains(owner)&&
          !(owner instanceof HTMLInputElement&&owner.value.trim());
      },original);
      if(!await owns())throw new Blocked('已有下拉弹层，无法核实归属或列表已被筛选，请保留原页');
      const scroll=await original.evaluate(n=>n.querySelector('.rc-virtual-list-holder')?.scrollTop);
      try{
        const result=await read(panel);
        if(!await owns())throw new Blocked('读取期间下拉弹层已变化，请核对原页');
        return result;
      }finally{
        if(scroll!==undefined)await original.evaluate((n,top)=>{
          const holder=n.querySelector('.rc-virtual-list-holder');
          if(holder&&holder.scrollTop!==top)holder.scrollTop=top;
        },scroll);
      }
    }finally{await original.dispose()}
  }
  return withNewChoicePanel(trigger,frame,timeout,'read',read);
}

// Ant virtualizes the list by moving a small window. Read only overlapping
// windows, retaining positions (two options may legitimately share a label).
async function virtualOptions(panel:Locator,timeout:number) {
  const holder=await one(panel.locator('.rc-virtual-list-holder:visible'),'虚拟列表',timeout);
  const until=Date.now()+timeout;
  const all=new Map<number,{row:Option;end:number}>();
  let top=0;
  for(;;){
    if(Date.now()>until)throw new Blocked('虚拟列表未读全：列表未稳定');
    const state=await holder.evaluate(async(n,top)=>{
      if(n.scrollTop!==top)n.scrollTop=top;
      await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      const origin=n.getBoundingClientRect().top-n.scrollTop+n.clientTop;
      const positions=[...n.querySelectorAll<HTMLElement>('.ant-select-item-option')]
        .map(el=>el.getBoundingClientRect()).filter(r=>r.width)
        .map(r=>[Math.round(r.top-origin),Math.round(r.bottom-origin)]);
      return {positions,scroll:n.scrollTop,height:n.clientHeight,max:n.scrollHeight-n.clientHeight};
    },top);
    const {rows}=await panel.evaluate(readOptions);
    if(!rows.length||rows.length!==state.positions.length||!state.height)
      throw new Blocked('虚拟列表未读全：选项位置不明确');
    for(const [i,row] of rows.entries()){
      const [pos,end]=state.positions[i],prior=all.get(pos)?.row;
      if(prior&&(prior.label!==row.label||prior.disabled!==row.disabled||prior.value&&row.value&&prior.value!==row.value))
        throw new Blocked('下拉内容发生变化，请重新读取');
      if(!prior||!prior.value)all.set(pos,{row,end});
    }
    if(state.scroll>=state.max-1){
      const ordered=[...all].sort(([a],[b])=>a-b);
      if(ordered[0][0]>1||ordered.at(-1)![1].end<state.max+state.height-1||
          ordered.some(([p],i)=>i>0&&p>ordered[i-1][1].end+1))
        throw new Blocked('虚拟列表未读全：存在未加载的选项');
      return ordered.map(([,item])=>item.row);
    }
    top=Math.min(state.max,state.scroll+Math.max(1,Math.floor(state.height*0.8)));
  }
}

/** Collect the actual raw values, never invert an expected option dictionary. */
export async function collectChoices(root:Locator,frame:Frame,timeout:number,picture?:ChoiceSnapshot) {
  const native=await root.evaluate(n=>n.matches('select')||!!n.querySelector('select'));
  let rows:Option[];
  if(native){
    const select=await one(root.locator(':scope:is(select),select').filter({visible:true}),'原生下拉框',timeout);
    rows=(await stableOptions(select,timeout)).rows;
    if(picture){
      await select.click();
      try{await picture()}finally{await frame.page().keyboard.press('Escape')}
    }
  }else{
    rows=await withChoicePanel(root,frame,timeout,async panel=>{
      if(picture)await panel.evaluate(el=>{
        const holder=el.querySelector('.rc-virtual-list-holder');
        if(holder?.scrollTop)holder.scrollTop=0;
      });
      const first=await stableOptions(panel,timeout);
      await picture?.();
      const options=first.partial?await virtualOptions(panel,timeout):first.rows;
      // Some Ant versions expose raw codes only for the active item and its
      // neighbours. Move focus, never select, and fill just the missing codes.
      if(options.some(r=>r.value===null)&&(!first.partial||new Set(options.map(r=>r.label)).size===options.length)){
        const input=root.locator('input[role=combobox]');
        if(await input.count()===1&&await input.evaluate(n=>n===document.activeElement)){
          const byLabel=new Map(options.map(r=>[r.label,r]));
          const seen=new Set<string>();
          for(let i=0;i<=options.length&&options.some(r=>r.value===null);i++){
            const active=await input.getAttribute('aria-activedescendant');
            if(active&&seen.has(active))break;
            if(active)seen.add(active);
            if(!await input.evaluate(n=>n===document.activeElement&&n.getAttribute('aria-expanded')!=='false')||
              !await panel.isVisible())throw new Blocked('读取期间下拉框失去焦点，保留现场');
            await input.press('ArrowDown');
            await panel.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>done())));
            const next=await panel.evaluate(readOptions);
            if(!first.partial&&(next.partial||next.rows.length!==options.length))
              throw new Blocked('读取期间下拉列表项数发生变化');
            for(const [index,item] of next.rows.entries()){
              const target=first.partial?byLabel.get(item.label):options[index];
              if(!target||target.label!==item.label||target.disabled!==item.disabled||
                  target.value!==null&&item.value!==null&&target.value!==item.value)
                throw new Blocked('读取期间下拉选项内容发生变化');
              if(item.value!==null)target.value=item.value;
            }
          }
        }
      }
      // Capture the end even when some codes cannot be independently read.
      if(picture&&await panel.evaluate(async el=>{
        const holder=el.querySelector('.rc-virtual-list-holder');
        if(!holder||holder.scrollHeight<=holder.clientHeight+1)return false;
        holder.scrollTop=holder.scrollHeight;
        await new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
        return holder.scrollTop>0;
      }))await picture('end');
      if(options.some(o=>o.value===null)){
        const detail=await panel.evaluate(el=>{
          const list=el.querySelector('[role=listbox]');
          const codes=list?.querySelectorAll('[role=option]')??[];
          const active=document.activeElement;
          return {count:codes.length,indexed:Array.from(codes).filter(n=>n.id.startsWith(list!.id+'_')).length,
            focused:active?.matches('input[role=combobox]')??false};
        });
        throw new Blocked('下拉缺少可核实的完整选项原码（共 '+options.length+' 项，缺 '+
          options.filter(o=>o.value===null).length+' 项，无障碍节点 '+detail.count+'，带索引 '+detail.indexed+
          '，焦点在下拉框：'+(detail.focused?'是':'否')+'）');
      }
      return options;
    });
  }
  const missing=rows.filter(r=>r.value===null).length;
  if(!rows.length||missing)throw new Blocked('下拉缺少可核实的完整选项原码（共 '+rows.length+' 项，缺 '+missing+' 项）');
  return rows.map(r=>({value:r.value!,label:r.label,disabled:r.disabled}));
}
