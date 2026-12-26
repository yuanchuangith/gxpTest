import { AssertionFailure, Blocked } from '../types.js';
import { expectFields, value, type Records, type ResultRow, type Values } from './records.js';

const oldFields=['DocumentId','Version','FileId','FileVerId'];
const draftFields=['revisionRecordId','b5FileCode','newFileCode','newChildNCode','b5ChildId','b5SourceId',
  'b5SourceFileId','b5SourceVersionId','b5CurrentFileId','b5CurrentVersionId','b5ChangeDetailId',
  'b5SiblingId','b5SiblingSourceId','b5SiblingCode','b5SiblingFileId','b5SiblingVersionId',
  'b5SiblingVersion','b5SourceVersion','b5CurrentVersion','b5MiddleId','b5SiblingMiddleId'];
export const revisionBindings:Record<string,string[]>={
  'dms.b4.lineage':['revisionRecordId','b4FileCode','changeRevisionDetailId','b4ChildYId','b4ChildNId'],
  'dms.b5.reopen':draftFields,
  'dms.b5.unchanged':[],
  'dms.b7.originals':['revisionRecordId','b7FileCode','revisionInstance','changeRevisionRecordId','changeRevisionDetailId',
    'newFileCode','newChildYId','newChildYCode','newChildNCode','revisionChildNId','b7ChildFileId',
    ...['new','newChildY','newChildN'].flatMap(prefix=>oldFields.map(k=>prefix+k))]
};

const versions=['file_code','file_version','file_id','file_ver_id','form_type','allow_extend_edit','doc_type','id'];
const formColumns=['form_version'];
const copyKeys=['form_code','form_type','form_name','new_form_name','risk_level','allow_extend_edit',
  'form_file_id','form_ver_id','delete_status',...formColumns];

function verifySame(left:ResultRow,right:ResultRow,keys:string[],label:string) {
  for (const key of keys) {
    if (!Object.hasOwn(left,key)||!Object.hasOwn(right,key)) throw new Blocked('缺少子行来源字段：'+key);
    if (left[key]!==right[key]) throw new AssertionFailure(label+' '+key+' 与本行来源不一致');
  }
}

// A dedicated read uses an already prepared, isolated revision, never the last
// document found in a list. The two copies are joined on copy_ref_id, not flags.
async function revisionRows(rows:Records,revision:ResultRow) {
  const detailId=value(revision,'change_details_id'),id=value(revision,'id');
  const change=await rows.formRows(detailId,formColumns);
  const draft=await rows.formRows(id,formColumns);
  if (change.length!==2) throw new Blocked('需要两条正常独立页记录的 UAT 修订单');
  if (draft.length!==change.length) throw new AssertionFailure('修订行数与变更不符');
  const result=[];
  for (const middle of change) {
    if (middle.delete_status!=='normal'||middle.form_type!=='pageRecord')
      throw new Blocked('不是正常页记录修订样本');
    const current=draft.filter(r=>r.copy_ref_id===middle.id);
    if (current.length!==1) throw new AssertionFailure('修订明细未通过 copy_ref_id 唯一关联变更行');
    const oldId=value(middle,'copy_ref_id');
    const prior=await rows.one('form',{id:oldId},copyKeys);
    const record=await rows.one('document',{data_source_id:oldId,doc_type:'recordDocument'},versions);
    expectFields(record,{file_code:value(prior,'form_code'),form_type:'pageRecord',file_id:value(prior,'form_file_id')},'原正式页记录');
    // The earlier working row can still be 0.1. The published document supplies
    // the effective version and permission used by the next change.
    const origin:ResultRow={...prior,allow_extend_edit:value(record,'allow_extend_edit'),
      form_version:value(record,'file_version'),form_ver_id:value(record,'file_ver_id')};
    verifySame(middle,origin,copyKeys,'原文件 → 变更明细');
    result.push({origin,record,middle,current:current[0]});
  }
  const ids=result.flatMap(r=>[r.origin.id,r.middle.id,r.current.id]);
  if (new Set(ids).size!==6) throw new AssertionFailure('两次复制复用了行 ID');
  const y=result.find(r=>r.origin.allow_extend_edit==='Y');
  const n=result.find(r=>r.origin.allow_extend_edit==='N');
  if (!y || !n || y.origin.form_code===n.origin.form_code) throw new Blocked('需要不同编号的 Y、N 两份原件');
  return {detailId,id,y,n};
}

function baseline(label:string,row:ResultRow):Values {
  return {[label+'DocumentId']:value(row,'id'),[label+'Version']:value(row,'file_version'),
    [label+'FileId']:value(row,'file_id'),[label+'FileVerId']:value(row,'file_ver_id')};
}

export async function checkRevision(rows:Records,name:string,vars:Values):Promise<Values|void> {
  if (!Object.hasOwn(revisionBindings,name)) throw new Blocked('未登记的 DMS 验收核验：'+name);
  const completed=name==='dms.b7.originals';
  const copy=name==='dms.b4.lineage';
  const key=completed?'b7FileCode':copy?'b4FileCode':'b5FileCode';
  const recheck=name==='dms.b5.unchanged';
  const requested=recheck||vars[key]?value(vars,key):undefined;
  const revision=await rows.revisionSample(value(vars,'loginAccount'),requested,completed);
  if (recheck && value(revision,'id')!==value(vars,'revisionRecordId'))
    throw new Blocked('重开修订时原草稿已被替换，禁止另选样本');
  const code=value(revision,'file_code');
  const {detailId,id,y,n}=await revisionRows(rows,revision);
  if (copy) {
    for (const row of [y,n]) verifySame(row.current,row.middle,copyKeys,'变更明细 → 修订草稿');
    return {revisionRecordId:id,b4FileCode:code,changeRevisionDetailId:detailId,b4ChildYId:value(y.current,'id'),b4ChildNId:value(n.current,'id')};
  }

  if (recheck) {
    expectFields(revision,{form_type:'pageRecord',allow_extend_edit:'N'},'重开修订主件');
    expectFields(n.current,{allow_extend_edit:'Y'},'重开乙');
  }
  if (revision.form_type!=='pageRecord'||revision.allow_extend_edit!=='N'||n.current.allow_extend_edit!=='Y')
    throw new Blocked('需要主件页记录 N、甲保留 Y、乙从 N 改为 Y 的修订样本');
  verifySame(y.current,y.middle,copyKeys,'未升级甲');
  verifySame(n.current,n.middle,['form_code','form_type','risk_level','delete_status'],'升级乙');
  if (value(n.current,'form_ver_id')===value(n.origin,'form_ver_id')) throw new AssertionFailure('乙未形成独立工作版本');
  if (!completed) {
    const snapshot={revisionRecordId:id,b5FileCode:code,newFileCode:code,newChildNCode:value(n.origin,'form_code'),
      b5ChildId:value(n.current,'id'),b5SourceId:value(n.origin,'id'),b5ChangeDetailId:detailId,
      b5SourceFileId:value(n.origin,'form_file_id'),b5SourceVersionId:value(n.origin,'form_ver_id'),
      b5CurrentFileId:value(n.current,'form_file_id'),b5CurrentVersionId:value(n.current,'form_ver_id'),
      b5SiblingId:value(y.current,'id'),b5SiblingSourceId:value(y.origin,'id'),b5SiblingCode:value(y.origin,'form_code'),
      b5SiblingFileId:value(y.origin,'form_file_id'),b5SiblingVersionId:value(y.origin,'form_ver_id'),
      b5SiblingVersion:value(y.origin,'form_version'),b5SourceVersion:value(n.origin,'form_version'),
      b5CurrentVersion:value(n.current,'form_version'),b5MiddleId:value(n.middle,'id'),b5SiblingMiddleId:value(y.middle,'id')};
    if (name==='dms.b5.reopen') return snapshot;
    for (const [key,v] of Object.entries(snapshot))
      if (value(vars,key)!==v) throw new AssertionFailure('重开修订时改变了来源或本行：'+key);
    return;
  }
  // Capture the original tuples before applying T16. The retained Y can be
  // from an earlier main version; never substitute the main's version for it.
  const old=await rows.one('document',{id:value(revision,'doc_id')},versions);
  expectFields(old,{file_code:code,doc_type:'mainDocument',form_type:'pageRecord',allow_extend_edit:'N'},'修订主件原版');
  return {revisionRecordId:id,b7FileCode:code,revisionInstance:value(revision,'incident'),
    changeRevisionRecordId:value(revision,'change_id'),changeRevisionDetailId:detailId,
    newFileCode:code,newChildYId:value(y.origin,'id'),newChildYCode:value(y.origin,'form_code'),
    newChildNCode:value(n.origin,'form_code'),revisionChildNId:value(n.current,'id'),b7ChildFileId:value(n.current,'form_file_id'),
    ...baseline('new',old),...baseline('newChildY',y.record),...baseline('newChildN',n.record)};
}
