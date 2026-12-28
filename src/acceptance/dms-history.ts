import { z } from 'zod';
import { submitWrite } from './contract.js';
import { blank, check, count, equal, file, one, precondition, raw, revisionActions, rule, source, text, unique, type DmsRule } from './dms-proof.js';

const history=['4Em8Fp72','LKVjb5h6','T1cXKWb3'];
const saved=source.extend({kind:text});
const effective=source.extend({sourceId:text,level:raw,status:text});
const request=file.extend({application:text,detailId:text,sourceId:text});
const application='申请明细 {application,detailId,sourceId,code,type,flag,version,fileId,versionId}';
const record='原件 {id,code,type,flag,version,fileId,versionId}';

export const historyRules:DmsRule[]=[
  ...['manual','automatic'].map((kind,i)=>rule({
    id:'D1.'+kind,title:'历史主件：'+(i?'自动':'手动')+'编号',rule:'H-01',actions:['4Em8Fp72'],
    procedure:['从历史文件新增创建独立测试主单；切换编号策略后使用'+(i?'自动编号':'已确认历史手动编号')+'，两位数版本、过期日晚于生效日。',
      '切换记录标志与类型，分别保存受控成册、SOP 和普通模板。核首次保存及重开时开关、等级、正文 ID。'],
    expect:'历史主开关始终隐藏、非必填。受控首次即 N，SOP 和普通模板为空，重开保持。',
    writes:['新建并保存历史主件'],facts:{strategy:'编号策略 manual/automatic',
      rows:'三组 {kind,first,reopened,visible,required}，kind=documentRecord/sop/template，first 和 reopened 是 '+record}
  },{strategy:text,rows:z.array(z.object({kind:text,first:source,reopened:source,visible:z.boolean(),required:z.boolean()}))},f=>{
    precondition(f.strategy===kind,'未核对本项编号策略');
    unique(f.rows.map(r=>r.first.id),'历史主件');
    for (const name of ['documentRecord','sop','template']) {
      const r=one(f.rows,r=>r.kind===name,name);
      check(!r.visible&&!r.required,'历史主件暴露开关或静态必填');
      check((name==='sop'?blank(r.first.type):r.first.type===name)&&
        (name==='documentRecord'?r.first.flag==='N':blank(r.first.flag)),'历史主件首次保存类型或扩展值错误');
      equal(r.reopened,r.first,'历史主件重开丢失属性或正文');
    }
  })),
  ...['sop','controlled'].map((kind,i)=>rule({
    id:'D2.'+kind,title:'历史'+(i?'受控':'SOP')+'主件下的子记录',rule:'H-02',actions:['4Em8Fp72','LKVjb5h6','CdeJBste'],
    procedure:['在手工历史'+(i?'受控主件':'SOP')+'下新建、编辑两条 A 级页记录，检查子窗只读和保存、重开原码。',
      '再试普通模板、取消和删除。用独立普通新增对照初始值，核日期、版本、编号、重名、分发、扫描件和关联校验。'],
    writes:['保存测试主件及历史子行','编辑并删除本批专用对照子行'],
    expect:'受控子行始终只读 N，普通模板空，取消及删除不产生有效行；普通新增仍空。',
    facts:{parent:'历史主件 ID',rows:'两条原件 '+record+'，另含 parentId,readOnly,afterEdit；afterEdit 是开关原码',
      template:'模板原码',cancelled:'取消后有效行数',deleted:'删除后有效行数',normal:'普通新增开关原码',
      checks:'原校验命中名数组',rechecked:'同样本实际命中数组'}
  },{parent:text,rows:z.array(source.extend({parentId:text,readOnly:z.boolean(),afterEdit:raw})).length(2),
    template:raw,cancelled:count,deleted:count,normal:raw,checks:z.array(text).min(1),rechecked:z.array(text)},f=>{
    unique(f.rows.map(r=>r.id),'历史子行');
    for (const r of f.rows) check(r.parentId===f.parent&&r.type==='pageRecord'&&r.readOnly&&r.flag==='N'&&r.afterEdit==='N','历史子行权限或保存值错误');
    check(blank(f.template)&&!f.cancelled&&!f.deleted&&blank(f.normal),'模板、取消、删除或普通新增受历史规则影响');
    equal(f.rechecked,f.checks,'原历史约束发生变化');
  })),
  ...['completed','terminated'].map((status,i)=>rule({
    id:'D3.1.'+status,title:i?'独立历史流程终止不重复生成':'历史正式主子入库',rule:'H-04',actions:history,
    procedure:['仅用本批手工历史记录：受控主、SOP、两条页记录及另一个删除行。记录首次发起后的正式行，按来源核对文件、版本、等级和分发。',
      i?'另建独立样本，仅在测试节点明确允许终止时终止该单，核无重复写入。':'经许可节点办结，复核每条来源只落一份生效正式记录；B19 单独留证。'],
    writes:['准备手工历史样本并发起',i?'终止本批专用历史样本':'办理允许的历史测试节点'],
    expect:'手工来源按行落值，受控 N、非适用空，删除行排除，流程结束不重复生成。',
    facts:{instance:'历史测试实例',status:'completed/terminated',origins:'原件 '+record+' 数组，另含 kind=controlled/sop/child、level、distribution',
      deletedId:'已删除子行 ID',first:'首次生成 '+record+' 数组，另含 sourceId,level,status,distribution',final:'结束后同结构正式行'}
  },{instance:text,status:text,origins:z.array(saved.extend({level:raw,distribution:raw})),deletedId:text,
    first:z.array(effective.extend({distribution:raw})),final:z.array(effective.extend({distribution:raw}))},f=>{
    precondition(f.status===status&&f.origins.some(r=>r.kind==='controlled')&&f.origins.some(r=>r.kind==='sop')&&
      f.origins.filter(r=>r.kind==='child').length>=2,'历史主子或流程状态不满足');
    unique(f.origins.map(r=>r.id),'历史来源');
    for (const rows of [f.first,f.final]) {
      check(rows.length===f.origins.length&&!rows.some(r=>r.sourceId===f.deletedId),'历史入库漏行、重复或包含删除行');
      unique(rows.map(r=>r.id),'历史正式行');
      for (const original of f.origins) {
        const r=one(rows,r=>r.sourceId===original.id,'历史正式行 '+original.code);
        equal(file.parse(r),file.parse(original),'历史属性、正文或版本与来源不符');
        check((original.kind==='sop'?blank(r.flag):r.flag==='N')&&r.level===original.level&&r.distribution===original.distribution,
          '历史开关、等级或分发变化');
      }
    }
    for (const r of f.first) {
      const last=one(f.final,row=>row.id===r.id,'历史结束后原行');
      check(last.sourceId===r.sourceId&& (i===1||last.status==='effective'),'历史正式行被替换或未生效');
    }
  })),
  rule({
    id:'D3.2.original',title:'核对历史 N 的原申请 844613',rule:'H-05',actions:['T1cXKWb3','M7eIkGdT'],original:'844613',noRetry:true,
    procedure:['只读核对 842344 生成的 LX-ls019 1.0 与 844613 中原明细；禁止重发或编辑源单。'],
    expect:'N 申请沿用原件和原内容版。',facts:{origin:record,detail:application}
  },{origin:source,detail:request},f=>{
    precondition(!!f.detail.application&&!!f.detail.detailId&&!!f.origin.code,'缺少历史原件及申请明细');
    check(f.origin.flag==='N'&&f.detail.sourceId===f.origin.id,'历史申请来源不符');
    equal(file.parse(f.detail),file.parse(f.origin),'历史 N 未沿用原件');
  }),
  rule({
    id:'D3.2.refresh',title:'独立历史 N→Y 修订：生效前后新申请',rule:'H-05',actions:[...history,...revisionActions,'RdnrbHhJ','M7eIkGdT'],
    procedure:['另建本批手工历史受控记录，生效后从 RMS 首次申请，记录 N 正文；不修改 842344、844613 原单或共享组合。',
      '用正常修订流程改 Y 并更新本行。待生效和生效后分别新建申请；逐一核对版本和独立副本，再查旧申请。事件按实际记录，不据此推测。'],
    writes:['准备手工历史样本并办结',submitWrite('recordApply','提交测试记录使用申请','fill'),submitWrite('revision','修订本批文件并办结允许的节点','preserve')],
    expect:'首次和待生效申请沿用旧 N，生效后新申请才取新 Y 的独立副本，旧申请不变。',
    facts:{old:'旧'+record,next:'新'+record,first:'初次'+application,pending:'待生效时'+application,
      after:'生效后'+application,rechecked:'旧申请复核同结构',copiedVersion:'副本请求来源内容版本 ID',event:'实际生效事件 ID，未发现填 null'}
  },{old:source,next:source,first:request,pending:request,after:request,rechecked:request,copiedVersion:text,event:raw},f=>{
    precondition(f.old.flag==='N'&&f.next.flag==='Y'&&f.old.code===f.next.code&&f.old.type===f.next.type&&
      f.old.id!==f.next.id&&f.old.version!==f.next.version&&f.old.versionId!==f.next.versionId,'缺本文件独立新旧正式版本');
    unique([f.first.application,f.pending.application,f.after.application],'申请编号');
    for (const r of [f.first,f.pending]) {
      equal(r.sourceId,f.old.id,'生效前误取新版');
      equal(file.parse(r),file.parse(f.old),'N 未沿用原件');
    }
    check(f.after.sourceId===f.next.id&&f.copiedVersion===f.next.versionId&&f.after.code===f.next.code&&
      f.after.type===f.next.type&&f.after.flag==='Y'&&f.after.version===f.next.version,'新申请未取生效版本');
    for (const s of [f.old,f.next]) check(f.after.fileId!==s.fileId&&f.after.versionId!==s.versionId,'新 Y 未生成独立正文副本');
    equal(f.rechecked,f.first,'旧申请被改写');
  }),
  rule({
    id:'D4.import',title:'H3a 批量导入及关联生成、修订申请',rule:'H-03',actions:['T1cXKWb3'],
    hold:'H3a 历史批量导入挂起，包括 H-04、H-05 中的导入分支。',
    procedure:['不操作历史导入。'],expect:'挂起不计入运行通过。',facts:{}
  },{},()=>{})
];
