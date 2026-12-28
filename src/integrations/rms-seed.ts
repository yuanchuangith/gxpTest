import { z } from 'zod';
import { assertAccountAllowed } from '../config.js';
import { assign, type Vars } from '../engine/model.js';
import { isSeedPair, type SeedGoal, type SeedRead } from '../engine/seed-contract.js';
import { Blocked } from '../types.js';
import { value, type ResultRow } from './records.js';

const sides=['Y','N'] as const;
const result=z.object({truncated:z.literal(false),row_count:z.number().optional(),
  rows:z.array(z.record(z.union([z.string(),z.number(),z.boolean(),z.null()])))});

async function read(ctx:SeedRead,reason:string,sql:string,params:Vars){
  if(!ctx.config.isolated||!ctx.orgId||ctx.orgId==='@login'||ctx.orgId!==ctx.config.look.orgId||
      ctx.orgId!==ctx.look.getOrgId()||!ctx.loginAccount||ctx.loginAccount.startsWith('@'))
    throw new Blocked('RMS 备样未核实机构或起草人');
  assertAccountAllowed(ctx.config.automation,ctx.loginAccount,'RMS 备样');
  const scoped:Vars={orgId:ctx.orgId,...params};
  if(sql.includes('%(account)s'))scoped.account=ctx.loginAccount;
  const data=result.safeParse(await ctx.look.readRaw('readonly_sql',{sql,params:scoped,reason,max_rows:4}));
  if(!data.success||data.data.row_count!==undefined&&data.data.row_count!==data.data.rows.length)
    throw new Blocked(reason+'：Look 返回不完整，不能确认唯一归属');
  return data.data.rows;
}

function one(rows:ResultRow[],name:string){
  if(rows.length!==1)throw new Blocked(name+'未唯一匹配，禁止按顺序选择');
  return rows[0];
}

function prefix(ctx:SeedRead){
  const i=ctx.batch.indexOf('CPMTEST-');
  if(i<0)throw new Blocked('RMS 备样缺少测试批次号');
  return ctx.batch.slice(0,i)+'CPMTEST-';
}

/** Resolve effective records with the same parent. The extension switch
 * belongs to the DMS child, not to the RMS template table. */
async function sources(ctx:SeedRead,variant:SeedGoal['variant']){
  const {values:v}=ctx;
  const bound=ctx.mode==='verify';
  const types=isSeedPair(variant)?{Y:variant,N:variant}:
    {Y:variant==='template'||variant==='combo'?'templateRecord':'pageRecord',N:'pageRecord'};
  const params:Vars={prefix:'UAT-'+prefix(ctx),kind:types.Y};
  if(bound)for(const side of sides)params[side]=value(v,
    v['rmsSource'+side+'DocumentId']?'rmsSource'+side+'DocumentId':'newChild'+side+'DocumentId');
  if(!bound&&v.groupId)params.groupId=v.groupId;
  const rows=await read(ctx,'核实同机构、同起草人的已生效 Y/N 来源',`SELECT d.id AS doc_id,d.file_code,d.file_version,
    d.file_id,d.file_ver_id,d.form_type,d.allow_extend_edit,m.id AS main_id,m.file_code AS main_code,
    t.id AS template_id,t.template_record_code,t.template_record_version,
    t.template_record_file_id,t.template_record_file_ver_id
    FROM gxp_dms_document d
    JOIN gxp_dms_document m ON m.file_id=d.main_file_id AND m.file_version=d.main_file_version
      AND m.orgId=d.orgId AND m.isDeleted=0 AND m.file_status='effective' AND m.doc_type='mainDocument'
    JOIN org_user u ON u.user_id=m.creatorId AND u.user_account=%(account)s
    LEFT JOIN gxp_rms_template_record t ON d.form_type='templateRecord' AND t.org_id=d.orgId AND t.isDeleted=0
      AND t.record_status='effective' AND t.doc_id=d.id
    WHERE d.orgId=%(orgId)s AND d.creatorId=u.user_id AND d.isDeleted=0 AND d.file_status='effective'
      AND d.doc_type='recordDocument'
      AND SUBSTR(m.file_code,1,LENGTH(%(prefix)s))=%(prefix)s
      AND EXISTS (SELECT 1 FROM gxp_dms_document y WHERE y.main_file_id=m.file_id
        AND y.main_file_version=m.file_version AND y.doc_type='recordDocument' AND y.orgId=m.orgId
        AND y.creatorId=u.user_id AND y.isDeleted=0 AND y.file_status='effective' AND y.form_type=%(kind)s
        AND y.allow_extend_edit='Y')
      AND d.allow_extend_edit IN ('Y','N') ${bound?'AND d.id IN (%(Y)s,%(N)s)':''}
      ${params.groupId?`AND EXISTS (SELECT 1 FROM gxp_rms_print_details r
        WHERE r.orgId=d.orgId AND r.ref_id=%(groupId)s AND r.isDeleted=0 AND r.form_type=d.form_type
          AND r.form_code=COALESCE(t.template_record_code,d.file_code)
          AND r.form_version=COALESCE(t.template_record_version,d.file_version))`:''} LIMIT 3`,params);
  if(!rows.length&&!bound)return;
  if(rows.length!==2||new Set(rows.map(r=>value(r,'main_id'))).size!==1||
      new Set(rows.map(r=>value(r,'doc_id'))).size!==2)
    throw new Blocked('RMS 来源不是同一主件下唯一的 Y/N 两条记录');
  const out:Vars={};
  const main=value(rows[0],'main_code');
  if(!main.startsWith(params.prefix)||!main.endsWith('-M')||
      v.newDocumentId&&v.newDocumentId!==rows[0].main_id||
      v.newFileCode&&v.newFileCode!==main||bound&&!ctx.reused&&!v.rmsSourceYId&&main!=='UAT-'+ctx.batch+'-M')
    throw new Blocked('RMS 来源主件不属于已绑定的测试批次');
  for(const side of sides){
    const r=one(rows.filter(row=>row.allow_extend_edit===side),'RMS 来源 '+side);
    const isTemplate=types[side]==='templateRecord',name='rmsSource'+side,child='newChild'+side;
    if(r.form_type!==types[side]||v[child+'Type']&&v[child+'Type']!==types[side]||
       r.file_code!==main.slice(0,-1)+side||
       bound&&r.doc_id!==params[side]||v[child+'Code']&&r.file_code!==v[child+'Code']||
       v[child+'Version']&&value(r,'file_version')!==v[child+'Version']||
       v[child+'FileId']&&r.file_id!==v[child+'FileId']||v[child+'FileVerId']&&r.file_ver_id!==v[child+'FileVerId'])
      throw new Blocked('RMS 来源与实际生效的子件、版本或类型不符：'+side);
    if(isTemplate&&!r.template_id&&!bound)return;
    out[name+'DocumentId']=value(r,'doc_id');
    out[name+'DocumentFileId']=value(r,'file_id');
    out[name+'DocumentFileVersionId']=value(r,'file_ver_id');
    out[name+'Id']=value(r,isTemplate?'template_id':'doc_id');
    out[name+'Code']=value(r,isTemplate?'template_record_code':'file_code');
    out[name+'Version']=value(r,isTemplate?'template_record_version':'file_version');
    out[name+'Type']=value(r,'form_type');
    out[name+'FileId']=value(r,isTemplate?'template_record_file_id':'file_id');
    out[name+'FileVersionId']=value(r,isTemplate?'template_record_file_ver_id':'file_ver_id');
  }
  for(const suffix of ['Id','Code','FileId','FileVersionId'])
    if(out['rmsSourceY'+suffix]===out['rmsSourceN'+suffix])throw new Blocked('RMS 来源的标识或正文不独立');
  for(const [key,id] of Object.entries(out))if(v[key]&&v[key]!==id)throw new Blocked('RMS 来源已变化：'+key);
  return out;
}

async function combination(ctx:SeedRead){
  const bind=ctx.mode==='verify';
  const params:Vars={prefix:prefix(ctx)};
  if(bind)params.groupId=value(ctx.values,'groupId');
  const rows=await read(ctx,'核实起草人本批独立的 RMS 组合',`SELECT g.id,g.form_name
    FROM gxp_rms_sys_combination_record g JOIN org_user u ON u.user_id=g.creatorId AND u.user_account=%(account)s
    WHERE g.orgId=%(orgId)s AND g.isDeleted=0 AND SUBSTR(g.form_name,1,LENGTH(%(prefix)s))=%(prefix)s
      ${bind?'AND g.id=%(groupId)s':''} LIMIT 2`,params);
  if(!rows.length&&!bind)return;
  const g=one(rows,'测试组合');
  const groupId=value(g,'id'),groupName=value(g,'form_name');
  if(!groupName.startsWith(params.prefix)||!groupName.endsWith('-组合')||
      bind&&(groupId!==params.groupId||groupName!==ctx.values.groupName||
        !ctx.reused&&groupName!==ctx.batch+'-组合'))throw new Blocked('组合主键、名称或批次不符');
  return {groupId,groupName};
}

function independentCopy(row:ResultRow,file:string,version:string){
  let info:unknown=row.fixfileinfo;
  if(typeof info==='string')try{info=JSON.parse(info)}catch{throw new Blocked('Y 正文清单无法读取')}
  const list=z.array(z.object({id:z.string(),verId:z.string()})).length(1).safeParse(Array.isArray(info)?info:[info]);
  if(!list.success||list.data[0].id!==file||list.data[0].verId!==version)
    throw new Blocked('Y 正文清单未指向本行副本及版本');
}

/** Never export a partially saved application. During the edit loop only
 * require the rows saved so far to have their final print settings. */
async function details(ctx:SeedRead,kind:'group'|'apply',saved:number,completed=false){
  const {values:v}=ctx;
  const group=kind==='group',parent=value(v,group?'groupId':'recordId');
  const rows=await read(ctx,'核对 RMS 父单、两个独立成员和正文复制链',`SELECT d.id,d.ref_id,d.form_type,
    d.form_code,d.form_version,d.allow_extend_edit,d.file_id,d.form_ver_id,d.fixfileinfo,d.document_id,d.select_type,
    d.apply_copies,d.paper_size,d.print_range,d.remarks,d.total_pages,d.page_count,u.user_account AS creator
    ${completed?',a.user_id AS visible_to,d.creatorId':''}
    FROM gxp_rms_print_details d LEFT JOIN org_user u ON u.user_id=d.creatorId
    ${completed?'LEFT JOIN gxp_rms_view_apply_infos a ON a.id=d.id AND a.ref_id=d.ref_id AND a.orgId=d.orgId':''}
    WHERE d.orgId=%(orgId)s AND d.ref_id=%(parent)s AND d.isDeleted=0 LIMIT 3`,{parent});
  if(rows.length!==2||new Set(rows.map(r=>value(r,'id'))).size!==2)
    throw new Blocked('RMS 未返回本单完整、唯一的两行明细');
  const out:Vars={};
  for(const [index,side] of sides.entries()){
    const source='rmsSource'+side,key=(group?'rmsGroup':'recordDetail')+side;
    const row=one(rows.filter(r=>r.form_code===v[source+'Code']&&value(r,'form_version')===v[source+'Version']),'RMS 明细 '+side);
    if(row.ref_id!==parent||row.creator!==ctx.loginAccount||row.form_type!==v[source+'Type']||row.allow_extend_edit!==side||
       row.document_id&&![v[source+'DocumentId'],v[source+'Id']].includes(String(row.document_id))||
       completed&&(!row.visible_to||row.visible_to!==row.creatorId||
         v.recordSeedBatch&&side==='Y'&&String(row.select_type)!=='5'))
      throw new Blocked('RMS 明细的父单、原件、账号或允许编辑原码不符：'+side);
    const id=value(row,'id'),file=value(row,'file_id'),version=value(row,'form_ver_id');
    if(!group&&v['rmsGroup'+side+'Id']===id)throw new Blocked('申请明细复用了组合明细主键');
    if(side==='Y'){
      if(file===v[source+'FileId']||version===v[source+'FileVersionId']||
         file===v.rmsSourceYDocumentFileId||version===v.rmsSourceYDocumentFileVersionId||
         file===v.rmsSourceNFileId||version===v.rmsSourceNFileVersionId||
         !group&&(file===v.rmsGroupYFileId||version===v.rmsGroupYFileVersionId))
        throw new Blocked('Y 正文或版本不是独立副本');
      independentCopy(row,file,version);
    }else if(file!==v[source+'FileId']||version!==v[source+'FileVersionId']||
        ![null,'','[]'].includes(row.fixfileinfo as string|null))throw new Blocked('N 未保留原件或错误生成了副本');
    if(!group&&index<saved&&(row.remarks!==ctx.batch+' '+row.form_code+' 打印验证'||row.print_range!=='all'||
        row.paper_size!=='dustfree'||Number(row.apply_copies)!==index+1||!(Number(row.total_pages)>0)||
        Number(row.page_count)!==Number(row.total_pages)))throw new Blocked('申请明细打印配置、页数或本批用途未保存：'+side);
    out[key+'Id']=id;out[key+'FileId']=file;out[key+'FileVersionId']=version;
  }
  for(const [name,id] of Object.entries(out))if(v[name]&&v[name]!==id)throw new Blocked('RMS 明细已变化：'+name);
  return out;
}

// Depending on the published form, saving the first application detail
// either allocates an empty parent or persists only its ref_id. Neither
// permits a pre-existing process or a parent created by somebody else.
async function unsubmitted(ctx:SeedRead){
  const recordId=value(ctx.values,'recordId');
  const rows=await read(ctx,'核实原申请键未发起，允许只保存明细',`SELECT m.id,m.process,m.incident,m.flow_status,
      u.user_account AS applicant
    FROM gxp_rms_print_apply m
    LEFT JOIN org_user u ON u.user_id=m.user_id AND u.user_account=%(account)s AND m.creatorId=u.user_id AND m.isDeleted=0
    WHERE m.orgId=%(orgId)s AND m.id=%(recordId)s
    UNION ALL SELECT NULL,NULL,p.PROC_INST_ID_,NULL,NULL FROM act_hi_procinst p
    WHERE p.BUSINESS_KEY_=%(recordId)s LIMIT 2`,{recordId});
  const row=rows[0];
  if(rows.length>1||row&&(row.id!==recordId||row.applicant!==ctx.loginAccount||row.process||row.incident||row.flow_status))
    throw new Blocked('申请归属不明或已有流程，不得重复发起');
  return {recordId};
}

async function application(ctx:SeedRead,state:'draft'|'launched'|'submitted'|'receipt'|'completed'):Promise<Vars>{
  const recordId=value(ctx.values,'recordId');
  const rows=await read(ctx,'核实本批申请、实际申请人及流程实例',`SELECT m.id,m.process,m.incident,m.flow_status,
    u.user_account AS applicant,p.PROC_INST_ID_ AS instance_id,p.STATE_ AS state
    FROM gxp_rms_print_apply m JOIN org_user u ON u.user_id=m.user_id AND u.user_account=%(account)s
    LEFT JOIN act_hi_procinst p ON p.BUSINESS_KEY_=m.id
    WHERE m.orgId=%(orgId)s AND m.id=%(recordId)s AND m.creatorId=u.user_id AND m.isDeleted=0 LIMIT 2`,{recordId});
  const row=one(rows,'本批记录申请');
  if(row.id!==recordId||row.applicant!==ctx.loginAccount)throw new Blocked('申请主键或申请人不符');
  if(state==='draft'){
    if(row.incident||row.instance_id||row.process||row.flow_status)
      throw new Blocked('申请已有流程或状态不明，不得重复发起');
    return {recordId};
  }
  const recordInstance=state==='launched'?value(row,'incident'):value(ctx.values,'applyInstance');
  const active=row.flow_status==='inprocess'&&row.state==='ACTIVE';
  const completed=row.flow_status==='completed'&&row.state==='COMPLETED';
  if(row.incident!==recordInstance||row.instance_id!==recordInstance||state==='launched'&&!active||
     ctx.values.recordInstance&&ctx.values.recordInstance!==recordInstance||
     !(state==='completed'?completed:state==='submitted'?active:active||completed))
    throw new Blocked('本批记录申请与实际流程回执不一致');
  return {recordId,recordInstance,applyInstance:recordInstance};
}

async function empty(ctx:SeedRead,group:boolean){
  const parent=value(ctx.values,group?'groupId':'recordId');
  const table=group?'gxp_rms_sys_combination_record':'gxp_rms_print_apply';
  const rows=await read(ctx,'核实本次空白 RMS 单据没有既存业务行',`SELECT id FROM ${table}
    WHERE orgId=%(orgId)s AND (id=%(parent)s${group?' OR form_name=%(name)s':''})
    UNION ALL SELECT id FROM gxp_rms_print_details WHERE orgId=%(orgId)s AND ref_id=%(parent)s LIMIT 1`,
    group?{parent,name:ctx.batch+'-组合'}:{parent});
  if(rows.length)throw new Blocked('RMS 单据、组合名称或明细已经存在，禁止重复创建');
}

/** An E10.1 copy may read an approved original. Identify the exact test
 * application before reading its sources; no "latest" or partial match. */
async function completedTemplate(ctx:SeedRead):Promise<SeedRead|undefined>{
  const pinned=ctx.mode==='verify';
  const params:Vars={prefix:prefix(ctx)};
  if(pinned)params.recordId=value(ctx.values,'recordId');
  const rows=await read(ctx,'核实本人可见、已办结的模板记录原申请',`SELECT m.id AS record_id,m.incident,
    y.id AS detail_y,n.id AS detail_n,t.id AS template_id,t.doc_id,f.id AS page_id,
    y.remarks AS purpose_y,n.remarks AS purpose_n
    FROM gxp_rms_print_apply m
    JOIN org_user u ON u.user_id=m.user_id AND u.user_account=%(account)s
    JOIN act_hi_procinst p ON p.BUSINESS_KEY_=m.id AND p.PROC_INST_ID_=m.incident AND p.STATE_='COMPLETED'
    JOIN gxp_rms_print_details y ON y.orgId=m.orgId AND y.ref_id=m.id AND y.isDeleted=0 AND y.creatorId=u.user_id
      AND y.allow_extend_edit='Y' AND y.form_type='templateRecord' AND y.select_type='5'
      AND (y.copy_from_id IS NULL OR y.copy_from_id='')
    JOIN gxp_rms_print_details n ON n.orgId=m.orgId AND n.ref_id=m.id AND n.isDeleted=0 AND n.creatorId=u.user_id
      AND n.allow_extend_edit='N' AND n.form_type='pageRecord' AND (n.copy_from_id IS NULL OR n.copy_from_id='')
    JOIN gxp_rms_view_apply_infos vy ON vy.id=y.id AND vy.ref_id=m.id AND vy.orgId=m.orgId AND vy.user_id=u.user_id
    JOIN gxp_rms_view_apply_infos vn ON vn.id=n.id AND vn.ref_id=m.id AND vn.orgId=m.orgId AND vn.user_id=u.user_id
    JOIN gxp_rms_template_record t ON t.org_id=m.orgId AND t.isDeleted=0 AND t.record_status='effective'
      AND t.template_record_code=y.form_code AND t.template_record_version=y.form_version
      AND y.document_id IN (t.id,t.doc_id)
    JOIN gxp_dms_document f ON f.id=n.document_id AND f.orgId=m.orgId AND f.isDeleted=0
      AND f.file_status='effective' AND f.file_code=n.form_code AND f.file_version=n.form_version
    WHERE m.orgId=%(orgId)s AND m.isDeleted=0 AND m.creatorId=u.user_id AND m.flow_status='completed'
      AND SUBSTR(y.remarks,1,LENGTH(%(prefix)s))=%(prefix)s
      AND SUBSTR(n.remarks,1,LENGTH(%(prefix)s))=%(prefix)s
      AND EXISTS (SELECT 1 FROM act_hi_taskinst h WHERE h.PROC_INST_ID_=m.incident
        AND h.END_TIME_ IS NOT NULL AND h.DELETE_REASON_='completed')
      AND NOT EXISTS (SELECT 1 FROM act_hi_taskinst h WHERE h.PROC_INST_ID_=m.incident AND h.END_TIME_ IS NULL)
      ${pinned?'AND m.id=%(recordId)s':''} LIMIT 2`,params);
  if(!rows.length&&!pinned)return;
  const row=one(rows,'可见的已办模板记录原申请');
  const batch=value(row,'purpose_y').split(' ')[0];
  if(!batch.startsWith(params.prefix)||!/^\d{8}-[A-F0-9]{8}$/.test(batch.slice(params.prefix.length))||
      !value(row,'purpose_n').startsWith(batch+' '))throw new Blocked('原申请两行用途不属于同一测试批次');
  const values={...ctx.values};
  const bindings:Vars={recordId:value(row,'record_id'),applyInstance:value(row,'incident'),recordSeedBatch:batch,
    recordDetailYId:value(row,'detail_y'),recordDetailNId:value(row,'detail_n'),rmsSourceYId:value(row,'template_id'),
    rmsSourceYDocumentId:value(row,'doc_id'),rmsSourceNDocumentId:value(row,'page_id')};
  for(const [name,id] of Object.entries(bindings))assign(values,name,id);
  return {...ctx,batch,values,mode:'verify',reused:true};
}

export async function checkRmsSeed(goal:SeedGoal,ctx:SeedRead,name:string):Promise<Vars|void>{
  switch(name){
    case 'rmsGroupEmpty':
    case 'rmsApplyEmpty':{
      await sources(ctx,goal.variant);
      if(name==='rmsApplyEmpty'&&goal.variant==='combo'){
        await combination({...ctx,reused:true});
        await details(ctx,'group',0);
      }
      return empty(ctx,name==='rmsGroupEmpty');
    }
    case 'rmsSelected':return details(ctx,'apply',0);
    case 'rmsSavedY':return details(ctx,'apply',1);
    case 'rmsDraft':
      await application(ctx,'draft');
      return details(ctx,'apply',2);
    case 'rmsUnsubmitted':
      await unsubmitted(ctx);
      return details(ctx,'apply',2);
    case 'rmsLaunchSignal':{
      const recordId=value(ctx.values,'recordId');
      const rows=await read(ctx,'等待原记录申请的发起回执',`SELECT m.id,m.incident,t.ID_ AS task_id,a.user_account AS assignee
        FROM gxp_rms_print_apply m
        JOIN org_user u ON u.user_id=m.user_id AND u.user_account=%(account)s
        JOIN act_hi_procinst p ON p.BUSINESS_KEY_=m.id AND p.PROC_INST_ID_=m.incident AND p.STATE_='ACTIVE'
        JOIN act_ru_task t ON t.PROC_INST_ID_=p.PROC_INST_ID_
        LEFT JOIN org_user a ON a.user_id=t.ASSIGNEE_
        WHERE m.orgId=%(orgId)s AND m.id=%(recordId)s AND m.creatorId=u.user_id AND m.isDeleted=0
          AND m.flow_status='inprocess' LIMIT 2`,{recordId});
      if(!rows.length)return;
      const row=one(rows,'本批记录申请及发起实例');
      if(row.id!==recordId)throw new Blocked('本次回执与原申请不一致');
      if(!row.assignee)return;
      return {applyInstance:value(row,'incident'),taskId:value(row,'task_id'),assignee:value(row,'assignee')};
    }
    case 'rmsLaunched':
    case 'rmsSubmitted':
    case 'applyInstance':{
      // The workflow may resume after the last click. The original
      // completed instance still needs its exact task receipt checked.
      const keys=await application(ctx,name==='applyInstance'?'receipt':name==='rmsLaunched'?'launched':'submitted');
      return {...keys,...await details(ctx,'apply',2)};
    }
    default:throw new Blocked('未登记的 RMS 备样核验：'+name);
  }
}

export async function readRmsSeed(goal:SeedGoal,ctx:SeedRead,legacy=false):Promise<Vars|undefined>{
  const {stage,variant}=goal;
  const original=stage==='S09'&&variant==='template';
  if(original&&!goal.isolated&&(ctx.mode==='probe'||ctx.reused)){
    const previous=await completedTemplate(ctx);
    if(!previous)return;
    ctx=previous;
  }else if(ctx.mode==='probe'&&stage!=='S07')return;
  const group=variant==='combo';
  const bound={...ctx.values};
  if(group){
    const found=await combination(stage==='S07'?ctx:{...ctx,reused:true});
    if(!found)return;
    for(const [k,v] of Object.entries(found))assign(bound,k,v);
  }
  const records=await sources({...ctx,values:bound},variant);
  if(!records)return;
  if(original){
    if(records.rmsSourceYDocumentFileId===records.rmsSourceYFileId||
       records.rmsSourceYDocumentFileVersionId===records.rmsSourceYFileVersionId)
      throw new Blocked('受控件与模板专用正文或版本未区分');
    assign(bound,'recordSeedBatch',ctx.batch);
  }
  Object.assign(bound,records);
  const pin={...ctx,values:bound};
  if(group)Object.assign(bound,await details(pin,'group',0));
  if(stage!=='S07'){
    const completed=stage==='S09';
    Object.assign(bound,!completed&&!legacy?await unsubmitted(pin):await application(pin,completed?'completed':'draft'));
    Object.assign(bound,await details(pin,'apply',2,completed));
  }
  return bound;
}
