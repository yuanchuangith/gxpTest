import { z } from 'zod';
import type { Settings } from '../config.js';
import type { LookClient } from '../integrations/index.js';
import { Blocked } from '../types.js';
import { discoverLevels, fileField } from './calibration.js';

export type ParameterEvidence={name:string;value:string;code:string;label:string;reason:string};
type Report={parameterEvidence?:ParameterEvidence[];warnings?:string[]};
type Reader=Pick<LookClient,'getOrgId'|'readRaw'|'recordLevels'|'verifyScope'>;
type FileField=NonNullable<ReturnType<typeof fileField>>;
export const pendingParameter=(name:string)=>'待核实本机构有效选项：'+name;

// The platform publishes a shared manual strategy without an organization.
// All other choices, including older types without a status, must be local.
const queries={
  fileCodeStrategy:`SELECT id, orgId, code, name AS label, CAST(is_enable AS UNSIGNED) AS enabled
    FROM gxp_dms_sys_file_code_strategy
    WHERE isDeleted=0 AND is_enable=1
      AND (orgId=%(orgId)s OR (COALESCE(orgId,'')='' AND code='Manually'))`,
  fileType:`SELECT id, orgId, type_code AS code, file_type AS label, CAST(status AS UNSIGNED) AS enabled
    FROM gxp_dms_sys_file_type
    WHERE orgId=%(orgId)s AND isDeleted=0 AND (status=1 OR status IS NULL)`
};
const options=z.object({
  truncated:z.literal(false),row_count:z.number().optional(),
  rows:z.array(z.object({
    id:z.string().min(1).refine(s=>s===s.trim()&&!s.startsWith('@')&&!s.includes('{{')),
    orgId:z.string().nullable(),code:z.string().nullable(),label:z.string().trim().min(1),
    enabled:z.literal(1).nullable()
  }))
});

async function selectFile(name:FileField,orgId:string,look:Reader,report:Report,configured?:string){
  const strategy=name==='fileCodeStrategy';
  const title=strategy?'编号策略':'文件类型';
  const result=options.safeParse(await look.readRaw('readonly_sql',{
    sql:queries[name],params:{orgId},max_rows:100,reason:'按当前机构核对有效'+title+'原码和名称'
  }));
  if(!result.success||result.data.row_count!==undefined&&result.data.row_count!==result.data.rows.length)
    throw new Blocked(title+'候选回读不完整');
  const {rows}=result.data;
  if(!rows.length)throw new Blocked('当前机构没有可用的'+title+'：'+name);
  if(new Set(rows.map(r=>r.id)).size!==rows.length)throw new Blocked(title+'候选 ID 不唯一');
  const ranked=rows.map(row=>{
    const local=row.orgId===orgId;
    const shared=strategy&&!row.orgId&&row.code==='Manually';
    if(!local&&!shared||strategy&&row.enabled!==1)throw new Blocked(title+'不在当前机构有效范围');
    const manual=row.code==='Manually'||row.label.includes('手动');
    const rank=strategy?(shared?1:manual?0:2):(row.enabled===1?0:2)+(row.label==='质量部'?0:1);
    return {...row,rank,shared,manual};
  });
  ranked.sort((a,b)=>a.rank-b.rank||(a.code??'').localeCompare(b.code??'','en')||a.id.localeCompare(b.id,'en'));
  // An explicit binding is not a preference. Never pick a different ID if
  // the configured option is gone, even when a name looks identical.
  const selected=configured?ranked.find(r=>r.id===configured):ranked[0];
  if(!selected)throw new Blocked('已配置的'+title+'不在当前机构有效范围');
  const {id,code,label,shared,manual}=selected;
  const reason=strategy?(shared?'平台公共 Manually':manual?'本机构已启用的手动编号':'本机构已启用的编号策略'):
    (ranked[0].enabled===1?'本机构已启用':'本机构旧版未标记状态')+(label==='质量部'?'，优先质量部':'');
  const basis=configured?'已配置 ID，经 Look 核实有效':
    ranked[1]?.rank===ranked[0].rank?reason+'，同优先级按原码和 ID 排序':reason;
  if(!configured&&rows.length>1)(report.warnings??=[]).push(title+'有 '+rows.length+' 项可用，选择 '+label+'（'+(code||id)+'）：'+basis);
  return {choice:{name,value:id,code:code||id,label,reason:basis},unique:rows.filter(r=>r.label===label).length===1};
}

/** Only resolve parameters actually requested by the selected path. The
 * bound settings are local to this run; resumptions reuse its saved values. */
export async function discoverParameters(cfg:Settings,gaps:string[],look:Reader,report:Report,launch=false){
  const resolved=await discoverLevels(cfg,gaps,look);
  for(const name of resolved){
    const value=cfg.vars[name];
    (report.parameterEvidence??=[]).push({name,value,code:value,label:value,reason:'本机构该记录类型的默认等级'});
  }
  const names=new Set(gaps.flatMap(gap=>fileField(cfg,gap)??[]));
  const controls={fileCodeStrategy:'changeStrategy',fileType:'changeFileType'};
  if(launch&&cfg.isolated)for(const name of ['fileCodeStrategy','fileType'] as const){
    const spec=cfg.browser.components[controls[name]];
    if(cfg.vars[name]&&spec?.selector&&!spec.options)names.add(name);
  }
  if(names.size){
    const {orgId}=cfg.look;
    if(!orgId||orgId==='@login'||orgId!==look.getOrgId())throw new Blocked('文件参数未绑定当前机构');
    await look.verifyScope();
    for(const name of names){
      const {choice,unique}=await selectFile(name,orgId,look,report,cfg.vars[name]?.trim()||undefined);
      cfg.vars[name]=choice.value;
      // InBiz may render a virtual list without option IDs. Only bind the
      // unique label proved by Look on this execution's copy of the form.
      const spec=cfg.browser.components[controls[name]];
      if(launch&&unique&&spec?.selector&&!spec.options)
        spec.options={[choice.value]:choice.label};
      resolved.add(name);
      (report.parameterEvidence??=[]).push(choice);
    }
  }
  const filled=new Set([...resolved].map(name=>'缺少测试参数：'+name));
  if(report.warnings&&resolved.size){
    const pending=new Set([...resolved].map(pendingParameter));
    report.warnings=report.warnings.filter(w=>!pending.has(w));
  }
  return gaps.filter(gap=>!filled.has(gap));
}
