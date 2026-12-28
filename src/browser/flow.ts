import type { Frame, Locator, Page } from 'playwright';
import { alreadySelected, assertMember, identityText, memberPresent, selectIdentity } from '../adapters/business.js';
import { matrixDialog } from '../adapters/matrix-member.js';
import { one, quoted } from '../adapters/dom.js';
import { rowFor } from '../adapters/form.js';
import { pageContainer } from '../map/learning.js';
import { changeForm } from './validation.js';
import { Blocked, type BrowserOptions, type Guard } from '../types.js';
import type { editMembers, WorkflowEvidence } from '../workflow/evidence.js';

export type MatrixMember=Awaited<ReturnType<WorkflowEvidence['members']>>[number]|ReturnType<typeof editMembers>[number];
export type MemberProgress=(guard:Guard,label:string)=>void;
export type ApprovalTarget={id:string;instance:string;recordId:string;node:string;assignee:string;button:string;stop:boolean};
export type FlowControls={
  fields:BrowserOptions['components'];
  checks:Map<string,{value:string;check:()=>Promise<void>}>;
};
export const emptyControls=():FlowControls=>({fields:{},checks:new Map()});

const picker=':is(.inbiz-EformMemberSelect,[data-type=member],[data-member-picker])';
const matrix=':is([data-component-key=audit_matrix],[controlid=audit_matrix],[data-form-navigation-address=audit_matrix],'+
  '[data-component-key=AuditMatrix],[data-audit-matrix],.inbiz-EformAuditMatrix)';
const semantic=(name:string)=>['data-component-key','controlid','data-form-navigation-address','data-var-name',
  'data-task-key','id','name'].map(key=>'['+key+'='+quoted(name)+']').join(',');

const processCard='.GxpCard.ProcessAuditMatrixContainer';

async function matrixPanel(frame:Frame,launch:boolean,timeout:number,route?:string){
  // Playwright re-evaluates the complete locator chain on every read and
  // click. Anchor the native component once, not every div in a large form.
  const forms=frame.locator(route?pageContainer(route):changeForm).filter({visible:true});
  const scoped=launch?await forms.count():0;
  if(scoped>1||route&&!scoped)throw new Blocked('原编辑表单不唯一，不能选人');
  const scope=scoped?forms:frame;
  const card=scope.locator(processCard).filter({visible:true});
  if(await card.count()){
    await one(card,'本单审核/审批卡片',timeout);
    const tip=card.locator('.ant-card-head .matrix-match-tips').filter({visible:true});
    await one(tip,'本单审核矩阵匹配提示',timeout);
    if(!/当前已匹配到\s*1\s*项审核矩阵/.test(await tip.innerText()))
      throw new Blocked('本单未唯一匹配 1 项审核矩阵，不能选人');
    const panel=card.filter({has:frame.locator('.ant-card-head-title:visible').filter({hasText:/^\s*审核\s*[/／]\s*审批\s*$/})})
      .filter({has:frame.locator('.ant-card-head .matrix-match-tips:visible').filter({hasText:/当前已匹配到\s*1\s*项审核矩阵/})
        .filter({has:frame.getByText('查看矩阵',{exact:true}).filter({visible:true})})});
    await one(panel,'本单审核/审批及查看矩阵入口',timeout);
    await panel.locator(picker).filter({visible:true}).first().waitFor({state:'visible',timeout})
      .catch(()=>{throw new Blocked('本单审核矩阵未加载人员栏')});
    return panel;
  }
  const matched=scope.getByText(/当前已匹配到\s*\d+\s*项审核矩阵/).filter({visible:true});
  const controls=frame.locator(picker).filter({visible:true});
  let panels=frame.locator(matrix).filter({visible:true,has:controls});
  if(await matched.count()){
    const notice=matched.filter({hasText:/当前已匹配到\s*1\s*项审核矩阵/});
    if(await matched.count()!==1||await notice.count()!==1)
      throw new Blocked('本单未唯一匹配 1 项审核矩阵，不能选人');
    const title=frame.getByText(/^审核\s*[/／]\s*审批\s*(?=当前已匹配到|$)/).filter({visible:true});
    const view=frame.getByText(/查看矩阵/).filter({visible:true});
    panels=frame.locator('section,fieldset,div:not(#root,[class*="pageContainer_"])')
      .filter({visible:true,has:title}).filter({has:frame.getByText(/当前已匹配到\s*1\s*项审核矩阵/).filter({visible:true})})
      .filter({has:view}).filter({has:controls});
    if(!await panels.count())throw new Blocked('未在「审核/审批」中同时定位到本单匹配提示、查看矩阵和人员栏');
  }else if(!await (scoped?forms.locator(panels):panels).count()){
    const heading=frame.getByText('审批矩阵',{exact:true}).filter({visible:true});
    panels=frame.locator('section,.ant-card,.ant-collapse-item,fieldset,table')
      .filter({visible:true,has:heading}).filter({has:controls});
  }
  // A surrounding card or page must not bring its other pickers into scope.
  const panel=(scoped?forms.locator(panels):panels).filter({hasNot:panels});
  const count=await panel.count();
  if(count>1)throw new Blocked('可见审批矩阵不唯一，不能选人');
  return count?panel:undefined;
}

function fieldPattern(label:string){
  const name=label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const target=label==='QA审核'?'QA(?:\\s*审核人?)?':
    ['部门审核','相关部门审核'].includes(label)?name+'人?':name;
  return new RegExp('^\\s*[*＊]?\\s*'+target+'\\s*[:：]?\\s*$');
}

// An unsaved change has no persisted audit_matrix. Resolve each visible
// picker from its own innermost labelled container, never its position.
async function changeFields(panel:Locator,members:MatrixMember[]){
  const labels=members.map(m=>({name:m.varName,pattern:fieldPattern(m.displayName!).source}));
  const fields=await panel.evaluate((root,{picker,labels})=>{
    const visible=(el:Element)=>!!el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
    const processMatrix=root.closest('.GxpCard.ProcessAuditMatrixContainer');
    const floating='.ant-select-dropdown,.ant-popover,[role=listbox],.ant-form-item-explain,.ant-form-item-explain-error,.ant-form-item-extra,[role=alert]';
    const controls=[...root.querySelectorAll(picker)].filter(el=>visible(el)&&!el.closest(floating)&&
      !el.parentElement?.closest(picker));
    const ignored=picker+','+floating+',[aria-hidden=true]';
    const caption=(node:Node):string=>{
      if(node.nodeType===Node.TEXT_NODE)return node.textContent??'';
      if(!(node instanceof Element)||node.matches(ignored)||!visible(node))return '';
      return [...node.childNodes].map(caption).join('');
    };
    return controls.map(control=>{
      const item=control.closest('.ant-form-item');
      const required=!!processMatrix&&!!item?.querySelector('.ant-form-item-required,[aria-required=true]');
      let key='',semantic='';
      // ProcessAuditMatrix puts widget.id on the outer Col, while its
      // translated label is already visible inside the nested Form.Item.
      if(processMatrix){
        const column=control.closest('.ant-col[data-component-key][data-component-name]');
        if(!column||!root.contains(column)||controls.some(other=>other!==control&&column.contains(other)))
          return {key,name:''};
        key=column.getAttribute('data-component-key')!.trim();
        if(!key)return {key,name:''};
        // Search results and animated validation messages can be siblings of
        // the control. Only the Form.Item label names a native matrix slot.
        const captions=[...item?.querySelectorAll('.ant-form-item-label > label,:scope > label')??[]]
          .filter(el=>visible(el)&&el.closest('.ant-form-item')===item);
        const label=captions.length===1?caption(captions[0]).trim():'';
        const name=labels.find(l=>new RegExp(l.pattern).test(label))?.name??'';
        return {key,name,required};
      }
      for(let el:Element|null=control;el&&el!==root;el=el.parentElement){
        if(controls.some(other=>other!==control&&el!.contains(other)))break;
        for(const attr of ['data-component-key','controlid','data-form-navigation-address','data-var-name']){
          const value=el.getAttribute(attr);
          if(!value)continue;
          key||=value;
          if(labels.some(label=>label.name===value))semantic=value;
        }
        if(el===control)continue;
        const text=caption(el).trim();
        if(!text)continue;
        const role=labels.find(label=>new RegExp(label.pattern).test(text))?.name;
        return {key,name:role&&(!semantic||semantic===role)?role:'',required};
      }
      return {key,name:semantic,required};
    });
  },{picker,labels});
  if(fields.some(field=>!field.name))throw new Blocked('本单审核矩阵存在无法唯一识别的人员栏，不能按顺序选人');
  const ids=new Set<string>();
  const hasRules=fields.some(field=>field.required);
  return members.flatMap(member=>{
    const matches=fields.filter(field=>field.name===member.varName);
    if(!matches.length&&!member.required)return [];
    const id=matches[0]?.key||member.varName;
    if(matches.length!==1||ids.has(id))throw new Blocked('本单审核矩阵缺少或重复人员栏：'+member.displayName);
    if('controlIds' in member&&member.controlIds&&!member.controlIds.includes(matches[0].key))
      throw new Blocked('本单审核矩阵控件与标定节点不符：'+member.displayName);
    ids.add(id);
    // On ProcessAuditMatrix the required markers depend on the active node.
    // Unmarked legacy forms still use the published list of visible fields.
    return [{...member,id,required:!hasRules||!!member.required||!!matches[0].required}];
  });
}

async function memberControl(frame:Frame,panel:Locator|undefined,member:MatrixMember,timeout:number){
  const keys=[member.id,member.varName,member.taskKey].map(semantic).join(',');
  const scoped=(panel??frame).locator(':is('+keys+')').filter({visible:true});
  const direct=scoped.locator(':scope'+picker+','+picker).filter({visible:true});
  if(await direct.count())return one(direct,'审批栏 '+member.varName,timeout);
  const label=member.displayName;
  if(!label||label.startsWith('{multilingual}')||!panel)return;
  const exact=frame.getByText(fieldPattern(label)).filter({visible:true});
  const fields=frame.locator('tr,td,div,.ant-form-item,.inbiz-decorator-container,[data-form-navigation-address]')
    .filter({visible:true,has:exact}).filter({has:frame.locator(picker).filter({visible:true})});
  const adjacent=panel.locator(fields.filter({hasNot:fields})).locator(picker).filter({visible:true});
  if(await adjacent.count())return one(adjacent,'审批栏 '+label+'（'+member.varName+'）',timeout);
  const header=panel.getByRole('columnheader',{name:label,exact:true}).filter({visible:true});
  if(await header.count()!==1)return;
  const index=await header.evaluate(el=>(el as HTMLTableCellElement).cellIndex);
  if(index>=0)return one(panel.locator('tbody tr td:nth-child('+(index+1)+') '+picker).filter({visible:true}),'审批列 '+label,timeout);
}

/** Resolve matrix fields from the exact saved form. No row number, first
 * visible picker or unscoped text can identify a reviewer. */
export async function chooseMembers(page:Page,members:MatrixMember[],timeout:number,verify:()=>Promise<void>,
  bindings:FlowControls,onSelected?:MemberProgress){
  const frame=page.mainFrame();
  const launch=members.some(member=>'changeLaunch' in member);
  const first=members[0];
  const panel=await matrixPanel(frame,launch,timeout,first&&'launchPage' in first?first.launchPage:undefined);
  if(launch&&!panel)throw new Blocked('未定位本单审核矩阵，不能选人');
  const native=launch&&await panel!.evaluate((el,selector)=>el.matches(selector),processCard);
  const visible=launch?await changeFields(panel!,members):members;
  const emptyOptional=new Map<MatrixMember,Locator>();
  const checkFields=async()=>{
    if(!launch)return;
    if(await panel!.count()!==1)throw new Blocked('本单审核矩阵已变化');
    const current=await changeFields(panel!,members);
    if(current.length!==visible.length||current.some((m,i)=>m.id!==visible[i].id||m.varName!==visible[i].varName||
      m.required!==visible[i].required))
      throw new Blocked('本单审核矩阵人员栏已变化');
    for(const [member,target] of emptyOptional){
      if(alreadySelected(await identityText(frame,target,{}),member.account,member.displayName))
        throw new Blocked('原空白审批栏已变化：'+member.displayName);
    }
  };
  type Dialog=Awaited<ReturnType<typeof matrixDialog>>;
  const targets=new Map<MatrixMember,{target:Locator;selected:boolean;dialog:Dialog;proof?:()=>Promise<void>}>();
  let used:Locator|undefined;
  for(const member of visible){
    const target=native?await one(panel!.locator('.ant-col[data-component-key='+quoted(member.id)+'] '+picker+
      ':not(.ant-select-dropdown *,.ant-popover *,[role=listbox] *,'+picker+' *)')
      .filter({visible:true}),'本单审批栏 '+member.displayName,timeout):await memberControl(frame,panel,member,timeout);
    const field=member.varName+(member.displayName?'（'+member.displayName+'）':'');
    if(!target){
      if(member.required||member.selected)throw new Blocked('未唯一定位本单审批矩阵人员栏：'+field);
      continue;
    }
    if(!native){
      if(used&&await used.and(target).count())throw new Blocked('多个审批栏指向同一选人控件：'+field);
      used=used?used.or(target):target;
    }
    // Check all current people before opening the first empty picker.
    let value=await identityText(frame,target,{});
    if(native&&member.required&&!memberPresent(value)&&await target.evaluate(el=>el.matches('div.inbiz-EformMemberSelect'))){
      // ProcessAuditMatrix renders a read-only shell while it loads the
      // department. Wait before deciding which picker this field supports.
      const ready=target.locator('.inbiz-EformSelectMember-SelectExtend-addonBefore-us:not(.disabled,[aria-disabled=true]):visible,'+
        '.ant-select:not(.ant-select-disabled) input[role=combobox]:enabled:visible');
      await one(ready.first(),'已加载的审批人员栏：'+field,timeout);
      value=await identityText(frame,target,{});
    }
    const dialog=await matrixDialog(frame,target,member.account,timeout);
    const selected=dialog?memberPresent(value):alreadySelected(value,member.account,field);
    if(member.selected&&!selected)throw new Blocked('原单已选审批人未在页面回显：'+field);
    if(launch&&!member.required&&!selected){
      emptyOptional.set(member,target);
      continue;
    }
    const proof=selected&&dialog?await dialog(true,async()=>{await verify();await checkFields()}):undefined;
    targets.set(member,{target,selected,dialog,proof});
  }
  const guards:Guard[]=[];
  for(const [member,entry] of targets){
    const {target,selected,dialog}=entry;
    const label=member.displayName??member.varName;
    const checkTarget=async()=>{
      await checkFields();
      if(await target.count()!==1)throw new Blocked('本单审批栏已变化：'+member.varName);
    };
    const verifyField=async()=>{await verify();await checkTarget()};
    const verifyActor=async()=>{
      await checkTarget();
      if(entry.proof)await entry.proof();
      else await assertMember(frame,target,{},member.account);
    };
    try{
      await verifyField();
      if(!selected){
        if(dialog)entry.proof=await dialog(false,verifyField);
        else await selectIdentity(frame,target,{},member.account,timeout,verifyField,undefined,false,true);
      }
      await verifyActor();
    }catch(error){
      const reason=error instanceof Blocked?error.message:'选人或回读未完成';
      throw new Blocked('审批栏 '+label+'（'+member.varName+'）：'+reason);
    }
    const guard={component:'matrix.'+member.id,value:member.account};
    bindings.checks.set(guard.component,{value:guard.value,check:verifyActor});
    guards.push(guard);
    onSelected?.(guard,label);
  }
  return guards;
}

const todo=pageContainer('wendang-wodedaiban');
const keyed=(key:string)=>':is([controlid='+quoted(key)+'],[data-component-key='+quoted(key)+'],[data-form-navigation-address='+quoted(key)+'])';

// MyInbox searches by instance but uses taskId for its row key. Its other
// link opens the process log, not the task. GxpTabs carries all three IDs
// into the current-page route; never manufacture or navigate to that URL.
function inboxRoute(url:URL,target:ApprovalTarget){
  const route=url.hash.startsWith('#/')?new URL(url.hash.slice(1),url.origin):url;
  const keys={source:'inbox',taskId:target.id,instanceId:target.instance,id:target.recordId};
  return decodeURIComponent(route.pathname).endsWith(':'+target.instance)&&
    Object.entries(keys).every(([key,value])=>{
      const actual=route.searchParams.getAll(key);
      return actual.length===1&&actual[0]===value;
    });
}

async function openInboxRow(page:Page,box:Locator,target:ApprovalTarget,timeout:number,verify:()=>Promise<void>){
  const {id,instance}=target;
  const row=await rowFor(box,id,page.mainFrame(),timeout,verify,{instanceId:instance});
  const view=row.getByRole('button',{name:/^(?:办理|处理|审批)$/}).filter({visible:true});
  const header=box.locator('thead th:visible').filter({hasText:/^\s*流程名称\s*$/});
  await verify();
  if(await view.count()){
    await (await one(view,'本批待办办理入口',timeout)).click();
    return false;
  }
  if(!await header.count()){
    await row.click();
    return false;
  }
  const column=await (await one(header,'待办流程名称列',timeout)).evaluate(el=>(el as HTMLTableCellElement).cellIndex);
  const item=row.and(box.locator('[data-row-key='+quoted(id)+']')).filter({
    has:page.getByText(instance,{exact:true})
  });
  const link=await one(item.locator('td').nth(column).locator('button.ant-btn-link[title]:visible'),
    '本批任务号和实例号对应的流程名称',timeout);
  const title=(await link.innerText()).trim();
  if(!title||title!==(await link.getAttribute('title'))?.trim())throw new Blocked('待办流程名称与链接不一致');
  await verify();
  await link.click();
  await page.waitForURL(url=>inboxRoute(url,target),{timeout,waitUntil:'commit'});
  return true;
}

export async function openApproval(page:Page,target:ApprovalTarget,config:BrowserOptions,verify:()=>Promise<void>,
  select:()=>Promise<void>,bindings:FlowControls){
  const {id,instance,recordId,node,assignee,button}=target;
  const timeout=config.timeoutMs;
  let inbox=false;
  if(config.components.todoGrid||await page.locator(keyed('todoGrid')).count())await select();
  else{
    const box=await one(page.locator(todo).filter({visible:true}),'文件·我的待办',timeout);
    inbox=await openInboxRow(page,box,target,timeout,verify);
  }
  await verify();
  const guards:Guard[]=[
    {component:'taskId',value:id},{component:'taskInstance',value:instance},
    {component:'taskNode',value:node},{component:'taskAssignee',value:assignee}
  ];
  // Some editions render identifiers on the form rather than in fields.
  // Keep both joins in every pre-write and signature check; the Look
  // snapshot independently rechecks the node and assignee before dispatch.
  const task='[data-task-id='+quoted(id)+']';
  const form=inbox?'.gxpTabContent:visible :is(.inbiz-ProcessButton,.inbiz-ProcessActionBar):visible':
    task+':is([data-instance-id='+quoted(instance)+'],[data-record-id='+quoted(recordId)+'])';
  const bound=page.locator(form).filter({visible:true});
  const standard=page.locator(keyed('taskId')).filter({visible:true});
  if(inbox)await one(bound,'当前待办页签的流程操作区',timeout);
  else if(!config.components.taskId)await bound.or(standard).first().waitFor({state:'visible',timeout});
  let scope:string|undefined;
  if(await bound.count()){
    const check=async()=>{
      await one(bound,'本批待办表单及实例或原单',timeout);
      if(inbox&&!inboxRoute(new URL(page.url()),target))throw new Blocked('待办页签的任务号、实例或原单已变化');
    };
    await check();
    for(const {component,value} of guards){
      if(config.components[component]||await page.locator(keyed(component)).count())continue;
      bindings.checks.set(component,{value,check});
    }
    scope=form;
  }else{
    const root=':is(form,[role=dialog],.ant-drawer-content,[class*="pageContainer_"])';
    const identified=root+':has('+keyed('taskId')+'):has('+keyed('taskInstance')+')';
    if(await page.locator(identified).filter({visible:true}).count()===1)scope=identified;
  }
  if(target.stop||!scope)return {guards};
  if(!config.components[button]&&!await page.locator(keyed(button)).count()){
    const agree=':text-matches("^\\\\s*同\\\\s*意\\\\s*$")';
    const selector=':is(button,[role=button]):is('+agree+',:has(span'+agree+')):visible';
    const action=await one(page.locator(scope).locator(selector),'本单同意按钮',timeout);
    if((await action.innerText()).replace(/\s/g,'')!=='同意'||!await action.isEnabled())
      throw new Blocked('同意操作不可用，请核实必填项或强制预览');
    bindings.fields[button]={scope,selector};
  }
  const selector=':is(textarea[placeholder*="审批意见"],textarea[aria-label="审批意见"],'+
    'textarea[placeholder*="审核意见"],textarea[aria-label="审核意见"]):visible';
  const fields=page.locator(scope).locator(selector);
  if(!await fields.count())return {guards};
  const field=await one(fields,'本单审批意见',timeout);
  const value=await field.inputValue();
  if(value&&value!=='同意')throw new Blocked('已有其他审批意见，不覆盖');
  bindings.fields.flowOpinion={scope,selector};
  return {guards,opinion:'flowOpinion'};
}
