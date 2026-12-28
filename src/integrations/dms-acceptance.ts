import { AssertionFailure, Blocked } from '../types.js';
import { expectFields, value, type Records, type ResultRow, type Values } from './records.js';
import { checkRevision, revisionBindings } from './dms-revision.js';

const sides = ['a4First','a4Second'] as const;
const sourceFields=['changeNewRecordId','changeNewInstance','changeNewDetailId','newFileCode',
  ...sides.flatMap(side=>[side+'SourceId',side+'Name',side+'Code'])];
export const dmsBindings:Record<string,string[]> = {
  ...revisionBindings,
  'dms.a4.probe':['a4SourceDetailId'],
  'dms.a4.source':sourceFields,
  'dms.a4.nativeSource':sourceFields,
  'dms.a4.bothBlank':['a4DraftState',...sides.flatMap(side=>[side+'Id',side+'FileId',side+'VersionId'])],
  'dms.a4.bothRejected':[],
  'dms.a4.directFirstRejected':[],
  'dms.a4.directSecondRejected':[],
  'dms.b6.directRejected':[],
  'dms.a4.onlySecond':[],
  'dms.a4.secondRejected':[]
};
export const dmsInputs:Record<string,string[]>={
  'dms.a4.directFirstRejected':sourceFields,
  'dms.a4.directSecondRejected':sourceFields,
  'dms.b6.directRejected':['newFileCode','newDocumentId','changeRevisionDetailId','changeRevisionRecordId',
    'changeRevisionInstance','newChildYCode','newChildNCode','newChildYId','newChildNId'],
  'dms.b5.unchanged':['b5FileCode','revisionRecordId']
};

function empty(row:ResultRow,key:string) {
  if (!Object.hasOwn(row,key)) throw new Blocked('缺少字段：'+key);
  return row[key]===null || row[key]==='';
}
function nameOf(row:ResultRow) {
  return value(row,empty(row,'new_form_name')?'form_name':'new_form_name');
}
function page(row:ResultRow) {
  expectFields(row,{delete_status:'normal',form_type:'pageRecord',risk_level:'A'},'A4 受控页记录');
}

async function source(rows:Records,vars:Values,mode:'probe'|'bind'|'native'):Promise<Values> {
  const probe=mode==='probe';
  const reused=!!vars.a4SourceDetailId;
  const id=probe?undefined:value(vars,reused||mode==='native'?'a4SourceDetailId':'changeNewDetailId');
  const matches=await rows.a4Sources(value(vars,'loginAccount'),id,mode==='native'?value(vars,'newRecordId'):undefined);
  if (probe && !matches.length) return {};
  if (matches.length!==1) throw new Blocked('A4 待执行明细不唯一或已被使用，不能自动认领');
  const selected=matches[0];
  const detailId=value(selected,'id');
  const fileCode=value(selected,'file_code');
  if (!fileCode.startsWith('UAT-') || (id && detailId!==id))
    throw new Blocked('A4 变更明细不在本轮测试范围');
  if (!probe && !reused) {
    expectFields(selected,{ref_id:value(vars,'changeNewRecordId'),incident:value(vars,'changeNewInstance'),
      file_code:'UAT-'+value(vars,'batch')+'-M'},'本批 A4 变更');
  }
  const original=await rows.formRows(detailId);
  if (original.length!==2) throw new Blocked('A4 需要同一明细下恰好两条未删除页记录');
  const out:Values={changeNewRecordId:value(selected,'ref_id'),changeNewInstance:value(selected,'incident'),
    changeNewDetailId:detailId,newFileCode:fileCode};
  for (const [index,side] of sides.entries()) {
    const row=original[index];
    page(row);
    if (!empty(row,'allow_extend_edit')) throw new Blocked('A4 来源已有扩展编辑值，不能当空白样本');
    out[side+'SourceId']=value(row,'id');
    out[side+'Code']=value(row,'form_code');
    out[side+'Name']=nameOf(row);
  }
  if (out.a4FirstSourceId===out.a4SecondSourceId || out.a4FirstName===out.a4SecondName ||
      new Set([out.a4FirstCode,out.a4SecondCode,fileCode]).size!==3)
    throw new Blocked('A4 主件与两条子记录无法按名称、编号、来源独立定位');
  return probe?{a4SourceDetailId:detailId}:out;
}

async function draft(rows:Records,vars:Values,initial:boolean,firstFilled:boolean) {
  const id=value(vars,'newRecordId');
  const row=await rows.a4Receipt(id,value(vars,'changeNewDetailId'));
  expectFields(row,{id,change_id:value(vars,'changeNewRecordId'),doc_change_detail_id:value(vars,'changeNewDetailId'),
    file_code:value(vars,'newFileCode')},'A4 本批草稿');
  if (!empty(row,'incident') || Number(value(row,'instances'))>0 ||
      ['inprocess','completed'].includes(String(row.flow_status)) || row.doc_change_status==='executing')
    throw new AssertionFailure('A4 漏选后实际进入流程，立即停止，禁止再次发起');
  if (String(row.instances)!=='0' || String(row.drafts)!=='1' || row.doc_change_status!=='pendingExecution' ||
      ![null,'','draft','pending'].includes(row.flow_status as string|null))
    throw new Blocked('A4 未取得唯一暂存单、零发起回执和原待执行变更');
  expectFields(row,{is_form:'1',form_type:'documentRecord',risk_level:'B',allow_extend_edit:'N'},'A4 成册主文件');
  const result:Values={a4DraftState:JSON.stringify(row.flow_status)};
  const children=await rows.formRows(id);
  if (children.length!==2) throw new AssertionFailure('A4 草稿子行数不是两行');
  for (const [index,side] of sides.entries()) {
    const matches=children.filter(child=>child.copy_ref_id===value(vars,side+'SourceId'));
    if (matches.length!==1) throw new AssertionFailure('A4 第 '+(index+1)+' 行与变更来源不唯一对应');
    const child=matches[0];
    page(child);
    expectFields(child,{form_code:value(vars,side+'Code')},'A4 子行编号');
    if (nameOf(child)!==value(vars,side+'Name')) throw new AssertionFailure('A4 子行名称与变更不符');
    const expected=index===0&&firstFilled?'Y':null;
    if (expected) expectFields(child,{allow_extend_edit:expected},'A4 第一行');
    else if (!empty(child,'allow_extend_edit'))
      throw new AssertionFailure('A4 第 '+(index+1)+' 行扩展编辑应为'+(expected??'空，不能默认否'));
    result[side+'Id']=value(child,'id');
    result[side+'FileId']=value(child,'form_file_id');
    result[side+'VersionId']=value(child,'form_ver_id');
  }
  if (new Set([result.a4FirstId,result.a4SecondId,vars.a4FirstSourceId,vars.a4SecondSourceId]).size!==4 ||
      result.a4FirstFileId===result.a4SecondFileId || result.a4FirstVersionId===result.a4SecondVersionId)
    throw new AssertionFailure('A4 两行未取得独立的草稿行、文件和内容版本');
  if (initial) return result;
  for (const [key,v] of Object.entries(result)) {
    if (value(vars,key)!==v) throw new AssertionFailure('A4 上一次暂存后的行、附件或状态发生变化：'+key);
  }
}

export async function checkDmsAcceptance(rows:Records,name:string,vars:Values):Promise<Values|void> {
  switch (name) {
    case 'dms.a4.probe': return source(rows,vars,'probe');
    case 'dms.a4.source': return source(rows,vars,'bind');
    case 'dms.a4.nativeSource': return source(rows,vars,'native');
    case 'dms.a4.directFirstRejected':
    case 'dms.a4.directSecondRejected':{
      // Reuse the exact independent, unused source read. It excludes a new
      // parent of any state, not just a successfully launched workflow.
      const observed=await source(rows,vars,'bind');
      for(const field of sourceFields)if(value(vars,field)!==observed[field])
        throw new Blocked('A4 拦截后来源或行身份变化，禁止重试：'+field);
      return;
    }
    case 'dms.a4.bothBlank': return draft(rows,vars,true,false);
    case 'dms.a4.bothRejected': return draft(rows,vars,false,false);
    case 'dms.a4.onlySecond':
    case 'dms.a4.secondRejected': return draft(rows,vars,false,true);
    case 'dms.b6.directRejected':{
      await rows.unsubmittedRevision(vars);
      const records=await rows.formRows(value(vars,'changeRevisionDetailId'));
      if(records.length!==2||new Set(records.map(r=>value(r,'id'))).size!==2)
        throw new Blocked('未匹配原修订两条独立来源，不重试');
      for(const side of ['Y','N']){
        const row=records.find(r=>r.form_code===value(vars,'newChild'+side+'Code'));
        if(!row)throw new Blocked('缺少修订来源：'+side);
        expectFields(row,{copy_ref_id:value(vars,'newChild'+side+'Id'),allow_extend_edit:side,
          delete_status:'normal',form_type:'pageRecord'},'原修订来源 '+side);
      }
      return;
    }
    default: return checkRevision(rows,name,vars);
  }
}
