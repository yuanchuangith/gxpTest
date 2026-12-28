import { z } from 'zod';
import { submitWrite } from './contract.js';
import { blank, changeActions, check, count, equal, field, file, flows, mentioned, newActions, one,
  optionalPicture, precondition, raw, revisionActions, rule, source, text, unique, type DmsRule } from './dms-proof.js';

export const options=[
  ['batchProductionRecord','批生产记录'],['inspectionRecord','检验记录'],['batchPackagingRecord','批包装记录'],
  ['documentRecord','成册记录'],['pageRecord','页记录'],['templateRecord','模板记录'],['template','模板'],['labeling','标识']
];
const setting=z.object({options:z.array(text),initial:raw,required:z.boolean()});
const productionExclusions=['documentRecord','inspectionRecord','pageRecord','templateRecord','labeling','appendix','template','mixedrecord'];
const state=field.extend({visible:z.boolean()});
const original=source.extend({name:text,english:text.nullable(),status:text});
const copy=original.extend({parentId:text,copyRefId:text.nullable()});
const manual=copy.extend({fileId:text.nullable(),versionId:text.nullable(),version:text.nullable()});
const version=source.extend({sourceId:text,status:text});
const member=field.extend({sourceId:text});
const unchanged=z.record(raw).refine(o=>Object.keys(o).length>0);

export const bRules=(draftTests:boolean):DmsRule[]=>[
  rule({
    id:'B1.1.request',title:'记录申请信息新增：完整类型选项、顺序与名称',rule:'P-01',actions:['wfMprIEx'],
    procedure:['从记录 → 记录配置 → 记录申请信息打开空白新增弹窗，展开类型并记录完整列表和原码，包括尾项。','仅取消本次空白弹窗，不保存。'],
    expect:'通用八类按顺序展示，无附录、混合记录、技能文件或额外占位项。禁选状态另按 P-04 判定；隐藏禁选项不等于满足八类可见。',
    facts:{choices:'按下拉顺序传完整 [{value:原码,label:实际名称}]，不得截断尾项',picture:'下拉完整选项取证位置'}
  },{choices:z.array(z.object({value:z.string(),label:z.string()})),picture:optionalPicture},f=>{
    equal(f.choices,options.map(([value,label])=>({value,label})),'记录申请信息类型选项、名称或顺序不符');
  }),
  rule({
    id:'B1.1.options',title:'核对六类入口的类型原码和排序',rule:'P-01',
    actions:['UnhVyDLx','VNki5Sut','CdeJBste','4Em8Fp72','LKVjb5h6'],
    procedure:['按新增、修订、普通关联、历史关联、历史主和水印，分别展开实际类型下拉并留图。',
      '以字典标准顺序和各入口原有筛选为对照，保留实际选项原码与名称，不能只取前八项。'],
    expect:'通用八类按指定顺序，受限入口只保留既有子集；水印无普通模板，无额外混合、附录或技能文件。',
    facts:{entries:'[{entry,baselineCodes,options:[[码,名称]],picture}]，entry=new/revision/child/historyChild/historyMain/watermark；baselineCodes 为原筛选保留码'}
  },{entries:z.array(z.object({entry:text,baselineCodes:z.array(text).min(1),options:z.array(z.tuple([text,text])),picture:optionalPicture}))},f=>{
    for (const entry of ['new','revision','child','historyChild','historyMain','watermark']) {
      const row=one(f.entries,e=>e.entry===entry,entry);
      const expected=options.filter(([code])=>entry==='watermark'&&code==='template'?false:row.baselineCodes.includes(code));
      precondition(expected.length>0,'缺原入口有效类型范围');
      equal(row.options,expected,entry+' 类型、顺序或原码不符');
    }
  }),
  ...flows.map(({key,name,base,load})=>rule({
    id:'B1.2.'+key,title:name+'：主生产禁选、恢复普通及等级配置',rule:'P-02',actions:[base,load],
    procedure:['在'+name+'界面对照普通与主生产记录＋是记录，切回普通，记录可选码变化。',
      '切换成册、页记录和普通模板。对比事先核实的本机构等级顺序、默认、必填及空配置行为。'],
    expect:'保留原有主生产禁选，切回不自动带回已禁用类型。普通模板不会豁免等级。',
    facts:{restricted:'原主生产禁用配置完整原码数组',enabled:'主生产实际可用码数组',restored:'切回后的当前码或 null',
      levels:'[{type,baseline,observed}]；两份等级证据均为 {options:[原码],initial,required}；含 documentRecord/pageRecord/template'}
  },{restricted:z.array(text).min(1),enabled:z.array(text),restored:raw,
    levels:z.array(z.object({type:text,baseline:setting,observed:setting}))},f=>{
    precondition(productionExclusions.every(code=>f.restricted.includes(code)),'缺原主生产禁用配置');
    check(f.enabled.length>0&&!f.restricted.some(code=>f.enabled.includes(code)||f.restored===code),'主生产专用限制失效');
    for (const type of ['documentRecord','pageRecord','template']) {
      const r=one(f.levels,r=>r.type===type,type);
      equal(r.observed,r.baseline,'等级顺序、默认或必填不符：'+type);
      if (type==='template') check(r.observed.required,'普通模板不应免等级');
    }
  })),
  rule({
    id:'B1.3.raw',title:'逐行核对六个入口的类型和编辑原码',rule:'P-03',
    actions:['UnhVyDLx','VNki5Sut','4Em8Fp72','LKVjb5h6','M7eIkGdT','asL9Q6vH'],
    procedure:['分别录取新增、修订 formList，历史 FormList、FileInfo，打印详情、组合明细的数据集、表格、子窗及保存数据。',
      '按行来源 ID 比对原码，缺列不当空值。检查历史及 RMS 控件。'],
    expect:'同一份来源在各层原码一致，历史主不显示不必填、子只读，RMS 无开关入口。',
    facts:{rows:'各入口 {entry,source,dataset,grid,dialog,saved}[]，entry=new/revision/historyChild/historyMain/apply/group；后五项均为 {sourceId,type,flag}，空值传 null',
      historyMain:'{visible,required}',historyChild:'{readOnly}',rmsControls:'可编辑开关控件名数组'}
  },{rows:z.array(z.object({entry:text,source:member,dataset:member,grid:member,dialog:member,saved:member})),
    historyMain:z.object({visible:z.boolean(),required:z.boolean()}),historyChild:z.object({readOnly:z.boolean()}),rmsControls:z.array(text)},f=>{
    for (const key of ['new','revision','historyChild','historyMain','apply','group'])
      precondition(f.rows.some(r=>r.entry===key),'缺少入口证据：'+key);
    for (const r of f.rows) for (const k of ['dataset','grid','dialog','saved'] as const)
      equal(r[k],r.source,'来源、类型或开关原码不符：'+r.entry+'/'+k);
    check(!f.historyMain.visible&&!f.historyMain.required&&f.historyChild.readOnly&&!f.rmsControls.length,'历史或 RMS 开关权限不符');
  }),
  rule({
    id:'B1.4.templates',title:'模板记录与普通模板的可选范围',rule:'P-04',actions:['wfMprIEx','M7eIkGdT'],
    procedure:['在生效模板记录清单对比有效、失效模板记录和普通模板，打开记录申请信息新增下拉核验实际禁用状态。',
      '按原入口分别核对账户权限变更申请表与 SOP 模板，以及模板记录申请、变更、补发和清单入口。'],
    expect:'仅有效模板记录可选。记录申请信息新增须显示并禁用模板记录和标识。发布动作的隐藏禁选项设置与 P-01 八类可见要求冲突，保留实际原码和禁用状态。',
    facts:{validId:'有效记录 ID',invalidId:'失效记录 ID',choices:'候选 [{id,type}]',disabled:'记录申请信息新增禁用原码数组',
      accountType:'账户权限申请表原码',sopType:'SOP 模板原码',entries:'可达的专用入口名数组（申请、变更、补发、清单）'}
  },{validId:text,invalidId:text,choices:z.array(z.object({id:text,type:text})),disabled:z.array(text),
    accountType:text,sopType:text,entries:z.array(text)},f=>{
    precondition(f.validId!==f.invalidId,'需独立有效、失效样本');
    check(f.choices.some(r=>r.id===f.validId)&&f.choices.every(r=>r.type==='templateRecord'&&r.id!==f.invalidId),'模板记录可选范围错误');
    check(f.disabled.includes('templateRecord')&&f.disabled.includes('labeling'),'记录申请信息新增仍未禁用模板记录或标识');
    check(f.accountType==='templateRecord'&&f.sopType==='template'&&['申请','变更','补发','清单'].every(e=>f.entries.includes(e)),'专用入口或模板类型不符');
  }),
  rule({
    id:'B2.switch',title:'受控主件切普通模板清空，切回待选',rule:'D-02',actions:['UnhVyDLx','x3QippJQ'],
    procedure:['本批建立并办结测试变更，按受控主件选入新增。页记录初始留空，再选是。','依次切换模板记录、普通模板、页记录，逐次读取开关显隐和原码。'],
    expect:'模板记录保留 Y，普通模板隐藏并清空，切回页记录仍为空。',writes:['准备受控变更并审批'],
    facts:{selection:'变更明细 ID',states:'按顺序取初始页记录、选择是、模板记录、普通模板、切回页记录 [{type,visible,flag}]'}
  },{selection:text,states:z.array(state).length(5)},f=>{
    const expected=['pageRecord','pageRecord','templateRecord','template','pageRecord'];
    f.states.forEach((s,i)=>check(s.type===expected[i]&&s.visible===(i!==3)&&([1,2].includes(i)?s.flag==='Y':blank(s.flag)),'第 '+(i+1)+' 次切换后开关不符'));
  }),
  rule({
    id:'B2.child',title:'SOP 子行独立、普通模板和模板正文复制',rule:'D-02',actions:newActions,
    procedure:['选入 SOP，核对主件不适用。甲页记录 Y 改普通模板再切回，乙 N 保持；核对附录和 SOP。','从“选择模板文件”复制正文，实际打开预览；只读核对本单各自的开关。'],
    expect:'主件、附录、普通模板隐藏且清值；切回不预选，模板正文不带权限，不影响乙。',
    writes:['准备带两子记录的 SOP',draftTests?'复制模板正文并暂存':'复制模板正文并预览'],
    facts:{sop:'{visible,flag,type}',appendix:'同上',template:'同上',back:'同上',afterCopy:'同上',other:'乙当前原码',
      templateVersion:'模板正文版本标识',preview:'实际正文预览标记',marker:'独立模板标记'}
  },{sop:state,appendix:state,template:state,back:state,afterCopy:state,other:raw,templateVersion:text,preview:text,marker:text},f=>{
    for (const row of [f.sop,f.appendix,f.template]) check(!row.visible&&blank(row.flag),'非适用类型存在开关或残值');
    check(f.template.type==='template'&&f.appendix.type==='appendix'&&f.other==='N','模板、附录或乙行不符');
    for (const row of [f.back,f.afterCopy]) check(row.visible&&row.type==='pageRecord'&&blank(row.flag),'切回或复制模板正文带入权限');
    equal(f.preview,f.marker,'模板正文预览标记不符');
  }),
  ...flows.flatMap(flow=>['submit','resubmit'].map(kind=>rule({
    id:'B3.'+flow.key+(kind==='submit'?'Submit':'Resubmit'),title:flow.name+(kind==='submit'?'发起':'退回重提')+'：跨页漏选',rule:'D-05',
    actions:[flow.base,flow.submit,'CdeJBste'],writes:['准备多页明细','暂存子行',...(kind==='resubmit'?[submitWrite(flow.key,'发起并退回','preserve')]:[]),submitWrite(flow.key,'尝试提交（预期拦截）','preserve')],
    procedure:['在'+flow.name+'准备多页受控明细，含正常未选、拟作废、已删行；核实末页目标编号，完成子窗保存后回首页。',
      kind==='submit'?'点发起一次。':'先用合法值发起并经许可节点退回，再令末页目标漏选，点重提一次。',
      '核实实际提示、提交前后流程位置，另取暂存/取消/退回和原各项校验记录。'],
    expect:'只拦末页正常未删行，原有其他校验保持；非提交不触发漏选。',
    facts:{target:'末页漏选编号',page:'漏选所在页',pages:'总页数',view:'点击时页码',notice:'原提示',before:'提交前任务或草稿号',after:'提交后任务或草稿号',
      flag:'漏选行原码',excluded:'拟作废、已删行编号数组',otherTriggers:'非提交时命中漏选检查的动作数组',original:'上传、重名、替换、分发、培训原条件结果对象',actual:'同名实测对象'}
  },{target:text,page:count,pages:count,view:count,notice:text,before:text,after:text,flag:raw,excluded:z.array(text).min(2),
    otherTriggers:z.array(text),original:unchanged,actual:unchanged},f=>{
    precondition(f.page===f.pages&&f.pages>1&&f.view===1&&f.flag!=='Y'&&f.flag!=='N','非首页提交或漏选不在末页');
    precondition(['上传','重名','替换','分发','培训'].every(k=>Object.hasOwn(f.original,k)),'缺原校验基线');
    mentioned(f.notice,f.target);
    check(f.notice.includes('扩展编辑')&&!f.excluded.some(c=>f.notice.includes(c))&&f.after===f.before&&!f.otherTriggers.length,'跨页拦截或排除范围错误');
    equal(f.actual,f.original,'改变了其他校验条件');
  }))),
  rule({
    id:'B4.lineage',title:'已有修订草稿：两条同类型记录的完整复制链',rule:'D-03',actions:[...changeActions,'cmhMQ2ss'],
    procedure:['只读核对专用 UAT 修订草稿，主编号锁定本机构、起草账号和唯一未提交草稿。取原正式 Y、N 两行、变更行和未修改的流程行。',
      '沿两段 copy_ref_id 和各自 ref_id 查行、文件和版本，禁止按开关值回搜来源。无样本不写入、不新建。'],
    expect:'正式件 → 变更 → 草稿，两行来源独立，ID 不共用、属性和正文不丢失。',
    facts:{code:'UAT- 主件编号',changeId:'变更明细 ID',draftId:'修订主键',rows:'Y、N 各 {origin,change,flow}，每行含 id,code,type,flag,version,fileId,versionId,name,english,status；复制行另含 parentId,copyRefId'}
  },{code:text,changeId:text,draftId:text,rows:z.array(z.object({origin:original,change:copy,flow:copy})).length(2)},f=>{
    precondition(f.code.startsWith('UAT-')&&['Y','N'].every(v=>f.rows.some(r=>r.origin.flag===v&&r.origin.type==='pageRecord')),'需专用 Y/N 对照草稿');
    unique(f.rows.flatMap(r=>[r.origin.id,r.change.id,r.flow.id]),'复制主键');
    for (const {origin,change,flow} of f.rows) {
      check(change.parentId===f.changeId&&flow.parentId===f.draftId&&change.copyRefId===origin.id&&flow.copyRefId===change.id,'复制来源串行');
      for (const row of [change,flow]) equal({...original.parse(row),id:origin.id},origin,'复制时改变了文件名、状态、版本或属性');
    }
  }),
  ...['existing','manual','rebuilt'].map((kind,i)=>rule({
    id:'B4.'+kind,title:['正式文件至变更再到流程','手建明细再选入','重建明细再选入'][i],rule:'D-03',actions:[...changeActions,'x3QippJQ','cmhMQ2ss'],
    writes:[submitWrite('change','创建变更明细并办结','preserve'),draftTests?'选入并暂存':'选入并核对原编辑页明细'],
    procedure:[['选有效主文件及未随主升版的子记录，保留真实各自版本。','在变更明细手建独立页记录。','先保留原明细，再按原入口重建记录行。'][i],
      '准备 Y、N、空三种来源。依次核对变更行和流程行：ref_id、copy_ref_id、行 ID、各自名称、正文、版本、状态、类型和开关。'],
    expect:'按本行来源独立复制，业务属性保留，流程与来源不是同一行。',
    facts:{changeId:'变更明细 ID',flowId:'流程主键',rows:'逐份 {origin,change,flow}[]；行 {id,type,flag,code,version,fileId,versionId,name,english,status}，复制行另含 parentId,copyRefId；手建 origin、首个 copyRefId 和无正文时的版本及文件 ID 填 null'}
  },{changeId:text,flowId:text,rows:z.array(z.object({origin:original.nullable(),change:kind==='manual'?manual:copy,flow:kind==='manual'?manual:copy})).min(3)},f=>{
    const flags=f.rows.map(r=>r.change.flag);
    precondition(flags.includes('Y')&&flags.includes('N')&&flags.some(blank),'需 Y、N、空值三态独立来源');
    unique(f.rows.flatMap(r=>[r.change.id,r.flow.id,...r.origin?[r.origin.id]:[]]),'复制行 ID');
    for (const {origin,change,flow} of f.rows) {
      precondition(kind==='manual'?origin===null&&change.copyRefId===null:origin!==null,'原件来源与本分支不符');
      check(change.parentId===f.changeId&&flow.parentId===f.flowId&&flow.copyRefId===change.id&&(!origin||change.copyRefId===origin.id),'两次复制关联不符');
      for (const key of ['code','version','fileId','versionId','type','flag','name','english','status'] as const) {
        if (origin) equal(change[key],origin[key],'变更明细错取 '+key);
        equal(flow[key],change[key],'流程行错取 '+key);
      }
    }
  })),
  rule({
    id:'B4.rename',title:'限定改名与特殊行复制范围',rule:'D-03',actions:changeActions,writes:['修改测试行中英文名'],
    procedure:['在已有文件限改名入口修改中英文名，前后核实其他属性。','对照无明细、不适用及作废行的原处理与当前实际结果。'],
    expect:'只有中英文名发生变化，特殊行保留原规则。',
    facts:{before:'改名前 {id,name,english,code,type,flag,version,fileId,versionId,status}',after:'同结构改名后',baseline:'原规则 {empty,inactive,obsolete}',actual:'实测同三项'}
  },{before:original,after:original,baseline:unchanged,actual:unchanged},f=>{
    precondition(f.before.name!==f.after.name&&f.before.english!==f.after.english,'需实际修改两个名称');
    equal({...f.before,name:f.after.name,english:f.after.english},f.after,'限改名更改了其他属性');
    precondition(['empty','inactive','obsolete'].every(k=>Object.hasOwn(f.baseline,k)),'未取得三类特殊行对照');
    equal(f.actual,f.baseline,'特殊行处理变化');
  }),
  rule({
    id:'B5.reopen',title:'修订草稿按业务键重开，不覆盖本次 N→Y',rule:'D-04',actions:['VNki5Sut','cmhMQ2ss','CdeJBste','illYsfrL'],
    procedure:['定位独立 UAT 修订草稿，主页记录 N，甲保持 Y，乙旧版 N 已更改为 Y。锁定乙的来源和当前正文版本。','只按该修订主键重开，核主件及乙原码，再次核库；不再保存、退回或发起。'],
    expect:'草稿重开后主 N、乙 Y，乙原版仍 N，当前版本、原始记录和甲均不变。',
    facts:{code:'UAT- 主编号',main:'页面主件原码',observed:'乙页面原码',before:'重开前 {original,current,sibling}，每行 {id,code,type,flag,version,fileId,versionId}',after:'重开复核同三份'}
  },{code:text,main:raw,observed:raw,before:z.object({original:source,current:source,sibling:source}),
    after:z.object({original:source,current:source,sibling:source})},f=>{
    const {original,current,sibling}=f.before;
    precondition(f.code.startsWith('UAT-')&&original.flag==='N'&&current.flag==='Y'&&sibling.flag==='Y'&&
      current.code===original.code&&sibling.code!==current.code&&current.versionId!==original.versionId,'需同源 N→Y 的独立草稿');
    check(f.main==='N'&&f.observed==='Y','界面重置了本次选择');
    equal(f.before,f.after,'重开后版本、来源或旁行改变');
  }),
  ...['main','child'].map((target,i)=>rule({
    id:'B5.'+target,title:'修订'+(i?'可编辑拷贝行':'主件')+(draftTests?'换源、重开和退回':'换源和退回'),rule:'D-04',actions:revisionActions,
    writes:['准备同编号不同版本',...draftTests?['修订暂存']:[],submitWrite('revision','发起修订并退回','preserve')],
    procedure:['选同编号两个版本，首选及真正换源均等回显再核对。使用含旧空值的版本。',
      (draftTests?'改选、暂存、重开、退回再开。':'改选后从当前页直接发起，退回后只开原任务。')+'核对当前来源关联、编号、分发及原版和相邻行。'],
    expect:'按精确版本初始化；'+(draftTests?'同源重开':'退回时')+'保留改选值，不覆盖原版或同级行。',
    facts:{origins:'两个来源 [{id,code,type,flag,version,fileId,versionId}]',selected:'首选及换源实际同结构两条',
      changed:'改选原码',saved:(draftTests?'保存、重开和退回再开各一次':'仅原退回任务一次')+' [{sourceId,code,flag,distribution}]',distribution:'目标版本分发标识',before:'版本和旁行原码对象',after:'同结构复核'}
  },{origins:z.array(source).length(2),selected:z.array(source).length(2),changed:z.enum(['Y','N']),
    saved:z.array(z.object({sourceId:text,code:text,flag:raw,distribution:text})).length(draftTests?3:1),distribution:text,before:unchanged,after:unchanged},f=>{
    const [a,b]=f.origins;
    precondition(a.code===b.code&&a.version!==b.version&&a.id!==b.id&&(blank(a.flag)||blank(b.flag))&&f.changed!==b.flag,'缺换源或改选对照');
    equal(f.selected,f.origins,'选源串版或旧空值默认否');
    for (const s of f.saved) equal(s,{sourceId:b.id,code:b.code,flag:f.changed,distribution:f.distribution},'重开或退回时选择被重置');
    equal(f.after,f.before,'旧版或旁行被改写');
  })),
  ...['child','main','blank'].map((target,i)=>rule({
    id:'B6.'+target,title:'逐份升版：'+['乙 N→Y 不能只升甲','主 Y→N 不能只升附录','旧空值补选'][i],rule:'D-06',actions:[...revisionActions,'T59xSe8b'],
    writes:['准备修订','更新其他正文',submitWrite('revision','尝试提交','preserve'),submitWrite('revision','更新目标正文并复验','preserve')],
    procedure:[['乙 N 改 Y，仅升甲。','主件 Y 改 N，仅升附录。','旧空值补选 Y，先只升其他文件。'][i]+' 在原拦截点提交并核实提示。',
      '仅在确认未推进后更新目标本身，再核对当前工作版本和该项校验。'],
    expect:'仅其他文件更新仍指名拦截；目标自身更新后才可通过本项。',
    facts:{code:'目标编号',before:'旧原码',after:'改选原码',old:'目标原内容版本 ID',wrong:'首次校验目标版本 ID',
      otherBefore:'其他文件原版本 ID',otherAfter:'其他文件更新后 ID',notice:'首次提示',advanced:'首次流程是否前进',updated:'本行新版 ID',remaining:'再试时升版校验消息或 null'}
  },{code:text,before:raw,after:raw,old:text,wrong:text,otherBefore:text,otherAfter:text,notice:text,advanced:z.boolean(),updated:text,remaining:raw},f=>{
    precondition((i===2?blank(f.before):f.before===(i===0?'N':'Y'))&&f.after===(i===1?'N':'Y')&&f.old===f.wrong&&f.otherBefore!==f.otherAfter,'升版对照条件不足');
    mentioned(f.notice,f.code);
    check(/升版|更新|版本/.test(f.notice)&&!f.advanced,'漏升版未阻止提交');
    check(f.updated!==f.old&&f.updated!==f.otherAfter&&blank(f.remaining),'本行更新后仍触发该项或误用其他版本');
  })),
  rule({
    id:'B6.unknown',title:'来源、工作版本不明以及同版不改',rule:'D-06',actions:revisionActions,writes:[submitWrite('revision','尝试修订校验','preserve')],
    procedure:['仅用已有授权的缺来源、缺工作版本测试样本分别尝试本项，不篡改数据。','旧值不变的同版行重复对照。'],
    expect:'来源或工作版本不明时不能作为新行放行；属性未改的同版行不另加升版要求。',
    facts:{attempts:'三条 {code,sourceId,workVersion,oldFlag,flag,advanced,upgradeMessage}，缺失的业务值传 null'}
  },{attempts:z.array(z.object({code:text,sourceId:raw,workVersion:raw,oldFlag:raw,flag:raw,advanced:z.boolean(),upgradeMessage:raw}))},f=>{
    const noSource=one(f.attempts,r=>blank(r.sourceId)&&r.oldFlag!==r.flag,'缺来源');
    const noWork=one(f.attempts,r=>blank(r.workVersion)&&r.oldFlag!==r.flag,'缺工作版');
    const same=one(f.attempts,r=>!blank(r.sourceId)&&!blank(r.workVersion)&&r.oldFlag===r.flag,'同版不改');
    precondition(noSource.code!==noWork.code,'两类异常需独立样本');
    check(!noSource.advanced&&!noWork.advanced&&blank(same.upgradeMessage),'来源异常误放行或同版强制升版');
  }),
  rule({
    id:'B7.released',title:'已生效修订：保留甲，核主件和乙各自新版',rule:'D-07',actions:['RdnrbHhJ','1wq5UJlC','cmhMQ2ss'],
    procedure:['只读定位本账号唯一 UAT 已办修订单，主 N、甲 Y、乙 N→Y。按正式来源 ID、两段复制链及实例查主件与两条记录。',
      '核原正式版保留、甲未升版、主件和乙分别形成新业务版和新内容版。待生效时不计通过。'],
    expect:'甲仍是原 Y 正式版，主 N 和乙 Y 有独立有效新版；原正式行字段不变。',
    facts:{instance:'修订实例',status:'当前状态',old:'原主、甲、乙依次 [{id,code,type,flag,version,fileId,versionId}]',
      current:'生效后三份同结构',rechecked:'生效后旧正式行同结构'}
  },{instance:text,status:text,old:z.array(source).length(3),current:z.array(source).length(3),rechecked:z.array(source).length(3)},f=>{
    precondition(f.status==='effective'&&f.old[0].code.startsWith('UAT-'),'未取得本批正式生效样本');
    equal(f.old.map(r=>r.flag),['N','Y','N'],'旧版三件对照不符');
    equal(f.current.map(r=>r.flag),['N','Y','Y'],'新版属性不符');
    equal(f.old,f.rechecked,'旧版发生变化');
    equal(f.current[1],f.old[1],'甲未修订却被升版');
    for (const i of [0,2]) {
      const r=f.current[i],old=f.old[i];
      check(r.code===old.code&&r.type===old.type&&r.id!==old.id&&r.version!==old.version&&r.versionId!==old.versionId,
        '主件或乙未各自形成新正式版');
    }
    unique(f.current.map(r=>r.versionId),'正式内容版本');
  }),
  ...flows.map(flow=>rule({
    id:'B7.'+flow.key,title:flow.name+'待生效和正式生效逐行对照',rule:'D-07',actions:[flow.submit,'RdnrbHhJ'],
    writes:['准备受控和 SOP 主子记录',submitWrite(flow.key,'发起并办结至生效','fill')],
    procedure:['按本批'+flow.name+'来源保存 SOP 主、受控主、甲乙和目标版本。分别在待生效及生效时查正式行。',
      '核对 data_source_id、文件、内容版、业务版、类型、属性；对照旧版、保留同版行和实际切换时间。'],
    expect:'各自来源、正文及属性独立；未生效不提前用新版，原版和同版行不变。',
    facts:{origins:'来源 [{id,code,type,flag,version,fileId,versionId,kind}]，kind=sop/main/child',
      pending:'待生效正式行，同来源行另含 sourceId,status',effective:'生效正式行同上',earlyIds:'待生效时被申请选为新版本的正式 ID 数组',
      old:'旧正式版及同版行 [{id,code,type,flag,version,fileId,versionId}]',rechecked:'生效后旧行同结构'}
  },{origins:z.array(source.extend({kind:text})),pending:z.array(version),effective:z.array(version),earlyIds:z.array(text),old:z.array(source),rechecked:z.array(source)},f=>{
    precondition(f.origins.some(r=>r.kind==='sop'&&blank(r.flag))&&f.origins.some(r=>r.kind==='main'&&(r.flag==='Y'||r.flag==='N'))&&
      ['Y','N'].every(flag=>f.origins.some(r=>r.kind==='child'&&r.flag===flag)),'需 SOP、受控主及甲乙对照');
    if (flow.key==='revision') precondition(f.old.length>=2,'修订缺旧版和同版对照');
    unique(f.origins.map(r=>r.id),'来源行');
    for (const [rows,status] of [[f.pending,'pendingEffective'],[f.effective,'effective']] as const) {
      check(rows.length===f.origins.length,'正式行缺失或重复');
      unique(rows.map(r=>r.id),'正式行');
      for (const origin of f.origins) {
        const row=one(rows,r=>r.sourceId===origin.id,'来源 '+origin.code);
        check(row.status===status,'未达期望生效状态');
        equal(file.parse(row),file.parse(origin),'正文、版本、类型或属性串行');
      }
    }
    equal(f.earlyIds,[],'新申请提前使用新版本');
    for (const row of f.old) equal(one(f.rechecked,r=>r.id===row.id,'旧版复核'),row,'旧版被覆盖');
  })),
  rule({
    id:'B8.attribute',title:'记录属性变更不提供编辑开关',rule:'D-08',actions:['CdeJBste','RdnrbHhJ'],
    procedure:['从记录属性变更和记录文件选择窗核实实际可编辑字段，沿用原权限更改允许的等级或类型。',
      '核对正式开关不变，若可转普通模板，再查使用端扩展入口。'],
    expect:'不暴露开关、不回写属性，类型或等级原操作不变，普通模板不因残留 Y 获权。',writes:['属性变更测试'],
    facts:{id:'正式行 ID',controls:'主窗和选择窗可编辑键及标签数组',before:'开关原码',after:'复核开关',type:'变更后类型',extended:'是否可扩展',
      allowed:'原等级或类型操作列表',observed:'实际操作列表'}
  },{id:text,controls:z.array(text),before:raw,after:raw,type:text,extended:z.boolean(),allowed:z.array(text).min(1),observed:z.array(text)},f=>{
    check(!f.controls.some(k=>/allow_extend_edit|扩展编辑/.test(k))&&f.before===f.after,'属性变更可改开关或回写了正式值');
    equal(f.observed,f.allowed,'等级或类型操作范围改变');
    if (f.type==='template') check(!f.extended,'普通模板错误授权');
  }),
  rule({
    id:'B23.drawing',title:'是否图纸空、否、是分别走原分支',rule:'D-02',actions:['x3QippJQ','aI0sWVQt'],
    writes:['准备三种文件类型的新单',submitWrite('new','发起并审批至图纸分支','fill')],
    procedure:['分别选配置空、N、Y 的类型，核主表 is_drawing、流程变量 isdrawing 和批准后的实际节点。',
      '另留初始 allow_extend_edit 原码，不把图纸默认 N 套入扩展编辑。'],
    expect:'空、N 走培训生效日期确认；Y 走图纸路径。扩展编辑初始仍为空。',
    facts:{rows:'三条 {instance,configured,saved,variable,next,initialFlag}；next 为实际节点名，结束填“结束”'}
  },{rows:z.array(z.object({instance:text,configured:raw,saved:raw,variable:raw,next:text,initialFlag:raw})).length(3)},f=>{
    unique(f.rows.map(r=>r.instance),'图纸对照实例');
    for (const prior of [null,'N','Y']) {
      const row=one(f.rows,r=>prior===null?blank(r.configured):r.configured===prior,'图纸配置 '+prior);
      const expected=prior??'N';
      check(row.saved===expected&&row.variable===expected&&row.next===(expected==='Y'?'结束':'培训生效日期确认')&&blank(row.initialFlag),'图纸默认值、流程分支或扩展编辑初值错误');
    }
  })
];
