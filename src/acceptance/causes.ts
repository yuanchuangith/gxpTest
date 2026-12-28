import type { Row } from './state.js';
import type { Assignment } from './planner.js';
import { menuEntry } from '../map/menu.js';
import { seedKey } from '../engine/seed-contract.js';

export const labels={
  business:'业务不符合',navigation:'页面定位',workflow:'流程配置',sample:'数据前置',
  identity:'身份权限',dependency:'上游阻塞',evidence:'证据不足',environment:'环境',script:'脚本'
} as const;
export type Cause=keyof typeof labels;
export type Dependency={branchId:string;gate:string};
export type Activity='notDispatched'|'dispatched'|'executed'|'reused'|'report';

// Older task snapshots recorded the exact prerequisite ID only in the
// message. This compatibility read is for reporting, never for dispatch.
export function reportedDependency(row:Row):Dependency|undefined{
  if(row.status!=='BLOCKED')return;
  if(row.blockedBy)return row.blockedBy;
  const id=row.reason?.match(/^前置分支未通过：([^；\s]+)$/)?.[1];
  if(id)return {branchId:id,gate:'branch'};
}

export function activity(row:Row):Activity{
  if(row.mode==='report')return 'report';
  const attempt=row.attempts.at(-1);
  if(row.carried||attempt?.reused)return 'reused';
  if(!attempt||reportedDependency(row))return 'notDispatched';
  return attempt.observed||attempt.step||attempt.outcome==='PASSED'||attempt.outcome==='FAILED'?'executed':'dispatched';
}

// Text classification is for presentation of older reports only. Scheduling
// uses structured, observed failures (see sharedFailure) and explicit edges.
export function cause(row:Row):Cause|undefined{
  if(row.status==='FAILED')return 'business';
  if(row.status==='UNVERIFIED')return 'evidence';
  if(row.status!=='BLOCKED')return;
  const attempt=row.attempts.at(-1);
  const reason=row.reason??'';
  if(reportedDependency(row)||reason.startsWith('前置分支未通过'))return 'dependency';
  if(attempt?.pending||attempt?.seedPending)return 'evidence';
  if(attempt?.missedEntry)return 'navigation';
  if(/NOT_REGISTERED|未登记|未配置.{0,10}角色|缺少测试角色|角色.{0,14}(缺失|不存在|未配置|未授权)|账号.{0,8}(排除|不符|禁止|失效)|身份核验|自审授权|登录失败|验证码|待办办理人/.test(reason))return 'identity';
  if(/未找到(当前页面|菜单|入口)|未通过只读菜单|只读菜单校验|弹窗定位|控件定位|组件未定位|待标定入口|未显示目标页面|菜单路径|无法定位|缺少页面|打开页面失败|定位失败/.test(reason))return 'navigation';
  if(/审批节点|审批流程|同意回执|退回回执|审批标定|workflow\.|自审链|预览完成标识|recipientControls|待标定任务表|待标定已办|缺少审批结果|fileCodeStrategy|pageLevel|fileType/.test(reason))return 'workflow';
  if(/未绑定当前应用和站点|发布版本缺失或保存方式不一致/.test(reason))return 'environment';
  // An empty, successfully loaded list or a zero-row Look result is a
  // missing fixture. Mentioning a visible control isn't a script failure.
  const emptySource=/(?:列表|申请|明细|子表|记录|子行|正式件|修订|流程|实例)(?:均为|为|各)?\s*0(?![\d.])|0\s*份有效|草稿(?:，|查询)?无(?:命中|匹配)/;
  const missingSource=/未找到(?:符合条件|当前账号可复用)|(?:没有|缺少)子记录(?:$|[，。；])|缺[^。；]{0,28}对照|(?:未取得|没有已提交的)[^。；]{0,25}(?:新增单|修订单|原申请)/;
  if(attempt?.seed?.blocked||attempt?.category==='prerequisite'||emptySource.test(reason)||
    missingSource.test(reason)||
    /样本|备样|前置|缺改前|缺少测试参数|无合格|无可用|无独立|缺少.*对照|本批|生效件|无.*明细|不存在.*记录/.test(reason))return 'sample';
  if(attempt?.category==='script'||/脚本|组件|控件|未适配|验证过的可组合|映射/.test(reason))return 'script';
  if(/证据不足|缺少.*取证|缺.*基线|没有.*证据/.test(reason))return 'evidence';
  return 'environment';
}

export function breakdown(rows:Row[]){
  const groups=new Map<Cause,string[]>();
  const byId=new Map(rows.map(row=>[row.id,row]));
  const parents=new Map<string,string>();
  const affected=new Map<string,string[]>();
  const counts:Record<Activity,number>={notDispatched:0,dispatched:0,executed:0,reused:0,report:0};
  for(const row of rows){
    counts[activity(row)]++;
    const kind=cause(row);
    if(!kind)continue;
    if(!groups.has(kind))groups.set(kind,[]);
    groups.get(kind)!.push(row.id);
    if(row.status!=='BLOCKED')continue;
    const edge=reportedDependency(row);
    if(edge)parents.set(row.id,edge.branchId);
    else affected.set(row.id,[]);
  }
  // Attribute every downstream branch once, even if its parent is itself
  // blocked. Broken or cyclic history cannot identify a repair target.
  const resolved=new Map<string,string|undefined>();
  for(const id of parents.keys()){
    const path=new Set<string>();
    let node=id;
    while(parents.has(node)&&!resolved.has(node)&&!path.has(node)){
      path.add(node);
      node=parents.get(node)!;
    }
    const source=byId.get(node);
    const root=parents.has(node)?resolved.get(node):
      source&&['BLOCKED','FAILED','UNVERIFIED'].includes(source.status)?node:undefined;
    for(const branch of path)resolved.set(branch,root);
    if(!root)continue;
    if(!affected.has(root))affected.set(root,[]);
    affected.get(root)!.push(id);
  }
  const blockers=[...affected].map(([id,branches])=>({id,affected:branches.length,branches}))
    .sort((a,b)=>b.affected-a.affected);
  // A failed assertion can hold other branches, but it remains FAILED and
  // must not inflate the number of BLOCKED branches.
  const roots=blockers.filter(b=>byId.get(b.id)!.status==='BLOCKED').map(b=>b.id);
  const topBlockers=blockers.slice(0,3).map(({id,affected})=>{
    const row=byId.get(id)!,kind=cause(row)!;
    return {id,affected,kind,label:labels[kind],reason:row.reason||row.attempts.at(-1)?.diagnostic?.summary||row.title};
  });
  return {activity:counts,
    causes:(Object.keys(labels) as Cause[]).flatMap(kind=>{
      const branches=groups.get(kind);
      return branches?[{kind,label:labels[kind],count:branches.length,branches}]:[];
    }),
    rootBlockers:{count:roots.length,branches:roots},
    cascaded:{count:parents.size,branches:[...parents.keys()]},blockers,topBlockers};
}

// E6 checks share one blank application entry. A root is established only
// after the executor actually tried the route; user-supplied text, guesses
// and failures on a different page cannot block another branch.
export function applicationEntry(page:string){
  return menuEntry(page,'rms')?.route==='dayinshenqing';
}
export function sharedGate(job:Assignment){
  const chain=job.seedTarget?.chain;
  // A different goal can have its own read-only hit even if both would
  // start creation at S01. Only an identical probe may share a miss.
  if(!chain||!job.seedTarget?.autoSeed||chain.goal.isolated||job.branch.original)return;
  return 'seed:'+seedKey(chain.goal);
}
export function entryGate(job:Assignment){
  if(job.mode==='assisted'&&job.branch.itemId.startsWith('E6.')&&!job.branch.original&&!job.seedTarget?.chain?.goal.isolated)
    return 'entry:dayinshenqing';
}
export function sharedFailure(job:Assignment,row:Row){
  const a=row.attempts.at(-1);
  if(row.status!=='BLOCKED'||row.blockedBy||!a||a.pending||a.seedPending||job.mode==='native'||job.mode==='report')return;
  if(a.missedEntry)return entryGate(job);
  // No child batch or claim may be borrowed by a sibling.
  if(a.seed?.blocked?.sharedMiss&&!a.seed.journalId&&!a.seed.batches.length&&!a.seed.created.length)
    return sharedGate(job);
}
export function upstream(job:Assignment,rows:Row[],shared?:Dependency):Dependency|undefined{
  const dep=job.branch.requires?.find(id=>rows.find(r=>r.id===id)?.status!=='PASSED');
  if(dep)return {branchId:dep,gate:'branch'};
  // Do not scan historical rows for a matching text or previous-round
  // failure. Only the current scheduler can attest identity and scope.
  return shared;
}

export function recovered(dep:Dependency,rows:Row[]){
  const source=rows.find(r=>r.id===dep.branchId);
  if(!source||source.status==='PENDING')return false;
  const a=source.attempts.at(-1);
  if(dep.gate==='branch')return source.status==='PASSED';
  if(dep.gate==='entry:dayinshenqing')return a?.openedEntry&&!a.missedEntry;
  return a?.seed?.status==='READY';
}
