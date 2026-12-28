import { z } from 'zod';
import { Blocked } from '../types.js';
import { submitWrite, writePolicy, type AuthoredWrite, type Branch } from './contract.js';
import { check, equal, pair, read, rowFacts, rowGuide, sameIds, settingsGuide, text,
  verifyPagination, verifyRefresh, verifyRows } from './rms-records.js';
import { anomalies, denialModes, validation, verifyAnomaly, verifyDenial, verifyNoEdit,
  verifyPdf, verifyValidation, verifyWord } from './rms-validations.js';
export { prepareRmsWordSample, runRmsDevice, rmsDeviceGuide } from '../adapters/rms-device.js';
export { RmsUnverified } from './rms-records.js';

const apply='M7eIkGdT', group='asL9Q6vH', editor='t1XGYIgM', copy='Bk9ry46I', print='QoQK9XXr';
const seed='仅在隔离机构按本批前缀选取唯一可用生效版；无合格样本时，按已授权的新增、审批、生效路径另备测试件。未生效、无权、身份不唯一就停。';
const create='记录 → 记录申请 → 申请记录 → 记录使用申请 → 新增。填写本批申请理由，锁定新申请主键，核对明细为空。';
const select='按行 ID、编号及业务版选入，区分各行的份数、纸张、范围、页码和用途；手改前抓取复制请求及全部落行。';
const evidence='按当前机构和父单 ref_id 核对未删除的 gxp_rms_print_details、对应来源、内容标记及 gxp_rms_multiple_paper 归属。';
const edit='在记录使用申请中精确定位本批明细，点编辑（FKBjgQcl），进入 dayinshenqing_jiluwenjian，查看 fixfileinfo 齿轮菜单。';
const prepare=submitWrite('new','按需备生效样本（新增、发起及允许节点审批）','preserve');
const prepareApply='创建隔离申请并保存明细';
const controls='记录 → 记录台账 → 组合记录配置维护列表 → 新增。本批单独建组合，禁止修改共享组合。';
const copyFacts={submittedInstance:'新申请的流程实例号，未发起为 null',links:'[{id:新行ID,copyFrom:copy_from_id}]'};
const result='每个有效来源恰好一行；Y 的复制请求锁来源版、JSON 与独立副本一致，N/NULL 保留原件且无副本；打印配置与原入口逐行相符。';
const attachment='字段 {detailId,fileId,versionId,marker,fix}，fix 原样保留 JSON 或 null。';
const caseRules:Record<string,string>={
  E1:'R-02',E2:'R-01',E3:'R-03','E4.1':'R-04','E4.2':'R-05',
  'E5.1':'R-06','E5.2':'R-06','E5.3':'R-07','E6.1':'S-01','E6.2':'S-02','E6.3':'S-03',
  'E6.4':'S-04','E6.5':'S-05','E6.6':'S-06',E7:'R-08',E8:'S-07','E9.1':'B-01','E9.2':'B-02',
  'E10.1':'R-09','E10.2':'R-10'
};
function branch(itemId:string,suffix:string,title:string,actions:string[],procedure:string[],expect:string,
                writes:AuthoredWrite[],facts:Branch['facts'],extra:Partial<Branch>={}):Branch {
  return {itemId,id:itemId+'.'+suffix,title,role:'drafter',actions,rules:[caseRules[itemId]],
    procedure,expect,...writePolicy(writes),facts,...extra};
}

function applicationCases():Branch[] {
  const cases=[
    branch('E1','mixed','直接申请 Y、N、存量 NULL 混选',[apply],[
      seed,'使用专用模板记录 Y、页记录 N 和有原码列且值为 SQL NULL 的存量记录。',create,select,evidence
    ],result,[prepare,prepareApply],rowFacts),
    branch('E2','group','三态组合 G 保存及重开',[group],[
      seed,controls,'选入 Y、N、存量 NULL 各一条，设置可区分的打印配置，保存；重开同一组合，核对是否出现整组开关。',evidence
    ],result+'重开不丢行，不新增整组开关。',[prepare,'创建测试组合、保存及重开'],{
      ...rowFacts,reopened:'同一组合重开后逐行数组，结构同 rows',groupSwitches:'整组扩展编辑开关名称数组，无则 []'
    }),
    branch('E3','apply','从 G 转申请，验证第二代副本',[group,apply],[
      seed,'复用本批已核实的三态组合，或在组合维护新建并保存重开；锁定每个成员 ID、组合版本及 DMS 原件。',create,
      '选择组合记录，按组合名称及 ID 唯一选入，不插入组合标题。',select,evidence
    ],result+'Y 再复制，不能复用组合副本或原件。',[prepare,'按需保存三态测试组合',prepareApply],{
      ...rowFacts,originals:'[{id:组合成员ID,fileId:原件ID,versionId:原版本ID}]'
    }),
    branch('E4.1','copy','原实例 844613 混合复制，只复制不发起',[copy,apply],[
      '844613 的原申请人是 yuan。若策略排除原申请人或原账号不可见，保留 ISS-4EE75AD9 并停止，不切换账号、不改归属、不替单。仅在原申请人获准且已登录时，从「记录 → 记录申请 → 申请记录」核对已完成及三条可见明细。',
      '按原行 ID 选中 Y/N/NULL 三条，点击一次复制。检查新申请及每行复制请求、copy_from_id 和多纸张；保留结果，禁止发起。',evidence
    ],result+'复制源为原申请已保存版本，原单不变。',['仅复制到新申请'],{
      ...rowFacts,...copyFacts,instance:'原实例号字符串',account:'当次登录账号',originalId:'原申请主键',visible:'原账号列表实际可见的本单明细ID数组'
    },{original:'844613',noRetry:true})
  ];
  for (const [kind,label] of Object.entries({empty:'空选',mixed:'有效与过期/作废/废止混选',invalid:'全部不可复制',params:'原生空参数路径'})) {
    cases.push(branch('E4.2',kind,label+'复制',[copy,apply],[
      '在记录申请 → 申请记录选本机构已有样本；缺合法对照可按本批备一条，不伪造状态或参数。先记录当前目标单的明细和多纸张基线。',
      '按「'+label+'」操作一次复制，空参数只使用正常页面可达入口；重开核对新增明细和多纸张配置，无对应样本则未验证。禁止发起。'
    ],'仅原有效项产生一份新明细；没有可复制项时提示退出，重开不残留上轮行或纸张配置。',
    ['尝试复制，不发起'],{
      selected:'[{id,status:valid/expired/void/obsolete}]，空选和空参数为 []',
      copied:'新增明细的 copy_from_id 数组',added:'新增明细 ID 数组',paperParents:'新多纸张记录的 ref_id 数组',
      message:'实际提示，无则空串',submittedInstance:'流程实例号或 null',parameter:'实际页面复制参数类型：empty 或 selected'
    }));
  }
  return cases;
}
function editCases():Branch[] {
  const cases=[
    branch('E5.1','word','Word 受限副本连续两次更新并重开',[apply,editor],[
      seed,'用本批有受限区的 Y 测试件新建申请并取得独立副本。先核发布运行版本及当前账号可编辑权限，预览另留证。',edit,
      '在实际点击前和文件更新后回写前，核对同父单明细、当前 Y、旧文件版本及有效编辑权。按平台实际拉起的在线或桌面编辑器连续两轮，等页数回调后恢复打印范围并保存。',evidence
    ],'只修改本行开放区；两个新版本逐次推进，JSON、重开内容及页数一致，DMS 原件和锁定区不变。',
    [prepare,prepareApply,'仅编辑本任务 Word 独立副本并连存两次'],{
      editor:'平台真实拉起的编辑器：online 或 desktop',
      onlineUpdates:'在线模式逐次记录 [{origin:编辑器来源仅协议和域名,entry:extendEdit,account,detailId,fileId,previousVersion,callbackVersion,saveId,callbackId,before:编辑前标记,after:重开标记,lockedBefore,lockedAfter,lockedAttempt:尝试值,denial:受限反馈或只读状态}]；桌面模式填 []。不得填完整链接、令牌或编辑会话。',
      account:'实际登录账号',initial:'打开前的独立副本。'+attachment,
      source:'DMS 原件 {fileId,versionId,marker}',sourceAfter:'两次更新后同一原件，结构同 source',
      stages:'[{phase:init/click1/callback1/click2/callback2,detailId,fileId,versionId:回写前已保存版本,account,flag,mode:edit}]',
      updates:'两次更新各自保存后按序回读的数组，结构同 initial，另填 totalPages、pageCount 两个正整数',
      reopened:'重开后本行，结构同 updates 的一项'
    },{noRetry:true})
  ];
  for (const [kind,label] of Object.entries(denialModes)) {
    const ordinary=['n','legacy'].includes(kind);
    const revoke=kind.startsWith('revoked');
    const action=kind==='print'?print:kind==='combination'?group:apply;
    const steps=[
      ordinary?'选已有'+(kind==='n'?' N ':' SQL NULL ')+'明细，核对原码列实际存在。':
        '用本批 Y 独立副本及原有测试账号/自然到期条件，不改后台权限，其他用户的单据不可借用。',
      '从「'+label+'」实际入口打开子页，核对账号、入口操作、明细主键、原码和版本；只读/无权时查看菜单，不主动调用隐藏操作。',
      ordinary?'确认无扩展编辑后，填普通打印信息保存，重开核原件。':
        revoke?'只用获授权的定时失权样本。在指定时点实测权限失效；点击前到期应拒绝，更新后到期须拦截回写，不能伪造回调。':
          '检查扩展编辑没有开放；组合查看不应影响申请副本。退出后回读同一行。'
    ];
    cases.push(branch('E5.2',kind,label+'拒绝扩展编辑',[action,editor],steps,
      '不越权打开或回写，原文件对及属性不动。N/NULL 仍可保存普通字段。',
      ordinary?['保存普通打印字段']:revoke?['仅本批失权对照操作，禁止修改权限']:[],{
        before:'操作前。'+attachment+'另含 flag 原码',after:'操作后同结构',account:'当次账号',operation:'入口键 '+kind,
        permissions:'[{phase:init，撤权另含click，回写撤权另含callback,account,canEdit:原业务编辑权布尔值}]',
        controls:'失权时可见的文件操作名数组',dispatched:'实际派发的扩展操作名数组，如 extendEdit、writeBack',
        ordinary:'普通打印字段保存提示数组，不涉及填 []'
      },{role:kind==='readOnly'?'readOnly':kind==='unauthorized'?'unauthorized':'drafter',
        ...!ordinary&&!revoke?{observationOnly:true}:{}}));
  }
  for (const [kind,label] of Object.entries(anomalies)) {
    cases.push(branch('E5.3',kind,label+'时的关联保护',[apply,editor],[
      '只取已有且获准检查的「'+label+'」样本，缺样本则未验证；不改库、不造伪造输入。',
      '记录源响应列和本行原值。经对应页面触发加载或关联验证，不确认保存，识别跳过、拒绝、退出及任何错误回写。'
    ],'不猜最新版、不降级、不复用上行副本，不开放扩展。没有页数按原规则退出。',[],{
      detailId:'异常行 ID',raw:'实际 {fileId,versionId,fix,flag}，按缺陷另带 sourceCount、columns、copySucceeded 或 totalPages。缺原码列时省略 flag 并提供原响应列清单',
      affected:'任何产生复制、降级或保存的目标 ID 数组',buttons:'可见操作名数组',outcome:'实际页面分支 blocked/skipped/exit'
    }));
  }
  return cases;
}

function savingCases():Branch[] {
  const cases=[
    branch('E6.1','save','未编辑副本和普通记录的主子保存',[apply,editor],[
      seed,create,'分别用 Y 0.1 不开子页直接保存、打开子页不编辑后保存，以及已编辑 Y、N 无 JSON 两个对照。填齐一般字段，按合法路径保存主表。',
      '列表重开核对行与文件对和版本，未编辑组不得打开 Word。'
    ],'0.1 副本无需强制更新，已编辑 Y 和 N 正常保存，原文件版本保持。',[prepare,prepareApply,'保存独立申请主表'],{
      trials:'[{path:direct/dialog/edited/plain,before,after,receipts:实际主子保存回执类型数组 main/detail,editorOpens:次数}]。before/after '+attachment+'另含 mode:N/Y0/Y1、flag、parentId、documentVersion(如0.1)'
    })
  ];
  for (const rule of validation) {
    const isSubmit=rule.event==='submit'||rule.event==='main';
    const isolated=rule.id==='empty'?'一张空明细对照':'N、Y 未改版、Y 已填写三组独立样本';
    const extra:Record<string,string>={
      'E6.2':'batch:非空批号；主表无独立反例则单列阻塞，不绕过子表',
      'E6.3':'sourceId:重复行所在父单ID,batch,status:'+rule.id+',blur:失焦提示,save:保存提示',
      'E6.4':'row:当前行号,count:总行数，除空明细外必须是多行末行',
      'E6.5':'type:documentRecord/batchPackagingRecord；动态项另填 requiredField',
      'E6.6':'status,level,expectedNode:改前按矩阵预期节点,actualNode:改正后实际节点；重复理由另给 repeatId'
    };
    cases.push(branch(rule.item,rule.id,rule.title+'校验',[apply,editor],[
      seed,create,'准备'+isolated+'，用字段实际可见的记录类型，各自除目标以外全部合法。对照：'+extra[rule.item]+'。',
      '只改 '+rule.field+' 为「'+(rule.bad||'空')+'」，在 '+rule.event+' 触发，记录新提示、该单状态及实例。意外提交或回执不明立即停。',
      '拦截已证实后只恢复为「'+rule.good+'」，复测同一校验点，核回执与存值。'
    ],'非法值命中本项校验，原状态和实例不动；恢复合法值后可继续，不因副本状态变化而豁免。',[
      prepare,prepareApply,...(isSubmit?[submitWrite('recordApply','按条件发起独立测试申请并核回执','preserve')]:[])
    ],{
      trials:'数组，每项 {mode:'+(rule.id==='empty'?'empty':'N/Y0/Y1')+',flag:Y/N/null,version:文档版本,recordId:父单ID,event:'+rule.event+
        ',field:'+rule.field+',invalid,corrected,message,baseline:原状态,afterInvalid,instanceBefore,instanceAfter,correctedReceipt,correctedValue,context}。实例无值用 null，其余字段值取界面字符串；context={visible:字段可见布尔值,'+extra[rule.item]+'}'
    }));
  }
  return cases;
}

function refreshCases():Branch[] {
  const cases:Branch[]=[];
  for (const flags of ['NY','YN','YY','NN']) for (const route of ['same','other']) {
    const title=flags[0]+' → '+flags[1]+'，'+(route==='same'?'文件 ID 相同':'编号相同、文件 ID 不同');
    cases.push(branch('E7',flags+'.'+route,title,[group,apply,'h7D7rfMC','1wq5UJlC'],[
      seed,controls,'仅选原能命中的成员，按「'+title+'」建立带可识别正文标记的正式版基线；保留一张已提交的隔离申请。',
      '走独立 DMS 修订流程，按授权完成需要的审批与预览。待生效先核组合和旧申请；实际生效后锁定一次事件和关联成员的复制请求，再取组合及旧申请。',
      '从更新后组合新建一张申请，插入后先采证，不覆盖旧申请。',evidence
    ],'待生效不刷新；生效只更新原成员一次并保留配置。Y 从新正式版取得独立副本，新申请再独立复制；N 清旧 JSON 使用新原件。旧申请不变。',[
      prepare,submitWrite('recordApply','建立独立组合及已提交申请','preserve'),
      submitWrite('revision','修订、发起和允许节点审批','preserve'),'生效后另建申请并选入'
    ],{
      oldSource:'旧正式版 {code,version,type,selection,flag,fileId,versionId,marker,effectiveDate,level}',newSource:'新正式版，结构同 oldSource',
      before:'原组合成员，按结果行填写，另含 effectiveDate、level。'+rowGuide+settingsGuide,
      pending:'待生效时原组合成员，同 before',after:'生效后原组合成员，同 before',
      oldApply:'已提交申请旧行 {id,parentId,fileId,versionId,marker,version,flag}',
      pendingApply:'待生效时旧申请行，同 oldApply',afterApply:'已生效时旧申请行，同 oldApply',
      newApply:'从更新后组合插入新申请的结果行，sourceId 为成员 ID',
      event:'生效事件 {id,memberId,versionId:新正式版本ID,copyVersions:该事件此成员所有副本版本ID数组}'
    }));
  }
  return cases;
}

function printingCases():Branch[] {
  const cases:Branch[]=[];
  for (const [kind,label] of Object.entries({N:'N 原件',Y:'Y 未编辑',edited:'Y 已填写'})) {
    for (const stage of ['before','after']) {
      const suffix=kind==='N' && stage==='before'?'pdf':'pdf.'+kind+'.'+stage;
      cases.push(branch('E8',suffix,label+'，DMS 修订'+(stage==='before'?'前':'后')+'打印到 PDF',[apply,print],[
        seed,'保留可打印的已提交 '+label+' 申请，记录此申请锁定的文件对、标记、签批/变更页、水印及打印设置。'+
          (stage==='after'?'在对应 DMS 独立修订生效后按原资格核对。':'在 DMS 修订前核对。'),
        '记录 → 记录台账 → 记录打印。打印前从同一申请记录纸张与范围原码、实际配置的正文页码；按方向、份数、多纸张、签批和变更页预排输出顺序与逐页尺寸，不用输出反推。核实打印资格和预览正文；未确认 Microsoft Print to PDF 独占通道时严禁触发作业。禁止实体打印、改默认设备、自动补打和绕过预览。',
        '按设备指引取得实际业务输出和本机回执；从作业读取实打纸张、范围和正文页码，从 PDF 逐页核标记及尺寸，核对申请原关联未变化。若旧版本已禁止打印，保留限制，不以新版替代。'
      ],'只打印关联文件或对应转档。纸张和打印范围原码、正文页序、附页、水印和份数匹配打印前基线；每页纸张宽高与方向一致（各边误差不超过 1 mm），原申请不变，不新增编辑权。',[
        prepare,submitWrite('recordApply','按需准备独立可打印申请、发起与允许节点审批','preserve'),
        ...(stage==='after'?[submitWrite('revision','按需修订本批测试件、发起与允许节点审批','preserve')]:[]),
        '仅 Microsoft Print to PDF，结果限当前任务目录'
      ],{
        apply:'原申请行。'+attachment+'另带 flag、incident、revision:文档版号、stage:'+stage+'、expected:{capturedAt:打印前带时区 ISO 时间,paper:配置纸张原码,range:配置范围原码,pages:正文页码数字数组,watermark:预期水印,sheets:[{marker:预排页标记,widthMm,heightMm}]}，同设备输入。',
        after:'打印后原申请行。'+attachment,
        job:'平台打印回执 {jobId,createdAt:带时区 ISO 时间,detailId,incident,sourceId:原申请文件ID,sourceVersion:申请版本ID,printedVersion:实打版本ID,pdfVersion:对应转档ID或null,printer,paper:实打纸张原码,range:实打范围原码,pages:实际正文页码数字数组,sourcePages:含附页总输出页数,sheetMarkers:PDF 逐页标记数组,marker:输出正文标记,stage,watermark:输出水印}',
        actions:'打印入口实际开放操作名数组'
      },{noRetry:true}));
    }
  }
  cases.push(branch('E8','old','原不允许打印的旧版仍应退出',[print],[
    '在记录打印中按原申请锁定已经 obsolete 的旧版。只在已验证唯一 Microsoft Print to PDF 通道时触发原资格校验；不确认替代或补打。',
    '对照原申请文件对、状态提示和任务记录；若未阻断立即停止。'
  ],'旧版保持原限制；无输出作业，不把申请改指新版。',['只做旧版资格校验，不输出'],{
    before:'{fileId,versionId,status,incident}',after:'同一行检查后状态，结构同 before',
    jobs:'本次派发的打印作业 ID 数组',message:'原限制提示'
  },{noRetry:true}));
  return cases;
}

function otherCases():Branch[] {
  const cases:Branch[]=[];
  for (const [item,size] of [['E9.1','40'],['E9.2','41+']]) {
    cases.push(branch(item,'page','G'+size+' 逐成员分页对照',[group,apply],[
      seed,'选用本批已有或新建的 G'+size+' 组合。Y/N 使用可区分的正文与打印配置，留改前真实响应及插入来源 ID，不回滚版本、不伪造基线。',
      create,'选入组合，捕获 GyChVs12 的 pageIndex、pageSize 和实际成员 ID。分别取普通及副本插入对应的源成员 ID，按最终落行逐个比对。'+
        (size==='40'?'':'首屏内外均需 Y 和 N，41 条仅一条在外时用第二组补齐。'),evidence
    ],'查询始终是第 1 页 40 条；原可插入成员均恰好一行，配置和文件归属正确。首屏漂移单列归因未验证。',
    [prepare,'按需创建独立 G'+size+' 测试组合',prepareApply],{
      groups:'每组 {sources:全部成员,parentId:新申请ID,rows:实际结果,before,after,beforeInserted,normal,copies}。前后响应 before/after={pageIndex,pageSize,ids:首屏成员ID数组}。beforeInserted 为改前实际可插入 ID，normal、copies 为两路实际源成员ID数组。无改前证据填 before:null、beforeInserted:[]，只核本次结果，不判改前对照通过。'+rowGuide+settingsGuide
    }));
  }
  for (const [kind,label] of Object.entries({config:'组合配置',direct:'直接申请',group:'组合转申请',copy:'复制申请'})) {
    const copying=kind==='copy';
    const actions=copying?[copy,apply]:kind==='config'?[group]:kind==='group'?[group,apply]:[apply];
    const step=copying?'选本批已办记录，仅复制不发起。':kind==='config'?controls:create;
    const operation=copying?'记录复制结果后保留，不发起。':select;
    const writes=copying?[submitWrite('recordApply','按需备本批原申请、发起和允许节点审批','preserve'),'仅复制，不发起']:
      [prepare,kind==='config'?'保存测试组合':prepareApply];
    cases.push(branch('E10.1',kind,'Type 5 正文来源 · '+label,actions,[
      seed,'选 doc_id 可追到生效受控件、模板专用正文与受控件正文标记不同的 Y。'+label+'入口核对原版本。',step,operation,evidence
    ],'配置取受控来源，直申取模板专用正文，组合转申请及复制取原成员或原申请已保存版本；实际复制请求和正文标记一致。',writes,{
      ...rowFacts,...(copying?copyFacts:{}),docId:'模板来源 doc_id',dms:'受控件 {fileId,versionId,marker}',
      template:'模板专用正文 {fileId,versionId,marker}',origin:'原组合成员或原申请明细 {fileId,versionId,marker}，其他入口填对应来源',originKind:kind
    }));
    if (kind!=='config') cases.push(branch('E10.2',kind,'存量空值 · '+label,actions,[
      '只选可证实原始列存在而值为 SQL NULL 的存量行，不做数据迁移或人为回填。',step,operation,evidence
    ],'原件和版本不变，NULL 不回填 N，不生成副本或开放扩展编辑。',copying?writes:[prepareApply],{
      ...rowFacts,...(copying?copyFacts:{}),editButtons:'可见的扩展编辑按钮名数组'
    }));
  }
  return cases;
}

export async function rmsBranches():Promise<Branch[]> {
  return [...applicationCases(),...editCases(),...savingCases(),...refreshCases(),...printingCases(),...otherCases()];
}

export async function verifyRms(branch:Branch,facts:Record<string,unknown>,dir:string):Promise<void> {
  switch (branch.itemId) {
    case 'E1':case 'E2':case 'E3':case 'E4.1':case 'E10.1':case 'E10.2':
      return verifyRows(branch,facts);
    case 'E4.2':{
      const {selected,copied,added,paperParents,message,submittedInstance,parameter}=read(z.object({
        selected:z.array(z.object({id:text,status:z.enum(['valid','expired','void','obsolete'])})),
        copied:z.array(text),added:z.array(text),paperParents:z.array(text),message:z.string(),
        submittedInstance:text.nullable(),parameter:text
      }),facts);
      const kind=branch.id.split('.')[2];
      const expected=kind==='empty'||kind==='params'?[]:kind==='mixed'?['valid','expired','void','obsolete']:['expired','void','obsolete'];
      if (new Set(selected.map(s=>s.id)).size!==selected.length || parameter!==(kind==='params'?'empty':'selected') ||
          selected.length!==expected.length || expected.some(status=>!selected.some(row=>row.status===status)))
        throw new Blocked('未命中指定复制反例');
      sameIds(copied,selected.filter(row=>row.status==='valid').map(row=>row.id),'可复制来源');
      check(added.length===copied.length && new Set(added).size===added.length &&
        paperParents.every(id=>added.includes(id)),'残留明细或多纸张配置');
      equal(submittedInstance,null,'复制后不得发起');
      if (kind==='empty') check(message.includes('请先选择行数据'),'未提示先选择数据');
      else if (!added.length) check(!!message.trim(),'不可复制时无提示');
      return;
    }
    case 'E5.1':return verifyWord(branch,facts,dir);
    case 'E5.2':return verifyDenial(branch,facts);
    case 'E5.3':return verifyAnomaly(branch,facts);
    case 'E6.1':return verifyNoEdit(facts);
    case 'E6.2':case 'E6.3':case 'E6.4':case 'E6.5':case 'E6.6':return verifyValidation(branch,facts);
    case 'E7':return verifyRefresh(branch,facts);
    case 'E8':{
      if (branch.id!=='E8.old') return verifyPdf(branch,facts,dir);
      const row=pair.extend({status:text,incident:text});
      const {before,after,jobs,message}=read(z.object({before:row,after:row,jobs:z.array(text),message:text}),facts);
      if (before.status!=='obsolete') throw new Blocked('未命中禁止打印的旧版');
      equal(before,after,'旧版限制改写了原申请');
      equal(jobs,[],'禁止打印的旧版生成作业');
      check(/旧版|生效|状态|废止|作废|失效|不可打印|不允许打印/.test(message),'提示未命中旧版限制');
      return;
    }
    case 'E9.1':case 'E9.2':return verifyPagination(branch,facts);
    default:throw new Blocked('未定义 RMS 页面判据：'+branch.id);
  }
}
