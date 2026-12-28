import { z } from 'zod';
import { assertAccountAllowed } from '../config.js';
import { assign, type Vars } from '../engine/model.js';
import { isSeedPair, type SeedGoal, type SeedRead } from '../engine/seed-contract.js';
import { Blocked } from '../types.js';
import { isQaReview } from '../workflow/evidence.js';
import { childType, pairCheck, type ChildType } from './dms.js';
import { value,type ResultRow } from './records.js';

type Phase='new'|'revision';
type State='change'|'draft'|'active'|'effective';
const result=z.object({
  truncated:z.literal(false),row_count:z.number().optional(),
  rows:z.array(z.record(z.union([z.string(),z.number(),z.boolean(),z.null()])))
});

// Only the tables and clauses of the fixed DMS stages vary. All account,
// institution, source and task values travel separately as parameters.
async function read(ctx:SeedRead,sql:string,params:Vars,reason:string,max_rows=3){
  const parsed=result.safeParse(await ctx.look.readRaw('readonly_sql',{sql,params,reason,max_rows}));
  if(!parsed.success||parsed.data.row_count!==undefined&&parsed.data.row_count!==parsed.data.rows.length)
    throw new Blocked(reason+'：Look 返回不完整，无法确认唯一来源');
  return parsed.data.rows;
}

async function source(ctx:SeedRead,phase:Phase,state:State,type:ChildType){
  const revision=phase==='revision',change=state==='change';
  const table=revision?'gxp_dms_flow_document_revision':'gxp_dms_flow_new_document';
  const link=revision?'change_details_id':'doc_change_detail_id';
  const target=change?'m':'n';
  const bound=ctx.mode==='verify';
  const marker=ctx.batch.indexOf('CPMTEST-');
  if(marker<0)throw new Blocked('备样编号不属于测试批次');
  const params:Vars={orgId:ctx.orgId,account:ctx.loginAccount,
    kind:revision?'fileRevision':'fileAddition',prefix:'UAT-'+ctx.batch.slice(0,marker)+'CPMTEST-'};
  if(bound)params.recordId=value(ctx.values,change?(revision?'changeRevisionRecordId':'changeNewRecordId'):phase+'RecordId');
  else params.childType=type;
  const desired={
    change:`d.doc_change_status='pendingExecution' AND NOT EXISTS (
      SELECT 1 FROM ${table} x WHERE x.orgId=d.orgId AND x.${link}=d.id AND x.isDeleted=0)`,
    draft:`(n.flow_status IS NULL OR n.flow_status IN ('','draft','pending'))
      AND (n.incident IS NULL OR n.incident='') AND d.doc_change_status='pendingExecution'
      AND NOT EXISTS (SELECT 1 FROM act_hi_procinst p WHERE p.BUSINESS_KEY_=n.id)`,
    active:`n.flow_status<>'completed' AND EXISTS (SELECT 1 FROM act_hi_procinst p
      WHERE p.BUSINESS_KEY_=n.id AND p.PROC_INST_ID_=n.incident AND p.STATE_='ACTIVE')`,
    effective:`n.flow_status='completed' AND EXISTS (SELECT 1 FROM act_hi_procinst p
      WHERE p.BUSINESS_KEY_=n.id AND p.PROC_INST_ID_=n.incident AND p.STATE_='COMPLETED')`
  }[state];
  const rows=await read(ctx,`SELECT m.id AS change_id,m.incident AS change_instance,d.id AS detail_id,
    d.file_code,d.file_name,d.doc_id,${target}.id AS record_id,${target}.incident AS instance_id
    FROM gxp_dms_flow_document_change m
    JOIN org_user u ON u.user_id=m.creatorId AND u.user_account=%(account)s
    JOIN gxp_dms_document_change_detailed d ON d.orgId=m.orgId AND d.ref_id=m.id AND d.isDeleted=0
    JOIN act_hi_procinst change_proc ON change_proc.BUSINESS_KEY_=m.id
      AND change_proc.PROC_INST_ID_=m.incident AND change_proc.STATE_='COMPLETED'
    ${change?'':`JOIN ${table} n ON n.orgId=d.orgId AND n.creatorId=u.user_id AND n.isDeleted=0
      AND n.change_id=m.id AND n.${link}=d.id AND n.file_code=d.file_code
      AND n.form_type='pageRecord' AND n.allow_extend_edit='N'${revision?' AND n.doc_id=d.doc_id':''}`}
    WHERE m.orgId=%(orgId)s AND m.isDeleted=0 AND m.flow_status='completed'
      AND d.pre_review_type=%(kind)s ${revision?'':"AND d.is_form='Y'"}
      AND SUBSTR(d.file_code,1,LENGTH(%(prefix)s))=%(prefix)s
      AND ${desired} ${bound?'AND '+target+'.id=%(recordId)s':`AND EXISTS (
        SELECT 1 FROM gxp_dms_form f WHERE f.orgId=d.orgId AND f.ref_id=${change?'d.id':'n.id'}
          AND f.form_type=%(childType)s AND f.isDeleted=0
          AND SUBSTR(f.form_code,-1)='Y'
          AND SUBSTR(f.form_code,1,LENGTH(f.form_code)-1)=SUBSTR(d.file_code,1,LENGTH(d.file_code)-1))`} LIMIT 2`,
    params,'按起草账号、机构和状态核对 DMS 备样');
  if(!rows.length&&!bound)return;
  if(rows.length!==1)throw new Blocked('该机构、账号和状态下的 DMS 备样不是唯一一条，禁止按顺序选择');
  const row=rows[0],code=value(row,'file_code');
  if(!code.startsWith(params.prefix)||!code.endsWith('-M')||bound&&row.record_id!==params.recordId)
    throw new Blocked('返回的 DMS 单据与本批编号或原单主键不符');
  const batch=code.slice(4,-2);
  if(bound&&(ctx.reused?code!==value(ctx.values,'newFileCode'):batch!==ctx.batch))
    throw new Blocked('备样单号不属于本批次，禁止继续审批');
  if(!revision&&(row.file_name!==batch+'-主记录'||row.doc_id))throw new Blocked('受控新增变更来源与本批不一致');
  return {row,batch};
}

async function children(ctx:SeedRead,vars:Vars,row:ResultRow,phase:Phase,state:State,profile:ChildType,editing:boolean){
  const revision=phase==='revision',change=state==='change';
  const pair=isSeedPair(profile);
  const level=pair?value(ctx.config.vars,profile+'Level'):undefined;
  const forms=await read(ctx,`SELECT f.id,f.form_type,f.form_code,f.allow_extend_edit,f.copy_ref_id,
    f.form_file_id,f.form_ver_id,f.delete_status,c.ref_id AS source_parent,c.form_code AS source_code,
    c.copy_ref_id AS original_id,c.form_ver_id AS source_version
    ${pair?',f.risk_level,c.form_type AS source_type,c.risk_level AS source_level':''}
    FROM gxp_dms_form f LEFT JOIN gxp_dms_form c ON c.id=f.copy_ref_id AND c.orgId=f.orgId AND c.isDeleted=0
    WHERE f.orgId=%(orgId)s AND f.ref_id=%(parent)s AND f.isDeleted=0 LIMIT 3`,
    {orgId:ctx.orgId,parent:value(row,change?'detail_id':'record_id')},'核对甲乙两条记录的父行和复制链');
  if(forms.length!==2||new Set(forms.map(f=>value(f,'id'))).size!==2)
    throw new Blocked('备样需要两条独立、未删除的甲乙记录');
  const base=value(row,'file_code').slice(0,-1);
  for(const side of ['Y','N'] as const){
    const code=base+side;
    const form=forms.find(f=>f.form_code===code);
    const type=childType(profile,side);
    if(!form||form.form_type!==type||form.delete_status!=='normal')
      throw new Blocked('备样子记录类型、状态或编号不符：'+code+' / '+type);
    if(pair&&(value(form,'risk_level')!==level||!change&&(form.source_type!==type||value(form,'source_level')!==level)))
      throw new Blocked('备样子记录及其变更来源的记录类型或等级不符：'+code+' / '+type+'Level');
    if(change&&!revision){
      if(form.allow_extend_edit!==null&&form.allow_extend_edit!=='')throw new Blocked('新增来源已有扩展编辑值');
      if(editing){
        assign(vars,'newChild'+side+'Code',code);
        if(side==='Y'||pair)assign(vars,'newChild'+side+'Type',type);
      }
      continue;
    }
    const expected=revision&&!change&&state!=='draft'?'Y':side;
    if(form.allow_extend_edit!==expected)throw new Blocked('子记录扩展编辑值应为 '+expected+'：'+code);
    const key='newChild'+side;
    assign(vars,key+'Code',code);
    if(change){
      assign(vars,key+'Id',value(form,'copy_ref_id'));
      continue;
    }
    if(form.source_parent!==row.detail_id||form.source_code!==code||form.id===form.copy_ref_id)
      throw new Blocked('备样子记录与变更明细来源不符：'+code);
    if(revision){
      assign(vars,key+'Id',value(form,'original_id'));
      if(side==='N'&&state!=='draft'&&value(form,'source_version')===value(form,'form_ver_id'))
        throw new Blocked('乙从 N 改为 Y 后缺少本行独立工作版本');
    }
    assign(vars,phase+'Child'+side+'Id',value(form,'id'));
    if(!revision&&(side==='Y'||pair))assign(vars,key+'Type',type);
  }
  if(!change)for(const field of ['copy_ref_id','form_file_id','form_ver_id'])
    if(new Set(forms.map(f=>value(f,field))).size!==2)throw new Blocked('甲乙未形成独立的来源、文件及版本：'+field);
}

async function task(ctx:SeedRead,vars:Vars,phase:Phase,variant:SeedGoal['variant']){
  const qa=phase+'QaTaskId',returned=phase+'ReturnedTaskId';
  const assignee=ctx.sessions?.qaReviewer?.identity??ctx.config.browser.roles.qaReviewer?.identity;
  if(!assignee||assignee.startsWith('@'))throw new Blocked('缺少本泳道 QA 账号，无法核实待办归属');
  assertAccountAllowed(ctx.config.automation,assignee,'QA 待办');
  const prior=variant==='returned'?[qa]:variant==='resubmitted'?[qa,returned]:[];
  const params:Vars={instance:value(vars,phase+'Instance'),recordId:value(vars,phase+'RecordId'),orgId:ctx.orgId};
  for(const name of prior)params[name]=value(vars,name);
  const table=phase==='new'?'gxp_dms_flow_new_document':'gxp_dms_flow_document_revision';
  const rows=await read(ctx,`SELECT h.ID_ AS task_id,h.NAME_ AS node,u.user_account AS assignee,
      h.END_TIME_ AS ended,h.DELETE_REASON_ AS reason,h.TASK_DEF_KEY_ AS task_key,m.audit_matrix AS audit_matrix
    FROM act_hi_taskinst h JOIN act_hi_procinst p ON p.PROC_INST_ID_=h.PROC_INST_ID_
    JOIN ${table} m ON m.id=p.BUSINESS_KEY_ AND m.incident=p.PROC_INST_ID_ AND m.orgId=%(orgId)s AND m.isDeleted=0
    LEFT JOIN org_user u ON u.user_id=h.ASSIGNEE_
    WHERE p.PROC_INST_ID_=%(instance)s AND p.BUSINESS_KEY_=%(recordId)s AND p.STATE_='ACTIVE'
      AND (h.END_TIME_ IS NULL ${prior.map(name=>'OR h.ID_=%('+name+')s').join(' ')}) LIMIT 4`,
    params,'核对当前实例的唯一待办和上游任务',4);
  const active=rows.filter(r=>r.ended===null);
  if(active.length!==1||rows.length!==prior.length+1||new Set(rows.map(r=>value(r,'task_id'))).size!==rows.length)
    throw new Blocked('审批阶段未取得唯一当前待办和完整的前序回执');
  const route=ctx.config.workflow[phase];
  const isQa=(r:ResultRow)=>r.assignee===assignee&&(Object.keys(route.nodes).length
    ?Object.hasOwn(route.nodes,value(r,'node'))&&route.nodes[value(r,'node')].roles.includes('qaReviewer')
    :ctx.config.isolated&&isQaReview(value(r,'node'),r.task_key,r.audit_matrix));
  for(const name of prior){
    const old=rows.find(r=>r.task_id===params[name]);
    if(!old?.ended||old.reason!=='completed'||(name===qa?!isQa(old):old.assignee!==ctx.loginAccount))
      throw new Blocked('原 QA 或退回任务未由绑定账号处理：'+name);
  }
  const current=active[0];
  if(variant==='returned'?current.assignee!==ctx.loginAccount:!isQa(current))
    throw new Blocked('当前待办不属于该阶段的授权账号或节点');
  const key=variant==='returned'?returned:variant==='resubmitted'?phase+'ResubmittedTaskId':qa;
  assign(vars,key,value(current,'task_id'));
}

/** A draft, active instance and effective document are not interchangeable.
 * The prior bindings are immutable; a stale key is never replaced by a new
 * match. A return/re-submit requires this branch's own decision receipt. */
export async function readDmsSeed(goal:SeedGoal,ctx:SeedRead,editing=false):Promise<Vars|undefined>{
  if(!ctx.config.isolated||!ctx.orgId||ctx.orgId==='@login'||ctx.orgId!==ctx.look.getOrgId()||
      ctx.orgId!==ctx.config.look.orgId||!ctx.loginAccount||ctx.loginAccount.startsWith('@'))
    throw new Blocked('DMS 备样未核实机构和起草账号');
  assertAccountAllowed(ctx.config.automation,ctx.loginAccount,'DMS 备样');
  const {stage,variant}=goal;
  if(editing&&ctx.mode==='probe')return;
  if(ctx.mode==='probe'&&(variant==='returned'||variant==='resubmitted'))return;
  const phase=stage==='S05'||stage==='S06'?'revision':'new';
  const state=editing||stage==='S01'||stage==='S05'&&variant==='change'?'change':
    stage==='S02'||stage==='S05'?'draft':stage==='S04'||stage==='S06'&&!variant?'effective':'active';
  const profile=isSeedPair(variant)?variant:variant==='template'?'templateRecord':'pageRecord';
  const selected=await source(ctx,phase,state,profile);
  if(!selected)return;
  const {row,batch}=selected;
  const vars={...ctx.values};
  const bind=(record:Vars)=>{for(const [k,v] of Object.entries(record))assign(vars,k,v)};
  const change=phase==='new'?'changeNew':'changeRevision';
  bind({[change+'RecordId']:value(row,'change_id'),[change+'Instance']:value(row,'change_instance'),
    [change+'DetailId']:value(row,'detail_id'),newFileCode:value(row,'file_code')});
  if(phase==='revision')assign(vars,'newDocumentId',value(row,'doc_id'));
  if(state!=='change')assign(vars,phase+'RecordId',value(row,'record_id'));
  if(state==='active'||state==='effective')assign(vars,phase+'Instance',value(row,'instance_id'));
  await children(ctx,vars,row,phase,state,profile,editing);
  if(state==='active')await task(ctx,vars,phase,variant);
  const check=async(name:string,extra:Vars={})=>{
    const fields=await ctx.look.check(name,{...vars,batch,loginAccount:ctx.loginAccount,...extra});
    if(!fields)throw new Blocked('备样未取得已核实的来源和版本：'+name);
    bind(fields);
  };
  if(phase==='revision'&&state==='draft'){
    await check('dms.b4.lineage',{b4FileCode:vars.newFileCode});
    if(vars.b4ChildYId!==vars.revisionChildYId||vars.b4ChildNId!==vars.revisionChildNId)
      throw new Blocked('修订草稿两次复制的行号不一致');
  }
  if(state==='effective'){
    if(phase==='revision')await check('dms.b7.originals',{b7FileCode:vars.newFileCode});
    await check(isSeedPair(variant)?pairCheck(variant,'effective'):variant==='template'?'seedTemplateEffective':phase+'Effective');
  }
  return vars;
}
