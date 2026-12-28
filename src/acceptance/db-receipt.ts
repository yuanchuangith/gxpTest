import { z } from 'zod';
import { Blocked, key, type FlowStep } from '../types.js';
import type { LookClient } from '../integrations/index.js';
import { readEditLaunch } from '../integrations/direct-launch.js';
import type { EditBinding } from '../engine/seed-contract.js';
import type { Vars } from '../engine/model.js';
import type { BatchStep } from './native.js';
import type { Checkpoint, Context } from './state.js';

type Write=Extract<BatchStep,{action:'write'}>;
type Expectation=Extract<Write['receipt'],{mode:'db'}>['expected'];
type Source=Pick<LookClient,'verifyScope'|'readRaw'|'getOrgId'>;
type Reading={status:string;targetId?:string;instance?:string;taskId?:string;assignee?:string;otherVersion?:string;
  links?:{id:string;copyFrom:string;targetId:string}[]};
type Editor={edit:EditBinding;values:Vars};
export type DbProof={
  mode:'db';expected:Expectation;before:Reading;after?:Reading;
  rejected?:{notice:string;picture:string};
  correction?:{code:string;from:string;to:string};
  sourceIds?:string[];sourceInstance?:string;
};
type Binding=Pick<Checkpoint,'objectId'|'taskNumber'|'node'|'flow'|'effect'>;
const tables:Record<FlowStep['flow'],string>={
  change:'gxp_dms_flow_document_change',new:'gxp_dms_flow_new_document',
  revision:'gxp_dms_flow_document_revision',reissue:'gxp_dms_flow_document_reissue',recordApply:'gxp_rms_print_apply'
};

// Only the application owns the queries. Neither the caller nor a saved
// checkpoint supplies SQL, table names, field names or an actor.
async function query<T extends z.ZodTypeAny>(look:Source,context:Context,shape:T,sql:string,params:Record<string,string>):Promise<z.output<T>[]>{
  if(context.orgId.startsWith('@')||look.getOrgId()!==context.orgId)
    throw new Blocked('回执须绑定本次登录机构');
  const data=await look.readRaw('readonly_sql',{sql,params:{...params,account:context.identity,orgId:context.orgId},
    reason:'核实原单、实际办理人和本次写入前后的业务状态',max_rows:100});
  const parsed=z.object({truncated:z.literal(false),row_count:z.number().optional(),rows:z.array(shape)}).safeParse(data);
  if(!parsed.success||parsed.data.row_count!==undefined&&parsed.data.row_count!==parsed.data.rows.length)
    throw new Blocked('Look 未返回完整的独立回执，禁止重放');
  return parsed.data.rows;
}

async function readFlow(look:Source,ctx:Context,b:Binding):Promise<Reading>{
  if(!b.flow||!Object.hasOwn(tables,b.flow))throw new Blocked('核库回执需要明确的业务流程');
  const table=tables[b.flow as FlowStep['flow']];
  if(b.effect==='approve'){
    if(!b.taskNumber||!b.node)throw new Blocked('审批回执缺少原任务号和节点');
    const rows=await query(look,ctx,z.object({record_id:key,task_id:key,instance_id:key,
      ended:z.number().int(),reason:z.string().nullable(),state:z.union([z.string(),z.number()]).nullable(),
      operation:z.string().nullable()}),`SELECT m.id AS record_id,t.ID_ AS task_id,m.incident AS instance_id,
        CASE WHEN t.END_TIME_ IS NULL THEN 0 ELSE 1 END AS ended,t.DELETE_REASON_ AS reason,
        s.state,s.operation_name AS operation
      FROM ${table} m JOIN act_hi_procinst p ON p.BUSINESS_KEY_=m.id AND p.PROC_INST_ID_=m.incident
      JOIN act_hi_taskinst t ON t.PROC_INST_ID_=p.PROC_INST_ID_
      JOIN org_user u ON u.user_id=t.ASSIGNEE_ AND u.user_account=%(account)s
      LEFT JOIN cpm_ext_task_state s ON s.task_id=t.ID_ AND s.incident=m.incident AND s.orgId=m.orgId
        AND s.task_user_id=t.ASSIGNEE_ AND s.isDeleted=0
      WHERE m.orgId=%(orgId)s AND m.isDeleted=0 AND m.incident=%(objectId)s
        AND t.ID_=%(task)s AND t.NAME_=%(node)s LIMIT 2`,{objectId:b.objectId,task:b.taskNumber,node:b.node});
    const row=rows[0];
    if(rows.length!==1||row.instance_id!==b.objectId||row.task_id!==b.taskNumber)
      throw new Blocked('未核实同一审批任务、原实例与本次办理人');
    const initial=row.ended===0&&!row.reason&&row.state===null&&row.operation===null;
    const done=row.ended===1&&row.reason==='completed'&&String(row.state)==='150'&&row.operation==='ProcessDesigner.approve';
    return {status:done?'approved':initial?'active':'unverified',targetId:row.record_id,instance:row.instance_id};
  }
  const owner=b.flow==='recordApply'||b.flow==='reissue'?'user_id':'creatorId';
  const rows=await query(look,ctx,z.object({record_id:key,instance_id:z.string().nullable(),
    flow_status:z.string().nullable(),process_state:z.string().nullable()}),
    `SELECT m.id AS record_id,m.incident AS instance_id,m.flow_status,p.STATE_ AS process_state
      FROM ${table} m JOIN org_user u ON u.user_id=m.${owner} AND u.user_account=%(account)s
      LEFT JOIN act_hi_procinst p ON p.BUSINESS_KEY_=m.id AND p.PROC_INST_ID_=m.incident
      WHERE m.orgId=%(orgId)s AND m.id=%(objectId)s AND m.isDeleted=0 LIMIT 2`,{objectId:b.objectId});
  if(!rows.length)return {status:'absent'};
  const row=rows[0];
  if(rows.length!==1||row.record_id!==b.objectId)throw new Blocked('本机构起草人的业务主键不唯一');
  if(!row.instance_id&&!row.process_state&&['','draft','pending'].includes(row.flow_status??''))
    return {status:'draft',targetId:row.record_id};
  const confirmed=row.instance_id&&(row.flow_status==='inprocess'&&row.process_state==='ACTIVE'||
    row.flow_status==='completed'&&row.process_state==='COMPLETED');
  return confirmed?{status:row.flow_status!,targetId:row.record_id,instance:row.instance_id!}:{status:'unverified'};
}

async function readCopy(look:Source,ctx:Context,objectId:string,ids:string[]){
  // IDs are parameters, not a stringified IN list. Visibility is checked
  // against the applicant's own completed workflow and the current site.
  const params=Object.fromEntries(ids.map((id,i)=>['id'+i,id]));
  const slots=Object.keys(params).map(name=>'%('+name+')s').join(',');
  const selected=await query(look,ctx,z.object({id:key,instance_id:key,flag:z.enum(['Y','N']).nullable()}),
    `SELECT d.id,m.incident AS instance_id,d.allow_extend_edit AS flag
      FROM gxp_rms_print_apply m JOIN org_user u ON u.user_id=m.user_id AND u.user_account=%(account)s
      JOIN act_hi_procinst p ON p.BUSINESS_KEY_=m.id AND p.PROC_INST_ID_=m.incident AND p.STATE_='COMPLETED'
      JOIN gxp_rms_print_details d ON d.orgId=m.orgId AND d.ref_id=m.id AND d.isDeleted=0 AND d.creatorId=u.user_id
      JOIN gxp_rms_view_apply_infos v ON v.id=d.id AND v.ref_id=m.id AND v.orgId=m.orgId AND v.user_id=u.user_id
      WHERE m.id=%(objectId)s AND m.orgId=%(orgId)s AND m.creatorId=u.user_id AND m.isDeleted=0
        AND m.flow_status='completed' AND d.id IN (${slots}) LIMIT 101`,{...params,objectId});
  if(!ids.length||selected.length!==ids.length||ids.some(id=>!selected.some(r=>r.id===id))||
      new Set(selected.map(r=>r.instance_id)).size!==1)
    throw new Blocked('所选明细不属于当前机构、当前账号的同一已办结可见申请');
  const links=await query(look,ctx,z.object({id:key,copy_from_id:key,target_id:key,incident:z.string().nullable(),
    flow_status:z.string().nullable()}),
    `SELECT d.id,d.copy_from_id,m.id AS target_id,m.incident,m.flow_status
      FROM gxp_rms_print_details d JOIN gxp_rms_print_apply m ON m.id=d.ref_id AND m.orgId=d.orgId AND m.isDeleted=0
      JOIN org_user u ON u.user_id=m.user_id AND u.user_account=%(account)s
      WHERE d.orgId=%(orgId)s AND m.creatorId=u.user_id AND d.creatorId=u.user_id
        AND d.isDeleted=0 AND d.copy_from_id IN (${slots}) LIMIT 101`,params);
  if(links.length>=100||new Set(links.map(r=>r.id)).size!==links.length||
      links.some(r=>r.target_id===objectId||!ids.includes(r.copy_from_id)))throw new Blocked('复制目标基线不完整或来源冲突');
  return {selected,links};
}

export async function beforeDb(look:Source,ctx:Context,branchId:string,s:Write,editor?:Editor):Promise<DbProof>{
  if(s.receipt.mode!=='db')throw new Blocked('未指定独立核库回执');
  const {expected}=s.receipt;
  await look.verifyScope();
  if(editor&&s.effect==='submit'){
    if(ctx.role!==editor.edit.role||s.objectId!==editor.edit.value||s.flow!=='new'&&s.flow!=='revision'||
       !(expected==='inprocess'||expected==='rejected'&&branchId==='B6.child'&&s.operation==='尝试提交'&&s.flow==='revision'))
      throw new Blocked('发起或预期拦截与本批原编辑页不符');
    const {detailId}=await readEditLaunch(look,{...editor,flow:s.flow,orgId:ctx.orgId,loginAccount:ctx.identity},'before');
    const proof:DbProof={mode:'db',expected,before:{status:'editing',targetId:detailId}};
    if(branchId==='B6.child'&&expected==='inprocess'){
      const {newChildNCode:code,newChildNFileVerId:from}=editor.values;
      const to=s.guards.find(g=>g.component==='childFileVerId')?.value;
      if(!code||!from||!to||to===from||s.operation!=='更新目标正文并复验'||
         !s.guards.some(g=>g.component==='childCode'&&g.value===code))
        throw new Blocked('复验须在原页回读乙行编号 childCode 和已更新的本行正文版本 childFileVerId');
      proof.correction={code,from,to};
    }
    return proof;
  }
  if(expected==='rejected')throw new Blocked('未锁定同一修订编辑页，不能派发预期拦截');
  if(s.effect==='copy'){
    if(!s.sourceIds?.length||!['E4.1.copy','E4.2.mixed'].includes(branchId)||expected!=='copied')
      throw new Blocked('只允许对本次非空且已核实的复制样本取证');
    if(branchId==='E4.1.copy'&&ctx.identity!=='yuan')throw new Blocked('仅原申请人可核对指定实例，不可替换账号');
    const {selected,links}=await readCopy(look,ctx,s.objectId,s.sourceIds);
    const sourceInstance=selected[0].instance_id;
    if(branchId==='E4.1.copy'&&(sourceInstance!=='844613'||
        selected.length!==3||new Set(selected.map(r=>r.flag)).size!==3))
      throw new Blocked('原申请人、实例或三态明细与指定样本不符，不能替换');
    if(branchId==='E4.2.mixed'&&selected.length<2)throw new Blocked('混合复制至少需要两条明细');
    return {mode:'db',expected,sourceIds:s.sourceIds,sourceInstance,before:{status:'selected',
      links:links.map(r=>({id:r.id,copyFrom:r.copy_from_id,targetId:r.target_id}))}};
  }
  const before=await readFlow(look,ctx,s);
  const fresh=(s.effect==='create'||s.effect==='save')&&expected==='draft'&&before.status==='absent';
  const launch=s.effect==='submit'&&['inprocess','completed'].includes(expected)&&before.status==='draft';
  const approval=s.effect==='approve'&&expected==='approved'&&before.status==='active';
  if(!fresh&&!launch&&!approval)throw new Blocked('本单原状态与预期变更不符或回执已存在，禁止写入');
  return {mode:'db',expected,before};
}

export async function afterDb(look:Source,ctx:Context,p:Checkpoint,proof:DbProof,editor?:Editor):Promise<Reading|undefined>{
  await look.verifyScope();
  if(proof.before.status==='editing'){
    if(!editor||p.objectId!==editor.edit.value||p.effect!=='submit'||p.flow!=='new'&&p.flow!=='revision'||
       p.identity!==ctx.identity||p.role!==editor.edit.role||p.role!==ctx.role)
      throw new Blocked('原编辑页、账号或发起目标已变化，禁止换单');
    const source={...editor,flow:p.flow,orgId:ctx.orgId,loginAccount:ctx.identity} as const;
    if(proof.expected==='rejected'){
      if(!proof.rejected||p.flow!=='revision'||p.operation!=='尝试提交')throw new Blocked('缺少本次拦截提示，不能重放');
      const original=await readEditLaunch(look,source,'before');
      if(original.detailId!==proof.before.targetId)throw new Blocked('修订来源已变化，不能继续复验');
      return {status:'rejected',targetId:original.detailId};
    }
    const observed=await readEditLaunch(look,source,'after');
    if(!observed)return;
    if(observed.detailId!==proof.before.targetId)throw new Blocked('回执明细不是发起前锁定的来源');
    return {status:'inprocess',targetId:observed.recordId,instance:observed.instanceId,
      taskId:observed.taskId,assignee:observed.assignee};
  }
  if(proof.expected!=='copied'){
    const after=await readFlow(look,ctx,p);
    if(after.status!==proof.expected||!after.targetId)return;
    if(proof.before.targetId&&after.targetId!==proof.before.targetId)throw new Blocked('回执业务主键已变化');
    return after;
  }
  if(p.effect!=='copy'||!proof.sourceIds?.length||!proof.before.links)throw new Blocked('缺少原申请复制基线');
  const {selected,links}=await readCopy(look,ctx,p.objectId,proof.sourceIds);
  if(selected[0].instance_id!==proof.sourceInstance||proof.before.links.some(old=>
    !links.some(r=>old.id===r.id&&old.targetId===r.target_id&&old.copyFrom===r.copy_from_id)))
    throw new Blocked('原申请或既有复制明细发生变化，禁止重放');
  const added=links.filter(r=>!proof.before.links!.some(old=>old.id===r.id));
  if(!added.length)return;
  const targetId=added[0].target_id;
  if(proof.before.links.some(old=>old.targetId===targetId)||new Set(added.map(r=>r.copy_from_id)).size!==added.length||
     added.some(r=>r.target_id!==targetId||r.incident||!['','draft','pending'].includes(r.flow_status??'')))
    throw new Blocked('复制目标须为唯一、未发起的新草稿');
  return {status:'copied',targetId,links:added.map(r=>({id:r.id,copyFrom:r.copy_from_id,targetId}))};
}
