import { z } from 'zod';
import { accountKey, assertAccountAllowed } from '../config.js';
import type { Batch, Look, Vars } from '../engine/model.js';
import { Blocked, key, type FlowStep } from '../types.js';
import type { MatrixPick } from './calibration.js';

const tables={
  change:'gxp_dms_flow_document_change',new:'gxp_dms_flow_new_document',revision:'gxp_dms_flow_document_revision'
};
const field=z.object({
  id:key,varName:key,displayName:z.string().optional(),required:z.boolean().optional()
});
const matrix=z.object({
  matrixes:z.record(z.array(field)),
  controlValue:z.record(z.array(z.object({id:key})).nullish()).nullish()
});
// The one- and two-approver matrices have different QA control IDs.
// Only the guarded current form can decide which fields and keys exist.
const changeLabels:Record<string,string>={
  Reviewer:'部门审核',Approver:'相关部门审核',QA:'QA审核',approver1:'批准人1',CompanyDocManager:'批准人'
};

function readMatrix(raw:unknown){
  if(typeof raw==='string'){
    try{raw=JSON.parse(raw)}catch{throw new Blocked('审批矩阵内容不完整')}
  }
  const parsed=matrix.safeParse(raw);
  if(!parsed.success)throw new Blocked('无法核实本单审批矩阵的节点与选人');
  return parsed.data;
}

/** QAreview and QAConfirm may have the same account. A translated label,
 * the order of tasks or a shared account alone cannot identify the QA stop. */
export function isQaReview(node:string,taskKey:unknown,raw:unknown){
  if(typeof taskKey==='string'&&raw){
    const fields=readMatrix(raw).matrixes[taskKey];
    if(fields?.length)return fields.length===1&&fields[0].varName.toLowerCase()==='qareview';
  }
  return /^(?:QA审核|QA复核|QAReview(?:er)?)$/i.test(node.replace(/\s/g,''));
}

const row=z.object({
  record_id:key,instance_id:key,process_state:z.enum(['ACTIVE','COMPLETED']),
  task_id:key.nullable(),node:z.string().trim().min(1).nullable(),assignee:z.string().min(1).nullable(),
  task_key:key.nullable(),assignee_id:key.nullable(),audit_matrix:z.unknown()
});
const decision=row.extend({
  ended:z.number().int().min(0).max(1),reason:z.string().nullable(),operation:z.string().nullable(),
  state:z.union([z.number(),z.string()]).nullable()
});
const approved='150 / ProcessDesigner.approve';

export type ObservedTask={id:string;node:string;assignee:string;taskKey:string;qa:boolean;result?:string};

function taskOf(item:z.infer<typeof row>,step:FlowStep,batch:Batch):ObservedTask{
  const {task_id:id,node,assignee,task_key:taskKey}=item;
  if(!id||!node||!assignee||!taskKey||!item.assignee_id)throw new Blocked('本批待办缺少任务号、节点或处理人');
  const binding=batch.config.workflow[step.flow]?.nodes[taskKey]?.matrix;
  if(item.audit_matrix||binding){
    const {matrixes,controlValue}=readMatrix(item.audit_matrix);
    const slots=matrixes[taskKey];
    const selected=slots?.flatMap(slot=>controlValue?.[slot.id]??[]);
    if(binding&&(binding.orgId!==batch.config.look.orgId||slots?.length!==1||slots[0].varName!==binding.varName||
        !binding.controlIds.includes(slots[0].id)||selected?.length!==1))
      throw new Blocked('本单审批矩阵与标定的机构、节点、控件或选人不符：'+node);
    if(selected?.length&&!selected.some(user=>user.id===item.assignee_id))
      throw new Blocked('实际待办处理人与本单审批矩阵不符');
  }
  return {id,node,assignee,taskKey,qa:step.flow!=='change'&&isQaReview(node,taskKey,item.audit_matrix)};
}

export function checkLane(batch:Batch,actor:string){
  const policy=batch.config.automation;
  assertAccountAllowed(policy,actor,'审批账号');
  const maker=accountKey(batch.sessions.drafter.identity);
  const lane=policy?.parallel?.lanes.find(l=>accountKey(l.drafter)===maker);
  if(lane&&accountKey(actor)!==maker&&accountKey(lane.reviewer)!==accountKey(actor))
    throw new Blocked('审批账号不属于本次起草泳道');
}

type Reviewers=string|Map<string,MatrixPick>;

function checkReviewers(batch:Batch,reviewers:Reviewers){
  if(typeof reviewers==='string'){
    checkLane(batch,reviewers);
    if(accountKey(reviewers)===accountKey(batch.sessions.drafter.identity))
      throw new Blocked('未标定节点不能默认由起草人自审');
  }else{
    for(const {account} of reviewers.values())checkLane(batch,account);
  }
}

function launchMembers(step:FlowStep,reviewers:Reviewers){
  return Object.entries(changeLabels).flatMap(([name,displayName])=>{
    const varName=step.flow!=='change'&&name==='QA'?'QAreview':name;
    const required=name!=='Approver'&&name!=='approver1';
    const target=typeof reviewers==='string'?{account:reviewers,taskKey:varName}:reviewers.get(varName);
    if(!target){
      if(required)throw new Blocked('缺少必填审批栏的节点标定：'+varName);
      return [];
    }
    return [{changeLaunch:true as const,varName,displayName,id:varName,required,selected:false,...target}];
  });
}

// The caller has locked the unpublished form to its source detail. Before
// submission there is no parent audit_matrix to read, so only labelled
// controls on this specific page may be offered to the browser.
export function editMembers(batch:Batch,step:FlowStep,reviewers:Reviewers){
  const {flow,instance}=step;
  if(!batch.config.isolated||step.returnAt||!['change','new','revision'].includes(flow)||
      (flow==='change'?!['changeNewInstance','changeRevisionInstance'].includes(instance):instance!==flow+'Instance')||
      batch.vars[instance])
    throw new Blocked('原编辑页的审批阶段或复核账号不符');
  checkReviewers(batch,reviewers);
  const launchPage=flow==='change'?'wenjianbiangengliucheng':flow==='new'?'newdocument':'documentreversion';
  return launchMembers(step,reviewers).map(member=>({...member,launchPage}));
}

// All values, including the actor, are bound separately. Only shipped DMS
// tables participate; the matrix or the caller cannot supply a table name.
export function workflowEvidence(batch:Batch,step:FlowStep,look:Look){
  if(!batch.config.isolated||step.returnAt||step.flow==='recordApply'||step.flow==='reissue')
    throw new Blocked('本流程不允许动态同意');
  const table=tables[step.flow];
  const maker=batch.sessions.drafter;
  const orgId=batch.config.look.orgId;
  const recordId=batch.vars[step.instance.replace(/Instance$/,'RecordId')];
  if(!look.readRaw||!look.getOrgId||!orgId||orgId.startsWith('@')||!maker?.identity||
    maker.identity.startsWith('@')||maker.orgId&&maker.orgId!==orgId||!recordId)
    throw new Blocked('动态审批需要本批原单、起草人和已绑定机构的 Look 连接');
  assertAccountAllowed(batch.config.automation,maker.identity,'起草');
  const params={orgId,recordId,account:maker.identity};
  const source=`FROM ${table} m
    JOIN org_user maker ON maker.user_id=m.creatorId AND maker.user_account=%(account)s`;
  const where='m.id=%(recordId)s AND m.orgId=%(orgId)s AND m.isDeleted=0';
  const process=`${source}
    JOIN act_hi_procinst p ON p.BUSINESS_KEY_=m.id AND p.PROC_INST_ID_=m.incident`;
  const columns=`m.id AS record_id,m.incident AS instance_id,p.STATE_ AS process_state,
      t.ID_ AS task_id,t.NAME_ AS node,t.TASK_DEF_KEY_ AS task_key,u.user_account AS assignee,t.ASSIGNEE_ AS assignee_id,
      m.audit_matrix AS audit_matrix`;
  const target=where+' AND m.incident=%(instanceId)s';
  async function read<T extends z.ZodTypeAny>(format:T,sql:string,args:Vars,reason:string):Promise<z.output<T>[]>{
    if(look.getOrgId!()!==orgId)throw new Blocked('审批核查时机构发生变化');
    const start=Date.now();
    const data=await look.readRaw!('readonly_sql',{sql,params:args,reason,max_rows:100});
    (batch.metrics??={}).lookMs=(batch.metrics.lookMs??0)+Date.now()-start;
    const parsed=z.object({truncated:z.literal(false),row_count:z.number().optional(),rows:z.array(format)}).safeParse(data);
    if(look.getOrgId!()!==orgId||!parsed.success||parsed.data.row_count!==undefined&&parsed.data.row_count!==parsed.data.rows.length)
      throw new Blocked(reason+'：Look 返回不完整或机构不符');
    return parsed.data.rows;
  }
  const scope=()=>({...params,instanceId:batch.vars[step.instance]});
  function assertScope(item:z.infer<typeof row>){
    if(item.record_id!==recordId||item.instance_id!==batch.vars[step.instance])
      throw new Blocked('审批任务与本批原单或实例不一致');
  }
  return {
    recordId,
    async members(reviewers:Reviewers,changeLaunch=false){
      checkReviewers(batch,reviewers);
      if(changeLaunch){
        if(step.flow!=='change'||step.instance!=='changeNewInstance')throw new Blocked('当前表单不是受控新增变更');
        if(look.getOrgId!()!==orgId)throw new Blocked('审批核查时机构发生变化');
        // The parent is not persisted yet. Offer semantic roles only, never
        // control keys, task IDs or people from a different application.
        return launchMembers(step,reviewers);
      }
      const partners=new Set(typeof reviewers==='string'?[reviewers]:[...reviewers.values()].map(p=>p.account)
        .filter(a=>accountKey(a)!==accountKey(maker.identity)));
      if(partners.size>1)throw new Blocked('本单审批矩阵未唯一匹配同泳道复核人');
      const reviewer=[...partners][0]??maker.identity;
      const result=await read(z.object({record_id:key,audit_matrix:z.unknown(),maker_id:key,reviewer_id:key}),
        `SELECT m.id AS record_id,m.audit_matrix AS audit_matrix,maker.user_id AS maker_id,r.user_id AS reviewer_id
          ${source} JOIN org_user r ON r.user_account=%(reviewer)s WHERE ${where}
            AND (m.incident IS NULL OR m.incident='') LIMIT 2`,
        {...params,reviewer},'核对本批未发起原单的审批矩阵和复核人');
      if(result.length!==1||result[0].record_id!==recordId)throw new Blocked('未唯一匹配本批未发起原单及复核人');
      const {matrixes,controlValue}=readMatrix(result[0].audit_matrix);
      const seen=new Set<string>();
      return Object.entries(matrixes).flatMap(([taskKey,fields])=>fields.map(item=>{
        if(seen.has(item.id))throw new Blocked('审批控件对应多个节点，不能自动选人');
        seen.add(item.id);
        const target=typeof reviewers==='string'?undefined:reviewers.get(item.varName);
        if(typeof reviewers!=='string'&&(!target||target.taskKey!==taskKey||!target.controlIds.includes(item.id)))
          throw new Blocked('原单审批栏与标定节点不符：'+item.varName);
        const account=target?.account??reviewer;
        const expected=accountKey(account)===accountKey(maker.identity)?result[0].maker_id:result[0].reviewer_id;
        const chosen=controlValue?.[item.id]??[];
        if(chosen.length>1||chosen.some(user=>user.id!==expected))
          throw new Blocked('原单已有其他审批人，不覆盖：'+item.varName);
        return {...item,taskKey,selected:!!chosen.length,account};
      }));
    },
    async current(){
      const rows=await read(row,`SELECT ${columns} ${process}
        LEFT JOIN act_ru_task t ON t.PROC_INST_ID_=p.PROC_INST_ID_
        LEFT JOIN org_user u ON u.user_id=t.ASSIGNEE_
        WHERE ${target}`,scope(),'核对本批实例的全部运行中任务及处理人');
      if(!rows.length)throw new Blocked('未匹配本批原单、起草账号和流程实例');
      for(const item of rows)assertScope(item);
      const completed=rows[0].process_state==='COMPLETED';
      const tasks=rows.filter(item=>item.task_id!==null).map(item=>taskOf(item,step,batch));
      if(rows.some(item=>item.process_state!==rows[0].process_state)||completed&&tasks.length||
          rows.length!==Math.max(1,tasks.length)||new Set(tasks.map(t=>t.id)).size!==tasks.length)
        throw new Blocked('本批流程状态与实际待办不一致或待办重复');
      return {completed,tasks};
    },
    async receipt(taskId:string){
      const rows=await read(decision,`SELECT ${columns},
          CASE WHEN t.END_TIME_ IS NULL THEN 0 ELSE 1 END AS ended,
          t.DELETE_REASON_ AS reason,s.state AS state,s.operation_name AS operation
        ${process} JOIN act_hi_taskinst t ON t.PROC_INST_ID_=p.PROC_INST_ID_
        LEFT JOIN org_user u ON u.user_id=t.ASSIGNEE_
        LEFT JOIN cpm_ext_task_state s ON s.task_id=t.ID_ AND s.incident=m.incident AND s.orgId=m.orgId
          AND s.task_user_id=t.ASSIGNEE_ AND s.isDeleted=0
        WHERE ${target} AND t.ID_=%(taskId)s LIMIT 2`,
        {...scope(),taskId},'核对本批任务的办理人、同意操作和完成回执');
      if(!rows.length)return;
      if(rows.length!==1||rows[0].task_id!==taskId)throw new Blocked('审批回执任务不唯一或不符，禁止重放');
      const item=rows[0];
      assertScope(item);
      if(!item.ended||item.state===null&&item.operation===null)return;
      if(item.reason!=='completed'||String(item.state)!=='150'||item.operation!=='ProcessDesigner.approve')
        throw new Blocked('未取得 150 / ProcessDesigner.approve 同意回执，禁止重放');
      return {...taskOf(item,step,batch),result:approved};
    }
  };
}
export type WorkflowEvidence=ReturnType<typeof workflowEvidence>;
