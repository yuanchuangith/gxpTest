import { z } from 'zod';
import { submitWrite } from './contract.js';
import { blank, changeActions, check, count, equal, file, newActions, one, optionalPicture, precondition, raw, rule, source, text, unique, type DmsRule } from './dms-proof.js';

const child=z.object({id:text,sourceId:text,parentId:text,code:text,name:text,flag:raw,type:text,level:text,
  fileId:text,versionId:text});
const snapshot=z.object({draftId:text.optional(),editKey:text.optional(),changeId:text,main:raw,type:text,level:text,rows:z.array(child),
  incident:raw,instances:count,changeStatus:text});
const attempt=z.object({before:snapshot,after:snapshot,notice:text,picture:optionalPicture,ordinal:count});
const a4Shape={changeId:text,code:text,sourceIds:z.array(text).length(2),attempts:z.array(attempt).length(2)};
const observed=z.object(a4Shape);
export const a4DraftAttempt=submitWrite('new','尝试发起两次（预期拦截）','preserve');
const a4Facts={
  changeId:'新单变更明细 ID（非已用原单）',code:'受控主件 UAT- 编号',sourceIds:'按页面顺序的两条变更子行 ID',
  attempts:'两次各填 {ordinal,notice,picture,before,after}。before/after 为本单核库 {draftId,changeId,main,type,level,incident,instances,changeStatus,rows}；rows 按页面顺序填 {id,sourceId,parentId,code,name,flag,type,level,fileId,versionId}。'
};

// The host supplies screenshots and observations; the execution service owns the
// source and draft identifiers. Bind every observed row to the stored Look receipt.
export function verifyA4Receipt(facts:Record<string,unknown>,vars:Record<string,string>,editing=false) {
  const result=observed.safeParse(facts);
  precondition(result.success&&!!vars,'缺少可核查的 A4 原生记录或回执');
  const f=result.data;
  precondition(f.code===vars.newFileCode&&f.changeId===vars.a4SourceDetailId&&f.changeId===vars.changeNewDetailId,
    'A4 证据与锁定的变更明细不符');
  for (const {before,after} of f.attempts) for (const snapshot of [before,after]) {
    const bound=editing?snapshot.editKey===f.code:!!vars.newRecordId&&snapshot.draftId===vars.newRecordId;
    precondition(bound&&snapshot.changeId===f.changeId&&snapshot.rows.length===2,'A4 证据与本次主件不符');
    for (const [i,side] of ['a4First','a4Second'].entries()) {
      const row=snapshot.rows[i];
      const saved=editing||row.id===vars[side+'Id']&&row.fileId===vars[side+'FileId']&&row.versionId===vars[side+'VersionId'];
      precondition(row.sourceId===vars[side+'SourceId']&&row.sourceId===f.sourceIds[i]&&saved&&
        row.name===vars[side+'Name']&&row.code===vars[side+'Code'],'A4 第 '+(i+1)+' 行与锁定的子行或附件版本不符');
    }
  }
}

export const aRules=(draftTests:boolean):DmsRule[]=>[
  rule({
    id:'A1.change',title:'核对 827877 原变更与可用明细',rule:'D-01',actions:changeActions,original:'827877',noRetry:true,
    procedure:['仅查 CD-202612-6 的变更和使用历史；若已经选入，核对 831576 的原始来源，不重开流程。'],
    expect:'原变更已办结且原受控明细可用或已被指定新增单选入。',facts:{
      instance:'变更实例号',status:'变更流程原码',detailId:'原变更明细 ID',code:'文件编号',
      detailStatus:'明细状态原码',selectedBy:'引用明细的新增实例，未选填 null'}
  },{instance:text,status:text,detailId:text,code:text,detailStatus:text,selectedBy:raw},f=>{
    precondition(!!f.instance&&!!f.detailId,'未取得指定原单明细');
    check(f.status==='completed'&&!!f.code,'原变更状态或编号不符');
    check(!!f.selectedBy||(f.detailStatus==='pendingExecution'&&blank(f.selectedBy)),'明细未供本单正确使用');
  }),
  rule({
    id:'A2.working',title:'831576 原主件和两条工作版',rule:'D-01',actions:newActions,original:'831576',noRetry:true,
    procedure:['只读核对原新增单、两行 copy_ref_id 与 0.1 附件；不触发保存、补传或重新提交。'],
    expect:'主件成册 B/N，两条 A 级页记录分别 Y/N，工作版独立。',facts:{
      instance:'原实例号',detailId:'变更明细 ID',rows:'主子各一条 {code,type,level,flag,sourceId,copyRefId,fileId,versionId,version}；主件 copyRefId 填 null'}
  },{instance:text,detailId:text,rows:z.array(file.extend({sourceId:text,copyRefId:raw,level:text}))},f=>{
    precondition(!!f.instance&&!!f.detailId,'缺少实例号或变更明细 ID');
    check(f.rows.length===3,'原主子数量不符');
    check(f.rows.every(r=>!!r.version),'缺少工作版本号');
    unique(f.rows.map(r=>r.fileId),'主子工作文件'); unique(f.rows.map(r=>r.versionId),'主子内容版本');
  }),
  rule({
    id:'A3.original',title:'831576 只读复核正式版本（B24）',rule:'D-07',actions:['RdnrbHhJ'],original:'831576',noRetry:true,
    procedure:['只读查原单流程状态和正式记录；详情 404 或在途保留阻塞，不再同意、重传、替单或重新发起。',
      '办结后按三条原 data_source_id 查正式版本、生效日期、文件和内容版本 ID。'],
    expect:'原单三份完成生效，来源、类型、等级及 N/Y/N 逐份对应。',facts:{
      instance:'原实例号',status:'原流程状态',rows:'正式行 {id,sourceId,code,type,level,flag,version,fileId,versionId,effectiveDate,status}'}
  },{instance:text,status:text,rows:z.array(source.extend({sourceId:text,level:text,status:text,effectiveDate:text}))},f=>{
    precondition(f.status==='completed','B24：原单办结后复核');
    precondition(!f.rows.some(r=>r.status==='pendingEffective'),'原单仍待生效');
    check(f.rows.length===3,'原单正式文件数量不是三份');
    for (const r of f.rows) {
      check(r.status==='effective'&&Number.isFinite(Date.parse(r.effectiveDate)),'正式文件状态或生效日期不符');
    }
    for (const k of ['id','fileId','versionId'] as const) unique(f.rows.map(r=>r[k]),'正式版 '+k);
  }),
  rule({
    id:'A4.children',title:'主 N，双空及只漏第二行的两次发起',rule:'D-01',
    actions:[...changeActions,...newActions,'P8SLZAeQ','T59xSe8b'],
    procedure:['限本账号、机构、唯一未使用的 UAT- 待执行变更明细。没有时新建质量部手动编号变更，预挂两条 A 级页记录，按许可节点办结变更；不使用 841972 或 831576。',
      ...draftTests?['从文件新增选入，主件成册 B 选否；按编号锁定页面甲、乙行，分别上传隔离附件，均不选扩展编辑，暂存并核主子、来源和草稿号。',
      '点发起一次，截取本次提示，核对甲及流程历史零实例、同一暂存单。其他校验先拦、回执不明或实际已发起均立即停止。',
      '仅将甲选是，乙仍空。暂存核库，再点发起一次，核实提示指向乙，留两次截图及行号后停稿。不得填乙或进入新增审批。']:[
      '从文件新增选入，成册 B 主件选否，上传主子附件，按来源及编号锁定甲、乙并保存必要子行，扩展编辑均留空。以本批文件编号作为 objectId，绑定原变更明细 a4SourceDetailId。',
      '原页尝试发起一次，截取指向甲的漏选提示，核查原变更仍未使用。其他校验、回执不明或已发起即停。',
      '仅甲选是并保存子行，乙仍空。原页尝试一次，提示必须指向乙，留两次截图及行号，核实未发起后停止。不得填乙或进入新增审批。']],
    expect:'两次提示均为漏选并准确定位对应行，主 N、甲空→Y、乙空；无新增流程，行标识与正文不变。',
    writes:[submitWrite('change','准备或复用待执行变更（按需发起并办结）','fill'),'上传主子附件',draftTests?'暂存新增草稿':'保存子行',a4DraftAttempt],
    facts:draftTests?a4Facts:{...a4Facts,attempts:'两次各填 {ordinal,notice,picture,before,after}。before/after 核对原页与变更来源 {editKey,changeId,main,type,level,incident,instances,changeStatus,rows}；editKey 为本批文件编号，rows 为两行 {id,sourceId,parentId,code,name,flag,type,level,fileId,versionId}，parentId 取本页归属编号。'}
  },a4Shape,f=>{
    precondition(!!f.code&&!!f.changeId,'缺少 A4 测试明细编号');
    unique(f.sourceIds,'变更来源');
    for (const [i,{before,after,ordinal,notice}] of f.attempts.entries()) {
      check(before.changeId===f.changeId&&before.main==='N'&&before.type==='documentRecord'&&before.level==='B',
        '主文件、等级或变更指向不符');
      check(before.rows.length===2&&before.instances===0&&blank(before.incident)&&before.changeStatus==='pendingExecution',
        '需要两子行及未发起回执');
      const owner=draftTests?before.draftId:before.editKey;
      precondition(!!owner&&(draftTests?!before.editKey:!before.draftId&&owner===f.code),'主件绑定与执行方式不符');
      check(after.instances===0&&blank(after.incident),'漏选后实际发起，禁止重放');
      equal(after,before,'拦截后主件、明细或流程状态发生变化');
      for (const [j,row] of before.rows.entries()) {
        check(row.parentId===owner&&row.sourceId===f.sourceIds[j]&&row.type==='pageRecord'&&row.level==='A',
          '子行与变更来源、主件或页记录等级不符');
        check(i===1&&j===0?row.flag==='Y':blank(row.flag),'A4 甲乙漏选场景不符');
      }
      for (const k of ['id','code','name','fileId','versionId'] as const) unique(before.rows.map(r=>r[k]),'子记录 '+k);
      unique([...f.sourceIds,...before.rows.map(row=>row.id)],'变更和本次子行 ID');
      const target=before.rows[i];
      precondition(notice.includes('选择是否允许扩展编辑'),'其他校验先拦，未验证子记录漏选');
      check(ordinal===i+1&&notice.includes(target.name)&&notice.includes(target.code),'拦截没有指向预期记录');
    }
    const first=f.attempts[0].after;
    const second=f.attempts[1].before;
    equal(second,{...first,rows:[{...first.rows[0],flag:'Y'},first.rows[1]]},'第二次发起前除甲外另有变化');
  }),
  rule({
    id:'A4.main',title:'只读复核主件漏选与显式否',rule:'D-01',actions:newActions,original:'841972',noRetry:true,
    procedure:['只读复核 841972 对应 UAT-A4-MAIN-01 的主件漏选与补选留证、初始值和必填标志。不重新发起，不把后续重名当发起成功。'],
    expect:'空值被本项拦截，否通过本项；不把后续其他校验当漏选。',
    facts:{code:'受控主件编号',initial:'初始原码',required:'是否静态必填',notice:'第一次发起提示',instances:'第一次发起后实例数',
      selected:'补选原码',validationMessage:'补选后漏选校验原值',evidence:'原实测和只读核验记录位置'}
  },{code:text,initial:raw,required:z.boolean(),notice:text,instances:count,selected:raw,validationMessage:raw,evidence:text},f=>{
    precondition(!!f.code,'未取得原主件记录编号');
    check(blank(f.initial)&&!f.required&&f.instances===0&&f.notice.includes(f.code)&&f.notice.includes('选择是否允许扩展编辑'),
      '主件空值或拦截定位不符合要求');
    check(f.selected==='N'&&blank(f.validationMessage),'主件显式否仍触发漏选校验');
  }),
  rule({
    id:'A5.pairs',title:'SOP 下两类同类型 Y/N 对照',rule:'D-07',actions:[...newActions,'RdnrbHhJ'],
    procedure:['准备 SOP 主件，挂页记录甲乙和批生产记录丙丁，分别选 Y/N；使用四个独立页眉标记，Y 文件各设开放和受限区。',
      '走正常审批、生效，按来源逐份核正式记录。'],
    expect:'SOP 不适用，两类各保留 Y 和 N，文件和标记不串行。',writes:['创建 SOP 主子记录',submitWrite('new','发起并办结新增','fill')],
    facts:{main:'SOP 原码 {isForm,flag}',rows:'四份正式记录 {id,code,type,flag,version,fileId,versionId,marker,status,openArea,protectedArea}，区域为布尔'}
  },{main:z.object({isForm:raw,flag:raw}),rows:z.array(source.extend({marker:text,status:text,openArea:z.boolean(),protectedArea:z.boolean()}))},f=>{
    precondition(f.rows.every(r=>r.status==='effective'),'需要已生效的对照件');
    check(['N',0,'0'].includes(f.main.isForm as string)&&blank(f.main.flag)&&f.rows.length===4,'SOP 属性或子记录数量不正确');
    for (const type of ['pageRecord','batchProductionRecord']) for (const flag of ['Y','N']) {
      const row=one(f.rows,r=>r.type===type&&r.flag===flag,type+' '+flag);
      precondition(flag!=='Y'||row.openArea&&row.protectedArea,'Y 正文缺少开放区或受限区');
    }
    for (const key of ['id','fileId','versionId','marker'] as const) unique(f.rows.map(r=>r[key]),'对照件 '+key);
  }),
  rule({
    id:'A6.baseline',title:'留存改前申请、组合成员及权限样本',rule:'D-07',actions:['M7eIkGdT','asL9Q6vH','RdnrbHhJ'],
    procedure:['仅核对专用测试账号的现有角色、原有编辑权及权限样本，不修改权限。','在改值前留存同一组原件、组合和已提交申请逐行快照。'],
    expect:'六种角色权限有可比证据，申请和组合成员能与原文件、版本、内容版本逐一对应。',
    facts:{roles:'{role,account,canEdit}[]，角色 drafter/qaReviewer/assignee/denied/editor/reader',instance:'已提交申请实例',
      rows:'{id,code,type,flag,version,fileId,versionId,memberId,detailId}[]，原件和组合成员及申请行对照'}
  },{roles:z.array(z.object({role:text,account:text,canEdit:z.boolean()})),instance:text,
    rows:z.array(source.extend({memberId:text,detailId:text})).min(1)},f=>{
    for (const role of ['drafter','qaReviewer','assignee','denied','editor','reader']) {
      const access=one(f.roles,r=>r.role===role,'权限样本 '+role);
      if (['reader','denied','editor'].includes(role)) precondition(access.canEdit===(role==='editor'),'权限对照样本不满足');
    }
    precondition(f.rows.some(r=>r.flag==='Y')&&f.rows.some(r=>r.flag==='N'),'改前缺少 Y/N 对照');
    for (const key of ['id','memberId','detailId'] as const) unique(f.rows.map(r=>r[key]),'改前 '+key);
  })
];
