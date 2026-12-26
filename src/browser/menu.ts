import type { Locator, Page } from 'playwright';
import { one, quoted } from '../adapters/dom.js';
import { type MenuCache, type MenuPath, pageContainer } from '../map/learning.js';
import { type MenuEntry, menuParent } from '../map/menu.js';
import { Blocked } from '../types.js';

const item='[role=menuitem],.ant-menu-item,.ant-menu-submenu-title,.edocMenu-normalItem,'+
  '.edocMenu-popoverItem,.edocMenu-collMenuHeader,.inbiz-menu-item';
const openActions=new Set(['新增','变更','修订','分发信息调整','申请']);
type Step=MenuPath[number];

// Only a positively identified menu item can be searched globally. Plain text
// is allowed in GXP's top/left menu regions, never in the business form.
function candidate(page:Page,step:Step,parent?:MenuEntry) {
  const {kind,label}=step;
  const exact=new RegExp('^\\s*'+label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\s*$');
  if(kind==='address'){
    const value=quoted(label);
    return page.locator(item).and(page.locator('[data-form-navigation-address='+value+
      '],[data-component-key='+value+']')).filter({visible:true});
  }
  if(kind==='item')return page.locator(item).filter({hasText:exact,visible:true});
  if(kind==='entry'){
    if(!parent||!openActions.has(label)||!parent.buttons.includes(label))
      throw new Blocked('未核实该入口是只读导航：'+label);
    const buttons=page.locator(pageContainer(parent.route)).filter({visible:true})
      .locator('button:not(tbody *,form *,[role=dialog] *,[type=submit])');
    return buttons.filter({hasText:new RegExp('^\\s*'+label.split('').join('\\s*')+'\\s*$'),visible:true});
  }
  const plain=page.locator(':not(button,button *,[role=button],[role=button] *,input,textarea)');
  return page.locator(pageContainer(kind)).getByText(label,{exact:true}).and(plain).filter({visible:true});
}

async function safeMenu(target:Locator,check:(url:string)=>void){
  const evidence=await target.evaluate(n=>{
    if(n.closest('form,tbody,tr,[role=row],[role=dialog],[role=alertdialog],.ant-modal,.layui-layer,'+
      '[contenteditable=true],[aria-disabled=true],[data-write],button[type=submit]'))return;
    const text=(n.textContent??'').trim();
    if(!text||text.length>100||/^(保存|暂存|发起|提交|发布|删除|终止|撤销|同意|审批|退回|退出登录|切换机构)$/.test(text.replace(/\s/g,'')))return;
    return {text,link:n.closest<HTMLAnchorElement>('a[href]')?.href};
  });
  if(!evidence)throw new Blocked('导航入口位于业务区或不是只读菜单');
  if(evidence.link)check(evidence.link);
  return evidence.text;
}

function arrived(page:Page,route:string,pageKey:string){
  const container=page.locator(pageContainer(route)).filter({visible:true});
  // The legacy workflow embeds its two grids directly in the application
  // page. A visible, uniquely keyed grid identifies that specific view.
  if(pageKey!=='taskMonitor'&&pageKey!=='todo')return container;
  const key=pageKey==='taskMonitor'?'instanceGrid':'todoGrid';
  const grid=page.locator('[data-component-key="'+key+'"],[controlid="'+key+'"]').filter({visible:true});
  return container.or(grid.and(page.locator(':not('+pageContainer(route)+' *)')));
}

// Reuse only a verified, same-document menu route. Never infer a URL for
// a draft, a toolbar action, or a form that needs a selected parent row.
export function spaAddress(source:string,address:string|undefined,entry?:MenuEntry){
  if(!address||!entry||entry.open!=='menu'||openActions.has(entry.path.at(-1)!))return;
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
  const destination=arrived(page,route,pageKey);
  const parent=entry&&menuParent(entry);
  const direct:MenuPath=[{kind:'address',label:route}];
  if(pageKey!==route)direct.push({kind:'address',label:pageKey});
  const path=entry?.open==='menu'?entry.path:[];
  const legacy=pageKey==='todo'||pageKey==='taskMonitor';
  if(title&&(!entry||legacy||entry.open==='menu'&&title===entry.title))
    direct.push({kind:'item',label:title});

  const stages:MenuPath[]=path.map((label,i)=>{
    if(i===path.length-1&&parent?.buttons.includes(label)&&openActions.has(label))
      return [{kind:'entry',label}];
    return [{kind:i===0?'top':'left',label},{kind:'item',label}];
  });
  const prior=cache?.path;
  let cached=!!prior?.length;
  const invalidate=()=>{if(cached){cache!.invalidate();cached=false}};
  const same=(a:Step,b:Step)=>a.kind===b.kind&&a.label===b.label;
  const used:MenuPath=[];
  let startAt=0;
  const select=async(options:MenuPath)=>{
    const prev=prior?.[startAt+used.length];
    if(cached&&prev&&options.some(s=>same(s,prev))){
      const target=candidate(page,prev,parent);
      if(await target.count()===1)return {target,step:prev};
    }
    invalidate();
    const choices=options.map(step=>({target:candidate(page,step,parent),step}));
    for(const choice of choices)if(await choice.target.count())return choice;
    const expected=choices.map(c=>c.target).reduce((a,b)=>a.or(b));
    await expected.first().waitFor({state:'visible',timeout}).catch(()=>{});
    for(const choice of choices)if(await choice.target.count())return choice;
    throw new Blocked('未找到菜单入口：'+options[0].label);
  };
  try{
    const found=await destination.count();
    if(found>1)throw new Blocked('业务页面容器不唯一：'+route);
    if(found===1)return title??entry?.title??pageKey;
    const address=spaAddress(page.url(),configured??spa?.menuRoutes.get(route),entry);
    if(address&&address!==page.url()){
      check(address);
      const before=page.url();
      await page.evaluate(({before,hash})=>{
        if(location.href!==before)throw new Error('导航期间页面已变化');
        location.hash=hash;
      },{before,hash:new URL(address).hash});
      await destination.first().waitFor({state:'visible',timeout:Math.min(timeout,500)}).catch(()=>{});
      await verify();
      const count=await destination.count();
      if(count>1)throw new Blocked('业务页面容器不唯一：'+route);
      if(count===1){
        if(cached)cache!.hit();
        return title??entry?.title??pageKey;
      }
      spa?.menuRoutes.delete(route);
      if(await page.locator('[data-unsaved=true]:visible,.ant-modal:visible,.layui-layer:visible,[role=dialog]:visible').count())
        throw new Blocked('页面直达后有未保存内容或弹窗，不继续菜单导航');
    }
    // A direct address can be available before opening a parent menu.
    let sequence=stages;
    if(cached&&prior?.length===1&&direct.some(s=>same(s,prior[0]))&&
      await candidate(page,prior[0]).count()===1)sequence=[direct];
    else if(!cached||prior?.length!==stages.length){
      for(const option of direct){
        if(await candidate(page,option).count()){sequence=[direct];break}
      }
    }
    if(!sequence.length)sequence=[direct];
    if(parent&&sequence.at(-1)?.[0].kind==='entry'&&
       await page.locator(pageContainer(parent.route)).filter({visible:true}).count()===1)
      startAt=sequence.length-1;

    let actual='';
    for(const options of sequence.slice(startAt)){
      const {target,step}=await select(options);
      const menu=await one(target,'菜单入口 '+step.label,timeout);
      actual=await safeMenu(menu,check);
      check(page.url());
      await menu.click({timeout});
      used.push(step);
    }
    await one(destination,'目标页面 '+route,timeout);
    await verify();
    const verified=spaAddress(page.url(),spa?.route,entry);
    if(verified&&verified===page.url())spa?.menuRoutes.set(route,verified);
    if(cached)cache!.hit();
    else if(used[0].kind!=='entry')cache?.save(used);
    return actual;
  }catch(e){
    invalidate();
    throw e;
  }
}
