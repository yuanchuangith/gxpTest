import { createHmac, randomUUID } from 'node:crypto';
import path from 'node:path';
import { accountKey, home, version, type Settings } from '../config.js';
import { breakdown } from '../acceptance/causes.js';
import type { TaskState } from '../acceptance/state.js';
import { Blocked } from '../types.js';
import type { Store } from './index.js';
import type { Issue } from './issues.js';
import type { DiagnosticScope } from './diagnostics.js';
import { observeHealth, type HealthSignal } from './health-events.js';
import { clean, isOffline, packetReference, preview, readHistory, sensitive } from './health-history.js';
import type { HealthCategory, HealthEvidence, HealthHistory, HealthItem, HealthNoteState,
  HealthSnapshot } from './health-types.js';
export type * from './health-types.js';

type Raw=Record<string,unknown>;
type OldIssue=Pick<Issue,'issueId'|'caseId'|'createdAt'|'runId'|'actual'|'role'|'step'|'actions'>;
type History={historyHome?:string;historyIssues?:OldIssue[]};
type HistoricalBranches=Map<string,Map<string,string>>;
type Fault={
  proof:HealthEvidence;packet?:string;category:HealthCategory;source:HealthItem['source'];
  recovery?:{recoveredAt:string;elapsedMs:number};
  verification?:string;attempt?:string;parent?:string;issueId?:string;checkpoint?:string;
};
type Entry=
  | {type:'fault';key:string;fault:Fault}
  | {type:'offline';key:string}
  | {type:'timeout';id:string}
  | {type:'recovered';id:string;at:string;elapsedMs:number}
  | {type:'history';id:string;record:HealthHistory;proof?:HealthEvidence;settled?:string};

const matrixLookup=(action:string,reason:string)=>action==='click:submitChange'&&
  (/本单审核矩阵(?:存在无法唯一识别的人员栏|未加载人员栏)|审批成员行缺少可核实的人员标识/.test(reason)||
   /未找到(?:本泳道完整复核账号|已加载的审批人员栏|本栏成员选择窗口|自定义成员搜索框|本栏已选成员标签|审批成员勾选框)/.test(reason));
function classify(action:string,reason:string):HealthCategory{
  if(/前置分支未通过|缺少测试角色|未授权|授权范围|无可用|缺少样本|缺.*对照|样本不足|未找到符合条件|缺少测试参数|备样额度|无权|禁止重放|回执不明|待核写入|不能切换|策略排除|仅接受单条只读/.test(reason))return 'prerequisite';
  if(/项目、页面或版本已变化|权限不足|没有权限|登录|验证码|环境不一致|需原生模式|站点.*变更|网络断开|连接失败/.test(reason))return 'environment';
  if(/业务不符合|未禁用|类型选项、名称或顺序不符|业务校验未通过|业务拒绝|校验未通过，未点击/.test(reason))return 'business';
  if(matrixLookup(action,reason))return 'skill';
  if(action==='click:submitChange'&&/未找到(?:本机构完整审批账号|审批栏完整账号)/.test(reason))return 'prerequisite';
  if(/uncaughtException|unhandledRejection|diagnostics|startServer/.test(action)||
    /Locator|locator\.|elementHandle\.|待标定入口|未找到.*(?:菜单|页面|弹窗)|浮层|导航入口|组件未定位|控件不可填写|无法验证目标|选择器|超时|步骤无进展|点击后中断|write after end|未提供有效的结构化证据|下拉.*收起|批量填写中断|未绑定当前应用和站点|未满足 assert/.test(reason))return 'skill';
  if(/列表.*0|(?:申请|流程|单据|子行|任务|在办实例|可用明细).{0,8}0|数据前置|未执行|缺少|前置|暂不执行/.test(reason))return 'prerequisite';
  return 'unknown';
}
function normalize(reason:string){
  return reason.replace(/(?:前置 )?S\d{2}(?:\.\w+)?[：:]\s*/g,'')
    .replace(/本阶段已执行，禁止重放[：:]\s*/g,'')
    .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|[\da-f]{24,}|\b(?:UAT|CPMTEST)-[\w-]+/gi,'…')
    .replace(/\b\d+\s*ms\b/gi,'…ms').replace(/y\*{3}\d+/g,'测试号').trim();
}
function add(values:string[],value?:string){
  if(value&&!values.includes(value))values.push(value);
}
function verification(scope:DiagnosticScope,salt:string){
  const h=scope.health;
  const org=h?.orgId||scope.config.look.orgId;
  if(!h?.target||!org||org.startsWith('@')||!scope.role||!scope.identity||!(h.control||h.page))return;
  const {appId,projectId}=scope.config.look;
  // A display mask is not a unique identity. Keep only a per-store private
  // pseudonym, never the full account, base URL or raw operation arguments.
  const site=new URL(scope.config.browser.baseUrl);
  return createHmac('sha384',salt).update(JSON.stringify([scope.config.environment,site.origin,site.pathname,
    projectId,appId,org,scope.role,accountKey(scope.identity),scope.action,h.page,h.control,h.target,!!h.write]))
    .digest('base64url');
}
const masked=(value:string)=>value.length>2?value[0]+'***'+value.at(-1):'***';
const field=(value:unknown)=>clean(value,128)||undefined;
const pending=(scope:DiagnosticScope)=>scope.health?.pending?.()??scope.publication?.pending()??false;
function proofFor(row:Raw,scope?:DiagnosticScope):HealthEvidence{
  const h=scope?.health;
  const action=clean(row.action,140)||'未标明操作';
  const control=field(h?.control)??action.match(/^(?:open|click|select|assert\w+|fill|capture):([\w.-]+)$/)?.[1];
  const warning=row.kind==='hang'||action.startsWith('Look:')&&row.summary==='Look 调用无进展，等待超时中止';
  return {id:randomUUID(),at:new Date(String(row.at)).toISOString(),
    kind:warning?'warning':'error',action,summary:clean(row.summary)||'操作中断',
    runId:field(row.runId),caseId:field(row.caseId),role:field(row.role),lane:field(row.lane),
    taskId:field(h?.taskId),branchId:field(h?.branchId),
    step:typeof row.step==='number'?row.step:field(row.step),
    version:field(row.version),page:field(h?.page),control,
    account:typeof row.account==='string'&&/^.\*{3}.$/.test(row.account)?row.account:undefined,
    target:field(h?.target)||[field(row.caseId),action].filter(Boolean).join(' · '),
    pending:!!scope&&pending(scope),details:[]};
}
const attempt=(p:HealthEvidence,h?:DiagnosticScope['health'])=>p.runId?
  JSON.stringify([p.runId,p.caseId,field(h?.attemptId)??p.step,p.action]):undefined;

// One-time triage of legacy QUICK records. This is review evidence, not
// proof of live success. Neither the original issue nor its state changes.
const quickReview:Record<string,string>={
  'ISS-92E729F9':'recordshengxiaojiluqingdan 已补菜单和业务地图入口，待实测原路径',
  'ISS-E78D9F1B':'“生效模板记录清单”旧名称已停用，新路径“文件 / 生效记录清单”待实测',
  'ISS-F110972C':'FileName 回读不符，缺少同一单据的字段与回读证据',
  'ISS-CCCDD73B':'.ant-modal-close 超时，缺少弹窗归属证据',
  'ISS-80E32818':'assertVisible 现要求提供 component，缺少原目标控件复验证据',
  'ISS-DCF9F96D':'行内 .anticon 超时，缺少行键及菜单归属证据',
  'ISS-EA1BCD2D':'发起流程菜单超时，缺少原页面和行级定位证据'
};

/** Append-only local journal. A business issue's FIXED state can queue
 * retries, so maintenance notes never go through the issue/command API. */
export class SkillHealth {
  private readonly items=new Map<string,HealthItem>();
  private readonly evidenceById=new Map<string,Fault>();
  private readonly groups=new Map<string,string>();
  private readonly seen=new Set<string>();
  private readonly attempts=new Set<string>();
  private readonly affected=new Map<string,Set<string>>();
  private readonly tasks=new Map<string,Map<string,Set<string>>>();
  private readonly pendingWrites=new Map<string,Map<string,string>>();
  private readonly latest=new Map<string,Fault>();
  private readonly watches=new Map<string,Fault>();
  private readonly unlisten:()=>void;
  private readonly folder:string;
  private readonly root:string;
  private readonly salt:string;
  private events=0;
  private warnings=0;
  private offline=0;
  private updated=new Date().toISOString();

  constructor(private store:Store,private config:Settings,private history:History={}){
    this.root=history.historyHome??home;
    this.folder=path.join(this.root,'reports',config.environment);
    const salt=store.find<string>('health-meta','scope-salt');
    this.salt=salt??randomUUID();
    if(!salt)store.put('health-meta','scope-salt',this.salt);
    for(const event of store.healthEvents<Entry>())this.apply(event);
    // Index existing days before the writer's first append can rotate or
    // expire them. Retention applies to the JSONL, not the repair journal.
    this.sync();
    this.unlisten=observeHealth(config.environment,event=>this.receive(event));
  }

  close(){this.unlisten()}

  private receive(signal:HealthSignal){
    if(signal.kind==='observation')this.observe(signal.entry,signal.scope);
    else if(signal.kind==='reconciled'){
      if(!signal.runId||!signal.checkpointId||!signal.receiptId)return;
      const settled=JSON.stringify([signal.runId,signal.checkpointId]);
      for(const [id,writes] of this.pendingWrites){
        if(!writes.has(settled))continue;
        const item=this.items.get(id)!;
        const outcome=signal.result==='committed'?'原写入已提交':'原写入已拦截';
        this.record({type:'history',id,settled,record:{at:new Date().toISOString(),operator:'执行器',
          note:outcome+'，回执 '+clean(signal.receiptId,128)+'。仅核销原断点，未复测',
          version,target:item.target,state:item.state,evidenceId:writes.get(settled)}});
      }
    }
    else if(signal.kind==='recovered'){
      const warning=this.watches.get(signal.id);
      if(warning?.proof.kind==='warning'&&!warning.recovery)
        this.record({type:'recovered',id:signal.id,at:new Date().toISOString(),elapsedMs:signal.elapsedMs});
    }else if(signal.kind==='timeout'){
      if(this.watches.has(signal.id))this.record({type:'timeout',id:signal.id});
    }else this.verify(signal.scope,signal.began);
  }

  private observe(row:Raw,scope?:DiagnosticScope,issueId?:string,branches?:HistoricalBranches){
    if(row.environment&&row.environment!==this.config.environment)return;
    const key=issueId?'quick:'+issueId:typeof row.eventId==='string'&&/^[\w-]{1,80}$/.test(row.eventId)?row.eventId:
      JSON.stringify([row.at,field(row.runId),field(row.caseId),typeof row.step==='number'?row.step:field(row.step),field(row.action),clean(row.summary)]);
    if(this.seen.has(key))return;
    if(isOffline(row)){this.record({type:'offline',key});return}
    const packet=packetReference(this.folder,row.path);
    if(!scope&&!packet&&typeof row.path==='string'&&/[\\/]reports[\\/]/i.test(row.path))return;
    const proof=proofFor(row,scope);
    const category=issueId?'skill':scope?.health?.category??classify(proof.action,proof.summary);
    const source=issueId?'quick':scope?'operation':row.runId?'historical':'service';
    const parts=packet?.split(path.sep);
    if(parts?.[0]==='acceptance'){
      proof.taskId??=field(parts[1]);
      // Seed diagnostics have a child batch id, not the checklist attempt
      // id. Only the exact parent directory and task ledger establish this
      // relationship; a similar branch title is not evidence.
      if(branches&&proof.taskId&&parts[2]&&!proof.branchId){
        if(!branches.has(proof.taskId)){
          const task=this.store.find<TaskState>('task',proof.taskId);
          const byAttempt=new Map<string,string>();
          if(task?.environment===this.config.environment)for(const row of task.rows)
            for(const attempt of row.attempts)byAttempt.set(attempt.id,row.id);
          branches.set(proof.taskId,byAttempt);
        }
        proof.branchId=field(branches.get(proof.taskId)?.get(parts[2]));
      }
    }
    if(issueId)proof.details.push('历史 QUICK：'+issueId+'。'+(quickReview[issueId]??'尚无可关联的实测通过证据'));
    const parent=parts?.[0]==='acceptance'?parts.slice(0,3).join('/'):proof.runId;
    const checkpoint=proof.pending&&scope?.health?.checkpointId?.();
    const fault:Fault={proof,category,source,packet,parent,issueId,attempt:attempt(proof,scope?.health),
      verification:scope&&verification(scope,this.salt),checkpoint:checkpoint?
        JSON.stringify([proof.runId,field(checkpoint)]):undefined};
    this.record({type:'fault',key,fault});
  }

  private sync(){
    const branches:HistoricalBranches=new Map();
    readHistory(this.store,this.root,row=>this.observe(row,undefined,undefined,branches));
    const legacy=this.history.historyIssues??this.store.issues<OldIssue>({caseId:'QUICK'});
    for(const issue of legacy){
      if(issue.caseId!=='QUICK'||!/^ISS-[0-9A-F]{8}$/.test(issue.issueId)||!Number.isFinite(Date.parse(issue.createdAt)))continue;
      this.observe({at:issue.createdAt,runId:issue.runId,caseId:issue.caseId,role:issue.role,
        step:issue.step,action:issue.actions?.[0]??'QUICK',summary:issue.actual},undefined,issue.issueId);
    }
  }

  private record(entry:Entry){
    this.store.put('health-event',randomUUID(),entry);
    this.apply(entry);
  }

  private apply(entry:Entry){
    this.updated=new Date().toISOString();
    if(entry.type==='history'){
      const item=this.items.get(entry.id)!;
      item.history.push(entry.record);
      item.state=entry.record.state;
      if(entry.record.appliesTo)add(item.versions,entry.record.appliesTo);
      if(entry.settled){
        const writes=this.pendingWrites.get(item.id)!;
        writes.delete(entry.settled);
        item.pending=writes.size>0;
      }
      if(entry.proof){
        const previous=this.evidenceById.get(item.evidenceId)!;
        item.evidenceId=entry.proof.id;
        this.evidenceById.set(entry.proof.id,{...previous,proof:entry.proof,packet:undefined});
        add(item.versions,entry.proof.version);
        item.pending=false;
      }
      return;
    }
    if(entry.type==='recovered'){
      const warning=this.watches.get(entry.id);
      if(warning?.proof.kind==='warning'){
        warning.recovery={recoveredAt:entry.at,elapsedMs:entry.elapsedMs};
        warning.proof.details.push('慢操作已返回，耗时 '+entry.elapsedMs+' ms。业务结果以原单回执为准。');
      }
      return;
    }
    if(entry.type==='timeout'){
      const warning=this.watches.get(entry.id);
      if(warning)this.timeout(warning);
      return;
    }
    this.seen.add(entry.key);
    if(entry.type==='offline'){this.offline++;this.events++;return}
    const fault=entry.fault;
    const {proof,parent}=fault;
    // Re-index old unclassified picker diagnostics without rewriting the
    // journal, changing an operator decision, or treating a fix as verified.
    if(fault.category==='unknown'&&matrixLookup(proof.action,proof.summary))fault.category='skill';
    if(fault.source!=='quick')this.events++;
    const last=parent&&this.latest.get(parent);
    // Earlier versions logged both the seed action and a wrapping branch
    // error under different run IDs; use the owning attempt, not the text alone.
    if(last&&/^(专用执行|准备前置数据|分支结束)$/.test(proof.action)){
      if(last.proof.kind==='warning'&&!last.recovery&&/步骤卡死超时/.test(proof.summary)){this.timeout(last);return}
      if(normalize(last.proof.summary)===normalize(proof.summary)||
        last.proof.kind==='hang'&&/步骤卡死超时/.test(proof.summary))return;
    }
    if(parent)this.latest.set(parent,fault);
    if(proof.kind==='warning'){
      this.warnings++;
      this.watches.set(entry.key,fault);
      this.evidenceById.set(proof.id,fault);
      return;
    }
    this.failure(fault);
  }

  private timeout(fault:Fault){
    if(fault.proof.kind!=='warning')return;
    this.warnings--;
    fault.proof.kind='hang';
    fault.proof.summary='步骤卡死超时：'+fault.proof.action;
    fault.category='skill';
    this.failure(fault);
  }

  private failure(fault:Fault){
    const p=fault.proof;
    const key=JSON.stringify([fault.source,fault.category,fault.verification??[p.role,p.action,p.target],
      fault.issueId,normalize(p.summary)]);
    if(fault.attempt){
      const occurrence=JSON.stringify([key,fault.attempt]);
      if(this.attempts.has(occurrence))return;
      this.attempts.add(occurrence);
    }
    let item=this.items.get(this.groups.get(key)??'');
    if(!item){
      item={id:p.id,category:fault.category,state:'OPEN',source:fault.source,summary:p.summary,action:p.action,
        count:0,firstAt:p.at,lastAt:p.at,caseIds:[],lanes:[],roles:[],accounts:[],versions:[],pages:[],
        runs:0,control:p.control,pending:false,target:p.target,evidenceId:p.id,history:[],issueId:fault.issueId};
      this.groups.set(key,item.id);
      this.items.set(item.id,item);
      this.affected.set(item.id,new Set());
      this.tasks.set(item.id,new Map());
      this.pendingWrites.set(item.id,new Map());
    }
    this.evidenceById.set(p.id,fault);
    const runs=this.affected.get(item.id)!;
    if(p.runId)runs.add(p.runId);
    item.runs=runs.size;
    const tasks=this.tasks.get(item.id)!;
    if(p.taskId){
      const branches=tasks.get(p.taskId)??new Set<string>();
      if(p.branchId)branches.add(p.branchId);
      tasks.set(p.taskId,branches);
    }
    item.tasks=tasks.size;
    item.count++;
    add(item.caseIds,p.caseId);add(item.lanes,p.lane);add(item.roles,p.role);
    add(item.accounts,p.account);add(item.versions,p.version);add(item.pages,p.page);
    if(p.pending){
      this.pendingWrites.get(item.id)!.set(fault.checkpoint??p.id,p.id);
      item.pending=true;
    }
    if(p.at<item.firstAt)item.firstAt=p.at;
    if(p.at>=item.lastAt){
      item.lastAt=p.at;
      item.evidenceId=p.id;
      if((item.state==='VERIFIED'||item.state==='FIXED')&&p.at>=item.history.at(-1)!.at)
        item.state=item.state==='VERIFIED'?'RECURRED':'REPAIR';
    }
    const note=fault.issueId?p.details[0]:p.summary;
    item.history.push({at:p.at,state:item.state,note,evidenceId:p.id,operator:'执行器',
      version:p.version??'未记录',target:p.target});
  }

  private verify(scope:DiagnosticScope,began:number){
    const h=scope.health;
    if(!h?.target||pending(scope)||h.write&&!h.verified||h.verified&&!h.verified())return;
    const receipt=h.receipt?.();
    if(h.write&&!(receipt?.businessKey?.trim()||receipt?.receiptId?.trim()))return;
    const key=verification(scope,this.salt);
    if(!key)return;
    const matches=[...this.items.values()].filter(item=>{
      const repair=item.history.at(-1)!;
      if(item.state!=='FIXED'||item.category!=='skill'||item.pending||Date.parse(repair.at)>began||
        repair.appliesTo&&repair.appliesTo!==version)return false;
      const fault=this.evidenceById.get(item.evidenceId)!;
      return fault.verification===key&&!this.affected.get(item.id)?.has(scope.runId);
    });
    // Ambiguous targets need a more specific authorized check. One successful
    // click cannot verify two unrelated mechanisms with different symptoms.
    if(matches.length!==1)return;
    const item=matches[0];
    const at=new Date().toISOString();
    const note=h.write?'同目标实测通过，已核实本次写入回执':'同目标实测通过';
    const proof=proofFor({at,version,role:scope.role,lane:scope.lane,account:masked(scope.identity!),
      caseId:scope.caseId,runId:scope.runId,step:scope.step,action:scope.action,summary:note},scope);
    proof.kind='verified';
    if(receipt?.businessKey)proof.details.push('业务键：'+clean(receipt.businessKey));
    if(receipt?.receiptId)proof.details.push('回执编号：'+clean(receipt.receiptId));
    if(receipt?.result)proof.details.push('核实结果：'+clean(receipt.result));
    this.record({type:'history',id:item.id,proof,record:{at,note,version,operator:'执行器',
      target:item.target,state:'VERIFIED',evidenceId:proof.id}});
  }

  note(id:string,state:HealthNoteState,note:string,info:{operator?:string;version?:string;verification?:string}={}):HealthItem{
    const item=this.items.get(id);
    if(!item||item.category!=='skill'||!['OPEN','REPAIR','FIXED'].includes(state)||item.state==='VERIFIED'||
      item.pending&&state==='FIXED')throw new Blocked('故障不存在、已验证或仍有待核写入');
    if(typeof note!=='string'||!note.trim()||note.trim().length>400||sensitive.test(note))
      throw new Blocked('请填写 1–400 字说明，勿包含凭据、网址或文件路径');
    const operator=info.operator?.trim()||'本机维护';
    const appliesTo=info.version?.trim(),verification=info.verification?.trim();
    const accounts=[...this.config.automation?.allowedAccounts??[],...this.config.automation?.excludedAccounts??[],
      ...Object.values(this.config.browser.roles).map(r=>r.identity)];
    if(operator==='执行器'||/^yuan\d*$/i.test(operator)||accounts.some(id=>accountKey(id)===accountKey(operator)))
      throw new Blocked('请用维护人代号，不填业务账号');
    if(operator.length>40||sensitive.test(operator)||verification&&(verification.length>240||sensitive.test(verification))||
       appliesTo&&(!/^[A-Za-z0-9_.+-]{1,64}$/.test(appliesTo)||sensitive.test(appliesTo)))
      throw new Blocked('请检查维护人、适用版本或复验步骤，不要填写敏感信息');
    this.record({type:'history',id,record:{at:new Date().toISOString(),state,version:appliesTo||version,
      ...(appliesTo?{appliesTo}:{}),operator:clean(operator,40),...(verification?{verification:clean(verification)}:{}),
      target:item.target,note:clean(note,400),evidenceId:item.evidenceId}});
    return structuredClone(item);
  }

  evidence(id:string){
    const fault=this.evidenceById.get(id);
    if(!fault)return;
    return preview(this.folder,fault.packet,fault.proof);
  }

  private totals(){
    let open=0,recurring=0;
    for(const item of this.items.values()){
      if(item.category!=='skill')continue;
      if(item.state!=='VERIFIED')open++;
      if(item.state==='RECURRED')recurring++;
    }
    return {events:this.events,offline:this.offline,warnings:this.warnings,open,recurring};
  }

  stats(){
    this.sync();
    return this.totals();
  }

  snapshot():HealthSnapshot{
    this.sync();
    const items=[...this.items.values()].sort((a,b)=>b.lastAt.localeCompare(a.lastAt));
    const blockers=new Map<string,ReturnType<typeof breakdown>['blockers']>();
    const snapshot=structuredClone(items);
    for(const item of snapshot){
      item.downstream=[];
      for(const [taskId,roots] of this.tasks.get(item.id)!){
        if(!roots.size)continue;
        if(!blockers.has(taskId)){
          const task=this.store.find<TaskState>('task',taskId);
          blockers.set(taskId,task?.environment===this.config.environment&&task.rows?breakdown(task.rows).blockers:[]);
        }
        for(const blocker of blockers.get(taskId)!)if(roots.has(blocker.id))
          for(const branch of blocker.branches)add(item.downstream,field(branch));
      }
    }
    const warnings=[...this.watches.values()].filter(w=>w.proof.kind==='warning').map(({proof,recovery})=>{
      const {id,at,action,runId,taskId,caseId,step}=proof;
      return {evidenceId:id,at,action,runId,taskId,caseId,step,...recovery};
    }).sort((a,b)=>b.at.localeCompare(a.at));
    return {updated:this.updated,environment:this.config.environment,items:snapshot,stats:this.totals(),warnings};
  }
}
