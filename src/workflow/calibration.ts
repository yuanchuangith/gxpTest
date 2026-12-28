import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Blocked, type FlowStep, type UiStep } from '../types.js';
import { accountKey, approvalMember, assertAccountAllowed, canSelfReview, hasSelfReviewGrants, isAccountAllowed, type Settings } from '../config.js';
import { navigatePage } from '../browser/navigation.js';
import type { BrowserDriver } from '../browser/index.js';
import type { Identity } from '../engine/model.js';
import type { LookClient } from '../integrations/index.js';
import { pairTypes } from '../engine/seed-contract.js';

type Flow=FlowStep['flow'];
export const choices:Record<string,string>={
  changeStrategy:'fileCodeStrategy',changeFileType:'fileType',changeChildLevel:'pageLevel'
};

// Only trusted environment rules can supply values. Visible options can
// invalidate a choice, never silently select the first available alternative.
export function calibrateWorkflow(cfg:Settings){
  const fields=Object.values(cfg.extraFields).flat();
  for(const [field,variable] of Object.entries(choices)){
    if(cfg.vars[variable]?.trim())continue;
    const values=new Set(fields.flatMap(s=>s.component===field&&s.action==='select'&&s.value?.trim()&&
      !s.value.includes('{{')?[s.value]:[]));
    if(field==='changeChildLevel'&&cfg.vars.pageDefault?.trim()&&
        cfg.vars.pageLevels?.split(',').map(v=>v.trim()).includes(cfg.vars.pageDefault))
      values.add(cfg.vars.pageDefault);
    if(!values.size)for(const code of Object.keys(cfg.browser.components[field]?.options??{}))
      if(code.trim())values.add(code);
    if(values.size===1)cfg.vars[variable]=[...values][0];
  }
  for(const [name,route] of Object.entries(cfg.workflow)){
    if(!route)continue;
    const outcomes=Object.entries(cfg.browser.components[name+'ApprovalResult']?.options??{});
    const code=(label:string)=>{
      const found=outcomes.filter(([key,text])=>key.trim()&&text===label);
      return found.length===1?found[0][0]:'';
    };
    if(!route.approveResult.trim())route.approveResult=code('同意');
    if(!route.returnResult.trim())route.returnResult=code('退回');
  }
}

export function approvalMatrix(cfg:Settings,role:string,identity:string,flow:Flow,prior:UiStep[],orgId=cfg.look.orgId){
  const controls=new Set<string>();
  const picks:UiStep[]=[];
  for(const [node,stage] of Object.entries(cfg.workflow[flow]?.nodes??{})){
    const component=stage.member;
    if(!component)continue;
    if(controls.has(component))throw new Blocked('审批栏对应多个节点：'+component);
    controls.add(component);
    const explicit=prior.filter(s=>s.component===component&&s.action==='selectMember');
    if(explicit.length>1||explicit.some(s=>s.flow!==flow||s.node!==node))
      throw new Blocked('审批栏与显式选人节点冲突：'+component);
    if(explicit.length)continue;
    const step:UiStep={action:'selectMember',component,flow,node};
    if(!hasSelfReviewGrants(cfg.automation)&&!canSelfReview(cfg,role,identity,flow,node,orgId)){
      if(!cfg.isolated||role!=='drafter')continue;
      const lane=cfg.automation?.parallel?.lanes.find(l=>accountKey(l.drafter)===accountKey(identity));
      const partners=new Set(stage.roles.map(name=>cfg.browser.roles[name]?.identity).filter(id=>
        id&&!id.startsWith('@')&&accountKey(id)!==accountKey(identity)&&isAccountAllowed(cfg.automation,id)&&
        (!lane||accountKey(lane.reviewer)===accountKey(id))));
      if(!partners.size)continue;
      if(partners.size!==1)throw new Blocked('审批矩阵缺少唯一复核账号：'+component);
      step.value=[...partners][0];
    }
    picks.push({...step,value:approvalMember(cfg,role,identity,step,orgId)});
  }
  return picks;
}

export const fixedOpinion=(returning:boolean)=>returning?'退回修改':'同意';

export type MatrixPick={taskKey:string;account:string;controlIds:string[]};

// A matrix slot has a stable task definition, but its widget key can differ
// between the one- and two-approver variants of the same workflow.
export function matrixPicks(cfg:Settings,step:FlowStep,sessions:Record<string,Identity>,roles:string[],prior:UiStep[]){
  const maker=sessions.drafter;
  const picks=new Map<string,MatrixPick>();
  const ids=new Set<string>();
  for(const [taskKey,stage] of Object.entries(cfg.workflow[step.flow]?.nodes??{})){
    if(!stage.matrix)continue;
    const {orgId,varName,controlIds}=stage.matrix;
    if(!maker||!roles.includes('drafter')||orgId!==cfg.look.orgId||maker.orgId&&maker.orgId!==orgId)
      throw new Blocked('审批矩阵与起草机构不符：'+varName);
    if(picks.has(varName)||controlIds.some(id=>ids.has(id)))throw new Blocked('审批矩阵人员栏对应多个节点：'+varName);
    for(const id of controlIds)ids.add(id);
    const explicit=prior.filter(s=>s.action==='selectMember'&&s.flow===step.flow&&s.node===taskKey);
    if(explicit.length>1)throw new Blocked('同一矩阵节点重复指定审批人：'+varName);
    const specified=explicit[0]?.value;
    const forced=step.stopAt&&stage.roles.includes(step.stopAt)?step.stopAt:
      step.qaChecks?.length&&stage.roles.includes('qaReviewer')?'qaReviewer':undefined;
    const candidates=stage.roles.filter(role=>{
      const actor=sessions[role];
      if(!actor||!roles.includes(role)||forced&&role!==forced||actor.orgName!==maker.orgName||
         actor.orgId&&actor.orgId!==orgId||actor.identity.startsWith('@')||!isAccountAllowed(cfg.automation,actor.identity))return false;
      if(specified!==undefined&&accountKey(specified==='@login'?maker.identity:specified)!==accountKey(actor.identity))return false;
      return accountKey(actor.identity)!==accountKey(maker.identity)||canSelfReview(cfg,role,actor.identity,step.flow,taskKey,orgId);
    });
    const role=candidates.includes('drafter')?'drafter':candidates.length===1?candidates[0]:undefined;
    if(!role)throw new Blocked('未唯一匹配本机构有权处理该节点的审批人：'+varName);
    picks.set(varName,{taskKey,account:sessions[role].identity,controlIds});
  }
  return picks;
}

/** The DMS lookup proves a positive decision only. Returns, pilot scenarios
 * and fully calibrated routes keep the original approval contract. */
export function dynamicApproval(cfg:Settings,step:Pick<FlowStep,'flow'|'returnAt'>){
  const route=cfg.workflow[step.flow];
  return cfg.isolated&&!step.returnAt&&['change','new','revision'].includes(step.flow)&&!!route&&
    (!Object.keys(route.nodes).length||!route.approveResult.trim()||Object.values(route.nodes).some(n=>n.matrix));
}

export function dynamicReviewer(cfg:Settings){
  return ['reviewer','departmentReviewer','qaReviewer'].find(role=>Object.hasOwn(cfg.browser.roles,role));
}

export function canDiscoverResult(cfg:Settings,gap:string){
  return Object.entries(cfg.workflow).some(([flow,route])=>{
    const reference=route?.reference&&Object.keys(route.nodes).length;
    return gap==='缺少同意回执：workflow.'+flow+'.approveResult'&&
      (reference||dynamicApproval(cfg,{flow:flow as Flow}))||
      !!reference&&gap==='缺少退回回执：workflow.'+flow+'.returnResult';
  });
}

const levels=new Map([['pageLevel','pageRecord'],...pairTypes.map(t=>[t+'Level',t] as const)]);
function levelField(cfg:Settings,gap:string){
  if(!cfg.isolated||!cfg.look.projectId||!cfg.look.appId)return;
  for(const name of levels.keys()){
    if(gap!=='缺少测试参数：'+name||cfg.vars[name]?.trim())continue;
    if(name==='pageLevel'&&(cfg.vars.pageDefault?.trim()||Object.values(cfg.extraFields).flat()
      .some(s=>s.component==='changeChildLevel'&&s.action==='select')))return;
    return name;
  }
}

export function fileField(cfg:Settings,gap:string){
  if(!cfg.isolated||!cfg.look.projectId||!cfg.look.appId)return;
  for(const name of ['fileCodeStrategy','fileType'] as const){
    if(gap==='缺少测试参数：'+name&&!cfg.vars[name]?.trim())return name;
  }
}

// Discoverable parameters are independent. Keep the original gaps in the
// plan so the executor can resolve each one in its bound organization.
export function requiredCalibration(cfg:Settings,gaps:string[]){
  return gaps.filter(g=>!canDiscoverResult(cfg,g)&&!levelField(cfg,g)&&!fileField(cfg,g));
}

export async function discoverLevels(cfg:Settings,gaps:string[],look:Pick<LookClient,'recordLevels'>){
  const names=new Set(gaps.flatMap(gap=>levelField(cfg,gap)??[]));
  for(const name of names){
    const type=levels.get(name)!;
    const {default_record_levels:choice,optional_record_levels:options}=await look.recordLevels(type,cfg.look.orgId);
    if(typeof choice!=='string'||!choice.trim()||choice!==choice.trim()||choice.includes('{{')||choice.startsWith('@')||
       typeof options!=='string'||options.split(',').filter(v=>v.trim()===choice).length!==1)
      throw new Blocked(type+' 的默认等级未唯一匹配本机构可选原码：'+name);
    cfg.vars[name]=choice;
  }
  return names;
}

// A restart must recheck the original receipt, not leave a pending task to
// inspect an unrelated reference. All other settings are still compared.
export function reuseWorkflowResults(cfg:Settings,previous:Settings){
  for(const flow of Object.keys(cfg.workflow) as Flow[]){
    const route=cfg.workflow[flow],saved=previous.workflow[flow];
    if(!route?.reference||!saved||!isDeepStrictEqual(route.reference,saved.reference))continue;
    route.approveResult||=saved.approveResult;
    route.returnResult||=saved.returnResult;
  }
}

const sources:Record<Flow,string>={
  change:'gxp_dms_flow_document_change',new:'gxp_dms_flow_new_document',revision:'gxp_dms_flow_document_revision',
  reissue:'gxp_dms_flow_document_reissue',recordApply:'gxp_rms_print_apply'
};
const taskEvidence=z.object({truncated:z.literal(false),rows:z.array(z.object({
  task_id:z.string().min(1),node:z.string().min(1),assignee:z.string().min(1),ended:z.number().int().min(0).max(1)
})).min(1)});

export type ReviewCandidate={
  flow:Flow;node:string;orgId:string;identity:string;role?:string;taskId:string;result:string;self:boolean;granted:boolean;
};
type ReferenceLook=Pick<LookClient,'verifyScope'|'readRaw'|'getOrgId'>;

/** Compare a configured reference to its monitor without changing any
 * settings. An observed actor or label is never an authorization. */
export function reviewCandidates(cfg:Settings,flow:Flow,look:ReferenceLook,
  driver:BrowserDriver,session:Identity):Promise<ReviewCandidate[]>{
  return readReference(cfg,flow,look,driver,session,'candidates');
}

async function readReference(cfg:Settings,flow:Flow,look:ReferenceLook,
  driver:BrowserDriver,session:Identity,purpose:'candidates'|'labels'):Promise<ReviewCandidate[]>{
  const route=cfg.workflow[flow],reference=route?.reference;
  if(!route||!reference)throw new Blocked('请先指定本机构的参考单据和流程实例：workflow.'+flow+'.reference');
  const orgId=look.getOrgId(),role='drafter';
  const actor=cfg.browser.roles[role]?.identity;
  if(!cfg.isolated||!orgId||orgId.startsWith('@')||orgId!==cfg.look.orgId||session.orgId&&session.orgId!==orgId||
      !session.identity||session.identity.startsWith('@')||actor!=='@login'&&actor!==session.identity)
    throw new Blocked('参考实例须绑定同机构的起草测试账号');
  assertAccountAllowed(cfg.automation,session.identity,'参考实例');
  const before=async()=>{
    if(!isDeepStrictEqual(await driver.session(role),session))throw new Blocked('读取参考实例时身份或机构已变化');
  };
  await before();
  await look.verifyScope();
  const owner=flow==='reissue'||flow==='recordApply'?'m.user_id':'m.creatorId';
  const org=flow==='recordApply'?
    'EXISTS (SELECT 1 FROM gxp_rms_print_details d WHERE d.orgId=%(orgId)s AND d.ref_id=m.id AND d.isDeleted=0)':
    'm.orgId=%(orgId)s';
  // An ended task in an active instance can verify a decision label, but
  // cannot establish the set of approval nodes in a finished workflow.
  const completed=purpose==='candidates'?" AND p.STATE_='COMPLETED'":'';
  const data=await look.readRaw('readonly_sql',{
    sql:`SELECT h.ID_ AS task_id,h.NAME_ AS node,u.user_account AS assignee,
      CASE WHEN h.END_TIME_ IS NULL THEN 0 ELSE 1 END AS ended
      FROM ${sources[flow]} m
      JOIN org_user maker ON maker.user_id=${owner} AND maker.user_account=%(account)s
      JOIN act_hi_procinst p ON p.BUSINESS_KEY_=m.id AND p.PROC_INST_ID_=m.incident${completed}
      JOIN act_hi_taskinst h ON h.PROC_INST_ID_=p.PROC_INST_ID_
      LEFT JOIN org_user u ON u.user_id=h.ASSIGNEE_
      WHERE m.id=%(recordId)s AND m.incident=%(instanceId)s AND m.isDeleted=0 AND ${org}`,
    params:{...reference,orgId,account:session.identity},reason:'只读核对已指定的隔离测试实例及任务',max_rows:100
  });
  const parsed=taskEvidence.safeParse(data);
  if(purpose==='candidates'&&(!parsed.success||parsed.data.rows.some(task=>!task.ended)))
    throw new Blocked('无法证实指定参考实例已办结且任务完整，请核对原单、机构和起草账号');
  if(!parsed.success)throw new Blocked('无法证实参考实例的原单、机构、起草人及完整任务');
  const tasks=parsed.data.rows;
  if(new Set(tasks.map(row=>row.task_id)).size!==tasks.length)throw new Blocked('参考实例任务不唯一');
  const local=structuredClone(cfg.browser.components);
  const view=driver.forTask(local,new Map());
  await view.assertClean(role);
  const module=flow==='recordApply'?'rms':'dms';
  await navigatePage(view,cfg,role,'taskMonitor',{before,module,mapped:()=>view.openMenu(role,'taskMonitor','任务监控',module)});
  const {instanceId}=reference;
  await before();
  await view.execute(role,{action:'selectRow',component:'instanceGrid',value:instanceId});
  await view.execute(role,{action:'assertValue',component:'monitorInstance',value:instanceId});
  const candidates:ReviewCandidate[]=[];
  for(const table of ['activeTasks','completedTasks'] as const){
    const ended=table==='completedTasks'?1:0;
    if(!tasks.some(t=>t.ended===ended))continue;
    if(!local[table]?.taskColumns||ended&&!local[table].taskColumns!.result){
      const binding=await view.taskBinding(role,table);
      local[table]={...local[table],taskColumns:binding.columns};
    }
    const visible=await view.readTasks(role,table,{instanceId});
    if(visible.length!==tasks.filter(t=>t.ended===ended).length||new Set(visible.map(row=>row.id)).size!==visible.length)
      throw new Blocked('参考实例任务表不完整或任务号重复：'+table);
    for(const row of visible){
      if(!tasks.some(t=>t.task_id===row.id&&t.ended===ended&&t.node===row.node&&t.assignee===row.assignee))
        throw new Blocked('参考实例的任务、节点或人员与 Look 不一致');
      if(!ended||!row.result||!isAccountAllowed(cfg.automation,row.assignee))continue;
      const self=accountKey(row.assignee)===accountKey(session.identity);
      const roles=Object.hasOwn(route.nodes,row.node)?route.nodes[row.node].roles:[];
      const matched=roles.filter(r=>{
        const expected=cfg.browser.roles[r]?.identity;
        return expected===row.assignee||r===role&&expected==='@login'&&self;
      });
      if(!self&&!matched.length&&!cfg.automation?.allowedAccounts?.length)continue;
      const actor=matched.length===1?matched[0]:undefined;
      candidates.push({flow,node:row.node,orgId,identity:row.assignee,...(actor?{role:actor}:{}),
        taskId:row.id,result:row.result,self,granted:!!actor&&(!self||canSelfReview(cfg,actor,row.assignee,flow,row.node,orgId))});
    }
  }
  await before();
  await view.execute(role,{action:'assertValue',component:'monitorInstance',value:instanceId});
  return candidates;
}

/** Only a verified, already authorized decision can supply a literal label. */
export async function discoverWorkflow(cfg:Settings,flow:Flow,look:ReferenceLook,driver:BrowserDriver,session:Identity){
  const route=cfg.workflow[flow];
  if(!route?.reference||!Object.keys(route.nodes).length||route.approveResult&&route.returnResult)return;
  const candidates=await readReference(cfg,flow,look,driver,session,'labels');
  const labels=new Set(candidates.filter(c=>c.granted).map(c=>c.result));
  if(labels.has('同意'))route.approveResult||='同意';
  if(labels.has('退回'))route.returnResult||='退回';
}
