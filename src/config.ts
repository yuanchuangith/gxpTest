import { z } from 'zod';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Blocked, browserSchema, componentSchema, key, lookSchema, uiSchema } from './types.js';

export const root = fileURLToPath(new URL('../',import.meta.url));
export const version: string = JSON.parse(readFileSync(path.join(root,'package.json'),'utf8')).version;
export const home = path.resolve(process.env.CPMTEST_HOME || path.join(
  process.env.LOCALAPPDATA || path.join(homedir(),'.local','share'),'GxpCpmTest'));
export const configPath = path.join(home,'config.json');
export const flows = ['change','new','revision'] as const;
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
  lanes:z.array(laneSchema).default([])
}).strict();
const automationSchema=z.object({
  allowSelfReview:z.boolean().optional(),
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
});
const stage = z.object({
  roles:z.array(key).min(1), preview:key.optional(), readOnly:z.array(key).default([]),
  opinion:key.optional(),
  fields:z.array(uiSchema).default([]), agree:key.default('agree'), sendBack:key.default('sendBack')
}).strict();
const route = z.object({
  nodes:z.record(z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N} _.:（）()-]+$/u)
    .refine(v=>!['__proto__','constructor','prototype'].includes(v)),stage),
  completed:z.string().min(1), active:z.array(z.string().min(1)).min(1),
  approveResult:z.string().default(''),returnResult:z.string().default(''),
  timeoutMs:z.number().int().positive().default(120000)
}).strict();
export const configSchema=z.object({
  environment:key, isolated:z.literal(true), recipients:z.array(z.string().min(1)),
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
export type AccountPolicy=Settings['automation'];
export class AccountPolicyBlocked extends Blocked {}

/** A single configured pair can fan out only when no second signer or
 * independent approver can be needed. The full pair remains one atomic lease. */
export function lanesFor(config:Settings,single=false):Lane[]{
  const parallel=config.automation?.parallel;
  if(!parallel||parallel.maxConcurrency===1)return [];
  const lanes=parallel.lanes;
  if(single&&lanes.length===1&&lanes[0].dualSignAccounts.length===2){
    return [lanes[0].drafter,lanes[0].reviewer].map((account,i)=>({
      id:'W'+(i+1),prefix:'W'+(i+1)+'-',drafter:account,reviewer:account,dualSignAccounts:[account]
    }));
  }
  return lanes;
}

/** Bind logical roles on a copy. No change to the credential index or the
 * parent configuration; a child cannot expand its own signer pool. */
export function laneConfig(config:Settings,lane:Lane):Settings{
  const cfg=structuredClone(config);
  const policy=cfg.automation!;
  for(const id of lane.dualSignAccounts)assertAccountAllowed(policy,id,'并行泳道');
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
  policy.allowedAccounts=[...lane.dualSignAccounts];
  policy.dualSignAccounts=[...lane.dualSignAccounts];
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

// Used only after matching an isolated checklist's workflow node, role and assignee.
export function allowsSelfReview(policy:Settings['automation'],identity:string) {
  return isAccountAllowed(policy,identity)&&policy?.allowSelfReview!==false&&
    (!policy?.accountId||accountKey(policy.accountId)===accountKey(identity));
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
  for(const steps of [...Object.values(config.extraFields),...Object.values(config.workflow).flatMap(route=>
    route ? Object.values(route.nodes).map(n=>n.fields) : [])])
    if(steps.some(s=>!['fill','select','assertValue','assertReadOnly'].includes(s.action)||s.write))
      throw new Blocked('补充字段仅允许填写、选择和校验');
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
