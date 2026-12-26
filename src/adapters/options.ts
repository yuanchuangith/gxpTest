import type { Frame, Locator } from 'playwright';
import { Blocked } from '../types.js';
import { one } from './dom.js';
import { readOptions } from './native-ui.js';

type Option=ReturnType<typeof readOptions>['rows'][number];
type Snapshot=()=>Promise<unknown>;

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
export async function collectChoices(root:Locator,frame:Frame,timeout:number,picture?:Snapshot) {
  const native=await root.evaluate(n=>n.matches('select')||!!n.querySelector('select'));
  let rows:Option[];
  if(native){
    const select=await one(root.locator(':scope:is(select),select').filter({visible:true}),'原生下拉框',timeout);
    rows=(await select.evaluate(readOptions)).rows;
    if(picture){
      await select.click();
      try{await picture()}finally{await frame.page().keyboard.press('Escape')}
    }
  }else{
    const trigger=await one(root.locator(':scope:is(.ant-select-selector),.ant-select-selector:visible'),'下拉框',timeout);
    const panel=frame.locator('.ant-select-dropdown:visible');
    if(await panel.count())throw new Blocked('已有下拉弹层，不能确认归属');
    await trigger.click();
    try{
      await one(panel,'下拉选项面板',timeout);
      await panel.locator('.ant-select-item-option:visible,.ant-empty:visible').first().waitFor({state:'visible',timeout});
      const first=await panel.evaluate(readOptions);
      await picture?.();
      rows=first.partial?await virtualOptions(panel,timeout):first.rows;
      // Some Ant versions expose raw codes only for the active item and its
      // neighbours. Move focus, never select, and fill just the missing codes.
      if(rows.some(r=>r.value===null)&&new Set(rows.map(r=>r.label)).size===rows.length){
        const input=root.locator('input[role=combobox]');
        if(await input.count()===1&&await input.evaluate(n=>n===document.activeElement)){
          const missing=new Map(rows.filter(r=>r.value===null).map(r=>[r.label,r]));
          const seen=new Set<string>();
          for(let i=0;i<=rows.length&&missing.size;i++){
            const active=await input.getAttribute('aria-activedescendant');
            if(active&&seen.has(active))break;
            if(active)seen.add(active);
            await input.press('ArrowDown');
            await panel.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>done())));
            for(const item of (await panel.evaluate(readOptions)).rows){
              const target=missing.get(item.label);
              if(item.value!==null&&target){target.value=item.value;missing.delete(item.label)}
            }
          }
        }
      }
    }finally{
      if(await panel.count()===1){
        await trigger.press('Escape');
        await panel.waitFor({state:'hidden',timeout});
      }
    }
  }
  if(!rows.length||rows.some(r=>r.value===null))throw new Blocked('下拉缺少可核实的完整选项原码');
  return rows.map(r=>({value:r.value!,label:r.label,disabled:r.disabled}));
}
