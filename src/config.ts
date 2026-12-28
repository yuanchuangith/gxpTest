import { z } from 'zod';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Blocked, browserSchema, componentSchema, flowName, key, lookSchema, uiSchema, type FlowStep, type UiStep } from './types.js';

export const root = fileURLToPath(new URL('../',import.meta.url));
export const version: string = JSON.parse(readFileSync(path.join(root,'package.json'),'utf8')).version;
export const home = path.resolve(process.env.CPMTEST_HOME || path.join(
  process.env.LOCALAPPDATA || path.join(homedir(),'.local','share'),'GxpCpmTest'));
export const configPath = path.join(home,'config.json');
export const flows = ['change','new','revision'] as const;
export const submitControls={change:'submitChange',new:'submitNew',revision:'submitRevision',
  reissue:'submitReissue',recordApply:'submitRecordApply'} as const;
export const accountKey=(id:string)=>id.trim().toLowerCase();
const accountList=z.array(z.string().trim().min(1).max(100)).transform(ids=>{
  const seen=new Set<string>();
  return ids.filter(id=>{
    const key=accountKey(id);
    if(seen.has(key))return false;
    seen.add(key);
    return true;
  });
});
const testIdentity=z.string().trim().min(1).max(100).regex(/^[\w.-]+$/).refine(id=>!id.endsWith('.'));
const laneSchema=z.object({
  id:z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/),
  prefix:z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/),
  drafter:testIdentity,reviewer:testIdentity,dualSignAccounts:z.array(testIdentity).min(2)
}).strict();
export type Lane=z.infer<typeof laneSchema>;
const parallelSchema=z.object({
  maxConcurrency:z.number().int().min(1).max(4).default(2),
  singleRoles:z.record(testIdentity,z.array(key)).optional(),
  lanes:z.array(laneSchema).default([])
}).strict();
const nodeName=z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N} _.:（）()-]+$/u)
  .refine(v=>!['__proto__','constructor','prototype'].includes(v));
const automationSchema=z.object({
  allowSelfReview:z.boolean().optional(),
  selfReviewGrants:z.array(z.object({
    identity:testIdentity,orgId:key,role:key,flow:flowName,node:nodeName
  }).strict()).optional(),
  accountId:z.string().trim().min(1).max(100).optional(), displayName:z.string().trim().min(1).max(100).optional(),
  allowedAccounts:accountList.optional(),excludedAccounts:accountList.optional(),
  dualSignAccounts:accountList.optional(),parallel:parallelSchema.optional(),
  hangThresholdMs:z.number().int().positive().optional(),hardTimeoutMs:z.number().int().positive().optional()
}).strict().superRefine((policy,ctx)=>{
  if(policy.hardTimeoutMs&&policy.hangThresholdMs&&policy.hardTimeoutMs<=policy.hangThresholdMs)
    ctx.addIssue({code:'custom',path:['hardTimeoutMs'],message:'硬超时须大于卡死预警时间'});
  const parallel=policy.parallel;
  if(!parallel)return;
  const reject=(message:string)=>ctx.addIssue({code:'custom',path:['parallel','lanes'],message});
  const allowed=policy.allowedAccounts??[];
  const permitted=allowed.filter(id=>accountKey(id)!=='yuan'&&
    !policy.excludedAccounts?.some(other=>accountKey(other)===accountKey(id)));
  if(!parallel.lanes.length&&parallel.maxConcurrency>1){
    if(permitted.length!==2)return reject('自动分路须有两个允许的独立测试账号；更多账号请明确配置 lanes');
    if(permitted.some(id=>!testIdentity.safeParse(id).success))return reject('泳道账号 ID 无效');
    parallel.lanes.push({id:'W1',prefix:'W1-',drafter:permitted[0],reviewer:permitted[1],dualSignAccounts:permitted});
  }
  const ids=new Set<string>(),prefixes=new Set<string>(),owners=new Map<string,string>();
  for(const lane of parallel.lanes){
    if(ids.has(accountKey(lane.id))||prefixes.has(accountKey(lane.prefix)))return reject('泳道 ID 或样本前缀重复：'+lane.id);
    ids.add(accountKey(lane.id));prefixes.add(accountKey(lane.prefix));
    const people=new Set(lane.dualSignAccounts.map(accountKey));
    if(accountKey(lane.drafter)===accountKey(lane.reviewer)||people.size!==lane.dualSignAccounts.length||
      !people.has(accountKey(lane.drafter))||!people.has(accountKey(lane.reviewer)))
      return reject('泳道 '+lane.id+' 需要不同的起草和复核账号，且均须在本泳道双签池内');
    for(const person of people){
      if(person==='yuan')return reject('泳道禁止使用 yuan');
      if(!permitted.some(id=>accountKey(id)===person))return reject('泳道 '+lane.id+' 存在不在 allowedAccounts 内或已被排除的账号');
      const owner=owners.get(person);
      if(owner)return reject('泳道 '+owner+' 与 '+lane.id+' 存在重叠账号');
      owners.set(person,lane.id);
    }
  }
  const declared=new Set<string>();
  for(const identity of Object.keys(parallel.singleRoles??{})){
    const id=accountKey(identity);
    if(!owners.has(id)||declared.has(id))return reject('单人角色须绑定不重复的泳道账号：'+identity);
    declared.add(id);
  }
});
const stage = z.object({
  roles:z.array(key).min(1), preview:key.optional(), readOnly:z.array(key).default([]),
  opinion:key.optional(), member:key.optional(),
  matrix:z.object({orgId:key,varName:key,controlIds:z.array(key).min(1)}).strict().optional(),
  fields:z.array(uiSchema).default([]), agree:key.default('agree'), sendBack:key.default('sendBack')
}).strict().refine(node=>!node.member||!node.matrix,'同一审批节点不能同时指定静态控件和动态矩阵');
const route = z.object({
  nodes:z.record(nodeName,stage),
  completed:z.string().min(1), active:z.array(z.string().min(1)).min(1),
  reference:z.object({recordId:key,instanceId:key}).strict().optional(),
  approveResult:z.string().default(''),returnResult:z.string().default(''),
  timeoutMs:z.number().int().positive().default(120000)
}).strict();
export const configSchema=z.object({
  environment:key, isolated:z.literal(true), recipients:z.array(z.string().min(1)),
  dashboard:z.object({port:z.number().int().min(1024).max(65535).optional()}).strict().optional(),
  browser:browserSchema.omit({profileDir:true}),
  look:lookSchema, workflow:z.object({change:route,new:route,revision:route,
    reissue:route.optional(),recordApply:route.optional()}),
  automation:automationSchema.optional(),
  calibrations:z.record(key,z.object({
    projectId:key, appId:key, page:key, revision:z.string().trim().min(1), marker:key,publishedDesignId:key,
    components:z.record(key,componentSchema).optional()
  }).strict()).optional(),
  vars:z.record(key,z.string()),extraFields:z.record(key,z.array(uiSchema)).default({}),
  recipientControls:z.record(key,z.array(key).min(1)).default({}),
  navigation:z.record(key,z.array(uiSchema).min(1)).default({})
}).strict();
export type Settings=z.infer<typeof configSchema>;
// Scope is pinned at planning. Calibration and scheduling can change; only
// roles already claimed by this attempt must retain their account bindings.
export function sameExecutionSettings(a:Settings,b:Settings,roles:Iterable<string>=[]){
  if(a.environment!==b.environment||a.browser.baseUrl!==b.browser.baseUrl||
      !isDeepStrictEqual([...new Set(a.browser.allowedOrigins)].sort(),[...new Set(b.browser.allowedOrigins)].sort())||
      a.look.projectId!==b.look.projectId||a.look.appId!==b.look.appId)return false;
  for(const role of roles){
    const next=a.browser.roles[role],before=b.browser.roles[role];
    if(!next||!before||next.account!==before.account||accountKey(next.identity)!==accountKey(before.identity))return false;
  }
  return true;
}

// A replenished configuration can narrow a declared recipient list. It must
// never broaden the approved batch or turn a disjoint list into unrestricted [].
export function recipientScope(current:Settings,approved:Settings){
  const previous=approved.recipients;
  const recipients=previous.length
    ?current.recipients.length?current.recipients.filter(value=>previous.includes(value)):previous
    :current.recipients;
  if(previous.length&&!recipients.length)throw new Blocked('执行环境或泳道的接收范围与原授权无交集');
  const recipientControls={...current.recipientControls};
  for(const [button,controls] of Object.entries(approved.recipientControls))
    recipientControls[button]=[...new Set([...controls,...recipientControls[button]??[]])];
  return {...current,recipients,recipientControls};
}
export type AccountPolicy=Settings['automation'];
export class AccountPolicyBlocked extends Blocked {}

export function parallelWarning(config:Settings){
  const parallel=config.automation?.parallel;
  if(parallel?.maxConcurrency===1&&parallel.lanes.length>=2)
    return '已配置 '+parallel.lanes.length+' 条泳道，但 maxConcurrency: 1 限制为单路串行';
}

/** Keep paired leases intact for signing and review. Only independent work
 * can select a solo lease; retain the original two-account lane IDs. */
export function lanesFor(config:Settings,single=false,resuming=false):Lane[]{
  const parallel=config.automation?.parallel;
  if(!parallel||!resuming&&parallel.maxConcurrency===1)return [];
  const lanes=parallel.lanes;
  if(single){
    // Adding another pair changes the naming convention for new solo jobs.
    // Match old IDs *and* their recorded account/prefix only on resume.
    const solos=(lane:Lane,legacy:boolean)=>[lane.drafter,lane.reviewer].map((account,i)=>({
      id:legacy?'W'+(i+1):lane.id+(i?'-B':'-A'),prefix:legacy?'W'+(i+1)+'-':lane.prefix+(i?'B-':'A-'),
      drafter:account,reviewer:account,dualSignAccounts:[account]
    }));
    const pairs=lanes.filter(l=>l.dualSignAccounts.length===2);
    if(resuming)return pairs.flatMap(l=>[...solos(l,true),...solos(l,false)]);
    if(lanes.length===1&&pairs.length===1)return solos(lanes[0],true);
    if(parallel.maxConcurrency===4&&lanes.length===2&&pairs.length===2)return pairs.flatMap(l=>solos(l,false));
  }
  return lanes;
}

export function laneAllowsRole(config:Settings,lane:Lane,role:string){
  const parallel=config.automation?.parallel;
  if(!Object.hasOwn(config.browser.roles,role))return false;
  if(lane.dualSignAccounts.length!==1||!parallel)return true;
  const id=accountKey(lane.drafter);
  if(parallel.singleRoles)return Object.entries(parallel.singleRoles)
    .some(([actor,roles])=>accountKey(actor)===id&&roles.includes(role));
  if(parallel.lanes.length===1)return true;
  return parallel.lanes.some(l=>accountKey(role==='drafter'?l.drafter:l.reviewer)===id);
}

/** Bind logical roles on a copy. No change to the credential index or the
 * parent configuration; a child cannot expand its own signer pool. */
export function laneConfig(config:Settings,lane:Lane):Settings{
  const cfg=structuredClone(config);
  const policy=cfg.automation!;
  for(const id of lane.dualSignAccounts)assertAccountAllowed(policy,id,'并行泳道');
  if(lane.dualSignAccounts.length===1)policy.allowSelfReview=false;
  // Restrict accounts, not the grant list. Filtering another maker's grants
  // to [] would re-enable legacy accountId and suppress reviewer selection.
  policy.allowedAccounts=[...lane.dualSignAccounts];
  policy.dualSignAccounts=[...lane.dualSignAccounts];
  const maker=accountKey(cfg.browser.roles.drafter?.identity??'@login');
  for(const [name,binding] of Object.entries(cfg.browser.roles)){
    const before=accountKey(binding.identity);
    // Reassign the role, never the grant. A named self-reviewer is not a
    // placeholder for every other lane's drafter.
    const samePerson=maker!=='@login'&&before===maker&&allowsSelfReview(policy,lane.drafter);
    binding.identity=name==='drafter'||samePerson?lane.drafter:lane.reviewer;
    if(before!==accountKey(binding.identity))delete binding.displayName;
  }
  if(maker!==accountKey(lane.drafter))delete policy.displayName;
  delete policy.parallel;
  return cfg;
}

export function isAccountAllowed(policy:AccountPolicy,accountId:string):boolean {
  const id=accountKey(accountId);
  if(id==='yuan')return false;
  const matches=(candidate:string)=>accountKey(candidate)===id;
  if(policy?.excludedAccounts?.some(matches))return false;
  return !policy?.allowedAccounts?.length||policy.allowedAccounts.some(matches);
}

export function assertAccountAllowed(policy:AccountPolicy,accountId:string,scene='测试') {
  if(isAccountAllowed(policy,accountId))return;
  const allowed=filterAllowedAccounts(policy,policy?.allowedAccounts??[]);
  // The supplied username may come from the vault. Only display configured policy values.
  throw new AccountPolicyBlocked(scene+'账号已被策略排除'+(allowed.length?'，仅允许使用：'+allowed.join('、'):''));
}

export function filterAllowedAccounts(policy:AccountPolicy,pool:readonly string[]):string[] {
  return accountList.parse(pool).filter(id=>isAccountAllowed(policy,id));
}

export function hasSelfReviewGrants(policy:AccountPolicy):policy is NonNullable<AccountPolicy>&{
  selfReviewGrants:NonNullable<NonNullable<AccountPolicy>['selfReviewGrants']>
}{
  return !!policy?.selfReviewGrants?.length;
}

// Account eligibility alone never grants permission for a workflow node.
export function allowsSelfReview(policy:Settings['automation'],identity:string) {
  return isAccountAllowed(policy,identity)&&policy?.allowSelfReview!==false&&
    (hasSelfReviewGrants(policy)
      ?policy.selfReviewGrants.some(g=>accountKey(g.identity)===accountKey(identity))
      :!policy?.accountId||accountKey(policy.accountId)===accountKey(identity));
}

type Flow=FlowStep['flow'];
export function canSelfReview(config:Settings,role:string,identity:string,flow:Flow,node:string,orgId=config.look.orgId){
  const policy=config.automation,stages=config.workflow[flow]?.nodes;
  if(!identity||identity.startsWith('@')||!allowsSelfReview(policy,identity)||
      !stages||!Object.hasOwn(stages,node)||!stages[node].roles.includes(role))return false;
  const matrix=stages[node].matrix;
  if(matrix&&(matrix.orgId!==orgId||config.look.orgId!=='@login'&&config.look.orgId!==orgId))return false;
  if(!hasSelfReviewGrants(policy))return true;
  const binding=config.browser.roles[role]?.identity;
  return !!binding&&(binding==='@login'||accountKey(binding)===accountKey(identity))&&
    !!orgId&&!orgId.startsWith('@')&&(config.look.orgId==='@login'||orgId===config.look.orgId)&&
    policy.selfReviewGrants.some(g=>g.orgId===orgId&&
      accountKey(g.identity)===accountKey(identity)&&g.role===role&&g.flow===flow&&g.node===node);
}

// Planning has no bound organization yet. Never use this provisional check
// to select a member or process a task.
export function maySelfReview(config:Settings,role:string,identity:string,flow:Flow,node:string){
  if(config.look.orgId==='@login'&&hasSelfReviewGrants(config.automation))
    return config.automation.selfReviewGrants.some(g=>canSelfReview(config,role,identity,flow,node,g.orgId));
  if(config.look.orgId==='@login')
    return canSelfReview(config,role,identity,flow,node,config.workflow[flow]?.nodes[node]?.matrix?.orgId);
  return canSelfReview(config,role,identity,flow,node);
}

export function sampleSelfReview(config:Settings,identity:string,flow:Flow,orgId?:string){
  const policy=config.automation;
  if(!policy||policy.allowSelfReview===false)return false;
  if(!hasSelfReviewGrants(policy))return !!policy.accountId&&(identity==='@login'&&orgId===undefined||
    accountKey(policy.accountId)===accountKey(identity))&&isAccountAllowed(policy,policy.accountId);
  const nodes=Object.keys(config.workflow[flow]?.nodes??{});
  const permitted=(org:string)=>nodes.length>0&&nodes.every(node=>canSelfReview(config,'drafter',identity,flow,node,org));
  if(orgId===undefined&&config.look.orgId==='@login')return policy.selfReviewGrants.some(g=>permitted(g.orgId));
  return permitted(orgId??config.look.orgId);
}

export function selfReviewNodes(config:Settings,role:string,identity:string,orgId=config.look.orgId) {
  return Object.entries(config.workflow).flatMap(([flow,route])=>
    Object.keys(route?.nodes??{}).filter(node=>canSelfReview(config,role,identity,flow as Flow,node,orgId))
      .map(node=>({flow,node})));
}

export function approvalMember(config:Settings,role:string,identity:string,step:Pick<UiStep,'value'|'flow'|'node'>,orgId=config.look.orgId) {
  if((step.flow||step.node)&&(!step.flow||!step.node||!Object.hasOwn(config.workflow[step.flow]?.nodes??{},step.node)))
    throw new Blocked('未指定有自审授权的实际流程和节点');
  const other=step.value!==undefined&&step.value!=='@login'&&accountKey(step.value)!==accountKey(identity);
  if(!hasSelfReviewGrants(config.automation)&&step.value!==undefined&&step.value!=='@login'&&
      (!step.flow&&!step.node||other))return step.value;
  if(!step.flow||!step.node)throw new Blocked('自动选审批人须指定流程和节点');
  if(!other&&canSelfReview(config,role,identity,step.flow,step.node,orgId))return identity;
  if((other||step.value===undefined)&&role==='drafter'&&hasSelfReviewGrants(config.automation)){
    const lane=config.automation.parallel?.lanes.find(l=>accountKey(l.drafter)===accountKey(identity));
    const roles=config.workflow[step.flow]!.nodes[step.node].roles;
    const partners=roles.map(r=>config.browser.roles[r]?.identity)
      .filter(actor=>actor&&!actor.startsWith('@')&&accountKey(actor)!==accountKey(identity)&&
        (!lane||accountKey(lane.reviewer)===accountKey(actor))&&(!other||accountKey(actor)===accountKey(step.value!))&&
        isAccountAllowed(config.automation,actor));
    if(partners.length===1)return partners[0];
  }
  throw new Blocked('当前账号或角色未获该节点自审授权，请指定已获授权的审批人');
}

export function loadConfig(file=configPath) {
  const source=existsSync(file)?file:path.join(root,'config/environments.example.json');
  const result=configSchema.safeParse(JSON.parse(readFileSync(source,'utf8')));
  if(!result.success){
    if(result.error.issues.some(i=>i.path[1]==='parallel'))throw new Blocked('并行配置无效：'+checkedError(result.error));
    throw result.error;
  }
  const config=result.data;
  for(const lane of config.automation?.parallel?.lanes??[])
    for(const account of lane.dualSignAccounts)assertAccountAllowed(config.automation,account,lane.id+' 泳道');
  const b=config.browser;
  for(const roles of Object.values(config.automation?.parallel?.singleRoles??{}))
    if(roles.some(r=>!Object.hasOwn(b.roles,r)))throw new Blocked('并行配置无效：单人角色未在 browser.roles 中声明');
  const makers=config.automation?.parallel?.lanes.map(l=>l.drafter)??[];
  if(b.roles.drafter)makers.push(b.roles.drafter.identity);
  for(const grant of config.automation?.selfReviewGrants??[]){
    assertAccountAllowed(config.automation,grant.identity,'自审授权');
    if(!makers.some(id=>accountKey(id)===accountKey(grant.identity))||
        !Object.hasOwn(b.roles,grant.role)||!config.workflow[grant.flow]?.nodes[grant.node]?.roles.includes(grant.role))
      throw new Blocked('自审授权须匹配专用起草账号及已配置的角色、流程和节点');
  }
  const warn=config.automation?.hangThresholdMs??Math.max(b.timeoutMs,20000);
  if(config.automation?.hardTimeoutMs&&config.automation.hardTimeoutMs<=warn)
    throw new Blocked('硬超时须大于卡死预警时间：'+warn+' ms');
  if (!b.allowedOrigins.includes(new URL(b.baseUrl).origin)) throw new Blocked('测试站点未在允许的 Origin 中');
  for (const url of [b.baseUrl,...b.allowedOrigins,...Object.values(b.pages)]) {
    const u=new URL(url,b.baseUrl);
    if(!b.allowedOrigins.includes(u.origin)||u.username||u.password||!['http:','https:'].includes(u.protocol))
      throw new Blocked('站点、页面或协议超出测试环境');
  }
  for(const steps of Object.values(config.navigation))
    if(steps.some(s=>!['open','wait','click','assertVisible'].includes(s.action)||s.write||
      (s.action==='click'&&!['menuItem','openForm'].includes(b.components[s.component]?.kind??''))))
      throw new Blocked('导航路径只能包含已核对的打开、点击和等待操作');
  const ordinary=(s:UiStep)=>['fill','select','assertValue','assertReadOnly'].includes(s.action)&&!s.write;
  for(const route of Object.values(config.workflow))
    if(route&&Object.values(route.nodes).some(n=>!n.fields.every(ordinary)))
      throw new Blocked('补充字段仅允许填写、选择和校验');
  for(const [button,steps] of Object.entries(config.extraFields))for(const s of steps){
    if(ordinary(s))continue;
    const nodes=s.flow&&config.workflow[s.flow]?.nodes;
    if(s.write||s.action!=='selectMember'||!s.flow||button!==submitControls[s.flow]||!nodes||!s.node||
        !Object.hasOwn(nodes,s.node)||nodes[s.node].member&&nodes[s.node].member!==s.component)
      throw new Blocked('补充字段仅允许填写、选择和校验；审批选人须对应已授权的提交按钮、流程和节点');
  }
  for (const [name,r] of Object.entries(b.roles))
    if(!/^[a-zA-Z0-9_-]+$/.test(r.account)) throw new Blocked('账号配置无效：'+name);
  if(!/^[a-zA-Z0-9_-]+$/.test(config.environment)) throw new Blocked('环境标识无效');
  config.look.root=path.resolve(root, config.look.root);
  b.fixtureDir=path.resolve(root,b.fixtureDir);
  return config;
}
export function profileDir(config:Settings){
  return path.join(home,'profiles',config.environment,new URL(config.browser.baseUrl).hostname);
}
export function checkedError(e:unknown): string {
  const message=e instanceof z.ZodError? e.issues.map(i=>i.path.join('.')+' '+i.message).join('; ')
    :e instanceof Error?e.message:String(e);
  return message.replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi,'$1')
    .replace(/(cookie|password|authorization|token|密码)\s*[:=].*/gi,'$1: [已隐藏]').slice(0,650);
}
