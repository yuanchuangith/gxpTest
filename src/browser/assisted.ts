import type { Page } from 'playwright';
import { pageContainer } from '../map/learning.js';
import { Blocked } from '../types.js';

// A read action cannot inherit the wider authority of the branch's writes.
// Require matching text and accessibility name on the same checked handle.
const ordinary=/^(?:查询|搜索|筛选|查看|查看详情|详情|展开|收起|Search|Filter|View|Details|Expand|Collapse)$/i;
export async function clickOrdinary(page:Page,route:string,label:string,timeout:number,verify:()=>Promise<void>){
  if(!ordinary.test(label)||['top','bottom','left'].includes(route))
    throw new Blocked('普通按钮仅支持查询、查看或展开收起，业务写入必须使用写前断点');
  await verify();
  const scope=pageContainer(route);
  const root=page.locator(scope).filter({visible:true});
  if(await root.count()!==1)throw new Blocked('当前业务页面不唯一：'+route);
  const targets=await root.getByRole('button',{name:label,exact:true}).elementHandles();
  try{
    if(targets.length!==1)throw new Blocked('当前页面的普通按钮未唯一匹配：'+label);
    const target=targets[0];
    await verify();
    const allowed=await target.evaluate((n,{scope,label})=>{
      if(!n.isConnected||!(n instanceof HTMLElement)||!n.closest('[class*="pageContainer_"]')?.matches(scope)||
         !n.matches('button[type=button],button:not([type]):not(form *),span[role=button],div[role=button]')||
         n.closest('a,form,[href],[formaction],[form],[disabled],[aria-disabled=true],[contenteditable=true],'+
           '[role=dialog],[role=alertdialog],dialog,.ant-modal,.layui-layer,[data-write],[data-effect]')||
         n.querySelector('a,input,select,textarea,button,[role=button]')||
         n.innerText.trim()!==label)return false;
      const hints=['id','name','title','data-component-key','controlid','data-action','onclick']
        .map(k=>n.getAttribute(k)??'').join(' ');
      return !/(?:save|creat|add|submit|approv|sign|delete|remove|edit|upload|copy|print|login|logout|password|auth|confirm|launch|reject|send|export|download|url|fetch|location|window\.|保存|发起|提交|同意|删除|签名|复制|导出|打印|登录|退出)/i.test(hints);
    },{scope,label});
    if(!allowed||!await target.isVisible()||!await target.isEnabled())
      throw new Blocked('按钮不属于当前可见的普通查询或查看入口');
    await target.click({timeout});
    await verify();
  }finally{await Promise.all(targets.map(t=>t.dispose()))}
}

export async function verifyCopySelection(page:Page,ids:string[]){
  const root=page.locator(pageContainer('shenqingjilu')).filter({visible:true});
  if(!ids.length||await root.count()!==1)throw new Blocked('复制前须在唯一的申请记录页面明确选中本次明细');
  const selected=await root.locator('tr,[role=row],.ant-table-row').filter({visible:true}).evaluateAll(rows=>
    rows.filter(row=>row.matches('[aria-selected=true],.ant-table-row-selected')||
      !!row.querySelector('input[type=checkbox]:checked,[role=checkbox][aria-checked=true]'))
      .map(row=>row.getAttribute('data-row-key')??row.getAttribute('data-row-id')));
  if(selected.length!==ids.length||ids.some(id=>!selected.includes(id)))
    throw new Blocked('申请记录的可见勾选行与已核实的来源明细不完全一致');
}
