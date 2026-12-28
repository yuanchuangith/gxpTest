import { z } from 'zod';
import { AssertionFailure, Blocked, key } from '../types.js';
import type { Scope } from './catalog.js';
import type { Reader } from './transport.js';

const snakeCaseOrg = new Set([
  'gxp_rms_template_record', 'gxp_rms_flow_template_record_apply', 'gxp_dms_sys_external_document_type',
  'gxp_dms_external_document_details', 'gxp_dms_flow_external_document', 'gxp_rms_flow_template_record_change',
  'gxp_dms_print_supplement_record', 'gxp_dms_document_business_ext', 'gxp_dms_training_member'
]);

export function orgColumn(table: string) {
  return snakeCaseOrg.has(table.toLowerCase()) ? 'org_id' : 'orgId';
}

const tables = {
  levels:'gxp_dms_sys_record_type_level_config',
  change: 'gxp_dms_flow_document_change',
  detail: 'gxp_dms_document_change_detailed',
  new: 'gxp_dms_flow_new_document',
  revision: 'gxp_dms_flow_document_revision',
  form: 'gxp_dms_form',
  document: 'gxp_dms_document'
};
export type Table = keyof typeof tables;
export type Values = Record<string,string>;
const rowShape = z.record(z.union([z.string(),z.number(),z.boolean(),z.null()]));
export type ResultRow = z.infer<typeof rowShape>;
const result = z.object({rows:z.array(rowShape),
  row_count:z.number(), truncated:z.literal(false), evidence_binding:z.record(z.string())});
const filters = (keys:Values) => Object.entries(keys).map(([field,value])=>({field,value,operator:'eq'}));

async function schema(reader: Reader, table: string) {
  const response = await reader.read('describe_table', {table}, z.object({
    table:z.literal(table), columns:z.array(z.object({Field:z.string()})), truncated:z.literal(false)
  }));
  return new Set(response.columns.map(c=>c.Field));
}

export async function findOrg(reader:Reader, s:Scope, name:string) {
  const table = 'gxp_dms_sys_record_type_level_config';
  const fields = await schema(reader,table);
  if (!name.trim() || !['orgId','orgName','isDeleted'].every(f=>fields.has(f))) {
    throw new Blocked('缺少可核对的登录机构');
  }
  const r = await reader.read('get_records',{table, columns:['orgName','orgId'],limit:50,
    filters:[...filters({orgName:name}),{field:'isDeleted',value:0,operator:'eq'}], expected_binding:s},result);
  const ids = new Set(r.rows.map(row=>row.orgId));
  const [id] = ids;
  if (r.rows.length !== r.row_count || r.rows.some(row=>row.orgName !== name) ||
      ids.size !== 1 || typeof id !== 'string' || !id.trim()) {
    throw new Blocked('等级配置中未唯一匹配当前登录机构，请明确核对机构 ID');
  }
  return id;
}

export function value(record: ResultRow, field: string): string {
  const v = record[field];
  if (v == null || !String(v).trim()) throw new Blocked(`缺少必需的证据字段：${field}`);
  return String(v);
}

export function expectFields(row: ResultRow, expected:Values, label:string) {
  for (const [k,v] of Object.entries(expected)) {
    if (!Object.hasOwn(row,k)) throw new Blocked(`${label} 缺少 ${k}`);
    if (row[k] === null || String(row[k]) !== v) throw new AssertionFailure(`${label} 的 ${k} 与预期不一致`);
  }
}

export class Records {
  constructor(private reader: Reader, private scope: Scope, private org: string) {}

  // The A4 checks join the change, its owner and the engine's process history.
  // A blank incident on the draft alone cannot establish that no launch occurred.
  async a4Sources(account:string, detailId?:string, draftId?:string) {
    if (!this.org.trim() || this.org==='@login' || !account.trim() || account==='@login')
      throw new Blocked('A4 缺少已核实的机构或起草账号');
    const ownership=draftId
      ? `EXISTS (SELECT 1 FROM gxp_dms_flow_new_document n WHERE n.orgId=d.orgId
          AND n.doc_change_detail_id=d.id AND n.id=%(draftId)s AND n.creatorId=u.user_id
          AND n.change_id=m.id AND n.file_code=d.file_code AND n.isDeleted=0)
        AND NOT EXISTS (SELECT 1 FROM gxp_dms_flow_new_document s
          WHERE s.orgId=d.orgId AND s.doc_change_detail_id=d.id AND s.id<>%(draftId)s)`
      : `NOT EXISTS (SELECT 1 FROM gxp_dms_flow_new_document n
          WHERE n.orgId=d.orgId AND n.doc_change_detail_id=d.id)`;
    const sql=`SELECT d.id,d.ref_id,d.file_code,m.incident
      FROM gxp_dms_document_change_detailed d
      JOIN gxp_dms_flow_document_change m ON m.id=d.ref_id AND m.orgId=d.orgId
      JOIN org_user u ON u.user_id=m.creatorId AND u.user_account=%(account)s
      WHERE d.orgId=%(orgId)s AND d.isDeleted=0 AND m.isDeleted=0
        AND m.flow_status='completed' AND d.doc_change_status='pendingExecution'
        AND d.pre_review_type='fileAddition' AND d.is_form='Y' AND d.file_code LIKE %(prefix)s
        AND (d.doc_id IS NULL OR d.doc_id='')
        AND ${ownership}
        AND (SELECT COUNT(*) FROM gxp_dms_form f
          WHERE f.ref_id=d.id AND f.orgId=d.orgId AND f.isDeleted=0)=2
        AND (SELECT COUNT(*) FROM gxp_dms_form f
          WHERE f.ref_id=d.id AND f.orgId=d.orgId AND f.isDeleted=0
            AND f.delete_status='normal' AND f.form_type='pageRecord' AND f.risk_level='A'
            AND (f.allow_extend_edit IS NULL OR f.allow_extend_edit=''))=2
        ${detailId?'AND d.id=%(detailId)s':''} LIMIT 2`;
    const response=await this.reader.read('readonly_sql',{
      sql,params:{orgId:this.org,account,prefix:'UAT-%',...(detailId?{detailId}:{}),...(draftId?{draftId}:{})},
      reason:'A4 独立、未占用的本账号待执行变更明细',max_rows:2
    },z.object({rows:z.array(rowShape),truncated:z.literal(false)}));
    return response.rows;
  }

  async a4Receipt(draftId:string, detailId:string) {
    if (!this.org.trim() || this.org==='@login' || !draftId.trim() || !detailId.trim())
      throw new Blocked('A4 缺少机构、草稿或变更明细标识');
    const response=await this.reader.read('readonly_sql',{
      sql:`SELECT n.id,n.flow_status,n.incident,n.file_code,n.is_form,n.form_type,n.risk_level,
        n.allow_extend_edit,n.change_id,n.doc_change_detail_id,d.doc_change_status,
        (SELECT COUNT(*) FROM act_hi_procinst p WHERE p.BUSINESS_KEY_=n.id) AS instances,
        (SELECT COUNT(*) FROM gxp_dms_flow_new_document s
          WHERE s.orgId=n.orgId AND s.doc_change_detail_id=d.id AND s.isDeleted=0) AS drafts
        FROM gxp_dms_flow_new_document n JOIN gxp_dms_document_change_detailed d
          ON d.id=n.doc_change_detail_id AND d.orgId=n.orgId AND d.ref_id=n.change_id
        WHERE n.orgId=%(orgId)s AND n.id=%(draftId)s AND d.id=%(detailId)s
          AND n.isDeleted=0 AND d.isDeleted=0`,
      params:{orgId:this.org,draftId,detailId},reason:'A4 核对草稿、变更状态和流程实例数',max_rows:2
    },z.object({rows:z.array(rowShape),truncated:z.literal(false)}));
    if (response.rows.length!==1) throw new Blocked('未唯一定位 A4 草稿及其变更');
    return response.rows[0];
  }

  async unsubmittedRevision(vars:Values){
    if(!this.org.trim()||this.org.startsWith('@'))throw new Blocked('未绑定原修订机构');
    const params={orgId:this.org,account:value(vars,'loginAccount'),detail:value(vars,'changeRevisionDetailId'),
      source:value(vars,'changeRevisionRecordId'),instance:value(vars,'changeRevisionInstance'),
      code:value(vars,'newFileCode'),documentId:value(vars,'newDocumentId')};
    const response=await this.reader.read('readonly_sql',{
      sql:`SELECT d.id,d.doc_id,d.file_code,m.id AS change_id,m.incident
        FROM gxp_dms_document_change_detailed d
        JOIN gxp_dms_flow_document_change m ON m.id=d.ref_id AND m.orgId=d.orgId AND m.isDeleted=0
        JOIN org_user u ON u.user_id=m.creatorId AND u.user_account=%(account)s
        JOIN act_hi_procinst p ON p.PROC_INST_ID_=m.incident AND p.BUSINESS_KEY_=m.id AND p.STATE_='COMPLETED'
        WHERE d.orgId=%(orgId)s AND d.id=%(detail)s AND d.creatorId=u.user_id AND d.isDeleted=0
          AND d.pre_review_type='fileRevision' AND d.doc_change_status='pendingExecution'
          AND d.doc_id=%(documentId)s AND d.file_code=%(code)s AND m.flow_status='completed'
          AND m.id=%(source)s AND m.incident=%(instance)s
          AND NOT EXISTS (SELECT 1 FROM gxp_dms_flow_document_revision r WHERE r.orgId=d.orgId AND r.change_details_id=d.id)
        LIMIT 2`,
      params,reason:'核实拦截后的修订变更仍待执行且无修订主单',max_rows:2
    },z.object({rows:z.array(rowShape),row_count:z.number().optional(),truncated:z.literal(false)}));
    if(response.rows.length!==1||response.row_count!==undefined&&response.row_count!==1)
      throw new Blocked('无法证明原修订未产生主单或流程，保留断点，不重试');
    expectFields(response.rows[0],{id:params.detail,doc_id:params.documentId,file_code:params.code,
      change_id:params.source,incident:params.instance},'原修订来源');
  }

  async revisionSample(account:string,code:string|undefined,completed:boolean) {
    if (!this.org.trim() || this.org==='@login' || !account.trim() || account==='@login' ||
        (code!==undefined&&(!code.startsWith('UAT-')||!code.slice(4).trim())))
      throw new Blocked('修订核验限当前机构、专用账号和独立 UAT- 编号');
    const state=completed
      ? "r.flow_status='completed' AND r.incident IS NOT NULL AND r.incident<>''"
      : `(r.flow_status IS NULL OR r.flow_status IN ('','draft','pending'))
        AND (r.incident IS NULL OR r.incident='')
        AND NOT EXISTS (SELECT 1 FROM act_hi_procinst p WHERE p.BUSINESS_KEY_=r.id)`;
    // Discover by source structure only. Filtering the copies, flags, versions
    // or output documents here would silently skip a failed business assertion.
    const match=code!==undefined?'r.file_code=%(code)s':
      `r.file_code LIKE %(prefix)s AND d.pre_review_type='fileRevision'
        AND EXISTS (SELECT 1 FROM gxp_dms_document original
          WHERE original.id=d.doc_id AND original.orgId=d.orgId AND original.isDeleted=0
            AND original.doc_type='mainDocument' AND original.file_code=d.file_code)
        AND (SELECT COUNT(*) FROM gxp_dms_form f
          WHERE f.orgId=d.orgId AND f.ref_id=d.id AND f.isDeleted=0)=2`;
    const response=await this.reader.read('readonly_sql',{
      sql:`SELECT r.id,r.file_code,r.doc_id,r.change_id,r.change_details_id,r.incident,r.form_type,r.allow_extend_edit,
        (SELECT COUNT(*) FROM gxp_dms_flow_document_revision s
          WHERE s.orgId=r.orgId AND s.isDeleted=0 AND s.id<>r.id
            AND (s.file_code=r.file_code OR s.doc_id=r.doc_id OR s.change_details_id=r.change_details_id)
            AND (s.flow_status IS NULL OR s.flow_status NOT IN ('completed','terminated')
              OR s.incident IS NULL OR s.incident='')) AS other_active
        FROM gxp_dms_flow_document_revision r
        JOIN org_user u ON u.user_id=r.creatorId AND u.user_account=%(account)s
        JOIN gxp_dms_document_change_detailed d ON d.id=r.change_details_id
          AND d.ref_id=r.change_id AND d.orgId=r.orgId AND d.doc_id=r.doc_id AND d.file_code=r.file_code
        WHERE r.orgId=%(orgId)s AND d.isDeleted=0 AND r.isDeleted=0 AND ${state} AND ${match}
        LIMIT 2`,
      params:{orgId:this.org,account,...(code===undefined?{prefix:'UAT-%'}:{code})},
      reason:'核对本账号唯一的修订来源、变更明细和流程状态',max_rows:3
    },z.object({rows:z.array(rowShape),row_count:z.number().optional(),truncated:z.boolean()}));
    const label='本机构当前账号的 UAT 修订'+(completed?'办结单':'草稿');
    if (response.truncated || (response.row_count!==undefined&&response.row_count!==response.rows.length))
      throw new Blocked(label+'查询被截断或行数不一致，无法确认唯一来源');
    if (!response.rows.length) throw new Blocked('未找到符合条件的'+label+'，请核实编号、来源明细及流程状态');
    if (response.rows.length!==1)
      throw new Blocked(label+'存在多个候选，不能按排序选取，请指定唯一的测试主编号');
    const [selected]=response.rows;
    const found=value(selected,'file_code');
    if (!found.startsWith('UAT-')||!found.slice(4).trim()||(code!==undefined&&found!==code))
      throw new Blocked('修订主编号不属于指定的 UAT 测试范围');
    if (String(selected.other_active)!=='0') throw new Blocked('同编号或同来源存在其他在途修订，无法确认独立测试样本');
    return selected;
  }

  async formRows(parentId:string,extra:string[]=[]) {
    if (!this.org.trim() || this.org==='@login' || !parentId.trim())
      throw new Blocked('子记录核验缺少机构或父行标识');
    const table=tables.form;
    const columns=['id','orgId','ref_id','delete_status','form_type','risk_level','form_code',
      'form_name','new_form_name','copy_ref_id','allow_extend_edit','creationTime','form_file_id','form_ver_id',...extra];
    const fields=await schema(this.reader,table);
    if (!['isDeleted',...columns].every(f=>fields.has(f))) throw new Blocked('子行缺少必要字段');
    const r=await this.reader.read('get_records',{
      table,columns,filters:[...filters({orgId:this.org,ref_id:parentId}),{field:'isDeleted',value:0,operator:'eq'}],
      expected_binding:this.scope,order_by:'creationTime',descending:false,limit:50
    },result.extend({truncated:z.boolean()}));
    if (r.truncated || r.rows.length!==r.row_count) throw new Blocked('子记录明细被截断或行数不一致，不能核对全部行');
    if (r.evidence_binding.table!==table ||
        r.evidence_binding.database_scope!==this.scope.database_scope || r.evidence_binding.project_id!==this.scope.project_id ||
        r.rows.some(row=>String(row.orgId)!==this.org || row.ref_id!==parentId))
      throw new Blocked('子行不属于当前项目、机构和父行');
    return r.rows;
  }

  async one(kind: Table, keys: Values, columns: string[]): Promise<ResultRow> {
    const table = tables[kind];
    const required = {orgId:this.org, ...keys};
    if (!this.org || !Object.keys(keys).length || Object.values(required).some(v=>!v.trim())) {
      throw new Blocked(`${table} 缺少明确的业务键或机构`);
    }
    const fields = await schema(this.reader, table);
    const selected = [...new Set([...Object.keys(required), ...columns])];
    if (!['isDeleted',...selected].every(f=>fields.has(f))) throw new Blocked(`${table} 未核实所需字段`);
    const r = await this.reader.read('get_records',{
      table, columns:selected, filters:[...filters(required),{field:'isDeleted',value:0,operator:'eq'}],
      record_identity:{entity_type:table,key_fields:Object.keys(required)},limit:2,
      expected_binding:this.scope
    }, result.extend({truncated:z.boolean(),record_identity_status:z.object({status:z.string()})}));
    if (r.truncated) throw new Blocked(`${table} 查询被截断，不能确认唯一记录`);
    if (r.row_count !== 1 || r.rows.length !== 1 ||
        r.record_identity_status.status !== 'single_match_with_additional_filters' || r.evidence_binding.table !== table ||
        r.evidence_binding.database_scope !== this.scope.database_scope || r.evidence_binding.project_id !== this.scope.project_id) {
      throw new Blocked(`${table} 未得到同项目的唯一记录`);
    }
    const row = r.rows[0];
    if (Object.entries(required).some(([k,v]) => String(row[k]) !== v)) {
      throw new Blocked(`${table} 返回的记录与请求身份不一致`);
    }
    return row;
  }

  async custom(config:unknown, vars:Values) {
    const spec = z.object({
      table:z.enum(['change','detail','new','revision','form','document']),
      idVar:key, expect:z.record(z.enum(['form_type','allow_extend_edit','risk_level','flow_status',
        'file_status','doc_change_status','delete_status','file_version','form_version','doc_type']),z.string())
    }).strict().safeParse(config);
    if (!spec.success || !Object.keys(spec.data.expect).length) throw new Blocked('未注册或不合法的数据库断言');
    const {table,idVar,expect} = spec.data;
    const row = await this.one(table,{id:value(vars,idVar)},Object.keys(expect));
    expectFields(row,expect,table);
  }
}
