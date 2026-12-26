import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { Entry } from '@napi-rs/keyring';
import path from 'node:path';
import { z } from 'zod';
import { AccountPolicyBlocked, accountKey, assertAccountAllowed, home, type AccountPolicy, type Settings } from './config.js';
import { Blocked, type BrowserOptions } from './types.js';

export function getCredentialsPath(): string {
  return path.resolve(
    process.env.CPMTEST_CREDENTIALS_FILE || path.join(home, 'credentials.local.json')
  );
}
export const credentialsPath = getCredentialsPath();

const fileCredential = z
  .object({
    username: z.string().min(1).max(200),
    password: z.string().min(1).max(500).optional(),
    passwordEnv: z.string().min(1).max(120).optional()
  })
  .strict()
  .refine(r => Boolean(r.password || r.passwordEnv), '必须配置 password 或 passwordEnv');
const roleCredSchema = z.union([fileCredential, z.object({vault: z.string().min(1)}).strict()]);
const pair = z.object({username:z.string().min(1).max(200),password:z.string().min(1).max(500)}).strict();

type Scope = Pick<BrowserOptions,'baseUrl'|'roles'>;
type CredentialScope = {environment?:string; browser:Scope; automation?:AccountPolicy};

function checkRole(scope:CredentialScope,role:string) {
  const identity=scope.browser.roles[role]?.identity;
  if(identity&&accountKey(identity)!=='@login')assertAccountAllowed(scope.automation,identity,'配置的角色');
}

function checkBinding(scope:CredentialScope,role:string,username:string,group=false) {
  if(!group&&!scope.automation?.allowedAccounts?.length)return;
  const identity=scope.browser.roles[role]?.identity;
  if(identity&&accountKey(identity)!=='@login'&&accountKey(identity)!==accountKey(username))
    throw new AccountPolicyBlocked(group?'输入的用户名与所选角色组的测试账号不符':'凭据账号与测试角色不一致，请本人重新登记');
}

function target(environment:string, browser:Scope, role:string) {
  if (!Object.hasOwn(browser.roles, role)) throw new Blocked('未配置该测试角色');
  return ['GxpCpmTest', environment, new URL(browser.baseUrl).origin, role, browser.roles[role].account].join('/');
}

type Selection = {role?:string;roles?:string;identity?:string};

// Keep every existing role/vault target. A lane-only identity can be registered
// without inventing a business role or storing its username in the index.
function credentialScope(scope:CredentialScope):CredentialScope{
  const lanes=scope.automation?.parallel?.lanes;
  if(!lanes?.length)return scope;
  const roles={...scope.browser.roles};
  const assigned=new Set(Object.values(roles).map(r=>accountKey(r.identity)));
  for(const lane of lanes){
    for(const [i,identity] of lane.dualSignAccounts.entries()){
      const id=accountKey(identity);
      if(assigned.has(id))continue;
      const position=id===accountKey(lane.drafter)?'drafter':id===accountKey(lane.reviewer)?'reviewer':'signer'+i;
      const name='lane.'+lane.id+'.'+position;
      if(Object.hasOwn(roles,name))throw new Blocked('并行凭据与原角色名称冲突：'+name);
      roles[name]={identity,account:name};
      assigned.add(id);
    }
  }
  return {...scope,browser:{baseUrl:scope.browser.baseUrl,roles}};
}

/** Resolve a single account group before the terminal asks for any secret. */
export function registrationRoles(config:Settings,selection:Selection) {
  const {role,roles,identity}=selection;
  if([role,roles,identity].filter(arg=>arg!==undefined).length>1)
    throw new Blocked('--role、--roles、--identity 只能指定一个');
  const configured=identity===undefined?config.browser.roles:credentialScope(config).browser.roles;
  let names:string[];
  if(identity!==undefined){
    const id=accountKey(identity);
    if(!id||id==='@login')throw new Blocked('请指定完整的测试账号 ID');
    assertAccountAllowed(config.automation,id,'待登记的');
    names=Object.keys(configured).filter(name=>accountKey(configured[name].identity)===id);
    if(!names.length)throw new Blocked('没有与指定账号绑定的测试角色');
  }else{
    names=[...new Set((roles===undefined?[role??'drafter']:roles.split(',')).map(name=>name.trim()))];
  }
  for(const name of names){
    if(!Object.hasOwn(configured,name))throw new Blocked('未配置该测试角色');
    checkRole(config,name);
  }
  if(roles!==undefined){
    const ids=new Set(names.map(name=>accountKey(configured[name].identity)));
    if(ids.size!==1||ids.has('@login'))throw new Blocked('批量登记的角色必须绑定同一明确的测试账号');
  }
  return names;
}

type Change={entry:Entry;before:string|null;after:string|null};
function writeEntry(entry:Entry,value:string|null) {
  if(value===null)entry.deleteCredential();
  else entry.setPassword(value);
}

// The exclusive staging file serializes local CLI updates. Before-images stay
// in memory only; roll back vault changes if a write or the index rename fails.
function editAccounts(file:string,edit:(cfg:CredentialsConfig,changes:Change[])=>string[]) {
  mkdirSync(path.dirname(file),{recursive:true});
  const tmp=file+'.tmp';
  let fd:number|undefined;
  try {fd=openSync(tmp,'wx',0o600)}
  catch {throw new Blocked('无法创建凭据索引，请检查目录权限或是否正在更新')}
  const changes:Change[]=[];
  let attempted=0,committed=false;
  try {
    const cfg=loadCredentials(file)??credentialsSchema.parse({});
    const roles=edit(cfg,changes);
    if(!roles.length)return roles;
    writeFileSync(fd,JSON.stringify(cfg,null,2)+'\n','utf8');
    closeSync(fd);
    fd=undefined;
    for(const {entry,after} of changes){
      attempted++;
      writeEntry(entry,after);
    }
    renameSync(tmp,file);
    committed=true;
    return roles;
  } catch(error) {
    let incomplete=false;
    for(let i=attempted-1;i>=0;i--){
      const {entry,before}=changes[i];
      try {writeEntry(entry,before)} catch {incomplete=true}
    }
    if(incomplete)throw new Blocked('凭据更新及恢复未完成，请本人核对本组角色并重新登记');
    if(error instanceof Blocked)throw error;
    throw new Blocked('无法更新系统凭据或本机索引，请检查当前用户权限');
  } finally {
    if(fd!==undefined)closeSync(fd);
    if(!committed)rmSync(tmp,{force:true});
  }
}

export function saveAccount(config:Settings,selection:string|Selection,username:string,password:string,file=getCredentialsPath()) {
  const value=pair.safeParse({username:username.trim(),password});
  if(!value.success)throw new Blocked('用户名或密码为空或过长');
  const opts=typeof selection==='string'?{role:selection}:selection;
  const roles=registrationRoles(config,opts);
  const scope=credentialScope(config);
  assertAccountAllowed(config.automation,value.data.username,'待登记的');
  checkBinding(scope,roles[0],value.data.username,opts.identity!==undefined||opts.roles!==undefined);
  const after=JSON.stringify(value.data);
  return editAccounts(file,(cfg,changes)=>{
    for(const role of roles){
      const vault=target(config.environment,scope.browser,role);
      const entry=new Entry(vault,role);
      changes.push({entry,before:entry.getPassword(),after});
      cfg.roles[role]={vault};
    }
    return roles;
  });
}

/** Match stored usernames, not today's role assignment. Excluded accounts
 * may be removed even though they can no longer be registered or resolved. */
export function removeAccount(config:Settings,{role,identity}:Pick<Selection,'role'|'identity'>,file=getCredentialsPath()) {
  if((role===undefined)===(identity===undefined))throw new Blocked('清理时必须指定 --role 或 --identity，二选一');
  const name=role?.trim(),id=identity===undefined?undefined:accountKey(identity);
  if(name!==undefined&&!Object.hasOwn(config.browser.roles,name))throw new Blocked('未配置该测试角色');
  if(id===''||id==='@login')throw new Blocked('请指定完整的测试账号 ID');
  if(!existsSync(file))return [];
  const {browser}=credentialScope(config);
  const laneOnly=Object.keys(browser.roles).find(r=>!Object.hasOwn(config.browser.roles,r)&&
    accountKey(browser.roles[r].identity)===id);
  return editAccounts(file,(cfg,changes)=>{
    const removed:string[]=[];
    for(const key of name!==undefined?[name]:laneOnly?[laneOnly]:Object.keys(config.browser.roles)){
      if(!Object.hasOwn(cfg.roles,key))continue;
      const binding=cfg.roles[key];
      if('vault' in binding){
        if(binding.vault!==target(config.environment,browser,key)){
          if(name!==undefined)throw new Blocked('凭据不属于当前环境、站点或账号目录，未清理');
          continue;
        }
        const entry=new Entry(binding.vault,key);
        const before=entry.getPassword();
        if(id!==undefined){
          const saved=before&&JSON.parse(before)?.username;
          if(typeof saved!=='string'||accountKey(saved)!==id)continue;
        }
        if(before!==null)changes.push({entry,before,after:null});
      }else if(id!==undefined&&accountKey(binding.username)!==id)continue;
      delete cfg.roles[key];
      removed.push(key);
    }
    return removed;
  });
}

const loginSelectorsSchema = z
  .object({
    usernameSelector: z
      .string()
      .min(1)
      .default("input[placeholder*='账号'],input[placeholder*='用户'],input[name='username'],input[autocomplete='username'],input[type='text']"),
    passwordSelector: z.string().min(1).default("input[type='password']"),
    submitSelector: z
      .string()
      .min(1)
      .default("button[type='submit'],input[type='submit'],button:text-matches('^\\\\s*登\\\\s*录\\\\s*$'),button:has-text('Login')"),
    captchaSelector: z
      .string()
      .min(1)
      .default("input[placeholder*='验证码'],input[name*='captcha' i],input[id*='captcha' i],img[src*='captcha' i],img[src*='verify' i]")
  })
  .strict();

export const credentialsSchema = z
  .object({
    roles: z.record(z.string().min(1), roleCredSchema).default({}),
    login: loginSelectorsSchema.default({})
  })
  .strict();

export type CredentialsConfig = z.infer<typeof credentialsSchema>;

export interface ResolvedCredential {
  username: string;
  password: string;
  selectors: z.infer<typeof loginSelectorsSchema>;
}

// Check a readable account even when the credential is incomplete. A vault
// record is inspected only after its role, account directory and origin match.
function checkSavedAccount(entry:unknown,scope:CredentialScope,role:string) {
  if(!entry||typeof entry!=='object'||'vault' in entry||!('username' in entry))return;
  const username=entry.username;
  if(typeof username==='string'&&username.trim()&&username!=='YOUR_TEST_USERNAME'){
    assertAccountAllowed(scope.automation,username,'请用允许的测试账号重新登记，当前凭据');
    checkBinding(scope,role,username);
  }
}

/** Load only from the local machine. Never return usernames or passwords through MCP. */
export function loadCredentials(file = getCredentialsPath(), role?:string, scope?:CredentialScope): CredentialsConfig | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const data=JSON.parse(readFileSync(file, 'utf8'));
    if(role&&scope)checkSavedAccount(data?.roles?.[role],scope,role);
    return credentialsSchema.parse(data);
  } catch(e) {
    if(e instanceof AccountPolicyBlocked)throw e;
    throw new Blocked(`本地凭据文件格式有误，请检查 ${file}`);
  }
}

export function resolveRoleCredential(role: string, file = getCredentialsPath(), scope?: CredentialScope): ResolvedCredential | undefined {
  if(scope)checkRole(scope,role);
  const cfg = loadCredentials(file,role,scope);
  if (!cfg) return undefined;
  // Pooling changes only the browser directory. Each vault reference is still
  // bound to the original environment, site, logical role and account directory.
  const assigned=role;
  if(!Object.hasOwn(cfg.roles,role)){
    const binding=scope?.browser.roles[role];
    if(!binding||!scope)return;
    const id=accountKey(binding.identity);
    if(!id||id==='@login')return;
    const peer=Object.keys(scope.browser.roles).find(name=>
      Object.hasOwn(cfg.roles,name)&&accountKey(scope.browser.roles[name].identity)===id);
    if(!peer)return;
    role=peer;
  }
  const entry = cfg.roles[role];
  let credential:z.infer<typeof fileCredential>;
  if ('vault' in entry) {
    if (!scope?.environment || entry.vault !== target(scope.environment,scope.browser,role)) {
      throw new Blocked('测试站点、环境或账号已变化，请本人重新登记该角色');
    }
    try {
      const saved = new Entry(entry.vault,role).getPassword();
      if(!saved)throw new Blocked('系统凭据管理器中没有该测试账号，请本人重新登记');
      const data=JSON.parse(saved);
      checkSavedAccount(data,scope,role);
      credential=pair.parse(data);
    } catch (e) {
      if(e instanceof Blocked)throw e;
      throw new Blocked('无法读取本机测试账号，请本人重新登记该角色');
    }
  } else credential=entry;
  const {username,passwordEnv}=credential;
  if(!username.trim()||username==='YOUR_TEST_USERNAME')return;
  if(scope&&role!==assigned){
    assertAccountAllowed(scope.automation,username,'共享凭据');
    checkBinding(scope,assigned,username,true);
  }
  const password = credential.password ?? (passwordEnv ? process.env[passwordEnv] : undefined);
  if (!password) {
    throw new Blocked('本机凭据缺少有效密码，请本人重新登记该角色');
  }
  if(!password.trim()||password==='YOUR_TEST_PASSWORD')return;
  return {username,password,selectors:cfg.login};
}

/** Look up only the original, site-bound role for this exact lane identity. */
export function resolveLaneCredential(role:string,identity:string,root:CredentialScope,file=getCredentialsPath()){
  const id=accountKey(identity);
  if(!id||id==='@login'||id==='yuan')throw new AccountPolicyBlocked('泳道必须绑定允许的独立测试账号');
  assertAccountAllowed(root.automation,id,'并行泳道');
  const scope=credentialScope(root);
  const {roles}=scope.browser;
  const matches=(name:string)=>Object.hasOwn(roles,name)&&accountKey(roles[name].identity)===id;
  const original=matches(role)?role:Object.keys(roles).find(matches);
  if(!original)return;
  const saved=resolveRoleCredential(original,file,scope);
  if(saved)checkBinding(scope,original,saved.username,true);
  return saved;
}

/** Check the configured identity and the saved credential with a single vault read. */
export function roleCredentialStatus(config:Settings,role:string) {
  if(!Object.hasOwn(config.browser.roles,role))return {hasCredential:false,policyBlocked:false};
  try {
    return {hasCredential:!!resolveRoleCredential(role,undefined,config),policyBlocked:false};
  } catch (e) {
    return {hasCredential:false,policyBlocked:e instanceof AccountPolicyBlocked};
  }
}

export function hasRoleCredential(config:Settings,role:string):boolean {
  return roleCredentialStatus(config,role).hasCredential;
}

export function credentialsSummary(file = getCredentialsPath()) {
  if (!existsSync(file)) {
    return { configured: false, path: file, roles: [] as string[] };
  }
  try {
    const cfg = loadCredentials(file);
    const roles = Object.entries(cfg?.roles ?? {}).filter(([,v]) => 'vault' in v ||
      (v.username !== 'YOUR_TEST_USERNAME' && v.password !== 'YOUR_TEST_PASSWORD')).map(([key])=>key);
    return {
      configured: roles.length > 0,
      path: file,
      roles
    };
  } catch {
    return { configured: false, path: file, roles: [] as string[], invalid: true };
  }
}

export function initCredentialsTemplate(file = getCredentialsPath()) {
  mkdirSync(path.dirname(file), { recursive: true });
  const template = {
    roles: {
      drafter: {
        username: 'YOUR_TEST_USERNAME',
        password: 'YOUR_TEST_PASSWORD'
      }
    },
    login: loginSelectorsSchema.parse({})
  };
  writeFileSync(file, JSON.stringify(template, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return { path: file, created: true };
}
