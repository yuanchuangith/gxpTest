import { z } from 'zod';
import { AssertionFailure, Blocked } from '../types.js';
import { scenarioSchema, type Scenario } from '../plans/scenario.js';
import type { DbAssertionResult } from './assert.js';
import type { Reader } from './transport.js';
import type { Values } from './records.js';

const id=z.string().trim().min(1).max(160);
const params={sourceId:id,parameters:scenarioSchema};
const count=z.number().int().nonnegative();
export const sampleCheck=z.discriminatedUnion('template',[
  z.object({template:z.literal('reissueInput'),...params,objectCount:count.max(4),inputCount:count.max(2)}).strict(),
  z.object({template:z.literal('reissueSettlement'),...params}).strict(),
  z.object({template:z.literal('recordApplyDetails'),...params,baseline:z.boolean().optional()}).strict(),
  z.object({template:z.literal('recordApplyPages'),...params,saved:count.min(1).max(3),batch:id}).strict(),
  z.object({template:z.literal('workflowReceipt'),sourceId:id,account:id,
    scenario:z.enum(['dms.reissue','rms.record-apply']),stage:z.enum(['submitted','task','completed']),
    incident:id.optional(),taskId:id.optional(),node:id.optional()
  }).strict()
]);
export type SampleCheck=z.infer<typeof sampleCheck>;
const result=z.object({rows:z.array(z.record(z.unknown())),truncated:z.literal(false)});
type Row=Record<string,unknown>;
type Read=(sql:string,args?:Values)=>Promise<Row[]>;
type Dms=Extract<Scenario,{scenario:'dms.reissue'}>;
type Rms=Extract<Scenario,{scenario:'rms.record-apply'}>;

function expect(condition:unknown,reason:string):asserts condition {
  if(!condition)throw new AssertionFailure(reason);
}
function eq(actual:unknown,expected:string|number|null,field:string) {
  expect(expected===null?actual===null:actual!=null&&String(actual)===String(expected),field+' 与独立预期不符');
}
function unique(rows:Row[],label:string) {
  expect(rows.length===1,label+' 应唯一，实际 '+rows.length+' 行');
  return rows[0];
}
function required(row:Row,field:string) {
  const value=row[field];
  if(value==null||!String(value).trim())throw new Blocked('缺少业务证据：'+field);
  return String(value);
}
function sameBaseline(vars:Values,key:string,rows:unknown) {
  const value=JSON.stringify(rows);
  if(vars[key] && value!==vars[key])throw new Blocked('有效样本或来源版本已改变，请重新规划');
  return value;
}

// Every value is bound separately. The only SQL fragments selected at runtime
// below are the two locally maintained source/flow types.
export async function checkSample(reader:Reader,orgId:string,spec:SampleCheck,vars:Values,bound=false):Promise<DbAssertionResult> {
  if(!orgId.trim() || orgId==='@login')throw new Blocked('缺少核实后的机构');
  const read:Read=async(sql,args={})=>{
    const params=Object.fromEntries(Object.entries({orgId,sourceId:spec.sourceId,...args}).filter(([k])=>sql.includes('%('+k+')s')));
    const out=await reader.read('readonly_sql',{sql,params,
      reason:'隔离验收 '+spec.template,max_rows:100},result);
    return out.rows;
  };
  let extracted:Values;
  if(spec.template==='workflowReceipt')extracted=await workflow(read,spec);
  else if(spec.template==='reissueInput'||spec.template==='reissueSettlement'){
    if(spec.parameters.scenario!=='dms.reissue')throw new Blocked('补发断言的参数类型不符');
    const p=spec.parameters;
    const final=spec.template==='reissueSettlement';
    extracted=await reissue(read,vars,p,spec.sourceId,final,
      final?p.objects.length:spec.objectCount,final?p.distributions.length:spec.inputCount,bound);
  } else {
    if(spec.parameters.scenario!=='rms.record-apply')throw new Blocked('记录申请断言的参数类型不符');
    extracted=await records(read,vars,spec.parameters,spec,bound);
  }
  return {name:spec.template,mode:'sql',passed:true,rowCount:Number(extracted.distributionRows??
    extracted.detailRows??extracted.inputRows??1),extracted,diffs:[]};
}

async function reissue(read:Read,vars:Values,p:Dms,sourceId:string,final:boolean,objects:number,units:number,bound:boolean):Promise<Values>{
  if(objects>p.objects.length||units>p.distributions.length||(units>0&&objects!==p.objects.length))
    throw new Blocked('补发回执与本批步骤不一致');
  const reuse=bound&&!final&&objects>0&&!!vars.dmsBaseline;
  const sources:Array<{kind:string;id:string;ref:string;name:string}>=reuse?JSON.parse(vars.dmsBaseline):[];
  if(!reuse)for(const o of p.objects) {
    const sql=o.kind==='templateRecord'?
      `SELECT id, data_source_id, template_record_name AS title FROM gxp_rms_template_record
       WHERE org_id=%(orgId)s AND template_record_code=%(code)s AND template_record_version=%(version)s
       AND record_status='effective' AND isDeleted=0`:
      `SELECT d.id, d.data_source_id, d.file_name AS title FROM gxp_dms_document d
       WHERE d.orgId=%(orgId)s AND d.file_code=%(code)s AND d.file_version=%(version)s
       AND d.file_status='effective' AND d.isDeleted=0 AND d.doc_type='mainDocument'
       AND NOT EXISTS (SELECT 1 FROM gxp_dms_document c WHERE c.orgId=d.orgId AND c.isDeleted=0
         AND c.main_file_id=d.file_id AND c.main_file_version=d.file_version)`;
    const row=unique(await read(sql,{code:o.code,version:o.version}),o.code+' 有效无附录对象');
    sources.push({kind:o.kind,id:required(row,'id'),ref:required(row,'data_source_id'),name:required(row,'title')});
  }
  expect(new Set(sources.map(s=>s.ref)).size===sources.length,'补发对象来源重复');
  const dmsBaseline=sameBaseline(vars,'dmsBaseline',sources);
  if(!objects){
    const keys:Values={};
    const values=(items:string[],prefix:string)=>items.map((s,i)=>{
      const k=prefix+i;keys[k]=s;return '%('+k+')s';
    }).join(',');
    const refs=values(sources.map(s=>s.ref),'ref');
    const units=values(p.distributions.map(d=>d.department),'dept');
    const prior=await read(`SELECT id FROM gxp_dms_distribution_dept WHERE orgId=%(orgId)s AND
      ref_id IN (${refs}) AND member_name IN (${units}) AND validation='1' AND is_cancel=0 AND isDeleted=0`,keys);
    if(prior.length)throw new Blocked('样本与分发单位已有有效关系，需另选独立基线');
  }
  const detail=await read(`SELECT id,business_type,doc_id,template_record_id FROM gxp_dms_document_business_ext
    WHERE org_id=%(orgId)s AND ref_id=%(sourceId)s AND isDeleted=0`);
  eq(detail.length,objects,'补发对象数');
  for(const source of sources.slice(0,objects)){
    const template=source.kind==='templateRecord';
    const row=unique(detail.filter(d=>d.business_type===source.kind&&
      d[template?'template_record_id':'doc_id']===source.id),'补发对象与版本');
    eq(row[template?'doc_id':'template_record_id'],null,'互斥对象外键');
  }
  const rows=await read(`SELECT id,ref_id,member_id,member_name,validation,distribution_type,is_cancel,
    is_next_distribution,paper_copies FROM gxp_dms_distribution_dept
    WHERE orgId=%(orgId)s AND file_reissue_id=%(sourceId)s AND isDeleted=0`);
  const inputs=rows.filter(r=>r.ref_id===null&&String(r.validation)==='0');
  const posted=rows.filter(r=>r.ref_id!=null&&String(r.validation)==='1');
  eq(inputs.length,units,'补发输入行');
  eq(posted.length,final?sources.length*units:0,'补发落账关系');
  eq(rows.length,inputs.length+posted.length,'未分类分发行');
  const tasks=!final&&objects?[]:await read(`SELECT p.id,p.ref_id,p.distribution_id,p.template_record_id,p.doc_id,p.paper_copies
    FROM gxp_dms_paper_distribution p WHERE p.orgId=%(orgId)s AND p.isDeleted=0 AND
    (p.ref_id=%(sourceId)s OR EXISTS (SELECT 1 FROM gxp_dms_distribution_dept d WHERE d.id=p.distribution_id
      AND d.orgId=p.orgId AND d.file_reissue_id=%(sourceId)s AND d.isDeleted=0))`);
  let copies=0,taskCount=0;
  const inputKeys=new Set<string>();
  for(const unit of p.distributions.slice(0,units)){
    const input=unique(inputs.filter(r=>r.member_name===unit.department),'分发单位完整路径');
    const member=required(input,'member_id');
    expect(!inputKeys.has(member),'分发单位重复');inputKeys.add(member);
    const validate=(row:Row)=>{
      eq(row.member_name,unit.department,'单位名称');
      eq(row.is_cancel,0,'未撤销');
      eq(row.paper_copies,unit.copies,'分发份数');
      eq(row.is_next_distribution,unit.next?'Y':'N','下次分发');
    };
    validate(input);
    if(!final)continue;
    for(const s of sources){
      const d=unique(posted.filter(r=>r.member_id===member&&r.ref_id===s.ref),'分发单位 × 对象');
      validate(d);
      eq(d.distribution_type,'reissue','分发类型');
      const matches=tasks.filter(t=>t.distribution_id===required(d,'id'));
      if(!unit.copies){eq(matches.length,0,'零份纸质任务');continue}
      const task=unique(matches,'纸质分发任务');
      eq(task.ref_id,sourceId,'纸质任务来源');
      eq(task.doc_id,s.kind==='document'?s.id:null,'普通文件外键');
      eq(task.template_record_id,s.kind==='templateRecord'?s.id:null,'模板外键');
      eq(task.paper_copies,unit.copies,'任务批准份数');
      copies+=Number(task.paper_copies);taskCount++;
    }
  }
  eq(tasks.length,taskCount,'额外纸质任务');
  eq(new Set(tasks.map(t=>required(t,'id'))).size,taskCount,'唯一任务');
  return {dmsBaseline,objectRows:String(objects),inputRows:String(units),distributionRows:String(posted.length),
    tasks:String(taskCount),copies:String(copies)};
}

async function records(read:Read,vars:Values,p:Rms,spec:Extract<SampleCheck,{template:'recordApplyDetails'|'recordApplyPages'}>,bound:boolean):Promise<Values>{
  type Source={id:string;code:string;kind:string;original:string;version:string;group:string;groupVersion:string};
  async function currentSources():Promise<Source[]>{
    const group=await read(`SELECT g.id AS group_id,d.form_code,d.form_version,d.allow_extend_edit,d.form_type,
    d.file_id AS group_file,d.form_ver_id AS group_version,
    COALESCE(t.template_record_file_id,f.file_id) AS original_file,
    COALESCE(t.template_record_file_ver_id,f.file_ver_id) AS original_version
    FROM gxp_rms_sys_combination_record g JOIN gxp_rms_print_details d
      ON d.ref_id=g.id AND d.orgId=%(orgId)s AND d.isDeleted=0
    LEFT JOIN gxp_rms_template_record t ON d.form_type='templateRecord' AND t.org_id=d.orgId
      AND t.template_record_code=d.form_code AND t.template_record_version=d.form_version
      AND t.record_status='effective' AND t.isDeleted=0
    LEFT JOIN gxp_dms_document f ON d.form_type='pageRecord' AND f.orgId=d.orgId
      AND f.file_code=d.form_code AND f.file_version=d.form_version AND f.file_status='effective' AND f.isDeleted=0
    WHERE g.form_name=%(groupName)s AND g.isDeleted=0`,{groupName:p.group});
  eq(group.length,3,'有效组合明细');
  eq(new Set(group.map(r=>required(r,'group_id'))).size,1,'组合来源');
    return p.members.map(m=>{
    const src=unique(group.filter(r=>r.form_code===m.code&&r.form_version===m.version),'有效组合编号和版本');
    eq(src.allow_extend_edit,m.extend,'组合三态原码');
    return {id:required(src,'group_id'),code:m.code,kind:required(src,'form_type'),original:required(src,'original_file'),
      version:required(src,'original_version'),group:required(src,'group_file'),groupVersion:required(src,'group_version')};
    });
  }
  const reuse=bound&&vars.rmsBaseline&&spec.template==='recordApplyPages'&&spec.saved<3;
  const baseline:Source[]=reuse?JSON.parse(vars.rmsBaseline):await currentSources();
  const rmsBaseline=sameBaseline(vars,'rmsBaseline',baseline);
  const rows=await read(`SELECT id,form_code,form_version,form_type,allow_extend_edit,file_id,form_ver_id,fixfileinfo,
    total_pages,page_count,print_range,paper_size,apply_copies,remarks
    FROM gxp_rms_print_details WHERE orgId=%(orgId)s AND ref_id=%(sourceId)s AND isDeleted=0`);
  if(spec.template==='recordApplyDetails'&&spec.baseline){
    eq(rows.length,0,'新申请基线');return {rmsBaseline,detailRows:'0'};
  }
  eq(rows.length,3,'申请明细数');
  eq(new Set(rows.map(r=>required(r,'id'))).size,3,'申请明细主键');
  const ids:string[]=[];
  for(const [i,m] of p.members.entries()){
    const src=baseline[i];
    const row=unique(rows.filter(r=>r.form_code===m.code&&r.form_version===m.version),'申请编号和版本');
    eq(row.allow_extend_edit,m.extend,m.code+' 限制编辑原码');
    eq(row.form_type,src.kind,m.code+' 记录类型');
    const file=required(row,'file_id'),version=required(row,'form_ver_id');
    ids.push(required(row,'id'),file,version);
    if(m.extend==='Y'){
      expect(file!==src.original && file!==src.group && version!==src.version && version!==src.groupVersion,
        'Y 正文或版本不是独立副本');
      let info=row.fixfileinfo;
      if(typeof info==='string')try{info=JSON.parse(info)}catch{throw new AssertionFailure('Y 正文清单无效')}
      const item=unique(z.array(z.record(z.unknown())).parse(Array.isArray(info)?info:[info]),'Y 正文清单');
      eq(item.id,file,'Y 副本文件');eq(item.verId,version,'Y 副本版本');
    } else {
      eq(file,src.original,'N / NULL 原件');eq(version,src.version,'N / NULL 原件版本');
      expect(row.fixfileinfo==null || row.fixfileinfo==='' || row.fixfileinfo==='[]','N / NULL 不应生成编辑副本');
    }
    if(spec.template==='recordApplyPages'&&i<spec.saved){
      eq(row.total_pages,m.totalPages,m.code+' total_pages');
      eq(row.page_count,m.pages,m.code+' page_count');
      eq(row.apply_copies,m.copies,m.code+' 打印份数');
      eq(row.print_range,'all',m.code+' 打印范围');
      eq(row.paper_size,'dustfree',m.code+' 纸张');
      eq(row.remarks,spec.batch+' '+m.code+' 打印验证',m.code+' 用途');
    }
  }
  return {rmsBaseline,rmsDetails:sameBaseline(vars,'rmsDetails',ids),detailRows:'3',
    savedRows:String(spec.template==='recordApplyPages'?spec.saved:0)};
}

async function workflow(read:Read,spec:Extract<SampleCheck,{template:'workflowReceipt'}>):Promise<Values>{
  const dms=spec.scenario==='dms.reissue';
  const source=dms?`gxp_dms_flow_document_reissue m`:`gxp_rms_print_apply m`;
  const filter=dms?`m.orgId=%(orgId)s AND m.adjustment_type='1' AND m.is_training='N'`:
    `EXISTS (SELECT 1 FROM gxp_rms_print_details d WHERE d.orgId=%(orgId)s AND d.ref_id=m.id AND d.isDeleted=0)`;
  const master=unique(await read(`SELECT m.incident,m.flow_status,m.user_id,p.STATE_ AS state
    FROM ${source} JOIN org_user u ON u.user_id=m.user_id AND u.user_account=%(account)s
    JOIN act_hi_procinst p ON p.BUSINESS_KEY_=m.id AND p.PROC_INST_ID_=m.incident
    WHERE m.id=%(sourceId)s AND m.isDeleted=0 AND ${filter}`,{account:spec.account}),'本单流程及申请人');
  const incident=required(master,'incident');
  if(spec.incident)eq(incident,spec.incident,'流程实例');
  if(spec.stage!=='submitted'&&!spec.incident)throw new Blocked('缺少本批实例号');
  const done=master.flow_status==='completed'&&master.state==='COMPLETED';
  const active=master.flow_status==='inprocess'&&master.state==='ACTIVE';
  expect(spec.stage==='completed'?done:spec.stage==='submitted'?active:done||active,'流程或业务状态不符');
  if(spec.stage==='task'){
    if(!spec.node||!spec.taskId)throw new Blocked('待核节点或任务 ID 缺失');
    const task=unique(await read(`SELECT NAME_,ASSIGNEE_,END_TIME_,DELETE_REASON_ FROM act_hi_taskinst
      WHERE PROC_INST_ID_=%(incident)s AND ID_=%(taskId)s`,{incident,taskId:spec.taskId}),'节点回执');
    eq(task.ASSIGNEE_,required(master,'user_id'),'审批处理人');eq(task.NAME_,spec.node,'审批节点');
    expect(!!task.END_TIME_,'审批任务尚未完成');eq(task.DELETE_REASON_,'completed','任务结果');
  }
  if(!dms && spec.stage==='completed'){
    const ownership=await read(`SELECT d.id,d.creatorId,v.user_id FROM gxp_rms_print_details d
      LEFT JOIN gxp_rms_view_apply_infos v ON v.id=d.id AND v.ref_id=d.ref_id AND v.orgId=d.orgId
      WHERE d.ref_id=%(sourceId)s AND d.orgId=%(orgId)s AND d.isDeleted=0`);
    eq(ownership.length,3,'申请和可用视图明细');
    eq(new Set(ownership.map(r=>r.id)).size,3,'申请归属唯一明细');
    for(const row of ownership){
      eq(row.creatorId,required(master,'user_id'),'明细创建人');eq(row.user_id,required(master,'user_id'),'视图申请人');
    }
  }
  return {incident};
}
