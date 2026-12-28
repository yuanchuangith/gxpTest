import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { textGroup } from '../adapters/batch.js';
import { configuredPage } from '../browser/navigation.js';
import { assertAccountAllowed, type Settings } from '../config.js';
import { Blocked, type TestCase, type UiStep } from '../types.js';
import { assign, render, resolveStep, type Batch, type Look, type Plan } from './model.js';

// Published InBiz change forms save the child tables separately and create
// the parent on launch. Do not remove an explicitly calibrated draft save.
export function planChange(c:TestCase,cfg:Settings){
  if(!cfg.isolated||c.role!=='drafter'||!/^(T01|S01(?:\..+)?)$/.test(c.id))return;
  if(c.steps.some(s=>s.action==='click'&&(s.receipt==='changeLaunch'||s.receipt==='directLaunch')))return;
  const controls=cfg.browser.components;
  if(!controls.changeTitle?.selector?.includes('ChangeReason')||
    !controls.addChangeDetail?.selector?.includes('DcoumentInfoList')||
    controls.saveChange||controls.changeRecordId||controls.submittedInstance||cfg.extraFields.saveChange?.length)return;
  const index=c.steps.findIndex(s=>s.action==='click'&&s.component==='saveChange');
  const [save,id,submit,instance,flow]=c.steps.slice(index,index+5);
  if(index<0||save?.action!=='click'||save.write!=='save'||id?.action!=='capture'||id.saveAs!=='changeNewRecordId'||
     submit?.action!=='click'||submit.component!=='submitChange'||submit.write!=='submit'||
     instance?.action!=='capture'||instance.saveAs!=='changeNewInstance'||flow?.action!=='workflow'||flow.flow!=='change')
    throw new Blocked('文件变更保存和发起步骤已变化，不能使用直接发起路径');
  c.steps.splice(index,4,{...submit,guards:save.guards,receipt:'changeLaunch'});
  // The record dialog remounts FormCode when the numbering rule loads.
  // Bind it after the type/level change, never with the two static names.
  // A generated code belongs to the form and must not be overwritten.
  for(let i=c.steps.length-1;i>=0;i--){
    const code=c.steps[i];
    if(code.action!=='fill'||code.component!=='changeChildCode')continue;
    const type=c.steps[i+1],level=c.steps[i+2];
    if(type?.action!=='select'||type.component!=='changeChildType')continue;
    const fields=[type];
    if(level?.action==='select'&&level.component==='changeChildLevel')fields.push(level);
    c.steps.splice(i,fields.length+1,...fields,{action:'assertEmpty',component:code.component},code);
  }
  if(!cfg.extraFields.saveChangeDetail?.some(s=>s.component==='changeContent')){
    const start=c.steps.findIndex(s=>s.action==='fill'&&s.component==='changeEnglishName');
    if(start<0)throw new Blocked('未找到新增变更明细');
    c.steps.splice(start+1,0,{action:'fill',component:'changeContent',value:'{{batch}}-文件新增测试'});
  }
}

export function hasChangeLaunch(plan:Plan){
  return plan.cases.some(c=>c.steps.some(s=>s.action==='click'&&s.receipt==='changeLaunch'));
}

const reply=z.object({
  truncated:z.literal(false),row_count:z.number().optional(),
  rows:z.array(z.object({record_id:z.string().min(1),instance_id:z.string().nullish(),detail_id:z.string().min(1),
    file_code:z.string(),file_name:z.string(),file_code_strategy_id:z.string(),file_type_id:z.string(),
    responsible:z.coerce.number(),children:z.coerce.number()}))
});

function launchKeys(b:Batch,role:string,step:UiStep){
  const org=b.config.look.orgId,actor=b.sessions[role];
  const c=b.plan.cases[b.caseIndex];
  const code=c.steps.find(s=>s.action==='fill'&&s.component==='changeFileCode');
  if(!b.task||!b.config.isolated||!org||org==='@login'||!actor||actor.orgId&&actor.orgId!==org||
     role!=='drafter'||actor.identity!==b.vars.loginAccount||!b.batch.includes('CPMTEST-')||
     step.write!=='submit'||step.component!=='submitChange'||step.receipt!=='changeLaunch'||
     step.guards?.[0]?.component!=='changeTitle'||step.guards[0].value!==b.batch+'-新增'||
     code?.action!=='fill'||!code.value)
    throw new Blocked('文件变更发起缺少本批机构、账号或业务键');
  assertAccountAllowed(b.config.automation,actor.identity,'变更发起');
  const fileCode=render(code.value,b.vars);
  if(![b.batch+'-M','UAT-'+b.batch+'-M'].includes(fileCode))throw new Blocked('文件编号不属于本批变更');
  return {org,account:actor.identity,name:b.batch+'-主记录',fileCode,
    codeY:fileCode.slice(0,-1)+'Y',codeN:fileCode.slice(0,-1)+'N'};
}

// This prefix is deliberately narrower than the whole recipe. Neither an
// unknown click nor even opening the first child is safe to repeat here.
const parentForm:UiStep[]=[
  {action:'open',component:'wenjianbiangengliucheng'},
  {action:'assertEmpty',component:'changeTitle'},
  {action:'fill',component:'changeTitle',value:'{{batch}}-新增'},
  {action:'click',component:'addChangeDetail',write:'create',guards:[{component:'changeTitle',value:'{{batch}}-新增'}]},
  {action:'select',component:'changeType',value:'{{newType}}'},
  {action:'fill',component:'changeFileName',value:'{{batch}}-主记录'},
  {action:'fill',component:'changeEnglishName',value:'{{batch}}-Main'},
  {action:'fill',component:'changeContent',value:'{{batch}}-文件新增测试'},
  {action:'select',component:'changeStrategy',value:'{{fileCodeStrategy}}'},
  {action:'fill',component:'changeFileCode',value:'UAT-{{batch}}-M'},
  {action:'select',component:'changeIsForm',value:'Y'},
  {action:'select',component:'changeFileType',value:'{{fileType}}'}
];

export function unsavedChangeForm(b:Batch){
  const c=b.plan.cases[0],result=b.results[0];
  if(b.status!=='BLOCKED'||b.pending||b.caseIndex!==0||b.plan.cases.length!==1||c?.id!=='S01'||
      c.role!=='drafter'||!hasChangeLaunch(b.plan)||b.results.length!==1||result.id!==c.id||
      result.step!==b.stepIndex+1||result.status!=='BLOCKED')return false;
  const add=parentForm.findIndex(s=>s.component==='addChangeDetail');
  const opened=!!b.receipts?.length;
  const required=opened?parentForm.length:add+1;
  if(!isDeepStrictEqual(c.steps.slice(0,required),parentForm.slice(0,required)))return false;
  if(opened){
    const receipt=b.receipts![0],failed=parentForm[b.stepIndex];
    if(b.receipts!.length!==1||receipt.control!=='addChangeDetail'||receipt.role!==c.role||
       receipt.objectId!==b.batch+'-新增'||receipt.detail!=='已打开本次明细 · changeType'||!result.screenshot||
       b.stepIndex<=add||!failed||failed.write||!['select','fill'].includes(failed.action))return false;
  }else if(b.stepIndex!==add)return false;

  // Configured navigation returns without emitting open. Each successful
  // textGroup emits one event at its first index, even for several inputs.
  const entry=configuredPage(b.config,parentForm[0].component);
  let index=entry.path||entry.direct&&entry.direct!==parentForm[0].component?1:0;
  const end=opened?b.stepIndex+1:add;
  for(const event of b.events){
    if(index>=end||event.caseId!==c.id||event.role!==c.role||event.step!==index+1||event.publicationRefreshed)
      return false;
    const step=parentForm[index];
    const group=textGroup(c.steps,index,b.config.browser.components);
    const name=step.action+':'+(group.length?group.map(s=>s.component).join(','):step.component);
    const interrupted=index===b.stepIndex;
    if(event.name!==name||event.outcome!==(interrupted?'interrupted':'ok')||interrupted&&group.length)return false;
    index+=group.length||1;
  }
  return index===end;
}

// A failed locator or an interrupted field in the unsaved parent dialog
// still requires a negative read of all three independently persisted tables.
export async function verifyUnusedChange(look:Look,b:Batch){
  const launch=b.plan.cases[b.caseIndex]?.steps.find(s=>s.action==='click'&&s.receipt==='changeLaunch');
  if(launch?.action!=='click'||b.pending||b.receipts?.length&&!unsavedChangeForm(b)||b.vars.changeNewRecordId||
     b.vars.changeNewInstance||b.vars.changeNewDetailId||!look.readRaw)
    throw new Blocked('原批次存在业务键、待核写入或缺少核库条件，不能重开变更');
  const keys=launchKeys(b,'drafter',resolveStep(launch,b.vars));
  if(look.getOrgId?.()!==keys.org)throw new Blocked('重开前核验机构不一致');
  const zero=z.union([z.literal(0),z.literal('0')]);
  const result=z.object({truncated:z.literal(false),row_count:z.literal(1).optional(),
    rows:z.array(z.object({parents:zero,details:zero,forms:zero})).length(1)});
  const reply=await look.readRaw('readonly_sql',{
    sql:`SELECT
      (SELECT COUNT(*) FROM gxp_dms_flow_document_change m WHERE m.orgId=%(org)s
        AND m.creatorId=u.user_id AND m.change_reason=%(reason)s) AS parents,
      (SELECT COUNT(*) FROM gxp_dms_document_change_detailed d WHERE d.orgId=%(org)s
        AND d.creatorId=u.user_id AND (d.file_name=%(name)s OR d.file_code=%(fileCode)s)) AS details,
      (SELECT COUNT(*) FROM gxp_dms_form f WHERE f.orgId=%(org)s AND f.creatorId=u.user_id
        AND (f.form_code IN (%(codeY)s,%(codeN)s) OR f.form_name IN (%(nameY)s,%(nameN)s))) AS forms
      FROM org_user u WHERE u.user_account=%(account)s LIMIT 2`,
    params:{...keys,reason:b.batch+'-新增',nameY:b.batch+'-子记录Y',nameN:b.batch+'-子记录N'},
    max_rows:2,reason:'按原变更的起草人、机构与本批名称和编号核对首写前无主单、变更明细或子记录'
  });
  if(!result.safeParse(reply).success||look.getOrgId?.()!==keys.org)
    throw new Blocked('未能证实本批变更主单、明细和子记录均为零，不重开');
}

// Only a published, uniquely bound subtable may defer its receipt until
// submission. A missing mode or disagreement between versions is not proof.
export async function assessmentStorage(look:Look,b:Batch){
  const scope=await look.currentScope?.();
  if(!scope?.site_out_id||scope.project_id!==b.config.look.projectId||scope.app_id!==b.config.look.appId||
     !look.readRaw||look.getOrgId?.()!==b.config.look.orgId)
    throw new Blocked('评估表保存方式未绑定当前应用和站点');
  const version=z.object({
    active_page:z.coerce.number().int().min(0).max(1),dev_page:z.coerce.number().int().min(0).max(1),
    // JSON path wildcards return arrays: a second matching widget is ambiguous.
    widget:z.literal('["EditableTable"]'),model:z.literal('["gxp_dms_change_assessment_detailed"]'),
    link_field:z.literal('["change_doc_id"]'),save_mode:z.enum(['["mainForm"]','["independent"]','["editAfterSave"]'])
  });
  const reply=z.object({truncated:z.literal(false),rows:z.array(version).min(1).max(2)}).safeParse(
    await look.readRaw('readonly_sql',{
      sql:`SELECT (p.DataVersionId=s.DataVersionId) AS active_page,
        (p.DataVersionId=s.LastDevDataVersionId OR COALESCE(s.LastDevDataVersionId,'')='') AS dev_page,
        JSON_EXTRACT(e.Component,'$**.AssessmentList."x-component"') AS widget,
        JSON_EXTRACT(e.Component,'$**.AssessmentList."x-component-props".modelname') AS model,
        JSON_EXTRACT(e.Component,'$**.AssessmentList."x-component-props".relatedFields') AS link_field,
        JSON_EXTRACT(e.Component,'$**.AssessmentList."x-component-props".saveMode') AS save_mode
      FROM inbiz_appsite s
      JOIN inbiz_page_data p ON p.AppId=s.AppId AND p.SiteOutId=s.OutId AND p.IsDeleted=0
        AND (p.DataVersionId=s.DataVersionId OR p.DataVersionId=s.LastDevDataVersionId)
      JOIN inbiz_pagedataextend e ON e.AppId=p.AppId AND e.SiteOutId=p.SiteOutId
        AND e.OutId=p.OutId AND e.DataVersionId=p.DataVersionId
      WHERE s.AppId=%(app)s AND s.OutId=%(site)s AND p.Route='wenjianbiangengliucheng' LIMIT 3`,
      params:{app:scope.app_id,site:scope.site_out_id},max_rows:3,reason:'核对文件变更评估子表的发布版本、模型、关联键和保存时机'
    }));
  if(!reply.success)throw new Blocked('未识别唯一的文件变更评估表和保存方式，未编辑');
  const rows=reply.data.rows;
  if(rows.filter(r=>r.active_page).length!==1||rows.filter(r=>r.dev_page).length!==1||
     rows.some(r=>r.save_mode!==rows[0].save_mode))
    throw new Blocked('文件变更评估表的发布版本缺失或保存方式不一致，未编辑');
  return rows[0].save_mode==='["mainForm"]'?'mainForm':'independent';
}

// For mainForm the launch itself is the only write. Verify its rows under
// the same checkpoint after binding the new instance, before any approval.
export async function checkAssessment(look:Look,b:Batch,role:string,step:UiStep,count:number){
  const {org,account}=launchKeys(b,role,step);
  const recordId=b.vars.changeNewRecordId;
  const pending=b.pending;
  if(!recordId||!count||!look.readRaw||look.getOrgId?.()!==org||
      pending?.role!==role||pending.objectId!==recordId||
      !(pending.control==='changeAssessment'||pending.control==='submitChange'&&
        pending.assessmentRows===count&&b.vars.changeNewInstance))
    throw new Blocked('变更评估未绑定当前单据，禁止发起');
  const until=Date.now()+b.config.browser.timeoutMs;
  const numberOfRows=z.coerce.number().int().nonnegative();
  const result=z.object({truncated:z.literal(false),rows:z.array(z.object({
    total:numberOfRows,confirmed:numberOfRows,retired_duplicates:numberOfRows
  })).length(1)});
  do{
    const reply=result.safeParse(await look.readRaw('readonly_sql',{
      sql:`SELECT COUNT(*) AS total,COUNT(CASE WHEN a.evaluation_result='N' THEN 1 END) AS confirmed,
          COUNT(CASE WHEN src.isDeleted=1 AND COALESCE(a.evaluation_result,'')='' AND COALESCE(a.remarks,'')=''
            AND EXISTS(SELECT 1 FROM gxp_dms_change_assessment_detailed d
              JOIN gxp_dms_sys_check_item c ON c.id=d.change_evaluation_id AND c.orgId=d.orgId
                AND c.isDeleted=0
              WHERE c.group_id=src.group_id AND d.orgId=a.orgId AND d.creatorId=a.creatorId AND d.change_doc_id=a.change_doc_id
                AND d.isDeleted=0 AND d.serial_no=a.serial_no AND d.evaluation_item=a.evaluation_item)
            THEN 1 END) AS retired_duplicates
        FROM gxp_dms_change_assessment_detailed a
        JOIN org_user u ON u.user_id=a.creatorId AND u.user_account=%(account)s
        LEFT JOIN gxp_dms_sys_check_item src ON src.id=a.change_evaluation_id AND src.orgId=a.orgId
        WHERE a.change_doc_id=%(recordId)s AND a.orgId=%(org)s AND a.isDeleted=0`,
      params:{org,account,recordId},max_rows:1,reason:'逐单核实本批变更评估已保存的否选项，不重复编辑'
    }));
    if(!reply.success||look.getOrgId?.()!==org)throw new Blocked('无法核实本次变更评估保存结果');
    const {total,confirmed,retired_duplicates}=reply.data.rows[0];
    // 05ZVx0Cy seeds retired definitions too. Only a blank duplicate of
    // a live item in the same group, position and document may be invisible.
    if(total!==count&&total-retired_duplicates!==count)
      throw new Blocked('本批评估行数与页面不符，未全部核实，保留断点');
    if(confirmed===count){
      (b.receipts??=[]).push({at:new Date().toISOString(),role,control:'changeAssessment',objectId:recordId,
        detail:'Look · 已保存 '+count+' 项本批变更评估'+
          (total===count?'':'，另有 '+retired_duplicates+' 条已删除配置生成的空白重复行')});
      return;
    }
    if(b.status!=='RUNNING'||Date.now()>=until)break;
    await delay(300);
  }while(true);
  throw new Blocked('本批变更评估未全部核实，保留断点，不继续流程');
}

// This is a single named read with values bound separately. In particular
// neither the newest document nor a toast can supply a process instance.
async function readLaunch(look:Look,b:Batch,role:string,step:UiStep,after:boolean){
  const keys=launchKeys(b,role,step);
  if(!look.readRaw||look.getOrgId?.()!==keys.org)throw new Blocked('文件变更发起未绑定本机构 Look');
  if(after&&b.pending?.control!=='submitChange')throw new Blocked('没有本次文件变更发起断点');
  const result=reply.safeParse(await look.readRaw('readonly_sql',{
    sql:`SELECT d.ref_id AS record_id,m.incident AS instance_id,d.id AS detail_id,d.file_code,d.file_name,
        d.file_code_strategy_id,d.file_type_id,
        (d.responsibler_id=u.user_id) AS responsible,
        (SELECT COUNT(DISTINCT f.form_code) FROM gxp_dms_form f WHERE f.orgId=d.orgId AND f.ref_id=d.id
         AND f.isDeleted=0 AND f.form_code IN (%(codeY)s,%(codeN)s)) AS children
      FROM gxp_dms_document_change_detailed d
      JOIN org_user u ON u.user_id=d.creatorId AND u.user_account=%(account)s
      ${after?'JOIN':'LEFT JOIN'} gxp_dms_flow_document_change m ON m.id=d.ref_id AND m.orgId=d.orgId
      ${after?'JOIN act_hi_procinst p ON p.PROC_INST_ID_=m.incident AND p.BUSINESS_KEY_=m.id':''}
      WHERE d.orgId=%(org)s AND d.isDeleted=0
        AND (m.id IS NULL OR (m.isDeleted=0 AND m.creatorId=u.user_id))
        ${!after&&b.matrixCheckpoint?'AND m.id IS NULL':''}
        ${after?'AND m.change_reason=%(reason)s AND m.id=%(recordId)s':''}
        AND d.pre_review_type='fileAddition' AND d.is_form='Y'
        AND (d.file_name=%(name)s OR d.file_code=%(fileCode)s) LIMIT 2`,
    params:after?{...keys,reason:b.batch+'-新增',recordId:b.vars.changeNewRecordId}:keys,
    max_rows:2,reason:'按机构、起草账号和两条来源核对本批文件变更及发起状态'
  }));
  if(!result.success||result.data.rows.length>1||
     result.data.row_count!==undefined&&result.data.row_count!==result.data.rows.length)
    throw new Blocked('本批文件变更发起的 Look 结果不完整或不唯一');
  const row=result.data.rows[0];
  if(row){
    if(row.file_code_strategy_id!==b.vars.fileCodeStrategy||row.file_type_id!==b.vars.fileType)
      throw new Blocked('已保存明细的编号策略或文件类型 ID 与本批不符，未继续发起');
    if(row.file_code!==keys.fileCode||row.file_name!==keys.name||row.responsible!==1||row.children!==2)
      throw new Blocked('变更编号、责任人或两条来源记录与本批不符，保留待核断点');
  }
  return row;
}

export function launchSignal(look:Look,b:Batch,role:string,step:UiStep){
  return {lookup:async()=>{
    const row=await readLaunch(look,b,role,step,true);
    return !!row?.instance_id&&row.record_id===b.vars.changeNewRecordId&&row.detail_id===b.vars.changeNewDetailId;
  }};
}

export async function checkLaunch(look:Look,b:Batch,role:string,step:UiStep,after:boolean){
  const until=Date.now()+b.config.browser.timeoutMs;
  do{
    const row=await readLaunch(look,b,role,step,after);
    if(row){
      assign(b.vars,'changeNewRecordId',row.record_id);
      assign(b.vars,'changeNewDetailId',row.detail_id);
      if(!after){
        if(row.instance_id)throw new Blocked('本批文件变更已有实例，禁止再次发起');
        return;
      }
      if(!row.instance_id)throw new Blocked('本批变更发起未返回实例号');
      assign(b.vars,'changeNewInstance',row.instance_id);
      (b.receipts??=[]).push({at:new Date().toISOString(),role,control:step.component,objectId:row.record_id,
        detail:'Look · '+row.file_code+' · 流程 '+row.instance_id+' · 两条来源'});
      return;
    }
    if(b.status!=='RUNNING'||Date.now()>=until)break;
    await delay(300);
  }while(true);
  throw new Blocked(after?'本批发起后未取得唯一文件变更及流程实例，保留断点，不重发':'未找到本批已保存的变更明细和两条来源，不发起');
}
