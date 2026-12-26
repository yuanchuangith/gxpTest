import { randomUUID } from 'node:crypto';
import { buildCases, neededVars } from '../plans/index.js';
import { caseSchema, type Imported, Blocked, type TestCase, type FlowStep, type Step } from '../types.js';
import type { Settings } from '../config.js';
import type { Plan, ImportSet } from './model.js';
import { isPluginHost, routeFor, type Execution, type Host, type Scenario } from '../plans/scenario.js';
import { sampleConfig, sampleMap } from '../plans/samples.js';

export function coverage(rows:Imported[]){
  const scenarios=rows.filter(r=>r.kind!=='requirements');
  const counts=Object.fromEntries(['mapped','prerequisite','offline','unverified'].map(k=>[k,scenarios.filter(r=>r.classification===k).length]));
  return {scenarios:scenarios.length,requirementsOnly:rows.length-scenarios.length,counts,
    actions:[...new Set(rows.map(r=>r.action))]};
}
function closure(cases:TestCase[],ids:string[]):TestCase[]{
  const keep=new Set(ids);
  for(const c of cases.toReversed())if(keep.has(c.id))for(const id of c.dependsOn??[])keep.add(id);
  return cases.filter(c=>keep.has(c.id));
}

function preflight(config:Settings,gaps:Set<string>,roles:Set<string>,adaptive:boolean){
  const {pages,components}=config.browser;
  function entry(page:string){
    const route=config.navigation[page];
    if(!route?.length && !pages[page]&&!adaptive)gaps.add('待标定入口：'+page);
    // The runner executes navigation steps directly; nested opens use pages only.
    for(const step of route??[])if(step.action==='open'&&!pages[step.component])
      gaps.add('导航缺少页面：'+page+' → browser.pages.'+step.component);
  }
  function recipients(button:string){
    if(!adaptive&&!config.recipientControls[button]?.length)gaps.add('缺少收件范围核对：recipientControls.'+button);
  }
  function preview(key:string){
    if(!components[key]?.readySelector?.trim())gaps.add('缺少预览完成标识：browser.components.'+key+'.readySelector');
  }
  function workflow(step:FlowStep){
    entry('taskMonitor');
    entry('todo');
    if(!adaptive&&!components.activeTasks?.taskColumns)gaps.add('待标定任务表：activeTasks');
    const history=components.completedTasks?.taskColumns;
    if(!adaptive&&!history)gaps.add('待标定已办任务表：completedTasks.taskColumns（row、id、node、assignee、result）');
    else if(!adaptive&&!history?.result?.trim())gaps.add('缺少审批结果列：completedTasks.taskColumns.result');

    const route=config.workflow[step.flow];
    const path='workflow.'+step.flow;
    if(!route){gaps.add('待配置审批流程：'+path);return []}
    const nodes=Object.values(route.nodes);
    if(!nodes.length)gaps.add('待配置审批节点：'+step.flow);
    if(!route.approveResult.trim())gaps.add('缺少同意回执：'+path+'.approveResult');
    if((!adaptive||step.returnAt)&&!route.returnResult.trim())gaps.add('缺少退回回执：'+path+'.returnResult');
    if(route.approveResult.trim() && route.approveResult.trim()===route.returnResult.trim())
      gaps.add('同意和退回回执不能相同：'+path+'.approveResult / returnResult');
    if(route.active.includes(route.completed))gaps.add('运行和完成状态不能重叠：'+path+'.active / completed');

    // All parallel tasks must be identifiable, even on a return-only step.
    for(const node of nodes)node.roles.forEach(role=>roles.add(role));
    const target=step.returnAt;
    const applicable=target?nodes.filter(node=>node.roles.includes(target)):nodes;
    if(target&&!applicable.length)gaps.add('缺少退回节点：'+path+'.nodes → '+target);
    if(!target&&step.flow==='new'){
      const qa=nodes.filter(node=>node.roles.includes('qaReviewer'));
      if(!qa.length)gaps.add('缺少新增 QA 节点：'+path+'.nodes → qaReviewer');
      if(!qa.some(node=>node.preview))gaps.add('新增 qaReviewer 缺少正文预览：preview');
      if(!qa.some(node=>node.readOnly.includes('allow_extend_edit')))
        gaps.add('新增 qaReviewer 缺少只读检查：readOnly → allow_extend_edit');
    }
    for(const node of applicable){
      if(!target)recipients(node.agree);
      if(node.preview)preview(node.preview);
    }
    if(step.flow==='recordApply'||step.flow==='reissue'){
      if(nodes.length<2 || nodes.some(n=>n.roles.length!==1||n.roles[0]!=='drafter'))
        gaps.add('自审需标定部门、QA 等独立节点，每个节点仅绑定当前 drafter');
      if(!nodes.some(n=>n.preview))gaps.add('自审链缺少正文预览节点：'+path);
      for(const node of nodes){
        if(node.opinion&&(!components[node.opinion]||node.fields.some(s=>s.component===node.opinion)))
          gaps.add('审批意见字段未标定或与补充字段冲突：'+node.opinion);
      }
    }
    return applicable.flatMap(node=>node.fields);
  }
  return {entry,recipients,preview,workflow};
}

type Request={suite:string;action?:string;host?:Host;executionMode?:Execution;parameters?:Scenario;adaptive?:boolean};
export async function prepare(config:Settings,input:Request,data?:ImportSet,rerun?:string[],fragments?:TestCase[]):Promise<Plan>{
  return compile(config,input,data,rerun,fragments);
}

// Only an explicitly authorised, packaged upstream recipe can run without a
// Write import. Discovered actions and user-supplied fragments cannot opt in.
export async function prepareSeed(config:Settings,host:Host,nodeId:string,caseId:string):Promise<Plan>{
  if(nodeId!=='dms.doc_change_new'||caseId!=='T01')
    throw new Blocked('未登记可自动执行的造数路径：'+nodeId);
  const plan=await compile(config,{suite:'dms-full',host,executionMode:'dedicated'},undefined,[caseId],undefined,'T01');
  if(plan.cases.length!==1||plan.cases[0].id!==caseId||!plan.writes.length)
    throw new Blocked('造数用例或其依赖已变化：'+caseId);
  return plan;
}

async function compile(config:Settings,input:Request,data?:ImportSet,rerun?:string[],fragments?:TestCase[],recipe?:'T01'):Promise<Plan>{
  if(fragments && (input.suite!=='acceptance'||!data?.ledger||input.parameters||input.action))
    throw new Blocked('清单分支需要指定的交接及验收规则');
  let cases=(fragments??await buildCases({...input,imports:data?.rows??[]})).map(c=>caseSchema.parse(c));
  const host=input.host??'cli';
  const p=input.parameters;
  const calibrated=p&&config.calibrations?.[p.scenario];
  const executionMode=routeFor(host,input.suite,input.executionMode??(isPluginHost(host)&&p&&!calibrated?'native':undefined));
  const dedicated=executionMode==='dedicated';
  config=sampleConfig(config,p);
  if(rerun)cases=closure(cases,rerun);
  if(!cases.length)throw new Blocked('没有适用的已验证页面路径');
  const seen=new Set<string>();
  const actions=new Set<string>(),roles=new Set<string>(),writes=new Set<string>(),gaps=new Set<string>();
  const adaptive=!!input.adaptive&&input.suite==='acceptance'&&isPluginHost(host)&&!!fragments;
  const check=preflight(config,gaps,roles,adaptive);
  if(p){
    const map=sampleMap(p);
    const binding=config.calibrations?.[p.scenario];
    if(p.approverAccount!=='@login'&&p.approverAccount!==config.automation?.accountId)
      gaps.add('指定其他审批人，请使用独立授权用例，不得改为自审');
    if(p.scenario==='dms.reissue' && p.distributions.some(d=>!config.recipients.includes(d.department)))
      gaps.add('分发单位不在测试接收白名单');
    if(dedicated){
      const auth=config.automation;
      if(!auth?.allowSelfReview || ![auth.accountId,'@login'].includes(config.browser.roles.drafter?.identity))
        gaps.add('需要允许自审的专用账号及可核实的完整账号 ID');
      const flow=config.workflow[p.scenario==='dms.reissue'?'reissue':'recordApply'];
      const dispatch=p.scenario==='dms.reissue'?'submitReissue':'submitRecordApply';
      const buttons=[dispatch,...Object.values(flow?.nodes??{}).map(n=>n.agree)];
      for(const field of ['instanceGrid','monitorInstance','processStatus','todoGrid','taskId','taskInstance',
        'taskNode','taskAssignee',...buttons.flatMap(k=>config.recipientControls[k]??[])])
        if(!config.browser.components[field])gaps.add('待标定回执和接收范围：'+field);
      if(!binding || binding.projectId!==config.look.projectId || binding.appId!==config.look.appId ||
          binding.page!==map.page || !config.browser.components[binding.marker]?.selector ||
          !data?.rows.some(r=>r.action===map.action && r.classification==='mapped' && r.caseIds.includes(cases[0].id)))
        gaps.add('页面未标定或版本不符：calibrations.'+p.scenario);
      else cases[0].steps.splice(1,0,{action:'assertVisible',component:binding.marker});
      for(const reserved of ['sourceId','loginAccount','applyInstance','reissueInstance','dmsBaseline','rmsBaseline','rmsDetails'])
        if(Object.hasOwn(config.vars,reserved))gaps.add('禁止预置本批标识：'+reserved);
    }
  }
  const requirements:TestCase[]=[];
  for(const c of cases){
    if(seen.has(c.id) || c.dependsOn?.some(id=>!seen.has(id)))throw new Blocked('依赖缺失、顺序错误或用例重复：'+c.id);
    seen.add(c.id);roles.add(c.role);c.actions.forEach(a=>actions.add(a));
    if(dedicated)c.steps=c.steps.flatMap((s):typeof c.steps=>s.action==='click'&&s.write?[...(config.extraFields[s.component]??[]),s]:[s]);
    // Include node fields for variable analysis only. They run inside their task, never on the draft.
    const steps:Step[]=[];
    for(const s of c.steps) {
      steps.push(s);
      if(s.action==='db') continue;
      if(s.action==='workflow'){
        if(dedicated)steps.push(...check.workflow(s));
        writes.add(s.flow+':'+(s.returnAt?'return':'approve'));
      }else{
        if(s.handoff&&(!dedicated||s.action!=='wait'||s.write))
          throw new Blocked('人工交接只用于专用浏览器的非写入等待步骤');
        if((s.action==='assertChoices')!==!!s.choices ||
          (s.choices&&new Set(s.choices.map(o=>o.value)).size!==s.choices.length))
          throw new Blocked('选项核对需要按显示顺序列出唯一原码及名称');
        if(s.rejection && (s.action!=='click'||!['save','submit'].includes(s.write??'')||s.receipt))
          throw new Blocked('预期拦截只能用于单次保存或发起');
        if(dedicated){
          if(s.action==='open')check.entry(s.component);
          if(!adaptive&&s.action==='assertChoices'&&!config.browser.components[s.component]?.selector)
            gaps.add('待标定完整选项：'+s.component);
          if(s.action==='preview')check.preview(s.component);
          if(s.write==='submit'||s.write==='approve')check.recipients(s.component);
          if(p && ['capture','pickRecord','selectMember','selectDepartment','assertRow','editRow'].includes(s.action)
             && !config.browser.components[s.component]?.selector)gaps.add('待标定业务控件：'+s.component);
        }
        if(s.write) writes.add(s.write+':'+s.component);
      }
    }
    requirements.push({...c,steps});
  }
  if(dedicated)for(const role of roles)if(!config.browser.roles[role])gaps.add('缺少测试角色：'+role);
  const needed=neededVars(requirements);
  for(const v of needed)if(!config.vars[v]?.trim())gaps.add('缺少测试参数：'+v);
  if(!adaptive&&writes.size&&!config.recipients.some(v=>v.trim()))gaps.add('未声明测试通知、分发和培训对象');
  if(isPluginHost(host)&&dedicated&&writes.size&&!data&&!recipe)gaps.add('专用写入需指定本轮 Write 交接');
  if(config.look.projectId==='@configure'||config.look.appId==='@configure')gaps.add('未绑定 Look 测试项目');
  const relevant=(data?.rows??[]).filter(i=>actions.has(i.action));
  const targets:unknown[]=[];
  for(const a of actions){
    const rows=relevant.filter(i=>i.action===a);
    if(new Set(rows.map(r=>r.source)).size>1)gaps.add('该动作有多版交接，请指定本次版本：'+a);
    if(fragments)continue; // Checklist branches bind the runtime release, not a historical save.
    const row=rows.find(r=>r.publicationTargets?.length);
    if(row)targets.push(...row.publicationTargets!);
  }
  return {id:randomUUID(),createdAt:new Date().toISOString(),...input,host,executionMode,importId:data?.id,
    cases,actions:[...actions],roles:[...roles],writes:[...writes],needed,gaps:[...gaps],targets};
}
export function planView(p:Plan){
  return {...p,targets:p.targets.length,cases:p.cases.map(c=>({id:c.id,title:c.title,
    steps:c.steps.length,dependsOn:c.dependsOn,requirements:c.requirementIds}))};
}
