import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { AssertionFailure, Blocked } from '../types.js';
import type { Branch } from './contract.js';

export const text = z.string().trim().min(1);
export const flag = z.preprocess(v=>v===''||v===undefined?null:v,z.enum(['Y','N']).nullable());
const nullableText = z.preprocess(v=>v===''||v===undefined?null:v,text.nullable());
export const pair = z.object({fileId:text, versionId:text});
export const positive = z.number().int().positive();
export function read<T extends z.ZodTypeAny>(shape:T, facts:unknown):z.infer<T> {
  const result = shape.safeParse(facts);
  if (!result.success) {
    const fields = result.error.issues.slice(0,4).map(issue=>issue.path.join('.') || 'facts');
    throw new Blocked('缺少可判定的 RMS 证据或格式不符：'+fields.join('、'));
  }
  return result.data;
}
export function check(value:unknown, reason:string):asserts value {
  if (!value) throw new AssertionFailure(reason);
}
export function equal(actual:unknown, expected:unknown, reason:string) {
  check(isDeepStrictEqual(actual,expected),reason);
}
export function sameIds(actual:string[], expected:string[], label:string) {
  check(new Set(actual).size===actual.length && new Set(expected).size===expected.length,label+' 有重复 ID');
  equal([...actual].sort(),[...expected].sort(),label+' 缺少或多出成员');
}

// Keep SQL NULL distinct from missing fields. The browser may return the JSON
// field as either serialized text or an already parsed one-element array.
export const fix = z.union([z.string(),z.array(z.unknown()),z.record(z.unknown())]).nullable();
type FilePair = z.infer<typeof pair>;
export function fileList(record:FilePair & {fix:z.infer<typeof fix>}, copy:boolean) {
  let files:unknown=record.fix;
  if (typeof files==='string' && files.trim()) {
    try { files=JSON.parse(files); } catch { throw new AssertionFailure('fixfileinfo 不是有效 JSON'); }
  }
  if (!copy) {
    check(files===null || files==='' || Array.isArray(files) && !files.length,'普通记录不应保留副本');
    return;
  }
  const result=z.array(z.object({id:text,verId:text})).length(1).safeParse(Array.isArray(files)?files:[files]);
  check(result.success,'Y 副本不是一个独立文件');
  equal(result.data[0],{id:record.fileId,verId:record.versionId},'副本 JSON 与明细文件或版本不符');
}
function different(a:FilePair,b:FilePair,label:string) {
  check(a.fileId!==b.fileId && a.versionId!==b.versionId,label+' 文件或版本被共用');
}

const value=z.union([z.string(),z.number(),z.boolean()]).nullable();
const settings=z.object({
  copies:value, paper:value, range:value, pages:value, pageCount:value,
  totalPages:value, batch:value, remarks:value, sample:value, material:value,
  papers:z.array(z.object({parentId:text, pages:value, copies:value, paper:value}).passthrough())
}).passthrough();
const file=pair.extend({code:text, version:text, type:text, selection:text, flag, marker:text});
const source=file.extend({id:text, parentId:text, settings});
const detail=source.extend({sourceId:text, copiedVersion:nullableText, fix});
type Row=z.infer<typeof detail>;
type Source=z.infer<typeof source>;
export const rowGuide='来源行 {id,parentId,code,version(业务版),type,selection,flag:Y/N/null,fileId,versionId,marker(正文标记),settings}；结果行另含 sourceId(来源行ID)、copiedVersion(复制请求的版本ID，无则null)、fix(fixfileinfo原值)。';
export const settingsGuide='settings={copies,paper,range,pages,pageCount,totalPages,batch,remarks,sample,material,papers:[{parentId:所属明细ID,pages,copies,paper,...}]}；无值填null，未配多纸张填[]。按各入口改前本应带出的字段采集，重算前取同一时点。';
export const rowFacts={
  sources:'操作前有效来源数组。'+rowGuide+settingsGuide,
  parentId:'本次目标父单或组合 ID',
  rows:'插入后手改前的明细数组，含来源ID、实际复制请求及全部打印配置。'
};

function printSettings(row:Source) {
  const papers=row.settings.papers.map(({parentId,...config})=>{
    equal(parentId,row.id,'多纸张配置串行');
    return config;
  });
  return {...row.settings,papers};
}
function metadata(actual:z.infer<typeof file>,expected:z.infer<typeof file>) {
  for (const key of ['code','version','type','selection','flag','marker'] as const) {
    equal(actual[key],expected[key],'正文来源或记录属性不符：'+key);
  }
}
export function provenance(actual:Row, expected:FilePair, copy:boolean) {
  fileList(actual,copy);
  if (copy) {
    different(actual,expected,'Y 副本与来源');
    equal(actual.copiedVersion,expected.versionId,'复制请求未使用指定来源版本');
  } else {
    equal(actual.copiedVersion,null,'普通记录发生复制');
    equal(pair.parse(actual),pair.parse(expected),'非 Y 记录未沿用原件');
  }
}
const insertion=z.object({sources:z.array(source).min(1), parentId:text, rows:z.array(detail)});
function inserted(sources:Source[], parentId:string, rows:Row[]) {
  sameIds(rows.map(row=>row.sourceId),sources.map(row=>row.id),'明细逐行来源');
  check(new Set(rows.map(row=>row.id)).size===rows.length,'明细主键重复');
  const copies=new Set<string>(),versions=new Set<string>();
  const bySource=new Map(sources.map(row=>[row.id,row]));
  for (const row of rows) {
    const from=bySource.get(row.sourceId)!;
    equal(row.parentId,parentId,'明细不属于本次父单');
    check(row.id!==from.id && row.parentId!==from.parentId,'直接使用了来源主键');
    metadata(row,from);
    equal(printSettings(row),printSettings(from),'打印设置缺失、重置或串行');
    provenance(row,from,from.flag==='Y');
    if (from.flag==='Y') {
      check(!copies.has(row.fileId) && !versions.has(row.versionId),'不同 Y 行复用了同一副本');
      for (const other of sources) different(row,other,'Y 副本与源文件');
      copies.add(row.fileId);
      versions.add(row.versionId);
    }
  }
}
export function verifyRows(branch:Branch,facts:Record<string,unknown>) {
  const {sources,parentId,rows}=read(insertion,facts);
  const flags=sources.map(row=>row.flag);
  if (['E1','E2','E3','E4.1'].includes(branch.itemId)) {
    if (flags.length!==3 || new Set(flags).size!==3) throw new Blocked('需提供 Y、N、NULL 各一条来源');
  }
  inserted(sources,parentId,rows);
  if (branch.itemId==='E2') {
    const {reopened,groupSwitches}=read(z.object({reopened:z.array(detail),groupSwitches:z.array(text)}),facts);
    equal(groupSwitches,[],'出现整组编辑开关');
    sameIds(reopened.map(row=>row.id),rows.map(row=>row.id),'组合重开');
    for (const row of rows) equal(reopened.find(item=>item.id===row.id),row,'重开后成员发生变化');
  }
  if (branch.itemId==='E3') {
    const {originals}=read(z.object({originals:z.array(pair.extend({id:text}))}),facts);
    sameIds(originals.map(item=>item.id),sources.map(item=>item.id),'组合原件基线');
    for (const original of originals) {
      const from=sources.find(s=>s.id===original.id)!;
      const row=rows.find(s=>s.sourceId===original.id)!;
      if (from.flag==='Y') {
        different(from,original,'组合与原件');
        different(row,original,'申请与原件');
      } else equal(pair.parse(from),pair.parse(original),'组合非 Y 成员并非原件');
    }
  }
  if (branch.itemId==='E4.1' || branch.id.endsWith('.copy')) {
    const {submittedInstance,links}=read(z.object({
      submittedInstance:nullableText,links:z.array(z.object({id:text,copyFrom:text}))
    }),facts);
    equal(submittedInstance,null,'复制后不应发起');
    sameIds(links.map(link=>link.id),rows.map(row=>row.id),'复制来源关系');
    for (const row of rows) equal(links.find(link=>link.id===row.id)?.copyFrom,row.sourceId,'copy_from_id 不是原明细');
    if (branch.itemId==='E4.1') {
      const original=read(z.object({instance:text,account:text,originalId:text,visible:z.array(text)}),facts);
      if (!original.instance || !original.account || !original.visible.length)
        throw new Blocked('须由原申请人看到原实例，禁止换账号或替单');
      sameIds(original.visible,sources.map(row=>row.id),'原单可见范围');
      for (const row of sources) equal(row.parentId,original.originalId,'原申请明细串单');
    }
  }
  if (branch.itemId==='E10.2') {
    if (!sources.every(row=>row.flag===null)) throw new Blocked('须提供真实存量 NULL 行，不能用缺列代替');
    equal(read(z.object({editButtons:z.array(text)}),facts).editButtons,[],'存量空值开放了编辑');
  }
  if (branch.itemId==='E10.1') {
    const refs=read(z.object({
      docId:text, dms:pair.extend({marker:text}),template:pair.extend({marker:text}),
      origin:pair.extend({marker:text}), originKind:text
    }),facts);
    if (refs.dms.marker===refs.template.marker) throw new Blocked('需正文标记不同的受控来源及模板记录');
    const kind=branch.id.split('.')[2];
    const expected=kind==='direct'?refs.template:kind==='config'?refs.dms:refs.origin;
    equal(refs.originKind,kind,'Type 5 来源入口不符');
    check(rows.length===1 && rows[0].selection==='5' && rows[0].flag==='Y','非 Type 5 独立副本');
    for (const key of ['fileId','versionId','marker'] as const)
      equal(sources[0][key],expected[key],'Type 5 正文或来源版本选错：'+key);
  }
}

const revision=file.extend({effectiveDate:text,level:text});
const member=detail.extend({effectiveDate:text,level:text});
const application=z.object({id:text,parentId:text,fileId:text,versionId:text,marker:text,version:text,flag});
export function verifyRefresh(branch:Branch,facts:Record<string,unknown>) {
  const [,transition,route]=branch.id.split('.');
  const {oldSource,newSource,before,pending,after,oldApply,pendingApply,afterApply,newApply,event}=read(z.object({
    oldSource:revision,newSource:revision,before:member,pending:member,after:member,
    oldApply:application,pendingApply:application,afterApply:application,newApply:detail,
    event:z.object({id:text,memberId:text,versionId:text,copyVersions:z.array(text)})
  }),facts);
  if (oldSource.flag!==transition[0] || newSource.flag!==transition[1] ||
      (oldSource.fileId===newSource.fileId)!==(route==='same') || oldSource.code!==newSource.code) {
    throw new Blocked('旧、新正式版未构成指定开关及文件 ID 对照');
  }
  check(oldSource.version!==newSource.version && oldSource.versionId!==newSource.versionId,'未取得新版');
  metadata(before,oldSource);
  provenance(before,oldSource,oldSource.flag==='Y');
  equal(pending,before,'待生效阶段提前刷新');
  equal(after.id,before.id,'组合成员被重建');
  equal(after.parentId,before.parentId,'组合父单发生变化');
  equal(printSettings(after),printSettings(before),'刷新改写了打印设置');
  equal(event.memberId,before.id,'事件成员不符');
  equal(event.versionId,newSource.versionId,'事件版本不符');
  equal(event.copyVersions,newSource.flag==='Y'?[after.versionId]:[],'配置副本缺失或重复生成');
  metadata(after,newSource);
  for (const key of ['effectiveDate','level'] as const) equal(after[key],newSource[key],'新版生效日或等级不符');
  provenance(after,newSource,newSource.flag==='Y');
  if (newSource.flag==='Y') {
    if (oldSource.flag==='Y') different(after,before,'配置复用旧副本');
    different(newApply,newSource,'新申请与正式版');
    different(newApply,oldApply,'新旧申请');
    different(after,oldApply,'新配置与旧申请');
  }
  equal(oldApply.flag,oldSource.flag,'原申请非旧版本');
  equal(oldApply.version,oldSource.version,'旧申请业务版不符');
  equal(oldApply.marker,oldSource.marker,'旧申请正文标记不符');
  if (oldSource.flag==='Y') {
    different(oldApply,before,'旧申请与组合');
    different(oldApply,oldSource,'旧申请与原件');
  } else equal(pair.parse(oldApply),pair.parse(oldSource),'旧申请未用原件');
  equal(pendingApply,oldApply,'待生效改写了旧申请');
  equal(afterApply,oldApply,'生效后已提交申请被改写');
  check(newApply.parentId!==oldApply.parentId && newApply.id!==oldApply.id,'使用了原申请');
  inserted([after],newApply.parentId,[newApply]);
}

const page=z.object({pageIndex:positive,pageSize:positive,ids:z.array(text)});
const sample=insertion.extend({
  before:page.nullable(), after:page, beforeInserted:z.array(text), normal:z.array(text), copies:z.array(text)
});
/** Current insertions were checked; attribution is a separate unresolved claim. */
export class RmsUnverified extends Blocked { override name='RmsUnverified'; }
export function verifyPagination(branch:Branch,facts:Record<string,unknown>) {
  const {groups}=read(z.object({groups:z.array(sample).min(1)}),facts);
  const coverage=new Set<string>();
  const observations:string[]=[];
  let drift=false,missing=false;
  for (const group of groups) {
    const {sources,rows,parentId,before,after,beforeInserted,normal,copies}=group;
    if ((branch.itemId==='E9.1' ? sources.length!==40 : sources.length<=40) ||
        new Set(sources.map(row=>row.parentId)).size!==1)
      throw new Blocked('缺少同一组合的 G40 或 G41+ 成员基线');
    const byId=new Map(sources.map(row=>[row.id,row]));
    if (byId.size!==sources.length) throw new Blocked('组合来源 ID 重复');
    for (const query of before?[before,after]:[after]) {
      equal([query.pageIndex,query.pageSize],[1,40],'GyChVs12 分页参数变化');
      check(query.ids.length===40 && new Set(query.ids).size===40 && query.ids.every(id=>byId.has(id)),
        '首屏响应未返回 40 个唯一有效成员');
    }
    const first=new Set(after.ids);
    if (before && !before.ids.every(id=>first.has(id))) drift=true;
    if (!before || !beforeInserted.length) missing=true;
    if (beforeInserted.some(id=>!byId.has(id)) || new Set(beforeInserted).size!==beforeInserted.length)
      throw new Blocked('改前逐成员基线不可用于本组');
    // With no historical baseline, still check today's two insertion routes
    // and every resulting file pair. This cannot prove absence of a regression.
    const ids=beforeInserted.length?beforeInserted:[...normal,...copies];
    check(ids.every(id=>byId.has(id)),'申请含组合外的成员');
    const expected=ids.map(id=>byId.get(id)!);
    for (const row of expected) coverage.add((first.has(row.id)?'in:':'out:')+row.flag);
    sameIds(normal,expected.filter(row=>row.flag!=='Y').map(row=>row.id),'普通插入');
    sameIds(copies,expected.filter(row=>row.flag==='Y').map(row=>row.id),'副本插入');
    inserted(expected,parentId,rows);
    const observed=new Set(rows.map(row=>row.sourceId));
    const absent=sources.filter(row=>!observed.has(row.id));
    const inactive=absent.length?'，未观察到 '+absent.length+' 个来源（'+absent.slice(0,3).map(row=>row.id).join('、')+
      (absent.length>3?'…':'')+'）':'';
    observations.push('第 '+(observations.length+1)+' 组共 '+sources.length+' 个来源，核实 '+rows.length+
      ' 行（原件 '+normal.length+'、副本 '+copies.length+'）'+inactive);
  }
  if (missing || drift) {
    const why=[missing?'缺改前逐成员可插入基线':'',drift?'改前、改后首屏成员漂移':''].filter(Boolean).join('；');
    throw new RmsUnverified('前后归因未验证：'+why+'。本次现状：'+observations.join('；')+'。不能据此推断改前可插入范围。');
  }
  const need=branch.itemId==='E9.1'?['in:Y','in:N']:['in:Y','in:N','out:Y','out:N'];
  if (need.some(key=>!coverage.has(key))) throw new Blocked('首屏内外 Y/N 对照不足；41 条时用第二组补齐');
}
