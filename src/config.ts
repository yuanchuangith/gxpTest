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
  automation:z.object({
    allowSelfReview:z.boolean().optional(),
    accountId:z.string().trim().min(1).max(100).optional(), displayName:z.string().trim().min(1).max(100).optional(),
    allowedAccounts:accountList.optional(),excludedAccounts:accountList.optional(),
    dualSignAccounts:accountList.optional()
  }).strict().optional(),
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

export function isAccountAllowed(policy:AccountPolicy,accountId:string):boolean {
  const id=accountKey(accountId);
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
  const config=configSchema.parse(JSON.parse(readFileSync(source,'utf8')));
  const b=config.browser;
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
