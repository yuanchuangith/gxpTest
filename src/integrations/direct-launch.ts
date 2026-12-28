import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { assertAccountAllowed } from '../config.js';
import { assign, render, type Batch, type Look, type Vars } from '../engine/model.js';
import type { EditBinding } from '../engine/seed-contract.js';
import { Blocked, type UiStep } from '../types.js';
import { value } from './records.js';

const result=z.object({truncated:z.literal(false),row_count:z.number().optional(),rows:z.array(z.object({
  detail_id:z.string().min(1),record_id:z.string().nullish(),instance_id:z.string().nullish(),
  task_id:z.string().nullish(),assignee:z.string().nullish()
}))});

type Source=Pick<Look,'readRaw'|'getOrgId'>;
type EditContext={edit:EditBinding;values:Readonly<Vars>;orgId:string;loginAccount:string;flow:'new'|'revision'};
type Launch={detailId:string;recordId:string;instanceId:string;taskId:string;assignee:string};

export function readEditLaunch(look:Source,ctx:EditContext,when:'before'):Promise<{detailId:string}>;
export function readEditLaunch(look:Source,ctx:EditContext,when:'after'):Promise<Launch|undefined>;
export async function readEditLaunch(look:Source,ctx:EditContext,when:'before'|'after'){
  const {edit,values,orgId,loginAccount,flow}=ctx;
  const revision=flow==='revision';
  const code=value(values,'newFileCode');
  const batch=code.slice(4,-2);
  if(!['new','revision'].includes(flow)||edit.stage!==(revision?'S05':'S02')||edit.role!=='drafter'||!edit.tabId||
     edit.page!==(revision?'documentreversion':'newdocument')||edit.component!=='fileCode'||edit.value!==code||
     !code.startsWith('UAT-')||!code.endsWith('-M')||!batch.includes('CPMTEST-')||!loginAccount||loginAccount.startsWith('@')||
     !orgId||orgId.startsWith('@')||!look.readRaw||look.getOrgId?.()!==orgId)
    throw new Blocked('编辑页、机构或本批业务键不符，不发起');
  const detailId=value(values,revision?'changeRevisionDetailId':'changeNewDetailId');
  const row=await launchReader(look,values,loginAccount,orgId,flow,batch,code)(when==='after',detailId);
  if(when==='before'){
    if(!row)throw new Blocked('原变更明细已被占用或不再待执行，不发起');
    return {detailId};
  }
  if(!row?.record_id||!row.instance_id||!row.task_id||!row.assignee)return;
  return {detailId,recordId:row.record_id,instanceId:row.instance_id,taskId:row.task_id,assignee:row.assignee};
}

function launchReader(look:Source,vars:Readonly<Vars>,account:string,orgId:string,phase:string,batch:string,code:string){
  const change=phase==='changeNew'||phase==='changeRevision';
  const revision=phase==='changeRevision'||phase==='revision';
  const title=batch+(revision?'-修订':'-新增');
  const parent=revision?'changeRevision':'changeNew';
  const params:Vars={orgId,account,code,kind:revision?'fileRevision':'fileAddition',
    ...revision?{documentId:value(vars,'newDocumentId')}:{fileName:batch+'-主记录'},
    ...change?{}:{detail:value(vars,parent+'DetailId'),source:value(vars,parent+'RecordId'),
      sourceInstance:value(vars,parent+'Instance')}};
  const table=revision?'gxp_dms_flow_document_revision':'gxp_dms_flow_new_document';
  const link=revision?'change_details_id':'doc_change_detail_id';
  const owner=change?'m':'n';
  // Check absence across all creators. Filtering the unsubmitted join by
  // creator would mistake a concurrent draft for a missing parent.
  return async(after:boolean,detailId?:string)=>{
    const sql=`SELECT d.id AS detail_id,${change?'d.ref_id':'n.id'} AS record_id,
        ${owner}.incident AS instance_id,${after?'t.ID_':'NULL'} AS task_id,
        ${after?'assignee.user_account':'NULL'} AS assignee
      FROM gxp_dms_document_change_detailed d
      JOIN org_user u ON u.user_id=d.creatorId AND u.user_account=%(account)s
      ${change&&!after?'LEFT JOIN':'JOIN'} gxp_dms_flow_document_change m ON m.id=d.ref_id AND m.orgId=d.orgId
      ${change?'':`JOIN act_hi_procinst src ON src.BUSINESS_KEY_=m.id AND src.PROC_INST_ID_=m.incident
          AND src.STATE_='COMPLETED'
        ${after?'JOIN':'LEFT JOIN'} ${table} n ON n.orgId=d.orgId AND n.${link}=d.id`}
      ${after?`JOIN act_hi_procinst p ON p.BUSINESS_KEY_=${owner}.id AND p.PROC_INST_ID_=${owner}.incident
          AND p.STATE_='ACTIVE'
        JOIN act_ru_task t ON t.PROC_INST_ID_=p.PROC_INST_ID_
        LEFT JOIN org_user assignee ON assignee.user_id=t.ASSIGNEE_`:''}
      WHERE d.orgId=%(orgId)s AND d.isDeleted=0 AND d.file_code=%(code)s AND d.pre_review_type=%(kind)s
        AND ${revision?'d.doc_id=%(documentId)s':"d.file_name=%(fileName)s AND d.is_form='Y'"}
        ${change?'':`AND m.id=%(source)s AND m.incident=%(sourceInstance)s AND d.id=%(detail)s
          AND m.flow_status='completed' AND m.isDeleted=0 AND m.creatorId=u.user_id`}
        ${!after?change?`AND m.id IS NULL AND NOT EXISTS (
          SELECT 1 FROM act_hi_procinst h WHERE h.BUSINESS_KEY_=d.ref_id)`:
          "AND d.doc_change_status='pendingExecution' AND n.id IS NULL":
          `AND d.id=%(locked)s AND ${owner}.isDeleted=0 AND ${owner}.creatorId=u.user_id
          ${change?'AND m.id=%(parent)s AND m.change_reason=%(reason)s':
          `AND n.change_id=m.id AND n.file_code=d.file_code AND n.form_type='pageRecord' AND n.allow_extend_edit='N'
           AND NOT EXISTS (SELECT 1 FROM ${table} other WHERE other.orgId=n.orgId AND other.${link}=d.id AND other.id<>n.id)`+
          (revision?' AND n.doc_id=d.doc_id':'')}`} LIMIT 2`;
    const out=result.safeParse(await look.readRaw!('readonly_sql',{sql,max_rows:2,
      params:after?{...params,locked:detailId,...change?{parent:value(vars,phase+'RecordId'),reason:title}:{}}:params,
      reason:after?'按原批明细、机构和申请人核对主单、唯一流程和待办':'核实同一原始明细未暂存主单、未发起'}));
    if(!out.success||look.getOrgId?.()!==orgId||out.data.rows.length>1||
        out.data.row_count!==undefined&&out.data.row_count!==out.data.rows.length)
      throw new Blocked('直发回执来源不完整、机构变化或存在多个匹配，禁止重发');
    const row=out.data.rows[0];
    if(row&&(row.detail_id!==(detailId??params.detail??row.detail_id)||
        !after&&(row.instance_id||!change&&row.record_id)||after&&change&&row.record_id!==vars[phase+'RecordId']))
      throw new Blocked('原始明细、主单或实例与本批直发条件不符');
    return row;
  };
}

/** A detail can be written before its parent exists. Lock that exact detail
 * before the click, then join through it to the newly created process. */
export async function directReceipt(look:Look,b:Batch,role:string,step:UiStep){
  const actor=b.sessions[role],orgId=b.config.look.orgId;
  const rejection=step.rejection?.check==='newNotLaunched';
  const phase=rejection?'new':step.saveAs?.replace(/Instance$/,'');
  const change=phase==='changeNew'||phase==='changeRevision';
  const revision=phase==='changeRevision'||phase==='revision';
  const button=change?'submitChange':revision?'submitRevision':'submitNew';
  if(!phase||!['changeNew','changeRevision','new','revision'].includes(phase)||step.write!=='submit'||
      step.component!==button||!b.config.isolated||!orgId||orgId.startsWith('@')||!look.readRaw||
      look.getOrgId?.()!==orgId||role!=='drafter'||!actor||actor.orgId&&actor.orgId!==orgId||
      actor.identity!==b.vars.loginAccount||!b.batch.includes('CPMTEST-'))
    throw new Blocked('直发缺少本批起草账号、绑定机构、表单或 Look 连接');
  assertAccountAllowed(b.config.automation,actor.identity,'本批直接发起');
  const title=b.batch+(revision?'-修订':'-新增');
  const input=b.plan.cases[b.caseIndex].steps.find(s=>s.action==='fill'&&s.component==='changeFileCode');
  const code=phase==='changeNew'&&input?.action==='fill'&&input.value?render(input.value,b.vars):value(b.vars,'newFileCode');
  if(![b.batch+'-M','UAT-'+b.batch+'-M'].includes(code)||!step.guards?.some(g=>
    change?g.component==='changeTitle'&&g.value===title:g.component==='fileCode'&&g.value===code))
    throw new Blocked('未按本批变更事由或文件编号锁定原编辑页');
  const read=launchReader(look,b.vars,actor.identity,orgId,phase,b.batch,code);
  const before=await read(false);
  if(!before)throw new Blocked('未唯一找到本批未发起的变更来源，或站点已产生主单；不暂存、不发起');
  if(change){
    if(!before.record_id)throw new Blocked('变更明细未提供原单关联键，不发起');
    assign(b.vars,phase+'RecordId',before.record_id);
    assign(b.vars,phase+'DetailId',before.detail_id);
  }
  const objectId=before.record_id||before.detail_id;
  const verify=async()=>{
    if(b.pending?.control!==button||b.pending.objectId!==objectId||b.pending.role!==role)
      throw new Blocked('缺少本次直发断点，禁止重发');
    return read(!rejection,before.detail_id);
  };
  return {
    objectId,
    async recheck(){
      const current=await read(false,before.detail_id);
      if(!current||current.record_id!==before.record_id)
        throw new Blocked('选人或表单校验后原始明细、关联键或发起状态变化，不发起');
    },
    signal:{lookup:async()=>!!(await verify())?.instance_id},
    async confirm(){
      const until=Date.now()+b.config.browser.timeoutMs;
      do{
        const row=await verify();
        if(rejection){
          if(!row)throw new Blocked('漏选后无法证明原明细未产生主单或流程，不再试发');
          return;
        }
        if(row?.record_id&&row.instance_id&&row.task_id&&row.assignee){
          if(!Object.values(b.sessions).some(s=>s.identity===row.assignee&&(!s.orgId||s.orgId===orgId)))
            throw new Blocked('新待办不属于本批已绑定账号，保留断点');
          assign(b.vars,phase+'RecordId',row.record_id);
          assign(b.vars,phase+'Instance',row.instance_id);
          if(!change){
            const keys=await look.check(phase+'Launched',b.vars);
            if(!keys)throw new Blocked('直发后缺少两条子行回执');
            for(const [k,v] of Object.entries(keys))assign(b.vars,k,v);
          }
          (b.receipts??=[]).push({at:new Date().toISOString(),role,control:button,objectId:row.record_id,
            detail:'Look · '+code+' · 流程 '+row.instance_id+' · 待办 '+row.task_id});
          return;
        }
        if(b.status!=='RUNNING'||Date.now()>=until)break;
        await delay(300);
      }while(true);
      throw new Blocked('未取得本批主单、流程实例及唯一待办，保留断点，不重发');
    }
  };
}
