import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { checkTemplateRecord, verificationSchema } from '../src/integrations/template-record.js';
import type { Reader } from '../src/integrations/transport.js';
import type { Scope } from '../src/integrations/catalog.js';
import { orgColumn } from '../src/integrations/records.js';

const scope = {project_id:'offline'} as Scope;

it('按页补打唯一记录用 org_id，核对 pages 及 success',async()=>{
  expect(orgColumn('gxp_rms_template_record')).toBe('org_id');
  expect(orgColumn('gxp_dms_distribution_dept')).toBe('orgId');
  const reader:Reader = {
    async read(tool,args,shape) {
      expect(tool).toBe('get_records');
      expect(args.filters).toEqual([
        {field:'id',operator:'eq',value:'SUP'}, {field:'org_id',operator:'eq',value:'O'}
      ]);
      return shape.parse({rows:[{mode:'pages',execute_status:'success'}]});
    }
  };
  const check = {template:'pageReprint',supplementId:'SUP',modeField:'mode'} as const;
  expect((await checkTemplateRecord(reader,scope,'O',check)).passed).toBe(true);
});

it('按真实关联键执行升版、零份和两条 TC-083 查询，识别重开、缺码、重复任务及串版',async()=>{
  const db = new DatabaseSync(':memory:');
  const reader:Reader = {
    async read(tool,args,shape) {
      expect(tool).toBe('readonly_sql');
      const sql = String(args.sql).replace(/%\((\w+)\)s/g,':$1');
      const rows = db.prepare(sql).all(args.params as Record<string,string>);
      return shape.parse({rows,truncated:false});
    }
  };
  const verify = async (data:unknown)=>{
    const check = verificationSchema.parse(data);
    if (!('template' in check)) throw Error('not a template');
    return checkTemplateRecord(reader,scope,'O',check);
  };
  try {
    db.exec(`
      CREATE TABLE gxp_rms_template_record(id,org_id,data_source_id);
      INSERT INTO gxp_rms_template_record VALUES ('T','O','A');
      CREATE TABLE gxp_dms_document_business_ext(id,org_id,ref_id,business_type,template_record_id,doc_id,isDeleted);
      INSERT INTO gxp_dms_document_business_ext VALUES ('E','O','R','templateRecord','T',NULL,0);
      CREATE TABLE gxp_dms_distribution_dept(id,orgId,ref_id,file_reissue_id,member_id,paper_copies,distribution_type,validation,isDeleted);
      INSERT INTO gxp_dms_distribution_dept VALUES
        ('D','O','A',NULL,'M',1,'distribute','1',0),
        ('I','O',NULL,'R','M',1,'reissue','0',0), ('L','O','A','R','M',1,'reissue','1',0),
        ('I0','O',NULL,'R','N',0,'reissue','0',0), ('L0','O','A','R','N',0,'reissue','1',0);
      CREATE TABLE gxp_dms_paper_distribution(id,orgId,distribution_id,ref_id,template_record_id,doc_id,paper_copies,printed_copies,issued_copies,isDeleted);
      INSERT INTO gxp_dms_paper_distribution VALUES
        ('P','O','D','A','T',NULL,1,1,1,0), ('Q','O','L','R','T',NULL,1,1,0,0);
      CREATE TABLE gxp_dms_paper_document(barcode,orgId,template_record_id,doc_id,paper_distribution_id,orgin_barcode,status,balanced,recycling_reason,archive_id,isDeleted);
      INSERT INTO gxp_dms_paper_document VALUES
        ('1','O','T',NULL,'P',NULL,'pendingRecovery','pendingBalance','升版',NULL,0),
        ('2','O','T',NULL,'Q',NULL,'voided','balanced',NULL,NULL,0),
        ('3','O','T',NULL,'Q','2','pendingRecovery','pendingBalance','升版',NULL,0),
        ('4','OTHER','T',NULL,'Q',NULL,'printed','pendingBalance',NULL,NULL,0);`);
    const revision = {template:'revisionRecovery',oldTemplateId:'T',pending:['1','3'],settled:[{barcode:'2',status:'voided'}]};
    const zero = {template:'zeroCopyReissue',templateId:'T',sourceId:'R',inputId:'I0',detailId:'E',distributionId:'L0'};
    const first = {template:'TC-083',taskId:'P',approved:1,printed:1,issued:1,
      chain:{kind:'first',templateId:'T',sourceId:'A',distributionId:'D'},
      papers:[{barcode:'1',status:'pendingRecovery',balanced:'pendingBalance'}]};
    const reissue = {...first,taskId:'Q',issued:0,
      chain:{kind:'reissue',templateId:'T',sourceId:'R',inputId:'I',detailId:'E',distributionId:'L'},
      papers:[{barcode:'2',status:'voided',balanced:'balanced'},{...first.papers[0],barcode:'3',original:'2'}]};
    for(const check of [revision,zero,first,reissue]) expect((await verify(check)).passed).toBe(true);
    await expect(verify({...zero,distributionId:'I0'})).rejects.toThrow('关联行数');
    await expect(verify({...first,papers:[]})).rejects.toThrow('条码基线');
    await expect(verify({...first,papers:[{...first.papers[0],barcode:'wrong'}]})).rejects.toThrow('缺少条码');
    db.exec("UPDATE gxp_dms_paper_document SET status='pendingRecovery' WHERE barcode='2'");
    await expect(verify(revision)).rejects.toThrow('2.status');
    db.exec("UPDATE gxp_dms_paper_document SET template_record_id='other' WHERE barcode='1'");
    await expect(verify(first)).rejects.toThrow('1.template_record_id');
    db.exec("INSERT INTO gxp_dms_paper_distribution SELECT * FROM gxp_dms_paper_distribution WHERE id='Q'");
    await expect(verify(reissue)).rejects.toThrow('关联行数');
    db.exec("UPDATE gxp_dms_paper_distribution SET distribution_id='L0' WHERE id='P'");
    await expect(verify(zero)).rejects.toThrow('任务数');
  } finally { db.close(); }
});
