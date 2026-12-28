import { z } from 'zod';
import { submitWrite } from './contract.js';
import { blank, check, count, equal, flows, mentioned, one, precondition, raw, rule, text, unique, type DmsRule } from './dms-proof.js';

const seed='按本批准备独立测试实例，只处理许可节点，核实唯一实例号、任务号、节点、当前处理人和预览。';
const permissions=z.object({id:text,type:raw,flag:raw,editable:z.boolean(),controls:z.array(text),
  baseline:z.array(text),readOnly:z.boolean()});
const controlFacts='{id,type,flag,editable,controls,baseline,readOnly}；editable 是开关能否手改，controls/其原权限 baseline 为可用操作名数组（扩展、查看、删除等）';
const qResult=z.object({instance:text,taskId:text,node:text,decision:text,advanced:z.boolean(),message:z.string(),receipt:text});
const qFacts='{instance,taskId,node,decision,advanced,message,receipt}，decision=同意/退回；message 为专项原提示，未触发传空串；receipt 记录最终平台回执';
const steps=['切否','切是','换源','上传','更新','撤销','重载','取消','撤权'];
const version=z.object({rowId:text,flag:raw,currentVersion:text,currentId:text,queryVersion:raw,
  firstVersion:raw,firstId:raw,isUpdate:raw,updateBaseline:raw,restoredFrom:raw});
const member=z.object({id:text,code:text,flag:raw,firstVersion:text,creator:text,minor:count});
const firstFacts='甲、乙各 {id,code,flag,firstVersion,creator,minor}；首条查询版本 ID、创建人和发起小段来自原查询和发起记录';
const originalActions=['下载','更新','上传','删除','撤销'];

function access(row:z.infer<typeof permissions>,allowed:boolean) {
  const expected=row.baseline.filter(op=>op!=='扩展'||(allowed&&!row.readOnly));
  unique(row.controls,'可用按钮');
  check(!row.editable,'QA 能修改开关');
  equal([...row.controls].sort(),[...expected].sort(),'本行可用操作突破或丢失原有权限');
}
function validateDecision(result:z.infer<typeof qResult>,shouldBlock:boolean,code:string) {
  if (shouldBlock) {
    check(!result.advanced,'专项检查未阻断流程');
    precondition(result.message.length>0,'只有其他拦截或无专项提示');
    mentioned(result.message,code);
    check(!result.message.includes('混合记录'),'专项提示仍误指混合记录');
  } else {
    check(!result.message,'非目标条件错误命中专项检查');
    precondition(result.advanced,'未观察到原有流程路径继续，不能推断专项通过');
  }
}

export const qaRules:DmsRule[]=flows.flatMap(flow=>{
  const {key,name,base,list,submit}=flow;
  const setup=submitWrite(key,'准备本批申请并发起至指定节点','fill');
  const actions=[base,list,'CdeJBste'];
  return [
    rule({
      id:'C1.'+key,title:name+' QA：主件和每条子件权限独立',role:'qaReviewer',rule:'Q-01',actions,
      procedure:[seed,'QA 分别打开 SOP＋甲 Y 乙 N、主 Y 子 N、主 N 子 Y 三单；主件和明细逐一展开实际可用操作，核对普通查看与开关、删除、名称、类型、等级限制。'],
      expect:'受控 Y 仅保留原扩展权，正常 N 仍可查看；主子不相互授权，QA 不可改开关。',writes:[setup],
      facts:{samples:'按三种场景顺序填 [{instance,main,children}]，主子每份 '+controlFacts}
    },{samples:z.array(z.object({instance:text,main:permissions,children:z.array(permissions)})).length(3)},f=>{
      unique(f.samples.map(s=>s.instance),'QA 对照实例');
      for (const [i,{main,children}] of f.samples.entries()) {
        const flags=[['Y','N'],['N'],['Y']][i];
        precondition((i===0?blank(main.flag):main.flag===(i===1?'Y':'N'))&&children.length===flags.length,'主子权限对照不足');
        unique([main.id,...children.map(r=>r.id)],'主子行');
        access(main,i===1);
        for (const flag of flags) {
          const r=one(children,row=>row.flag===flag,'子记录 '+flag);
          precondition(r.type==='pageRecord'&&r.baseline.includes('查看')&&r.baseline.includes('扩展')&&!r.readOnly,'缺正常有权页记录对照');
          access(r,flag==='Y');
        }
      }
    }),
    rule({
      id:'C2.'+key,title:name+' QA：适用类型、状态和只读对照',role:'qaReviewer',rule:'Q-01',actions,writes:[setup],
      procedure:[seed,'在正常、拟作废、已作废、空状态及只读账号分别核对原权限。对比模板记录与普通模板残留 Y、类型列缺失、类型空。缺列仅用实有授权样本，不注入字段。'],
      expect:'仅正常且有原权限的适用 Y 可扩展，缺列、空、非适用或只读不新增权限。',
      facts:{rows:'八组 {kind,columns,status,...权限字段}，kind=templateRecord/template/missing/empty/pending/obsolete/noStatus/reader；columns 是原数据集列名；'+controlFacts}
    },{rows:z.array(permissions.extend({kind:text,columns:z.array(text),status:raw}))},f=>{
      for (const kind of ['templateRecord','template','missing','empty','pending','obsolete','noStatus','reader']) {
        const r=one(f.rows,s=>s.kind===kind,kind);
        precondition(r.flag==='Y'&&r.columns.includes('form_type_value')===(kind!=='missing'),'需要可核实的类型原码列与 Y 对照');
        if (kind==='templateRecord'||kind==='template') precondition(r.type===kind,'模板分类不符');
        if (kind==='empty'||kind==='missing') precondition(blank(r.type),'需要空类型或缺列');
        if (kind==='reader') precondition(r.readOnly,'未切至只读角色');
        if (kind==='noStatus') precondition(blank(r.status),'未提供空状态');
        else if (kind==='pending'||kind==='obsolete') precondition(!blank(r.status)&&r.status!=='normal','需提供非正常状态');
        else precondition(r.status==='normal','缺少正常状态对照');
        if (kind==='templateRecord') precondition(r.baseline.includes('扩展')&&!r.readOnly,'缺模板记录原权限');
        access(r,kind==='templateRecord');
      }
    }),
    ...['main','child'].map((kind,i)=>rule({
      id:'C3.'+key+(i?'Child':'Main'),title:name+(i?'明细':'主件')+'：实际点击和失权',rule:'Q-02',
      actions:[base,'CdeJBste','T59xSe8b'],writes:['切换来源和编辑属性','上传更新并撤销测试正文'],
      procedure:['在可编辑起草页记录初始化至就绪前的禁用状态。依次执行'+steps.join('、')+'，留存操作前后文件版本、实际点击响应和普通按钮。',
        '失权仅用已授权的只读角色或权限变化样本；不修改权限。复查已打开旧入口和取消操作后的版本。'],
      expect:'合法 Y 仅在有权时开放，非 Y 或失权无法操作；取消不落版，普通动作条件保持。',
      facts:{initialEnabled:'初始化时是否已开放扩展',rows:'每项 {event,code,flag,hasRight,clicked,result,versionBefore,versionAfter,baseline,ordinary}，event='+steps.join('/')+'；result=打开/拒绝/已取消；baseline 与 ordinary 为五种普通动作名到布尔值'}
    },{initialEnabled:z.boolean(),rows:z.array(z.object({event:text,code:text,flag:raw,hasRight:z.boolean(),clicked:z.boolean(),result:text,
      versionBefore:text,versionAfter:text,baseline:z.record(z.boolean()),ordinary:z.record(z.boolean())}))},f=>{
      check(!f.initialEnabled,'初始化未先收回权限');
      for (const event of steps) {
        const r=one(f.rows,t=>t.event===event,event);
        precondition(r.clicked&&originalActions.every(k=>Object.hasOwn(r.baseline,k)),'缺少真实点击或普通操作基线：'+event);
        if (event==='切是'||event==='切否') precondition(r.flag===(event==='切是'?'Y':'N'),'没有观察到对应切换');
        if (event==='撤权') precondition(!r.hasRight,'未取得失权样本');
        const permitted=r.flag==='Y'&&r.hasRight;
        equal(r.result,event==='取消'?'已取消':permitted?'打开':'拒绝','实测扩展入口不符：'+event);
        if (!permitted||event==='取消') equal(r.versionAfter,r.versionBefore,'失权或取消后正文仍写入');
        equal(r.ordinary,r.baseline,'普通操作权限发生变化');
      }
    })),
    rule({
      id:'C4.'+key,title:name+'：发起版本、培训、跳过和重提',rule:'Q-03',actions:[submit,base],writes:[setup,'办理培训或跳过节点',submitWrite(key,'退回并重提','preserve')],
      procedure:[seed,'分别走培训、允许跳过和退回重提，按主件和每份正常未删明细查发起版本和 ID。新增另取查询为空的 Y 行，不用 N 行旧基线。'],
      expect:'新增 Y 按本行保存版本并支持本行回退，N 不用旧基线恢复；修订各行留发起版本；培训字段仍是版本更新值。',
      facts:{paths:'[{stage,instance,mainUpdate,mainBaseline,rows}]，stage=training/skip/resubmit；rows=[{rowId,flag,currentVersion,currentId,queryVersion,firstVersion,firstId,isUpdate,updateBaseline,restoredFrom}]，空值传 null；baseline 是独立版本更新对照'}
    },{paths:z.array(z.object({stage:text,instance:text,mainUpdate:raw,mainBaseline:raw,rows:z.array(version)}))},f=>{
      for (const stage of ['training','skip','resubmit']) {
        const path=one(f.paths,p=>p.stage===stage,stage);
        unique(path.rows.map(r=>r.rowId),'发起基线明细');
        precondition(['Y','N'].every(flag=>path.rows.some(r=>r.flag===flag)),'缺 Y 和 N 两行基线');
        equal(path.mainUpdate,path.mainBaseline,'主件 is_update 改变版本含义');
        for (const r of path.rows) {
          equal(r.isUpdate,r.updateBaseline,'子件 is_update 改变版本含义');
          if (key==='revision'||r.flag==='Y') {
            equal(r.firstId,r.currentId,'发起内容版本不是本行');
            equal(r.firstVersion,key==='new'&&!blank(r.queryVersion)?r.queryVersion:r.currentVersion,'发起版本或回退值不符');
          } else check(blank(r.restoredFrom),'N 沿用了旧基线恢复');
        }
      }
      if (key==='new') precondition(f.paths.some(p=>p.rows.some(r=>r.flag==='Y'&&blank(r.queryVersion))),'缺少新增查询无结果分支');
    }),
    rule({
      id:'C5.1.'+key,title:name+' QA 退回：仅允许本行恢复一次',rule:'Q-06',actions:[base,'CdeJBste','T59xSe8b'],writes:[setup,'QA 退回','尝试正文操作并恢复一次',submitWrite(key,'重开重提','preserve')],
      procedure:[seed,'QA 退回至起草，确认当前与已存均 Y、未更新、同一任务且具备本行发起基线。尝试升版、扩展、撤销、删除，再尝试恢复两次。',
        '复核 firsttaskisupdate 和恢复的版本；覆盖重开、重提、缺任务、缺基线、版本不符、已恢复。'],
      expect:'仅首次符合条件时恢复本行版本，旁行不受影响，重开和不满足条件时不能重复恢复。',
      facts:{task:'原退回任务',rowId:'目标行',saved:'已存开关',current:'当前开关',updated:'是否已更新',baseline:'本行发起版本 ID',
        operations:'{升版,扩展,撤销,删除} 各操作实际是否执行成功',restores:'两次恢复得到的版本 ID 或 null 数组',
        marks:'恢复后发生变化的行 ID 到 firsttaskisupdate 值',controlWrites:'重开/重提/缺任务/缺基线/版本不符/已恢复 键到实际额外恢复次数'}
    },{task:text,rowId:text,saved:raw,current:raw,updated:z.boolean(),baseline:text,operations:z.record(z.boolean()),
      restores:z.array(raw).length(2),marks:z.record(raw),controlWrites:z.record(count)},f=>{
      precondition(f.saved==='Y'&&f.current==='Y'&&!f.updated,'缺已存与当前均 Y 且未更新的有效退回行');
      for (const op of ['升版','扩展','撤销','删除']) {
        precondition(Object.hasOwn(f.operations,op),'未实际尝试：'+op);
        check(!f.operations[op],'绕过原限制：'+op);
      }
      equal(f.restores,[f.baseline,null],'重复恢复或恢复错版本');
      equal(f.marks,{[f.rowId]:'Y'},'恢复标记串行或缺失');
      for (const k of ['重开','重提','缺任务','缺基线','版本不符','已恢复']) {
        precondition(Object.hasOwn(f.controlWrites,k),'未核复：'+k);
        check(f.controlWrites[k]===0,'错误允许恢复：'+k);
      }
    }),
    rule({
      id:'C5.2.'+key,title:name+'退回后 N 改 Y、Y 改 N 及新行',rule:'Q-07',actions:[submit,'T59xSe8b','CdeJBste'],
      writes:[setup,'QA 退回','保存反例',submitWrite(key,'更新正文并重提','preserve')],
      procedure:[seed,'QA 退回后，在实际接收拦截结果的保存入口将已存 N 改为 Y，未更新先保存；核实拦截后更新该行并重提。',
        '分别验证新行、Y 改 N、原行查不到，不把只调用检查当作拦截。'],
      expect:'旧 N 改 Y 未更新要拦截；新行不套用；Y 改 N 不恢复不扩展，找不到原行不越权不崩溃。',
      facts:{code:'目标行编号',saved:'旧开关原码',current:'改选原码',notice:'保存原提示',oldVersion:'原始版本 ID',afterSave:'首次保存后版本 ID',
        persisted:'首次保存后库值',updated:'更新后版本 ID',resubmitted:'重提实例号',newBlocked:'新行是否套原行拦截',
        restore:'Y→N 要求恢复',expanded:'Y→N 可扩展',missingAllowed:'找不到原行仍开放',missingException:'空对象异常原文或 null'}
    },{code:text,saved:raw,current:raw,notice:text,oldVersion:text,afterSave:text,persisted:raw,updated:text,resubmitted:text,
      newBlocked:z.boolean(),restore:z.boolean(),expanded:z.boolean(),missingAllowed:z.boolean(),missingException:raw},f=>{
      precondition(f.saved==='N'&&f.current==='Y','缺 N→Y 对照');
      mentioned(f.notice,f.code);
      check(/更新|版本|升版/.test(f.notice)&&f.oldVersion===f.afterSave&&f.persisted==='N'&&f.updated!==f.oldVersion,'未拦截旧行或目标未更新');
      check(!f.newBlocked&&!f.restore&&!f.expanded&&!f.missingAllowed&&blank(f.missingException),'退回改值控制组异常');
    }),
    rule({
      id:'C6.1.'+key,title:name+' QA确认：主 Y 版本检查',rule:'Q-04',role:'qaReviewer',actions:[submit],writes:[setup,'QA确认同意或退回','更新目标正文'],
      procedure:[seed,'只在“QA确认”点同意（不是 QA审核），主 Y 原版本未升与已升、主 N 分别核对；另试退回及非 QA确认节点。',
        '记录原比较所用主版本第三段、专项提示和最终流程位置；已有差异只记录，不修改编排。'],
      expect:'仅 QA确认同意时主 Y 未升版命中专项拦截，提示主件，其他对照沿原路径。',
      facts:{attempts:'五组实测 {kind,code,flag,initialPart,currentPart,...回执}，kind=unchanged/upgraded/no/return/other；回执 '+qFacts}
    },{attempts:z.array(qResult.extend({kind:text,code:text,flag:raw,initialPart:count,currentPart:count}))},f=>{
      for (const kind of ['unchanged','upgraded','no','return','other']) {
        const r=one(f.attempts,a=>a.kind===kind,kind);
        precondition((r.node==='QA确认')===(kind!=='other')&&r.decision===(kind==='return'?'退回':'同意')&&
          r.flag===(kind==='no'?'N':'Y')&&(kind==='upgraded'?r.currentPart>r.initialPart:r.currentPart===r.initialPart),'QA确认主件对照不完整');
        validateDecision(r,kind==='unchanged',r.code);
      }
    }),
    rule({
      id:'C6.2.'+key,title:name+' QA确认：实际首条版本创建人',rule:'Q-05',role:'qaReviewer',actions:[submit,list],writes:[setup,'QA确认同意'],
      procedure:[seed,'按甲 Y、乙 N 准备样本。保存原查询实际首条版本及创建人、当前人和指派人集合，不猜测最新版本。',
        '实际首条创建人分别为当前人、指派人和集合外，修订另分发起小段 0 和非 0。在 QA确认逐单核对同意结果。'],
      expect:'仅 Y 参与。集合外的新增命中；修订还要求发起版本小段非零。提示须定位甲，不能误指乙。',
      facts:{attempts:'每次 {current,assigned,first,second,...回执}，assigned 为指派人账号数组；'+firstFacts+'；回执 '+qFacts}
    },{attempts:z.array(qResult.extend({current:text,assigned:z.array(text).min(1),first:member,second:member}))},f=>{
      const groups=new Set<string>();
      for (const a of f.attempts) {
        precondition(a.node==='QA确认'&&a.decision==='同意'&&a.first.flag==='Y'&&a.second.flag==='N'&&a.first.id!==a.second.id,'不是 QA确认同意或缺甲乙对照');
        const who=a.first.creator===a.current?'current':a.assigned.includes(a.first.creator)?'assigned':'outside';
        const minor=key==='revision'&&a.first.minor===0?'zero':'checked';
        groups.add(who+'/'+minor);
        validateDecision(a,who==='outside'&&minor==='checked',a.first.code);
        check(!a.message.includes(a.second.code),'错误拦截乙 N');
      }
      for (const who of ['current','assigned','outside']) for (const minor of key==='new'?['checked']:['zero','checked'])
        precondition(groups.has(who+'/'+minor),'缺首条创建人或发起小段对照：'+who+'/'+minor);
    }),
    rule({
      id:'C6.3.'+key,title:name+'提交已知差异，仅留证',rule:key==='new'?'Q-04':'Q-05',actions:[submit],noRetry:true,
      procedure:['只读核对'+submit+' 的当前发布版和实际分支。'+(key==='new'?'留存新增 QA 专项检查缺失事实。':'单独留存关联文件评估分支结构异常。'),
        '按已确认决定只记录实际差异，不自动转入修复，不替代 C6.1 或 C6.2。'],
      expect:'留存可追溯的发布版、节点或分组证据，功能性结果另判。',facts:{
        action:'实际发布动作',designId:'发布版本 ID',group:'提交分组或节点',observation:'实际分支结构或差异',evidence:'核对结果位置'}
    },{action:text,designId:text,group:text,observation:text,evidence:text},f=>{
      precondition(f.action===submit&&f.observation.length>=8,'缺少对应发布动作的结构核对');
    })
  ];
});
