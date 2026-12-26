import { z } from 'zod';
import { AssertionFailure, Blocked } from '../types.js';
import { dbAssertionSpecSchema } from '../map/schema.js';
import { runDbAssertion, type DbAssertionResult } from './assert.js';
import type { Scope } from './catalog.js';
import type { Reader } from './transport.js';
import { sampleCheck } from './samples.js';
import { dmsTemplate } from './dms-template.js';
export { isDmsTemplate } from './dms-template.js';

const id = z.string().trim().min(1).max(160);
const copies = z.number().int().nonnegative();
const paper = z.object({ barcode: id, status: id, balanced: id, original: id.optional() }).strict();
const source = { sourceId: id, templateId: id, distributionId: id };
const reissue = { ...source, inputId: id, detailId: id };

const templateCheck = z.discriminatedUnion('template', [
  z.object({
    template: z.literal('revisionRecovery'), oldTemplateId: id,
    pending: z.array(id).min(1), settled: z.array(z.object({ barcode: id, status: id }).strict()).min(1)
  }).strict(),
  z.object({ template: z.literal('zeroCopyReissue'), ...reissue }).strict(),
  z.object({
    template: z.literal('pageReprint'), supplementId: id,
    modeField: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/).describe('经 Look 核实的补打方式列名')
  }).strict(),
  z.object({
    template: z.literal('TC-083'),
    chain: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('first'), ...source }).strict(),
      z.object({ kind: z.literal('reissue'), ...reissue }).strict()
    ]),
    taskId: id, approved: copies.positive(), printed: copies, issued: copies, papers: z.array(paper).max(500)
  }).strict()
]);

export const verificationSchema = z.union([dbAssertionSpecSchema, templateCheck, sampleCheck, dmsTemplate]);
type Check = z.infer<typeof templateCheck>;
type Row = Record<string, unknown>;
const result = z.object({ rows: z.array(z.record(z.unknown())), truncated: z.literal(false) });

// Approved values and the barcode inventory come from the case, never from the query under test.
export async function checkTemplateRecord(
  reader: Reader, scope: Scope, orgId: string, check: Check
): Promise<DbAssertionResult> {
  const name = check.template;
  if (check.template === 'pageReprint') {
    return runDbAssertion(reader, scope, orgId, {
      name, mode: 'records', table: 'gxp_dms_print_supplement_record', includeOrgScope: true,
      filters: [{field:'id', operator:'eq', value:check.supplementId}],
      columns: [check.modeField, 'execute_status'], expectRowCount: {exact:1},
      expectFields: [
        {field:check.modeField, operator:'eq', value:'pages'},
        {field:'execute_status', operator:'eq', value:'success'}
      ]
    }, {});
  }

  async function read(sql: string, keys: Record<string, string>) {
    const response = await reader.read('readonly_sql', {
      reason: 'DMS 模板验收 ' + name, sql, params: { orgId, ...keys }, max_rows: 500
    }, result);
    return response.rows;
  }
  const diffs: DbAssertionResult['diffs'] = [];
  function equal(field: string, actual: unknown, expected: string | number) {
    if (actual == null || String(actual) !== String(expected)) {
      throw new AssertionFailure(`数据库断言「${name}」${field} 应为 ${expected}，实际 ${actual ?? '<空>'}`);
    }
    diffs.push({field, operator:'eq', expected:String(expected), actual:String(actual), passed:true});
  }
  function verifyPapers(rows: Row[], expected: z.infer<typeof paper>[]) {
    const byCode = new Map(rows.map(row => [row.barcode, row]));
    if (new Set(expected.map(p => p.barcode)).size !== expected.length) throw new Blocked('预期条码重复');
    equal('条码总数', rows.length, expected.length);
    equal('唯一条码数', byCode.size, rows.length);
    for (const p of expected) {
      const row = byCode.get(p.barcode);
      if (!row) throw new AssertionFailure('缺少条码：' + p.barcode);
      equal(p.barcode + '.status', row.status, p.status);
      equal(p.barcode + '.balanced', row.balanced, p.balanced);
      if (p.original) equal(p.barcode + '.orgin_barcode', row.orgin_barcode, p.original);
      if (p.status === 'archived' && !row.archive_id) throw new AssertionFailure('缺少归档人：' + p.barcode);
    }
  }

  let rowCount = 0;
  if (check.template === 'revisionRecovery') {
    const rows = await read(`SELECT barcode, status, balanced, recycling_reason, archive_id
      FROM gxp_dms_paper_document WHERE orgId=%(orgId)s AND template_record_id=%(oldTemplateId)s
      AND doc_id IS NULL AND isDeleted=0`, {oldTemplateId:check.oldTemplateId});
    verifyPapers(rows, [
      ...check.pending.map(barcode => ({barcode, status:'pendingRecovery', balanced:'pendingBalance'})),
      ...check.settled.map(p => ({...p, balanced:'balanced'}))
    ]);
    for (const row of rows) {
      if (row.status === 'pendingRecovery') equal(row.barcode + '.recycling_reason', row.recycling_reason, '升版');
    }
    rowCount = rows.length;
  } else {
    const chain = check.template === 'TC-083' ? check.chain : check;
    const {sourceId, templateId, distributionId} = chain;
    const first = 'kind' in chain && chain.kind === 'first';
    // A reissue input and its posted relationship coexist; only the latter owns a paper task.
    const origin = first
      ? `d.ref_id=%(sourceId)s AND d.file_reissue_id IS NULL AND d.distribution_type='distribute'`
      : `d.file_reissue_id=%(sourceId)s AND d.validation='1' AND d.distribution_type='reissue'
        AND EXISTS (SELECT 1 FROM gxp_dms_document_business_ext e WHERE e.id=%(detailId)s
          AND e.org_id=d.orgId AND e.ref_id=d.file_reissue_id AND e.business_type='templateRecord'
          AND e.template_record_id=t.id AND e.doc_id IS NULL AND e.isDeleted=0)
        AND EXISTS (SELECT 1 FROM gxp_dms_distribution_dept i WHERE i.id=%(inputId)s
          AND i.orgId=d.orgId AND i.file_reissue_id=d.file_reissue_id AND i.member_id=d.member_id
          AND i.paper_copies=d.paper_copies AND i.ref_id IS NULL AND i.validation='0' AND i.isDeleted=0)`;
    const links = await read(`SELECT d.paper_copies AS approved, p.id AS task_id, p.ref_id AS task_source,
        p.template_record_id, p.doc_id, p.paper_copies, p.printed_copies, p.issued_copies
      FROM gxp_dms_distribution_dept d
      JOIN gxp_rms_template_record t ON t.org_id=d.orgId AND t.data_source_id=d.ref_id AND t.id=%(templateId)s
      LEFT JOIN gxp_dms_paper_distribution p ON p.orgId=d.orgId AND p.distribution_id=d.id AND p.isDeleted=0
      WHERE d.orgId=%(orgId)s AND d.id=%(distributionId)s AND d.isDeleted=0 AND ${origin}`,
      {sourceId, templateId, distributionId, ...('inputId' in chain ? {inputId:chain.inputId, detailId:chain.detailId} : {})});
    equal('分发关系与任务关联行数', links.length, 1);
    const link = links[0];
    rowCount = 1;
    if (check.template === 'zeroCopyReissue') {
      equal('落账份数', link.approved, 0);
      equal('任务数', link.task_id === null ? 0 : 1, 0);
    } else {
      if (check.printed > check.approved || check.issued > check.printed || check.papers.length < check.printed) {
        throw new Blocked('TC-083 预期份数或条码基线不完整，请核对批准、实打、已发和全组条码');
      }
      equal('分发份数', link.approved, check.approved);
      equal('任务 ID', link.task_id, check.taskId);
      equal('任务来源', link.task_source, sourceId);
      equal('任务模板版本', link.template_record_id, templateId);
      if (link.doc_id !== null) throw new AssertionFailure('模板任务 doc_id 应为空');
      equal('批准份数', link.paper_copies, check.approved);
      equal('实打份数', link.printed_copies, check.printed);
      equal('已发份数', link.issued_copies, check.issued);
      const rows = await read(`SELECT barcode, orgin_barcode, status, balanced, archive_id, template_record_id, doc_id
        FROM gxp_dms_paper_document WHERE orgId=%(orgId)s AND paper_distribution_id=%(taskId)s AND isDeleted=0`,
        {taskId:check.taskId});
      for (const row of rows) {
        equal(row.barcode + '.template_record_id', row.template_record_id, templateId);
        if (row.doc_id !== null) throw new AssertionFailure('模板条码 doc_id 应为空：' + row.barcode);
      }
      verifyPapers(rows, check.papers);
      rowCount += rows.length;
    }
  }
  return {name, mode:'sql', passed:true, rowCount, diffs, extracted:{}};
}
