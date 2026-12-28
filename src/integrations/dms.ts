import { AssertionFailure, Blocked } from '../types.js';
import { expectFields, value, type Records, type Values } from './records.js';
import { isSeedPair, type SeedPair } from '../engine/seed-contract.js';

const page = {form_type:'pageRecord'};
const main = {...page,allow_extend_edit:'N'};
const sides = ['Y','N'] as const;
type Phase = 'new' | 'revision';
export type ChildType='pageRecord'|'templateRecord'|SeedPair;

// Only the template fixture is mixed. Field-specific fixtures must retain
// their exact type on the N side too, including in both official documents.
export function childType(type:ChildType,side:'Y'|'N'){
  return side==='N'&&type==='templateRecord'?'pageRecord':type;
}
export const pairCheck=(type:SeedPair,stage:'draft'|'effective')=>'seedPair.'+type+'.'+stage;

// A side is keyed by its original child, not by the updated Y/N value.
export class DmsChecks {
  constructor(private rows: Pick<Records,'one'>, private vars:Values) {}
  private get(name:string) { return value(this.vars,name); }

  private async changeDetail(phase:Phase, complete:boolean) {
    const prefix = phase === 'new' ? 'changeNew' : 'changeRevision';
    const id = this.get(prefix+'RecordId');
    const record = await this.rows.one('change',{id},['incident','flow_status']);
    expectFields(record,{incident:this.get(prefix+'Instance')},prefix);
    if (complete) expectFields(record,{flow_status:'completed'},prefix);
    const detail = await this.rows.one('detail',{ref_id:id},['id','doc_change_status','file_code','doc_id','file_name']);
    if (complete) expectFields(detail,{doc_change_status:'pendingExecution'},'变更明细');
    if (phase === 'revision') {
      expectFields(detail,{doc_id:this.get('newDocumentId'),file_code:this.get('newFileCode')},'修订来源');
    } else expectFields(detail,{file_name:this.get('batch')+'-主记录'},'本批变更来源');
    return detail;
  }

  async change(phase:Phase):Promise<Values> {
    const detail = await this.changeDetail(phase,true);
    return phase==='revision' ? {changeRevisionDetailId:value(detail,'id')} :
      {changeNewDetailId:value(detail,'id'),newFileCode:value(detail,'file_code')};
  }

  async verifyInstance(phase:Phase, change:boolean) {
    if (change) await this.changeDetail(phase,false);
    else await this.flow(phase,'active');
  }

  private async flow(phase:Phase, stage:'draft'|'active'|'complete') {
    const revision = phase === 'revision';
    const link = revision ? 'change_details_id' : 'doc_change_detail_id';
    const prefix = revision ? 'changeRevision' : 'changeNew';
    const expected:Values = {...main, file_code:this.get('newFileCode'), change_id:this.get(prefix+'RecordId'),
      [link]:this.get(prefix+'DetailId')};
    if (revision) expected.doc_id=this.get('newDocumentId');
    if (stage!=='draft') expected.incident=this.get(phase+'Instance');
    if (stage==='complete') expected.flow_status='completed';
    const row = await this.rows.one(phase,{id:this.get(phase+'RecordId')},Object.keys(expected));
    expectFields(row,expected,phase);
  }

  async draft(phase:Phase,type:ChildType='pageRecord') {
    await this.flow(phase,'draft');
    return this.formKeys(phase,type);
  }

  async launched(phase:Phase,revision?:'preserve'|'corrected') {
    await this.flow(phase,'active');
    const type=this.vars.newChildYType??'pageRecord';
    if(type!=='pageRecord'&&type!=='templateRecord'&&!isSeedPair(type))
      throw new Blocked('直发子记录类型与来源不符');
    return this.formKeys(phase,type,revision);
  }

  private async formKeys(phase:Phase,type:ChildType,revision?:'preserve'|'corrected') {
    const pair=phase==='new'&&isSeedPair(type);
    const level:Values=pair?{risk_level:this.get(type+'Level')}:{};
    const capture:Values={};
    const ref_id = this.get(phase+'RecordId');
    for (const side of sides) {
      const prefix=phase+'Child'+side;
      const selector:Values = {ref_id,delete_status:'normal'};
      if (phase === 'new') selector.allow_extend_edit=side;
      else selector.form_code=this.get('newChild'+side+'Code');
      const version=revision==='corrected'?['form_ver_id']:[];
      const row=await this.rows.one('form',selector,['id','form_type','form_code','allow_extend_edit','copy_ref_id',
        'form_name','new_form_name',...Object.keys(level),...version]);
      const form_type=phase==='new'?childType(type,side):page.form_type;
      expectFields(row,{form_type,...level,allow_extend_edit:phase==='new'||revision==='preserve'?side:'Y'},prefix);
      if (phase==='new' && (row.new_form_name || row.form_name) !== this.get('batch')+'-子记录'+side) {
        throw new AssertionFailure('新增子记录名称与对应 Y/N 属性不一致');
      }
      const source:Values=pair?{form_type,...level}:{};
      const copy=await this.rows.one('form',{id:value(row,'copy_ref_id')},['form_code','copy_ref_id',...Object.keys(source),...version]);
      expectFields(copy,{form_code:value(row,'form_code'),...source},prefix+' 变更来源');
      if (phase === 'revision') expectFields(copy,{copy_ref_id:this.get('newChild'+side+'Id')},prefix+' 原版来源');
      if(revision==='corrected'){
        const current=value(row,'form_ver_id');
        if(current===value(copy,'form_ver_id')||side==='N'&&
          (current!==this.get('correctedFileVerId')||current===capture.revisionChildYFileVerId))
          throw new AssertionFailure('升版复验未取得本行独立的新正文版本：'+prefix);
        capture[prefix+'FileVerId']=current;
      }
      capture[prefix+'Id']=value(row,'id');
      if (phase==='new') capture[prefix+'Code']=value(row,'form_code');
    }
    if (capture[phase+'ChildYId']===capture[phase+'ChildNId'] ||
        phase==='new' && capture.newChildYCode===capture.newChildNCode) {
      throw new AssertionFailure('两个子行标识未区分');
    }
    return capture;
  }

  private async document(source:string, code:string, flag:string, child:boolean, extra:Values) {
    const fields = {...page,file_code:code,allow_extend_edit:flag,...extra};
    const d=await this.rows.one('document',{data_source_id:source,doc_type:child?'recordDocument':'mainDocument'},
      ['id','file_status','file_id','file_ver_id','file_version',...Object.keys(fields)]);
    expectFields(d,fields,code===this.vars.newFileCode?'主文件':'子文件');
    if (d.file_status==='pendingEffective') throw new Blocked('文件仍处于待生效，待正式生效后复核');
    expectFields(d,{file_status:'effective'},'正式文件');
    return {DocumentId:value(d,'id'), Version:value(d,'file_version'),
      FileId:value(d,'file_id'), FileVerId:value(d,'file_ver_id')};
  }

  async effective(phase:Phase,type:ChildType='pageRecord') {
    await this.flow(phase,'complete');
    const revision=phase==='revision';
    const capture:Values={};
    const remember=(label:string, data:Values)=>{
      for (const [k,v] of Object.entries(data)) capture[phase+label+k]=v;
    };
    const origin = {incident:this.get(phase+'Instance')};
    const doc=await this.document(this.get(phase+'RecordId'),this.get('newFileCode'),'N',false,origin);
    remember('',doc);
    for (const side of sides) {
      const label='Child'+side;
      const retained=revision && side==='Y';
      const child = await this.document(this.get((retained?'new':phase)+label+'Id'),
        this.get('new'+label+'Code'), revision?'Y':side,true,retained?{}:{
          ...origin,main_file_id:doc.FileId,main_file_version:doc.Version,
          form_type:revision?page.form_type:childType(type,side)
        });
      remember(label,child);
    }
    if (revision) {
      if (this.vars.b7ChildFileId && capture.revisionChildNFileId!==this.vars.b7ChildFileId)
        throw new AssertionFailure('修订正式版的乙文件不对应本行工作文件');
      for (const k of ['DocumentId','Version','FileId','FileVerId']) {
        if (capture['revisionChildY'+k]!==this.get('newChildY'+k)) {
          throw new AssertionFailure('未修订的 Y 子文件与原正式版不符');
        }
      }
      for (const label of ['','ChildN']) {
        const from='new'+label,to='revision'+label;
        const old = await this.rows.one('document',{id:this.get(from+'DocumentId')},
          ['allow_extend_edit','file_version','file_id','file_ver_id']);
        expectFields(old,{allow_extend_edit:'N',file_version:this.get(from+'Version'),
          file_id:this.get(from+'FileId'),file_ver_id:this.get(from+'FileVerId')},'旧正式版');
        if (capture[to+'DocumentId']===this.get(from+'DocumentId') ||
            capture[to+'Version']===this.get(from+'Version') ||
            capture[to+'FileVerId']===this.get(from+'FileVerId')) {
          throw new AssertionFailure('修订对象没有独立的新正式版及内容版本');
        }
      }
    }
    return capture;
  }
}
