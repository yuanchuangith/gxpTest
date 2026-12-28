import { errors, type ElementHandle, type Locator, type Page } from 'playwright';
import { listToolbarButton, one, quoted, toolbarOverflow, toolbarPanels, toolbarRadio } from '../adapters/dom.js';
import { type MenuCache, type MenuPath, pageContainer } from '../map/learning.js';
import { type MenuEntry, menuEntry, menuParent, openActions } from '../map/menu.js';
import { Blocked } from '../types.js';

const namedItem='[role=menuitem],.ant-menu-item,.ant-menu-submenu-title,.edocMenu-normalItem,'+
  '.edocMenu-popoverItem,.edocMenu-collMenuHeader,.inbiz-menu-item';
const item=namedItem+',:is(.ant-menu,.ant-menu-submenu) :is(a,button):not(:is('+namedItem+') *)';
type Step=MenuPath[number];
type Overflow={button:ElementHandle<Element>;panel:ElementHandle<Element>};
type MenuTarget=Locator|{page:Page;node:ElementHandle<Element>};
type Dispatch=(target:ElementHandle<Element>)=>Promise<void>;
const toolbarItem=':is([role=menuitem],.ant-dropdown-menu-item,.ant-menu-item,button[type=button])'+
  ':not([role=menuitem] *,.ant-dropdown-menu-item *,.ant-menu-item *)';
const labelMatch=(label:string)=>new RegExp('^\\s*'+label.split('').join('\\s*')+'\\s*$');
const pending='[data-unsaved=true]:visible,[data-dirty=true]:visible,.ant-modal:visible,.layui-layer:visible,'+
  'dialog:visible,[role=dialog]:visible,[role=alertdialog]:visible,.ant-select-dropdown:visible';
const workbenchEntries=new Map([
  ['wenjianbiangengliucheng','文件变更'],['newdocument','文件新增'],['documentreversion','文件修订']
]);
class MissingMenu extends Blocked {}

// Only a positively identified menu item can be searched globally. Plain text
// is allowed in GXP's top/left menu regions, never in the business form.
function candidate(page:Page,step:Step,parent?:MenuEntry) {
  const {kind,label}=step;
  const exact=new RegExp('^\\s*'+label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\s*$');
  if(kind==='address'){
    const value=quoted(label);
    const target=page.locator(item).and(page.locator('[data-form-navigation-address='+value+
      '],[data-component-key='+value+']')).filter({visible:true});
    const shortcut=workbenchEntries.get(label);
    return shortcut?target.filter({hasNotText:labelMatch(shortcut)}):target;
  }
  if(kind==='item'){
    const region=parent?page.locator(pageContainer(parent.route)).filter({visible:true}):page;
    const target=region.locator(item).filter({hasText:exact,visible:true});
    if(!parent&&(label==='文件列表'||label==='已生效文件')){
      // During a module switch the rail can be empty while an unrelated
      // business page is still visible. Its items aren't a flat menu.
      const left=pageContainer('left');
      return target.and(page.locator(left+' *, body:not(:has('+left+')) *:not(main *,[role=main] *)'));
    }
    return target;
  }
  if(kind==='entry'){
    if(!parent||!openActions.has(label)||!parent.buttons.includes(label))
      throw new Blocked('未核实该入口是只读导航：'+label);
    const buttons=page.locator(pageContainer(parent.route)).filter({visible:true})
      .locator('button:not(:is('+toolbarPanels+') *),'+toolbarRadio);
    return buttons.filter({hasText:labelMatch(label),visible:true});
  }
  const plain=page.locator(':not(button,button *,[role=button],[role=button] *,input,textarea)');
  return page.locator(pageContainer(kind)).getByText(label,{exact:true}).and(plain).filter({visible:true});
}

// GXP leaves the children of a collapsed group in layout. Playwright's
// :visible can match those children even though a different menu covers them.
// Only take the shortcut when it can actually receive the pointer. Otherwise
// open the mapped parents first; safeMenu still validates the final target.
async function directAvailable(page:Page,step:Step,hasPath:boolean){
  const target=candidate(page,step);
  if(!hasPath)return !!await target.count();
  return target.evaluateAll(nodes=>nodes.some(node=>{
    const box=node.getBoundingClientRect();
    const hit=document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);
    return !!hit&&node.contains(hit);
  }));
}

// After a module switch, the left rail may render either a collapsed
// document group or the flat menu of an older shell. Wait for either, not
// for the group alone, then test whether the child can receive the click.
async function documentListOpen(page:Page,group:MenuPath,child:MenuPath,timeout:number){
  const expected=[...group,...child].map(step=>candidate(page,step)).reduce((a,b)=>a.or(b));
  try{await expected.first().waitFor({state:'visible',timeout})}
  catch(error){
    if(error instanceof errors.TimeoutError)throw new Blocked('未找到左侧菜单：文件列表 / 已生效文件');
    throw error;
  }
  for(const item of child)if(await directAvailable(page,item,true))return true;
  return documentsExpanded(page);
}

// Some accounts have only 待执行文件 under 文件列表. Its visibility is
// evidence of an expanded group, never an alternative page to click.
async function documentsExpanded(page:Page){
  const rail=page.locator(pageContainer('left')).filter({visible:true});
  const header=rail.getByText('文件列表',{exact:true}).filter({visible:true});
  if(await rail.count()!==1||await header.count()!==1)return false;
  const state=await header.evaluate(n=>n.getAttribute('aria-expanded')??n.closest(
    '.edocMenu-collMenuHeader,.ant-menu-submenu-title,[role=menuitem]')?.getAttribute('aria-expanded'));
  if(state!=null)return state==='true';
  const sibling:Step={kind:'left',label:'待执行文件'};
  return await candidate(page,sibling).count()===1&&await directAvailable(page,sibling,true);
}

// Inspect all exact matches together: a list toolbar and a row may both say
// "新增". Click the same checked node, never a replacement at the same index.
async function safeMenu(target:MenuTarget,label:string,parent:MenuEntry|undefined,kind:Step['kind'],check:(url:string)=>void,
  timeout:number,overflow?:Overflow,dispatch?:Dispatch){
  const page='node' in target?target.page:target.page();
  const nodes='node' in target?[target.node]:await target.elementHandles() as ElementHandle<Element>[];
  if(!nodes.length)throw new Blocked('未找到菜单入口：'+label);
  const denied=(reason:string)=>new Blocked('导航入口「'+label+'」位于业务区或不可用（命中: '+reason+'）');
  try{
    const evidence=await page.evaluate(({nodes,scope,namedItem,toolbar,radio,overflow,toolbarPanels})=>{
      function blocked(n:Element) {
        if(n.closest('dialog,[role=dialog],[role=alertdialog],.ant-modal,.layui-layer'))return '业务弹窗';
        if(n.closest('.TableBody,.ant-table-tbody,.ant-table tbody,.ant-table-row,[role=row],[role=gridcell],[data-row-key]'))return '数据表行';
        // A role=menuitem wrapper may itself contain the actionable node.
        if(n.closest('[data-write]')||n.querySelector('[data-write]'))return '写入标记';
        if(n.closest(':disabled,[aria-disabled=true],.ant-dropdown-menu-item-disabled,.ant-menu-item-disabled')||
            n.querySelector(':disabled,[aria-disabled=true]'))return '控件禁用';
        const editable='[contenteditable]:not([contenteditable=false]),input,textarea,select,[role=textbox]';
        const headerRadio=scope&&radio&&n.matches(radio)&&n.querySelectorAll(editable).length===1;
        if(n.closest(editable)||n.querySelector(editable)&&!headerRadio)return '可编辑控件';
        if(n.querySelectorAll('button,a[href]').length>1)return '菜单入口不唯一';
        const button=n.closest('button')??n.querySelector('button');
        if(button?.matches('[type=submit]')||button?.form&&button.type==='submit')return '提交按钮，非菜单入口';
        if(button?.type==='reset')return '表单重置';
        const pageRoot='[class^="pageContainer_"],[class*=" pageContainer_"]';
        const region=overflow?overflow.panel.closest(pageRoot):n.closest(scope??pageRoot);
        if(scope&&overflow){
          const {button:owner,panel}=overflow;
          // A common shell can own both the page and Ant's portal. A sibling
          // business page, unlike a shell, cannot contain the trigger.
          if(!owner.isConnected||!owner.closest(scope)||!panel.contains(n)||n.closest(toolbarPanels)!==panel||
             region&&!region.contains(owner))return '浮层不属于当前列表';
          const ids=['aria-controls','aria-owns','aria-describedby'].flatMap(k=>
            owner.getAttribute(k)?.split(/\s+/).filter(Boolean)??[]);
          const refs=ids.flatMap(id=>{
            const targets=document.querySelectorAll('#'+CSS.escape(id));
            return targets.length===1?[targets[0]]:[];
          });
          if(refs.length&&!refs.some(ref=>panel.contains(ref)||ref.contains(panel)))return '浮层归属不符';
        }else if(scope&&!region)return '不在已核实的父页面';
        // An outer table/form can be the page shell. Inside a form, require
        // a mapped parent -> child entry and an actual list toolbar button.
        const row=n.closest('tbody,tr');
        if(row){
          const table=row.closest('table');
          if(table?.querySelector(':scope > thead')||table?.matches('[role=grid],[role=table]'))return '数据表行';
          const shell=region ? !region.contains(row)||region.matches('.pageContainer_top,.pageContainer_left')
            : n.closest('nav,[role=menu],.ant-menu,.ant-menu-submenu,'+namedItem);
          if(!shell&&!table?.matches('[role=presentation],[role=none]'))return '数据表行';
        }
        if(scope&&!overflow&&region?.contains(n.closest('form'))&&!headerRadio&&!(toolbar&&n.matches(toolbar)))
          return '表单内控件，非菜单入口';
        const text=(n.textContent??'').trim();
        if(!text||text.length>100)return '菜单文本无效';
        const write=/^(保存|暂存|发起|提交|发布|删除|终止|撤销|同意|审批|退回|退出登录|切换机构)/;
        const names=[text,button?.textContent,(button??n).getAttribute('aria-label')];
        if(names.some(name=>name&&write.test(name.replace(/\s/g,''))))return '写操作';
      }
      const reasons=nodes.map(blocked);
      const index=reasons.indexOf(undefined);
      if(index<0)return {reason:reasons[0]};
      if(reasons.lastIndexOf(undefined)!==index)return {reason:'菜单入口不唯一'};
      const n=nodes[index];
      const link=n.closest<HTMLAnchorElement>('a[href]')??n.querySelector<HTMLAnchorElement>('a[href]');
      return {index,text:(n.textContent??'').trim(),link:link?.href};
    },{nodes,scope:parent&&pageContainer(parent.route),namedItem,overflow,toolbarPanels,toolbar:kind==='entry'?listToolbarButton:undefined,
      radio:kind==='entry'?toolbarRadio:undefined});
    if(evidence.index===undefined)throw denied(evidence.reason!);
    check(page.url());
    if(evidence.link){
      try{check(evidence.link)}
      catch{throw denied('链接未获许可')}
    }
    if(dispatch)await dispatch(nodes[evidence.index]);
    else await nodes[evidence.index].click({timeout});
    return evidence.text;
  }finally{
    if(!('node' in target))await Promise.all(nodes.map(n=>n.dispose()));
  }
}

/** A hover-triggered Ant popover can start closing on the first click. */
async function hoverOpensPanel(page:Page,button:ElementHandle<Element>,existing:ElementHandle[],timeout:number){
  await button.hover({timeout});
  try{
    const opened=await page.waitForFunction(({existing,toolbarPanels})=>
      [...document.querySelectorAll(toolbarPanels)].some(panel=>!existing.includes(panel)&&
        panel.getClientRects().length&&getComputedStyle(panel).visibility==='visible'),
      {existing,toolbarPanels},{timeout:Math.min(500,timeout/2)});
    await opened.dispose();
    return true;
  }catch(e){
    if(e instanceof errors.TimeoutError)return false;
    throw e;
  }
}

/** Capture the item and its new portal together. Looking it up again by text
 * during the opening animation can lose it or match a pre-existing popover. */
async function newPanel(page:Page,existing:ElementHandle[],label:string,timeout:number) {
  try{
    const result=await page.waitForFunction(({existing,label,toolbarPanels,toolbarItem})=>{
      const visible=(n:Element)=>{
        const box=n.getBoundingClientRect();
        return box.width>0&&box.height>0&&getComputedStyle(n).visibility==='visible';
      };
      const matches=[...document.querySelectorAll(toolbarPanels)].filter(panel=>
        !existing.includes(panel)&&visible(panel)).flatMap(panel=>
          [...panel.querySelectorAll(toolbarItem)].filter(n=>
            n.closest(toolbarPanels)===panel&&visible(n)&&n.textContent?.replace(/\s/g,'')===label));
      return matches.length>1?'ambiguous':matches[0];
    },{existing,label,toolbarPanels,toolbarItem},{timeout});
    const node=result.asElement();
    if(!node){
      await result.dispose();
      throw new Blocked('本次列表更多菜单不唯一：'+label);
    }
    try{
      await node.waitForElementState('stable',{timeout});
      const panel=await node.evaluateHandle((n,selector)=>n.closest(selector)!,toolbarPanels);
      return {node,panel};
    }catch(error){
      await node.dispose();
      throw error;
    }
  }catch(e){
    if(e instanceof errors.TimeoutError)throw new Blocked('未找到本次列表更多菜单入口：'+label);
    throw e;
  }
}

function sameTrigger(toggle:Locator,button:ElementHandle<Element>){
  return toggle.evaluateAll((nodes,original)=>nodes.length===1&&nodes[0]===original&&
    /^(更多|更多操作)?$/.test((original.textContent??'').replace(/\s/g,''))&&
    /^(更多|更多操作|菜单)?$/.test(original.getAttribute('aria-label')??''),button);
}

async function closeInspectedMenu(page:Page,{button,panel}:Overflow,toggle:Locator,label:string,
  timeout:number,check:(url:string)=>void,verify:()=>Promise<void>){
  const hidden=async(ms:number)=>{
    try{await panel.waitForElementState('hidden',{timeout:ms});return true}
    catch(e){if(e instanceof errors.TimeoutError)return false;throw e}
  };
  await verify();
  check(page.url());
  // Hover menus reopen on a second click. Leave the viewport in a single
  // move so no neighbouring toolbar action or row can receive the pointer.
  await page.mouse.move(-1,-1);
  if(await hidden(Math.min(700,timeout/2)))return;
  await verify();
  check(page.url());
  if(!await panel.isVisible())return;
  if(await page.locator(pending).count()||!await sameTrigger(toggle,button))
    throw new Blocked('核对「'+label+'」后列表或更多按钮已变化，未点击其他控件');
  // A click-only menu may be dismissed only with its original trigger.
  try{
    if(!await panel.isVisible())return;
    await button.click({timeout});
    await page.mouse.move(-1,-1);
    if(await hidden(timeout))return;
  }catch(e){if(!(e instanceof errors.TimeoutError))throw e}
  throw new Blocked('已核对「'+label+'」入口，但原列表更多菜单未能收起；未点击菜单项，请先检查原页面');
}

async function foldedEntry(page:Page,parent:MenuEntry,direct:Locator,label:string,check:(url:string)=>void,
  timeout:number,verify:()=>Promise<void>,dispatch?:Dispatch,inspectOnly=false){
  const root=page.locator(pageContainer(parent.route)).filter({visible:true});
  const toggle=root.locator(toolbarOverflow).filter({visible:true});
  await one(direct.or(toggle).first(),'菜单入口：'+label,timeout);
  if(!await toggle.count()||await direct.evaluateAll(nodes=>nodes.some(n=>
    !n.closest('.TableBody,.ant-table-tbody,tr,[role=row],[role=gridcell],[data-row-key]'))))return;
  const panels=page.locator(toolbarPanels).filter({visible:true});
  const button=await (await one(toggle,'列表更多菜单',timeout)).elementHandle({timeout});
  let existing:ElementHandle[]=[];
  try{
    if(!await sameTrigger(toggle,button))
      throw new Blocked('未核实父列表的折叠菜单');
    existing=await panels.elementHandles();
    check(page.url());
    if(label!=='复制'||!await hoverOpensPanel(page,button,existing,timeout)){
      await verify();
      check(page.url());
      if(await page.locator(pending).count()||!await sameTrigger(toggle,button))
        throw new Blocked('展开列表菜单前页面或更多按钮已变化');
      await button.click({timeout});
    }
    const {panel,node}=await newPanel(page,existing,label,timeout);
    try{
      await verify();
      if(await page.locator(pending).count())throw new Blocked('展开列表菜单后有未保存内容或弹窗');
      const text=await safeMenu({page,node},label,parent,'entry',check,timeout,{button,panel},dispatch);
      if(inspectOnly&&await panel.isVisible())
        await closeInspectedMenu(page,{button,panel},toggle,label,timeout,check,verify);
      return text;
    }finally{await Promise.all([panel.dispose(),node.dispose()])}
  }finally{await Promise.all([button,...existing].map(node=>node.dispose()))}
}

/** Copy creates a new application. Only the guarded write path may dispatch
 * the checked handle, after persisting its own pending-write checkpoint. */
export async function withRecordCopy(page:Page,timeout:number,check:(url:string)=>void,verify:()=>Promise<void>,dispatch:Dispatch,
  inspectOnly=false){
  const parent=menuEntry('shenqingjilu','rms');
  const label='复制';
  if(!parent?.buttons.includes(label)||!dispatch)throw new Blocked('未核实申请记录复制入口');
  await verify();
  if(await page.locator(pending).count())throw new Blocked('申请记录存在未保存内容或弹窗');
  const root=await one(page.locator(pageContainer(parent.route)).filter({visible:true}),'申请记录列表',timeout);
  const direct=root.locator(listToolbarButton+','+toolbarRadio).filter({visible:true,hasText:labelMatch(label)});
  return await foldedEntry(page,parent,direct,label,check,timeout,verify,dispatch,inspectOnly)??
    safeMenu(direct,label,parent,'entry',check,timeout,undefined,dispatch);
}

function arrived(page:Page,route:string,pageKey:string){
  const container=page.locator(pageContainer(route)).filter({visible:true});
  // The legacy workflow embeds its two grids directly in the application
  // page. A visible, uniquely keyed grid identifies that specific view.
  if(pageKey!=='taskMonitor'&&pageKey!=='todo')return container;
  const key=pageKey==='taskMonitor'?'instanceGrid':'todoGrid';
  const grid=page.locator('[data-component-key="'+key+'"],[controlid="'+key+'"]').filter({visible:true});
  const routes=pageKey==='todo'?['wenjian-wodedaiban','wendang-wodedaiban','qms_mypendingtasks']:[route];
  // A legacy grid is acceptable only outside an identified module view.
  const exclude=routes.map(name=>pageContainer(name)+' *').join(',');
  return container.or(grid.and(page.locator(':not('+exclude+',dialog *,.ant-modal *,[role=dialog] *)')));
}

// A dashboard may have no named page container. Anchor the three file
// shortcuts to the nearest visible card, not the entire form or page.
async function workbenchShortcut(title:Locator,label:string){
  return title.evaluateHandle((heading,{labels,label,workbench,rail})=>{
    const visible=(n:Element)=>{
      const r=n.getBoundingClientRect();
      return r.width>0&&r.height>0&&getComputedStyle(n).visibility==='visible'&&
        !n.closest('[hidden],[aria-hidden=true]');
    };
    const text=(n:HTMLElement)=>n.innerText.replace(/\s/g,'');
    const boundary=heading.closest('article,aside,section,[role=region],.ant-card');
    const controls='input:not([type=hidden]),textarea,select,[contenteditable=true],'+
      '[role=textbox],[role=tab],[role=grid],[role=table],.ant-table,.GxpSmartTables';
    let card=heading.parentElement;
    let tiles:HTMLElement[]=[];
    while(card&&!card.matches('body,html,'+workbench)){
      const matches=[...card.querySelectorAll<HTMLElement>('*')].filter(n=>
        n instanceof HTMLElement&&visible(n)&&labels.includes(text(n)));
      // Select the innermost exact label even when each character is a span.
      tiles=matches.filter(n=>!matches.some(other=>n!==other&&n.contains(other)));
      if(tiles.length||card===boundary)break;
      card=card.parentElement;
    }
    if(!card||!tiles.length)return '标题下没有可见文件快捷项';
    if(card.closest(rail+',nav,[role=menu],dialog,[role=dialog],.ant-modal,.layui-layer')||
       [...card.querySelectorAll(controls)].some(visible))return '快捷入口与导航、编辑区或表格混在一起';
    const actions:HTMLElement[]=[];
    for(const name of labels){
      const entries=tiles.filter(tile=>text(tile)===name);
      if(entries.length!==1)return '未找到唯一可见的「'+name+'」';
      actions.push(entries[0]);
    }
    // All three entries must belong to distinct sibling tiles. The dashboard
    // heading itself may be a sibling, but never inside any of those tiles.
    let group=actions[0].parentElement;
    while(group&&!actions.every(tile=>group!.contains(tile)))group=group.parentElement;
    if(!group||!card.contains(group))return '三个文件快捷项不在同一组';
    const branches=actions.map(tile=>{
      while(tile.parentElement!==group)tile=tile.parentElement!;
      return tile;
    });
    if(new Set(branches).size!==labels.length||branches.some(n=>n.contains(heading)))
      return '三个文件快捷项不属于独立的同级入口';
    if(!card.parentElement?.closest(workbench)){
      // Without a named container, both live landmarks must be outside
      // this card, on the same dashboard and below the application shell.
      let manage=false,tasks=false;
      for(let desk=card.parentElement;desk&&!desk.matches('body,html');desk=desk.parentElement){
        if(desk.querySelector(rail))break;
        for(const node of desk.querySelectorAll<HTMLElement>('*')){
          if(!(node instanceof HTMLElement)||card.contains(node)||node.contains(card)||!visible(node))continue;
          const value=text(node);
          if(value.includes('管理组件'))manage=true;
          if(value.includes('待办事项'))tasks=true;
        }
        if(manage&&tasks)break;
      }
      if(!manage)return '同一工作台未找到可见的「管理组件」';
      if(!tasks)return '同一工作台未找到可见的「待办事项」';
    }
    return actions[labels.indexOf(label)];
  },{labels:[...workbenchEntries.values()],label,workbench:pageContainer('workbench'),
    rail:pageContainer('left')+','+pageContainer('top')});
}

// This is a UI-only fallback for accounts without the effective-files list.
// Never use a title elsewhere in the shell, a guessed URL or a second opener.
async function workbenchEntry(page:Page,route:string,label:string,destination:Locator,timeout:number,
  check:(url:string)=>void,verify:()=>Promise<void>){
  const rail=page.locator(pageContainer('left')).filter({visible:true});
  const unavailable='当前账号的文件列表未显示「已生效文件」，请核对菜单权限或工作台「快捷入口 → '+label+'」';
  if(!await documentsExpanded(page)||await rail.getByText('已生效文件',{exact:true}).filter({visible:true}).count())
    throw new Blocked('未确认文件列表展开或已生效文件入口状态，不切换工作台');
  const clean=async()=>{
    await verify();
    check(page.url());
    if(await page.locator(pending+',.ant-popover:visible,.ant-dropdown:visible,.ant-drawer-content:visible').count())
      throw new Blocked('有未保存内容或弹窗，不使用工作台快捷入口');
  };
  const click=async(target:MenuTarget,text:string)=>{
    await clean();
    await safeMenu(target,text,undefined,'item',check,timeout,undefined,async node=>{
      const safe=await node.evaluate((n,route)=>{
        if(n.closest('[data-write],[aria-disabled=true],[data-unsaved=true],[data-dirty=true]'))return false;
        const link=n.closest<HTMLAnchorElement>('a[href]')??n.querySelector<HTMLAnchorElement>('a[href]');
        if(!link)return true;
        if(link.target&&link.target!=='_self'||link.hasAttribute('download'))return false;
        const url=new URL(link.href,location.href);
        return url.origin===location.origin&&url.pathname===location.pathname&&url.search===location.search&&
          (!url.hash||url.hash==='#/'+route||url.hash==='#'+route);
      },text==='工作台'?'workbench':route);
      if(!safe)throw new Blocked('工作台入口不是当前应用的只读导航：'+text);
      await node.click({timeout});
    });
  };
  const title=page.getByText(labelMatch('快捷入口')).filter({visible:true});
  if(!await title.count()){
    const tabs=':is([role=tab],.ant-tabs-tab,.layui-tab-title>li,.inbiz-tabs-tab,[class*="tab-item" i])';
    const tab=page.getByText('工作台',{exact:true}).and(page.locator(':is('+tabs+','+tabs+' *)'+
      ':not('+pageContainer('top')+' *,'+pageContainer('left')+' *)')).filter({visible:true});
    if(await tab.count()!==1)throw new Blocked(unavailable+'，未找到唯一的工作台标签');
    if(!await tab.evaluate(n=>!!n.closest('[aria-selected=true],.ant-tabs-tab-active,.layui-this')))
      await click(tab,'工作台');
    await title.first().waitFor({state:'visible',timeout}).catch(()=>{throw new Blocked(unavailable+'，工作台未显示快捷入口标题')});
  }
  if(await title.count()!==1)throw new Blocked(unavailable+'，快捷入口区域不唯一');
  const result=await workbenchShortcut(title,label);
  try{
    const node=result.asElement();
    if(!node)throw new Blocked(unavailable+'，未确认工作台独立快捷入口：'+await result.jsonValue());
    await click({page,node},label);
  }finally{await result.dispose()}
  await one(destination,'工作台「'+label+'」对应的目标页面 '+route+'（已点击，不重复打开，请核对入口权限和页面容器）',timeout);
  await verify();
  return label;
}

// Only a configured address may open a route-only view. Never learn a URL
// for a draft, a toolbar action, or a form that needs a selected parent row.
export function spaAddress(source:string,address:string|undefined,entry?:MenuEntry){
  if(!address||!entry||entry.requiresRow||entry.open==='candidate')return;
  if(entry.open==='route' ? !menuParent(entry) : openActions.has(entry.path.at(-1)!))return;
  const current=new URL(source),url=new URL(address,current);
  if(current.origin!==url.origin||current.pathname!==url.pathname||current.search||url.search||
     url.username||url.password||!/^#\/?[\w.-]+(?:\/[\w.-]+)*$/.test(url.hash))return;
  const tokens=url.hash.slice(1).split('/');
  if(tokens.includes('.')||tokens.includes('..'))return;
  if([entry.route,...entry.aliases??[]].includes(tokens.at(-1)!))return url.href;
}

export async function followMenu(page:Page,pageKey:string,entry:MenuEntry|undefined,title:string|undefined,
  timeout:number,check:(url:string)=>void,verify:()=>Promise<void>,cache?:MenuCache,
  spa?:{route?:string;menuRoutes:Map<string,string>},configured?:string) {
  const route=entry?.route??pageKey;
  if(entry?.requiresRow)throw new Blocked('该页面需先按本单业务键唯一定位数据行：'+entry.title);
  if(entry?.open==='candidate')throw new Blocked('仅核实发布路由，菜单路径仍待标定：'+entry.title+' / '+route);
  const destination=arrived(page,route,pageKey);
  const parent=entry&&menuParent(entry);
  const direct:MenuPath=[{kind:'address',label:route}];
  if(pageKey!==route)direct.push({kind:'address',label:pageKey});
  const fallback=entry?.open==='route'&&!!parent;
  const path=entry&&(entry.open==='menu'||fallback)?entry.path:[];
  const legacy=pageKey==='todo'||pageKey==='taskMonitor';
  if(title&&(!entry||legacy||entry.open==='menu'&&title===entry.title))
    direct.push({kind:'item',label:title});

  // A route may cross several toolbars (已生效文件 → 变更 → 新增).
  // Scope each toolbar or nested menu to its own verified parent page.
  const parents=new Map<number,MenuEntry>();
  for(let p=parent;p;p=menuParent(p))parents.set(p.path.length,p);
  const stages:MenuPath[]=path.map((label,i)=>{
    if(parents.has(i))return [{kind:openActions.has(label)?'entry':'item',label}];
    return [{kind:i===0?'top':'left',label},{kind:'item',label}];
  });
  const prior=cache?.path;
  let cached=!!prior?.length;
  const invalidate=()=>{if(cached){cache!.invalidate();cached=false}};
  const same=(a:Step,b:Step)=>a.kind===b.kind&&a.label===b.label;
  const used:MenuPath=[];
  let startAt=0;
  const select=async(options:MenuPath,parent?:MenuEntry)=>{
    const prev=prior?.[startAt+used.length];
    if(cached&&prev&&options.some(s=>same(s,prev))){
      const target=candidate(page,prev,parent);
      if(await target.count())return {target,step:prev};
    }
    invalidate();
    const choices=options.map(step=>({target:candidate(page,step,parent),step}));
    for(const choice of choices)if(await choice.target.count())return choice;
    const expected=choices.map(c=>c.target).reduce((a,b)=>a.or(b));
    await expected.first().waitFor({state:'visible',timeout}).catch(e=>{if(!(e instanceof errors.TimeoutError))throw e});
    for(const choice of choices)if(await choice.target.count())return choice;
    throw new MissingMenu('未找到菜单入口：'+options[0].label);
  };
  const click=async(options:MenuPath,parent?:MenuEntry)=>{
    if(parent)await one(page.locator(pageContainer(parent.route)).filter({visible:true}),'入口父页面 '+parent.title,timeout);
    if(used.length&&await page.locator(pending).count())throw new Blocked('导航过程中出现未保存内容或弹窗');
    if(parent&&options[0].kind==='entry'){
      const actual=await foldedEntry(page,parent,candidate(page,options[0],parent),options[0].label,check,timeout,verify);
      if(actual){used.push(options[0]);return actual}
    }
    const {target,step}=await select(options,parent);
    const label=step.kind==='address'?title??entry?.title??step.label:step.label;
    // An expanded group is a toggle, not a page. Re-clicking it strands
    // children that are still in the DOM behind the neighbouring group.
    if(options[0].kind==='left'&&options!==stages.at(-1)&&await target.count()===1&&
       await target.evaluate(n=>!!n.closest('.edocMenu-collMenuHeader[aria-expanded=true],'+
         '.ant-menu-submenu-title[aria-expanded=true],[role=menuitem][aria-expanded=true]')||
         !!n.closest('.ant-menu-submenu-title')?.parentElement?.matches('.ant-menu-submenu-open'))){
      used.push(step);
      return label;
    }
    const actual=await safeMenu(target,label,parent,step.kind,check,timeout);
    used.push(step);
    return actual;
  };
  const reached=async()=>{
    await destination.first().waitFor({state:'visible',timeout:Math.min(timeout,500)}).catch(()=>{});
    await verify();
    const count=await destination.count();
    if(count>1)throw new Blocked('业务页面容器不唯一：'+route);
    if(count===1)return true;
    if(await page.locator(pending).count())
      throw new Blocked('页面直达后有未保存内容或弹窗，不继续菜单导航');
    return false;
  };
  try{
    const found=await destination.count();
    if(found>1)throw new Blocked('业务页面容器不唯一：'+route);
    if(found===1)return title??entry?.title??pageKey;
    const address=spaAddress(page.url(),configured??(entry?.open==='menu'?spa?.menuRoutes.get(route):undefined),entry);
    if(address&&address!==page.url()){
      check(address);
      const before=page.url();
      await page.evaluate(({before,hash})=>{
        if(location.href!==before)throw new Error('导航期间页面已变化');
        location.hash=hash;
      },{before,hash:new URL(address).hash});
      if(await reached()){
        if(cached)cache!.hit();
        return title??entry?.title??pageKey;
      }
      spa?.menuRoutes.delete(route);
    }
    // A direct address can be available before opening a parent menu.
    let sequence=stages;
    if(cached&&prior?.length===1&&direct.some(s=>same(s,prior[0]))&&
      await directAvailable(page,prior[0],!!stages.length))sequence=[direct];
    else if(!cached||prior?.length!==stages.length){
      for(const option of direct){
        if(await directAvailable(page,option,!!stages.length)){sequence=[direct];break}
      }
    }
    if(!sequence.length)sequence=[direct];
    let actual='';
    if(fallback&&sequence[0]===direct){
      actual=await click(direct);
      if(await reached()){
        if(cached)cache!.hit();
        else cache?.save(used);
        return actual;
      }
      if(openActions.has(actual.replace(/\s/g,'')))
        throw new Blocked('已点击表单入口，请核对目标页面，不重复打开：'+route);
      invalidate();
      used.length=0;
      sequence=stages;
    }
    for(const [i,p] of parents){
      if(sequence[i]&&await page.locator(pageContainer(p.route)).filter({visible:true}).count()){
        startAt=i;
        break;
      }
    }
    for(let i=startAt;i<sequence.length;i++){
      if(entry?.module==='dms'&&sequence[i][0].label==='文件列表'&&sequence[i+1]?.[0].label==='已生效文件'&&
          await documentListOpen(page,sequence[i],sequence[i+1],timeout))continue;
      if(route==='wendang-wodedaiban'&&sequence[i][0].label==='流程审批'&&
          await directAvailable(page,{kind:'left',label:'我的待办'},true)){
        // Older shells and expanded groups both expose the item directly.
        // Do not toggle a group closed on the next approval.
        continue;
      }
      try{actual=await click(sequence[i],parents.get(i))}
      catch(error){
        const shortcut=entry?.module==='dms'&&sequence[i][0].label==='已生效文件'&&
          sequence[i-1]?.[0].label==='文件列表'&&workbenchEntries.get(route);
        if(!shortcut||!(error instanceof MissingMenu))throw error;
        invalidate();
        return await workbenchEntry(page,route,shortcut,destination,timeout,check,verify);
      }
    }
    await one(destination,'目标页面 '+route,timeout);
    await verify();
    const verified=entry?.open==='menu'&&spaAddress(page.url(),spa?.route,entry);
    if(verified&&verified===page.url())spa?.menuRoutes.set(route,verified);
    if(cached)cache!.hit();
    else if(startAt===0)cache?.save(used);
    return actual;
  }catch(e){
    invalidate();
    throw e;
  }
}
