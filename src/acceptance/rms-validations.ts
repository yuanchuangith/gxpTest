import { z } from 'zod';
import { Blocked } from '../types.js';
import type { Branch } from './contract.js';
import { printBaseline, printSelection, rmsDeviceReceipt } from '../adapters/rms-device.js';
import { check, equal, fileList, fix, flag, pair, positive, read, sameIds, text } from './rms-records.js';

const attached=pair.extend({fix,detailId:text,marker:text});
const onlineUpdate=z.object({
  origin:z.string().url().refine(value=>{
    if (!URL.canParse(value)) return false;
    const u=new URL(value);
    return ['https:','http:'].includes(u.protocol) && value===u.origin;
  }),entry:text,account:text,detailId:text,fileId:text,previousVersion:text,callbackVersion:text,
  saveId:text,callbackId:text,before:text,after:text,lockedBefore:text,lockedAfter:text,
  lockedAttempt:text,denial:text
});
export async function verifyWord(branch:Branch,facts:Record<string,unknown>,dir:string) {
  const state=attached.extend({totalPages:positive,pageCount:positive});
  const {initial,updates,source,sourceAfter,account,stages,reopened,editor,onlineUpdates}=read(z.object({
    initial:attached,updates:z.array(state).length(2),source:pair.extend({marker:text}),
    sourceAfter:pair.extend({marker:text}), account:text,
    editor:z.enum(['online','desktop']),onlineUpdates:z.array(onlineUpdate),
    stages:z.array(z.object({phase:text,detailId:text,fileId:text,account:text,versionId:text,flag,mode:text})).min(5),
    reopened:state
  }),facts);
  if (editor==='online') {
    if (onlineUpdates.length!==2) throw new Blocked('缺两次在线编辑器保存及回调记录');
    const [first,second]=onlineUpdates;
    equal(first.origin,second.origin,'两次更新切换了编辑器来源');
    check(first.saveId!==second.saveId && first.callbackId!==second.callbackId,'重复使用同一次保存或回调');
  } else if (onlineUpdates.length) throw new Blocked('同一副本不能混合在线和本机更新');
  equal(sourceAfter,source,'DMS 原件发生变化');
  check(initial.fileId!==source.fileId && initial.versionId!==source.versionId,'打开的不是独立副本');
  fileList(initial,true);
  equal(initial.marker,'UAT-EDIT-0','初始开放区标记不匹配');
  const phases=['init','click1','callback1','click2','callback2'];
  sameIds(stages.map(s=>s.phase),phases,'副本权限检查时点');
  for (const stage of stages) {
    const old=phases.indexOf(stage.phase)<3?initial:updates[0];
    equal([stage.account,stage.detailId,stage.fileId,stage.versionId,stage.flag,stage.mode],
      [account,initial.detailId,initial.fileId,old.versionId,'Y','edit'],'初始化、点击前或回写前授权及版本不一致');
  }
  const versions=new Set([initial.versionId,source.versionId]);
  for (const [index,row] of updates.entries()) {
    const previous=index?updates[0]:initial;
    if (editor==='desktop') {
      await rmsDeviceReceipt(branch,{op:'word',step:index+1,detailId:initial.detailId,...pair.parse(previous)},dir);
    } else {
      const event=onlineUpdates[index];
      equal([event.entry,event.account,event.detailId,event.fileId,event.previousVersion,event.callbackVersion],
        ['extendEdit',account,initial.detailId,initial.fileId,previous.versionId,row.versionId],'在线编辑器回调与本次副本、原版本或保存后版本不符');
      equal([event.before,event.after],[previous.marker,row.marker],'在线编辑器重开内容与保存版本不符');
      equal([event.lockedBefore,event.lockedAfter,event.lockedAttempt],['UAT-LOCKED','UAT-LOCKED','UAT-DENIED'],'锁定区域被修改或未实际尝试');
      check(/保护|锁定|受限|只读|无权|不可编辑|禁止|readonly|read.only|protect|locked|denied/i.test(event.denial),'未取得受限区拒绝证据');
    }
    equal(row.detailId,initial.detailId,'Word 回写到了其他申请行');
    equal(row.fileId,initial.fileId,'Word 回写替换副本文件');
    check(!versions.has(row.versionId),'Word 更新没有形成独立的新版本');
    versions.add(row.versionId);
    equal(row.marker,'UAT-EDIT-'+(index+1),'新版本缺少本次填写的标记');
    fileList(row,true);
  }
  equal(reopened,updates[1],'重开后版本、内容或页数未保留');
}

export const denialModes={
  n:'N 副本入口', legacy:'存量 NULL', unauthorized:'无编辑权限账号', readOnly:'只读账号',
  revokedClick:'打开后、点击前权限到期', revokedSave:'点击后、更新回写前权限到期',
  view:'查看',approval:'审批',report:'记录报表自定义查看',print:'记录打印查看',
  balance:'收发平衡查看',combination:'组合维护查看'
} as const;

export function verifyDenial(branch:Branch,facts:Record<string,unknown>) {
  const kind=branch.id.split('.')[2];
  const {before,after,account,operation,permissions,controls,dispatched,ordinary}=read(z.object({
    before:attached.extend({flag}),after:attached.extend({flag}),account:text,operation:text,
    permissions:z.array(z.object({phase:text,account:text,canEdit:z.boolean()})).min(1),
    controls:z.array(text),dispatched:z.array(text),ordinary:z.array(text)
  }),facts);
  if (operation!==kind || before.flag!==(kind==='n'?'N':kind==='legacy'?null:'Y'))
    throw new Blocked('未命中指定入口或原码');
  equal(after,before,'无权操作改变了副本、版本或原码');
  const revoke=kind.startsWith('revoked');
  const phases=kind==='revokedSave'?['init','click','callback']:revoke?['init','click']:['init'];
  sameIds(permissions.map(p=>p.phase),phases,'权限时点');
  for (const p of permissions) {
    equal(p.account,account,'未使用同一账号');
    const expected=revoke?phases.indexOf(p.phase)<phases.length-1:kind==='n'||kind==='legacy';
    if (p.canEdit!==expected) throw new Blocked('该账号未命中预定的原业务权限条件');
  }
  if (!revoke) check(!controls.some(s=>/扩展编辑|extendEdit/.test(s)),'拒绝分支仍显示扩展编辑');
  equal(dispatched,kind==='revokedSave'?['extendEdit']:[],'越权执行扩展编辑或回写');
  if (kind==='n'||kind==='legacy') {
    fileList(before,false);
    check(ordinary.some(s=>/提交成功|保存成功/.test(s)),'普通打印信息未正常保存');
  }
}

export const anomalies={
  source:'找不到来源',flag:'无原码列',copy:'副本调用失败',missingId:'副本缺 ID',empty:'空 JSON',
  json:'畸形 JSON',foreign:'指向其他文件',pages:'页数缺失',invalid:'非法原码'
} as const;
export function verifyAnomaly(branch:Branch,facts:Record<string,unknown>) {
  const {raw,detailId,affected,buttons,outcome}=read(z.object({
    raw:z.record(z.unknown()),detailId:text,affected:z.array(text),buttons:z.array(text),outcome:text
  }),facts);
  const kind=branch.id.split('.')[2];
  if (!Object.hasOwn(raw,'fileId') || !Object.hasOwn(raw,'versionId') ||
      !Object.hasOwn(raw,'fix') || (kind!=='flag' && !Object.hasOwn(raw,'flag')))
    throw new Blocked('需保存带原始列名的异常样本，不以字段缺失默认异常');
  let parsed:unknown=raw.fix;
  let malformed=false;
  if (typeof raw.fix==='string' && raw.fix) {
    try {parsed=JSON.parse(raw.fix);} catch {malformed=true;}
  }
  const first=Array.isArray(parsed)?parsed[0]:parsed;
  const item=z.object({id:text,verId:text}).safeParse(first);
  const conditions:Record<string,boolean>={
    source:raw.sourceCount===0,flag:!Object.hasOwn(raw,'flag') && Array.isArray(raw.columns) &&
      raw.columns.includes('file_id') && !raw.columns.includes('allow_extend_edit'),
    copy:raw.copySucceeded===false && raw.flag==='Y',missingId:raw.flag==='Y' && (!raw.fileId || !raw.versionId),
    empty:raw.flag==='Y' && (raw.fix==='' || parsed===null || Array.isArray(parsed)&&!parsed.length),
    json:raw.flag==='Y' && malformed,foreign:raw.flag==='Y' && item.success &&
      (item.data.id!==raw.fileId || item.data.verId!==raw.versionId),
    pages:raw.totalPages===null,invalid:raw.flag!==null && !['N','Y'].includes(String(raw.flag))
  };
  if (!conditions[kind] || !detailId) throw new Blocked('异常样本不符合该分支');
  equal(affected,[],'错误来源被复制、降级或保存');
  check(!buttons.some(s=>/扩展编辑|extendEdit/.test(s)),'异常关联仍开放编辑入口');
  check(['blocked','skipped','exit'].includes(outcome),'异常未按原条件退出');
}

const modes=['N','Y0','Y1'];
const saved=attached.extend({mode:text,flag,parentId:text,documentVersion:text});
export function verifyNoEdit(facts:Record<string,unknown>) {
  const {trials}=read(z.object({trials:z.array(z.object({
    path:text,before:saved,after:saved,receipts:z.array(text),editorOpens:z.number().int().nonnegative()
  })).min(1)}),facts);
  sameIds(trials.map(t=>t.path),['direct','dialog','edited','plain'],'非强制编辑对照');
  for (const {before,after,path,receipts,editorOpens} of trials) {
    const mode=path==='plain'?'N':path==='edited'?'Y1':'Y0';
    equal(before.mode,mode,'保存样本状态不对应');
    equal(before.flag,mode==='N'?'N':'Y','保存原码不对应');
    if (mode==='Y0') equal(before.documentVersion,'0.1','未编辑对照不在 0.1');
    if (mode==='Y1') check(before.documentVersion!=='0.1','缺少已填写副本');
    if (mode!=='Y1') equal(editorOpens,0,'不编辑对照打开了 Word');
    fileList(before,mode!=='N');
    equal(after,before,'保存过程改变了本行正文、版本或原码');
    check(receipts.includes('main') && (path==='direct'||receipts.includes('detail')),'缺主、子保存回执');
  }
}

type Rule={
  item:string; id:string; field:string; title:string; bad:string; good:string; event:string;
  message:RegExp; test?:(bad:string,good:string)=>boolean;
};
const missing=(item:string,id:string,field:string,title:string,event:string,message:RegExp):Rule=>
  ({item,id,field,title,bad:'',good:'合法非空值',event,message,test:(a,b)=>!a && !!b.trim()});
const quantity=(event:string):Rule=>({
  item:'E6.2',id:event,field:'copies',title:'非空批号下的数量（'+(event==='main'?'主表':'明细')+'）',
  bad:'2',good:'1',event,message:/批号|数量|份数/
});
export const validation:Rule[]=[
  quantity('detail'),quantity('main'),
  ...['same','running','done'].map((id):Rule=>({
    item:'E6.3',id,field:'batch',title:({same:'同单',running:'其他进行中申请',done:'其他已办申请'} as Record<string,string>)[id]+'重复批号',
    bad:'已有非空批号',good:'本批唯一新批号',event:'blur+save',message:/批号|重复/,
    test:(a,b)=>!!a.trim() && !!b.trim() && a!==b
  })),
  {item:'E6.4',id:'empty',field:'rowCount',title:'空明细',bad:'0',good:'1',event:'main',message:/请选择记录|记录.*为空/},
  missing('E6.4','range','range','末行缺打印范围','detail',/打印范围/),
  {item:'E6.4',id:'zero',field:'copies',title:'末行数量为零',bad:'0',good:'1',event:'detail',message:/小于1|数量|份数/},
  {item:'E6.4',id:'missing',field:'copies',title:'末行数量为空',bad:'',good:'1',event:'detail',message:/数量|份数|必填|为空/},
  {item:'E6.4',id:'material',field:'material',title:'显示物料编码的末行',bad:'13 位',good:'12 位',event:'detail',
    message:/物料|编码|12/,test:(a,b)=>a.length===13 && b.length===12},
  missing('E6.5','cn','cn','成册记录中文名','detail',/中文|名称/),
  missing('E6.5','en','en','成册记录英文名','detail',/英文|名称/),
  missing('E6.5','spec','spec','批包装记录规格','detail',/规格/),
  missing('E6.5','package','package','批包装记录包装形式','detail',/包装/),
  missing('E6.5','dynamic','dynamic','机构配置必填的动态字段','detail',/必填|请输入|不能为空|请选择/),
  missing('E6.6','used','usingDepartment','使用部门','submit',/使用部门/),
  missing('E6.6','apply','applyingDepartment','申请部门','submit',/申请部门/),
  missing('E6.6','pages','pageCount','总页数','submit',/页数|页码/),
  missing('E6.6','reason','repeatReason','重复申请理由','submit',/理由|重复|原因/),
  missing('E6.6','departmentReviewer','departmentReviewer','部门审核人','submit',/部门审核/),
  missing('E6.6','qa','qa','应设 QA 的记录','submit',/QA/i)
];

const trial=z.object({
  mode:text,flag,version:text,recordId:text,event:text,field:text,invalid:z.string(),corrected:text,
  message:text,baseline:text,afterInvalid:text,instanceBefore:text.nullable(),instanceAfter:text.nullable(),
  correctedReceipt:text,correctedValue:text,context:z.record(z.unknown())
});
export function verifyValidation(branch:Branch,facts:Record<string,unknown>) {
  const rule=validation.find(r=>r.item+'.'+r.id===branch.id);
  if (!rule) throw new Blocked('没有对应的申请校验规则');
  const {trials}=read(z.object({trials:z.array(trial).min(1)}),facts);
  sameIds(trials.map(row=>row.mode),rule.id==='empty'?['empty']:modes,'申请校验对照');
  for (const t of trials) {
    if (t.field!==rule.field || t.event!==rule.event ||
        !(rule.test?rule.test(t.invalid,t.corrected):t.invalid===rule.bad && t.corrected===rule.good))
      throw new Blocked('输入、对照值或触发点不匹配');
    if (t.mode!=='empty') {
      if (t.flag!==(t.mode==='N'?'N':'Y') || t.mode==='Y0' && t.version!=='0.1' ||
          t.mode==='Y1' && t.version==='0.1') throw new Blocked('副本编辑状态与测试条件不一致');
      if (t.context.visible!==true) throw new Blocked('实际页面没有开放目标字段');
    }
    if (rule.item==='E6.2' && !text.safeParse(t.context.batch).success) throw new Blocked('未命中非空批号');
    if (rule.item==='E6.3') {
      const c=read(z.object({sourceId:text,batch:text,status:text,blur:text,save:text}),t.context);
      if (c.batch!==t.invalid || c.status!==rule.id || (rule.id==='same')!==(c.sourceId===t.recordId))
        throw new Blocked('不是目标重复批号样本');
      check(rule.message.test(c.blur)&&rule.message.test(c.save),'失焦或保存未拦重复批号');
    }
    if (rule.item==='E6.4' && rule.id!=='empty') {
      const c=read(z.object({row:positive,count:positive}),t.context);
      if (c.row!==c.count || c.count<2) throw new Blocked('未测多明细末行');
    }
    if (rule.item==='E6.5') {
      const expected=['cn','en'].includes(rule.id)?'documentRecord':'batchPackagingRecord';
      if (rule.id==='dynamic'?!text.safeParse(t.context.requiredField).success:t.context.type!==expected)
        throw new Blocked('缺少对应记录类型或必填配置');
    }
    if (rule.item==='E6.6') {
      const c=read(z.object({status:text,level:text,expectedNode:text,actualNode:text}),t.context);
      if (rule.id==='reason' && !text.safeParse(t.context.repeatId).success) throw new Blocked('缺重复申请来源');
      equal(c.actualNode,c.expectedNode,'改正后审批分支与改前状态/等级矩阵不符');
    }
    check(rule.message.test(t.message),'提示未指向本次单字段反例');
    equal(t.afterInvalid,t.baseline,'反例改变了单据状态');
    equal(t.instanceAfter,t.instanceBefore,'无效输入仍推进了流程');
    equal(t.correctedValue,t.corrected,'恢复合法值后未保存该字段');
    check(!rule.message.test(t.correctedReceipt) || /成功/.test(t.correctedReceipt),'合法值仍触发本项拒绝');
  }
}

export async function verifyPdf(branch:Branch,facts:Record<string,unknown>,dir:string) {
  const {apply,after,job,actions}=read(z.object({
    apply:attached.extend({flag,incident:text,revision:text,stage:text,expected:printBaseline}),after:attached,
    job:printSelection.extend({
      detailId:text,incident:text,sourceVersion:text,sourceId:text,printedVersion:text,pdfVersion:text.nullable(),
      jobId:text,printer:text,sourcePages:positive,marker:text,stage:text,watermark:text,
      createdAt:z.string().datetime({offset:true}),sheetMarkers:z.array(text).min(1)
    }),actions:z.array(text)
  }),facts);
  const [, ,state='N',stage='before']=branch.id.split('.');
  if (state==='N'?apply.flag!=='N':apply.flag!=='Y' ||
      (state==='edited')!==(apply.revision!=='0.1')) throw new Blocked('不是指定副本或原件状态');
  if (apply.stage!==stage || job.stage!==stage) throw new Blocked('未命中 DMS 修订前后对应时点');
  fileList(apply,apply.flag==='Y');
  equal(attached.parse(apply),after,'打印改变了原申请关联');
  equal([job.incident,job.detailId,job.sourceId,job.sourceVersion],
    [apply.incident,apply.detailId,apply.fileId,apply.versionId],'打印使用了其他实例、文件或版本');
  equal(job.printedVersion,job.pdfVersion??apply.versionId,'打印版本与申请或其转档不符');
  equal(job.printer,'Microsoft Print to PDF','不允许其他打印机');
  const expected=apply.expected;
  if (Date.parse(expected.capturedAt)>Date.parse(job.createdAt))
    throw new Blocked('纸张与范围基线采集晚于本次打印作业，不得从输出反推');
  equal(job.paper,expected.paper,'作业纸张原码与申请配置不符');
  equal(job.range,expected.range,'作业打印范围与申请配置不符');
  equal(job.pages,expected.pages,'作业正文页码或顺序与申请范围不符');
  equal(job.sheetMarkers,expected.sheets.map(s=>s.marker),'PDF 逐页标记与打印范围、份数或附页不符');
  equal(job.marker,apply.marker,'输出正文与原申请标记不符');
  equal(job.watermark,expected.watermark,'水印与打印前基线不符');
  check(!actions.some(a=>/扩展编辑|extendEdit/.test(a)),'打印入口开放了编辑');
  const receipt=await rmsDeviceReceipt(branch,{op:'pdf',detailId:apply.detailId,...pair.parse(apply),expected},dir);
  check('outputPages' in receipt && receipt.outputPages===job.sourcePages,'业务回执与 PDF 页数不符');
}
