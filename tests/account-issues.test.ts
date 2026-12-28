import { randomUUID } from 'node:crypto';
import { existsSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { AccountPolicyBlocked, loadConfig, root } from '../src/config.js';
import { saveAccount, registrationRoles, removeAccount, resolveRoleCredential, resolveLaneCredential, credentialsSummary, credentialReadiness, hasRoleCredential, roleCredentialStatus } from '../src/credentials.js';
import { Store } from '../src/storage/index.js';
import { IssueLog, issueCommand } from '../src/storage/issues.js';
import type { Batch } from '../src/engine/model.js';

const vault=vi.hoisted(()=>new Map<string,string>());
vi.mock('node:fs',async original=>{
  const fs=await original<typeof import('node:fs')>();
  return {...fs,renameSync:vi.fn(fs.renameSync)};
});
vi.mock('@napi-rs/keyring',()=>({
  Entry:class {
    private key:string;
    constructor(service:string,user:string){this.key=service+'|'+user}
    getPassword(){return vault.get(this.key)??null}
    setPassword(value:string){vault.set(this.key,value)}
    deleteCredential(){return vault.delete(this.key)}
  }
}));
afterEach(()=>{vi.restoreAllMocks();vault.clear();vi.unstubAllEnvs()});

// Simulate a previously registered identity without going through today's registration policy.
function legacyAccount(config:ReturnType<typeof loadConfig>,role:string,username:string,password:string){
  saveAccount(config,role,'previous-test-user',password);
  const key=[...vault.keys()].find(key=>key.endsWith('|'+role))!;
  vault.set(key,JSON.stringify({username,password}));
}

function multiRole(){
  const dir=mkdtempSync(path.join(tmpdir(),'cpm-account-group-'));
  onTestFinished(()=>rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'credentials.local.json');
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',file);
  const config=loadConfig(path.join(root,'config/environments.example.json'));
  config.environment='offline-'+randomUUID();
  config.browser.baseUrl='http://127.0.0.1:34565/';
  config.automation={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan']};
  const roles=config.browser.roles;
  for(const [role,entry] of Object.entries(roles))entry.identity=role==='drafter'?'yuan1':'yuan2';
  return {config,file,reviewers:Object.keys(roles).filter(role=>role!=='drafter')};
}

it('set-account 默认起草角色，按 ID 或逗号列表只登记同一账号，保留自定义选择器及其他角色',()=>{
  const {config,file,reviewers}=multiRole();
  const secret=randomUUID();
  writeFileSync(file,JSON.stringify({roles:{},login:{submitSelector:'#custom-login'}}));
  expect(registrationRoles(config,{})).toEqual(['drafter']);
  saveAccount(config,{},'yuan1',secret);
  expect(saveAccount(config,{identity:' Yuan2 '},'yuan2',secret)).toEqual(reviewers);
  expect(vault.size).toBe(8);
  const next=randomUUID();
  expect(saveAccount(config,{roles:' departmentReviewer,qaReviewer,qaReviewer '},'YUAN2',next))
    .toEqual(['departmentReviewer','qaReviewer']);
  const read=(role:string)=>resolveRoleCredential(role,file,config);
  expect(read('drafter')?.password===secret).toBe(true);
  expect(read('approver')?.password===secret).toBe(true);
  expect(read('departmentReviewer')?.password===next&&read('qaReviewer')?.password===next).toBe(true);
  expect(read('qaReviewer')?.selectors.submitSelector).toBe('#custom-login');
  expect(readFileSync(file,'utf8')).not.toMatch(/yuan[12]/i);
  expect(readFileSync(file,'utf8').includes(secret)||readFileSync(file,'utf8').includes(next)).toBe(false);
});

it('批量写入前校验互斥选项、完整角色组、策略和输入用户名，清理必须明确范围',()=>{
  const {config,file}=multiRole();
  const secret=randomUUID();
  for(const invalid of [{role:'drafter',identity:'yuan1'},{identity:'yuan2',roles:'qaReviewer'},
    {role:'drafter',roles:'drafter'},{roles:'drafter,qaReviewer'},{roles:'drafter,missing'},
    {roles:'qaReviewer,'},{identity:'@login'},{identity:'yuan'},{identity:'unknown'}])
    expect(()=>saveAccount(config,invalid,'yuan1',secret)).toThrow();
  expect(()=>saveAccount(config,{identity:'yuan2'},'yuan1',secret)).toThrow('角色组');
  expect(()=>saveAccount(config,{roles:'qaReviewer,approver'},'Yuan',secret)).toThrow(AccountPolicyBlocked);
  expect(()=>removeAccount(config,{})).toThrow('二选一');
  expect(()=>removeAccount(config,{role:'drafter',identity:'yuan1'})).toThrow('二选一');
  expect(()=>removeAccount(config,{role:'missing'})).toThrow('未配置');
  expect(vault.size).toBe(0);
  expect(existsSync(file)).toBe(false);
});

it('七个角色未就绪时区分缺登记、站点不符、凭据缺失和读取错误，只报告固定原因',()=>{
  const {config,file,reviewers}=multiRole();
  const secret=randomUUID();
  saveAccount(config,'drafter','yuan1',secret);
  const initial=credentialReadiness(config);
  expect(Object.keys(initial.credentialIssues)).toEqual(reviewers);
  expect(initial.credentialIssues.qaReviewer.code).toBe('NOT_REGISTERED');
  expect(initial.roles.drafter).toEqual({identity:'yuan1',hasCredential:true,policyBlocked:false});
  saveAccount(config,{identity:'yuan2'},'yuan2',secret);
  writeFileSync(file,'\uFEFF'+readFileSync(file,'utf8'));
  expect(credentialReadiness(config).credentialIssues).toEqual({});
  const key=(name:string)=>[...vault.keys()].find(key=>key.endsWith('|'+name))!;
  config.browser.roles.departmentReviewer.account='previous';
  vault.delete(key('approver'));
  vault.set(key('qaReviewer'),secret);
  vault.set(key('qaConfirm'),JSON.stringify({username:'yuan1',password:secret}));
  vault.set(key('relatedReviewer'),JSON.stringify({username:'yuan',password:secret}));
  const get=vault.get.bind(vault);
  vi.spyOn(vault,'get').mockImplementation(k=>{
    if(k.endsWith('|trainingReviewer'))throw new Error(secret);
    return get(k);
  });
  const status=credentialReadiness(config);
  expect(status.credentialIssues).toMatchObject({
    departmentReviewer:{code:'BINDING_CHANGED'},
    approver:{code:'VAULT_MISSING'},
    qaReviewer:{code:'VAULT_INVALID'},
    qaConfirm:{code:'IDENTITY_MISMATCH'},
    relatedReviewer:{code:'POLICY_BLOCKED'},
    trainingReviewer:{code:'VAULT_UNAVAILABLE'}
  });
  expect(status.roles.trainingReviewer.policyBlocked).toBe(false);
  expect(status.roles.qaConfirm.policyBlocked).toBe(true);
  expect(JSON.stringify(status).includes(secret)).toBe(false);
  writeFileSync(file,secret);
  expect(credentialReadiness(config).credentialIssues.qaReviewer.code).toBe('INDEX_INVALID');
});

it('系统凭据写入没有抛错但读回不符时撤销整组，不能报告登记成功',()=>{
  const {config,file}=multiRole();
  saveAccount(config,'drafter','yuan1',randomUUID());
  const previous=readFileSync(file,'utf8');
  const set=vault.set.bind(vault);
  vi.spyOn(vault,'set').mockImplementationOnce(set).mockImplementationOnce(()=>vault);
  expect(()=>saveAccount(config,{identity:'yuan2'},'yuan2',randomUUID())).toThrow('读回');
  expect(vault.size).toBe(1);
  expect(readFileSync(file,'utf8')===previous).toBe(true);
  expect(credentialReadiness(config).roles.drafter.hasCredential).toBe(true);
});

it('允许名单内的账号仍须匹配指定角色：登记、自检和读取采用同一规则',()=>{
  const {config,file}=multiRole();
  const secret=randomUUID();
  const denied={hasCredential:false,policyBlocked:true};
  expect(()=>saveAccount(config,'drafter','yuan2',secret)).toThrow(AccountPolicyBlocked);
  expect(vault.size).toBe(0);
  const old={...config,automation:undefined};
  saveAccount(old,'drafter','yuan2',secret);
  expect(hasRoleCredential(old,'drafter')).toBe(true);
  expect(roleCredentialStatus(config,'drafter')).toEqual(denied);
  expect(()=>resolveRoleCredential('drafter',file,config)).toThrow('重新登记');
  const web={browser:config.browser,automation:config.automation};
  expect(()=>resolveRoleCredential('drafter',file,web)).toThrow('已变化');
  writeFileSync(file,JSON.stringify({roles:{drafter:{username:' YUAN2 ',password:secret}}}));
  expect(()=>resolveRoleCredential('drafter',file,web)).toThrow(AccountPolicyBlocked);
  expect(roleCredentialStatus(config,'drafter')).toEqual(denied);
  config.browser.roles.drafter.identity='@login';
  expect(resolveRoleCredential('drafter',file,web)?.password===secret).toBe(true);
  expect(roleCredentialStatus(config,'drafter')).toEqual({hasCredential:true,policyBlocked:false});
});

it('未单独登记的逻辑角色可复用同一明确身份，原 vault 的站点、来源角色与目录必须全部匹配',()=>{
  const {config,file}=multiRole();
  const secret=randomUUID();
  const read=()=>resolveRoleCredential('qaReviewer',file,config);
  saveAccount(config,'departmentReviewer','yuan2',secret);
  expect(read()?.password===secret).toBe(true);
  expect(hasRoleCredential(config,'approver')).toBe(true);
  expect(hasRoleCredential(config,'drafter')).toBe(false);
  config.browser.roles.qaReviewer.identity='@login';
  expect(read()).toBeUndefined();
  config.browser.roles.qaReviewer.identity=' YUAN2 ';
  config.browser.roles.departmentReviewer.account='other';
  expect(read).toThrow('已变化');
  writeFileSync(file,JSON.stringify({roles:{departmentReviewer:{username:'Yuan',password:secret}}}));
  expect(read).toThrow(AccountPolicyBlocked);
  writeFileSync(file,JSON.stringify({roles:{departmentReviewer:{username:'yuan1',password:secret}}}));
  expect(read).toThrow(AccountPolicyBlocked);
  writeFileSync(file,JSON.stringify({roles:{qaReviewer:{username:'Yuan',password:secret},
    departmentReviewer:{username:'yuan2',password:secret}}}));
  expect(read).toThrow(AccountPolicyBlocked);
});

function fourAccounts(){
  const {config,file}=multiRole();
  config.automation!.allowedAccounts=['yuan1','yuan2','yuan3','yuan4'];
  config.automation!.parallel={maxConcurrency:2,lanes:[
    {id:'W1',prefix:'W1-',drafter:'yuan1',reviewer:'yuan2',dualSignAccounts:['yuan1','yuan2']},
    {id:'W2',prefix:'W2-',drafter:'yuan3',reviewer:'yuan4',dualSignAccounts:['yuan3','yuan4']}
  ]};
  return {config,file};
}

it('多账号同一次登记各自的绑定，状态含泳道专用账号且不改变八个角色',()=>{
  const {config,file}=fourAccounts();
  const secret=randomUUID(),primary=randomUUID();
  saveAccount(config,'drafter','yuan1',primary);
  const first=credentialReadiness(config);
  expect(first.accounts.yuan3).toMatchObject({hasCredential:false,issue:{code:'NOT_REGISTERED'}});
  expect(Object.keys(first.accounts)).toEqual(['yuan1','yuan2','yuan3','yuan4']);
  expect(saveAccount(config,{identities:' YUAN3 ,yuan4'},undefined,secret))
    .toEqual(['lane.W2.drafter','lane.W2.reviewer']);
  const next=credentialReadiness(config);
  expect(next.roles).toEqual(first.roles);
  expect(next.credentialIssues).toEqual(first.credentialIssues);
  expect(next.accounts.yuan3).toEqual({identity:'yuan3',roles:['lane.W2.drafter'],hasCredential:true,policyBlocked:false});
  expect(next.accounts.yuan4).toMatchObject({hasCredential:true,policyBlocked:false});
  for(const id of ['yuan3','yuan4']){
    const credential=resolveLaneCredential('drafter',id,config,file);
    expect(credential?.username===id&&credential.password===secret).toBe(true);
  }
  expect(resolveLaneCredential('drafter','yuan1',config,file)?.password===primary).toBe(true);
  const index=readFileSync(file,'utf8');
  expect(index.includes(secret)||JSON.stringify(next).includes(secret)||/yuan[1-4]/i.test(index)).toBe(false);
  expect(removeAccount(config,{identity:'yuan4'})).toEqual(['lane.W2.reviewer']);
  expect(credentialReadiness(config).accounts.yuan3.hasCredential).toBe(true);
});

it('多账号先整组校验，第二项读回失败时还原第一项的旧凭据与索引',()=>{
  const {config,file}=fourAccounts();
  for(const identities of ['yuan3','yuan3,YUAN3','yuan3,@login','yuan3,','yuan3,Yuan','yuan3,yuan5'])
    expect(()=>registrationRoles(config,{identities})).toThrow();
  expect(()=>registrationRoles(config,{identities:'yuan3,yuan4',role:'drafter'})).toThrow();
  expect(existsSync(file)).toBe(false);
  const old=randomUUID();
  saveAccount(config,{identity:'yuan3'},'yuan3',old);
  const previous=readFileSync(file,'utf8');
  const set=vault.set.bind(vault);
  vi.spyOn(vault,'set').mockImplementationOnce(set).mockImplementationOnce(()=>vault);
  expect(()=>saveAccount(config,{identities:'yuan3,yuan4'},undefined,randomUUID())).toThrow('读回');
  expect(vault.size).toBe(1);
  expect(resolveLaneCredential('drafter','yuan3',config,file)?.password===old).toBe(true);
  expect(readFileSync(file,'utf8')===previous).toBe(true);
});

it('泳道账号按原身份绑定读取；仅存在于并行配置的账号能独立登记、更新和清理',()=>{
  const {config,file}=fourAccounts();
  const primary=randomUUID(),secondary=randomUUID(),third=randomUUID(),next=randomUUID();
  saveAccount(config,'drafter','yuan1',primary);
  saveAccount(config,'qaReviewer','yuan2',secondary);
  const read=(id:string)=>resolveLaneCredential('drafter',id,config,file);
  expect(read('yuan2')?.password===secondary).toBe(true);
  expect(read('yuan3')).toBeUndefined();
  expect(()=>saveAccount(config,{identity:'yuan3'},'yuan1',third)).toThrow(AccountPolicyBlocked);
  expect(saveAccount(config,{identity:'YUAN3'},'yuan3',third)).toEqual(['lane.W2.drafter']);
  expect(read('yuan3')?.password===third).toBe(true);
  saveAccount(config,{identity:'yuan3'},'YUAN3',next);
  expect(read('yuan3')?.password===next).toBe(true);
  expect(read('yuan4')).toBeUndefined();
  expect(()=>read('Yuan')).toThrow(AccountPolicyBlocked);
  expect(readFileSync(file,'utf8')).not.toMatch(/yuan[1-4]/i);
  expect(removeAccount(config,{identity:'yuan3'})).toEqual(['lane.W2.drafter']);
  expect(read('yuan3')).toBeUndefined();
  expect(read('yuan1')?.password===primary).toBe(true);
  expect(vault.size).toBe(2);
});

it('remove-account 按实际登记的旧账号清理，允许精确删角色且不影响其他站点',()=>{
  const {config,file}=multiRole();
  const old={...config,automation:undefined};
  const secret=randomUUID();
  legacyAccount(old,'drafter','Yuan',secret);
  legacyAccount(old,'qaReviewer','yuan',secret);
  saveAccount(config,'approver','yuan2',secret);
  const origin=config.browser.baseUrl;
  config.browser.baseUrl='http://127.0.0.1:34566/';
  expect(removeAccount(config,{identity:'yuan'})).toEqual([]);
  expect(()=>removeAccount(config,{role:'drafter'})).toThrow('站点');
  expect(vault.size).toBe(3);
  config.browser.baseUrl=origin;
  expect(removeAccount(config,{identity:'yuan1'})).toEqual([]);
  expect(removeAccount(config,{identity:' yUan '})).toEqual(['drafter','qaReviewer']);
  expect(credentialsSummary(file).roles).toEqual(['approver']);
  expect(vault.size).toBe(1);
  expect(removeAccount(config,{role:'approver'})).toEqual(['approver']);
  expect(vault.size).toBe(0);
});

it('写到第二个角色时中断，恢复旧凭据、撤销新增并保留原索引',()=>{
  const {config,file}=multiRole();
  saveAccount(config,'qaReviewer','yuan2',randomUUID());
  const previous=readFileSync(file,'utf8'),snap=new Map(vault);
  const set=vault.set.bind(vault);
  vi.spyOn(vault,'set').mockImplementationOnce(set).mockImplementationOnce((key,value)=>{
    set(key,value);
    throw new Error('模拟中途写入失败');
  });
  expect(()=>saveAccount(config,{roles:'qaReviewer,approver'},'yuan2',randomUUID())).toThrow('无法更新');
  expect(vault.size===snap.size&&[...snap].every(([k,v])=>vault.get(k)===v)).toBe(true);
  expect(readFileSync(file,'utf8')===previous).toBe(true);
  expect(existsSync(file+'.tmp')).toBe(false);
});

it('索引替换失败时恢复本组已删除的所有凭据',()=>{
  const {config,file}=multiRole();
  saveAccount(config,{identity:'yuan2'},'yuan2',randomUUID());
  const previous=readFileSync(file,'utf8'),snap=new Map(vault);
  vi.mocked(renameSync).mockImplementationOnce(()=>{throw new Error('模拟索引占用')});
  expect(()=>removeAccount(config,{identity:'yuan2'})).toThrow('无法更新');
  expect(vault.size===snap.size&&[...snap].every(([k,v])=>vault.get(k)===v)).toBe(true);
  expect(readFileSync(file,'utf8')===previous).toBe(true);
  expect(existsSync(file+'.tmp')).toBe(false);
});

it('本机凭据只绑定指定开发站点和账号，配置及状态不含用户名密码',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'cpm-vault-'));
  const file=path.join(dir,'credentials.local.json');
  const config=loadConfig(path.join(root,'config/environments.example.json'));
  config.environment='offline-'+randomUUID();
  config.browser.baseUrl='http://127.0.0.1:34565/';
  const role='drafter';
  const username=randomUUID(), password=randomUUID();
  try {
    vi.stubEnv('CPMTEST_CREDENTIALS_FILE',file);
    saveAccount(config,role,username,password,file);
    expect(vault.size).toBe(1);
    expect(hasRoleCredential(config,role)).toBe(true);
    const status=credentialsSummary(file);
    expect(status.roles).toEqual([role]);
    const publicText=readFileSync(file,'utf8')+JSON.stringify(status);
    expect(publicText.includes(username)||publicText.includes(password)).toBe(false);
    const saved=resolveRoleCredential(role,file,config);
    expect(saved?.username===username && saved.password===password).toBe(true);
    config.browser.baseUrl='http://127.0.0.1:34566/';
    expect(hasRoleCredential(config,role)).toBe(false);
    expect(()=>resolveRoleCredential(role,file,config)).toThrow('已变化');
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});

it('拒绝登记禁用账号，策略更新后隔离旧凭据及禁用角色，不泄露实际用户名',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'cpm-credential-policy-'));
  const file=path.join(dir,'credentials.local.json');
  const config=loadConfig(path.join(root,'config/environments.example.json'));
  const role='drafter';
  const secret=randomUUID();
  const policy={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan']};
  const denied={hasCredential:false,policyBlocked:true};
  try {
    vi.stubEnv('CPMTEST_CREDENTIALS_FILE',file);
    config.automation=policy;
    expect(roleCredentialStatus(config,role)).toEqual({hasCredential:false,policyBlocked:false});
    for(const username of ['yuan',' Yuan ','unknown']){
      expect(()=>saveAccount(config,role,username,secret)).toThrow(AccountPolicyBlocked);
    }
    expect(vault.size).toBe(0);
    const old={...config,automation:undefined};
    expect(()=>saveAccount(old,role,'Yuan',secret)).toThrow(AccountPolicyBlocked);
    legacyAccount(old,role,'Yuan',secret);
    expect(roleCredentialStatus(old,role)).toEqual(denied);
    expect(roleCredentialStatus(config,role)).toEqual(denied);
    expect(hasRoleCredential(config,role)).toBe(false);
    const forbidden=()=>resolveRoleCredential(role,file,config);
    expect(forbidden).toThrow('重新登记');
    for(const key of vault.keys())vault.set(key,JSON.stringify({username:'yuan'}));
    expect(roleCredentialStatus(config,role)).toEqual(denied);
    saveAccount(config,role,'yuan1',secret);
    expect(roleCredentialStatus(config,role)).toEqual({hasCredential:true,policyBlocked:false});
    config.browser.roles[role].identity=' YUAN ';
    expect(roleCredentialStatus(config,role)).toEqual(denied);
    expect(forbidden).toThrow(AccountPolicyBlocked);
    config.browser.roles[role].identity='@login';
    writeFileSync(file,JSON.stringify({roles:{drafter:{username:'Yuan'}}}));
    expect(roleCredentialStatus(config,role)).toEqual(denied);
    const username=randomUUID();
    writeFileSync(file,JSON.stringify({roles:{drafter:{username,password:secret}}}));
    expect(roleCredentialStatus(config,role)).toEqual(denied);
    expect(forbidden).toThrow(AccountPolicyBlocked);
    expect(forbidden).not.toThrow(username);
    expect(forbidden).not.toThrow(secret);
    writeFileSync(file,JSON.stringify({roles:{drafter:{username:'yuan2',password:secret}}}));
    expect(hasRoleCredential(config,role)).toBe(true);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});

it('角色凭据自检仅返回可用性：缺失、损坏、占位符或空环境变量均不就绪',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'cpm-credential-status-'));
  const file=path.join(dir,'credentials.local.json');
  const config=loadConfig(path.join(root,'config/environments.example.json'));
  const name='CPMTEST_FIXTURE_'+randomUUID().replaceAll('-','');
  const available=()=>hasRoleCredential(config,'drafter');
  try {
    vi.stubEnv('CPMTEST_CREDENTIALS_FILE',file);
    expect(available()).toBe(false);
    writeFileSync(file,'{');
    expect(available()).toBe(false);
    writeFileSync(file,JSON.stringify({roles:{
      drafter:{username:randomUUID(),passwordEnv:name},
      departmentReviewer:{username:'YOUR_TEST_USERNAME',password:randomUUID()},
      qaReviewer:{username:randomUUID(),password:'YOUR_TEST_PASSWORD'}
    }}));
    expect(hasRoleCredential(config,'approver')).toBe(false);
    expect(hasRoleCredential(config,'departmentReviewer')).toBe(false);
    expect(hasRoleCredential(config,'qaReviewer')).toBe(false);
    expect(available()).toBe(false);
    vi.stubEnv(name,'YOUR_TEST_PASSWORD');
    expect(available()).toBe(false);
    vi.stubEnv(name,randomUUID());
    expect(available()).toBe(true);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});

it('固定套件异常入账、保留原判定并跨会话追加修复和复测记录',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'cpm-issue-'));
  let store=new Store(dir);
  const config=loadConfig(path.join(root,'config/environments.example.json'));
  const run={
    id:randomUUID(),batch:'offline',config,status:'BLOCKED',plan:{cases:[],suite:'smoke'},
    results:['PASSED','SKIPPED','FAILED','UNVERIFIED','BLOCKED'].map((status,i)=>({
      id:'T'+i,title:'case',status,step:i,durationMs:1,message:'测试异常 token=private'
    }))
  } as Batch;
  try {
    const log=new IssueLog(store);
    log.recordBatch(run);
    log.recordBatch(run);
    const issues=log.handle({kind:'list',runId:run.id});
    expect(issues).toHaveLength(3);
    expect(JSON.stringify(issues)).not.toContain('private');
    const issueId=run.results[2].issueId!;
    log.handle({kind:'update',issueId,state:'FIXED',note:'修正字段映射'});
    store.close();
    store=new Store(dir);
    const reopened=new IssueLog(store);
    reopened.handle({kind:'update',issueId,state:'VERIFIED',note:'独立复测通过'});
    const found=reopened.handle({kind:'list',state:'VERIFIED',caseId:'T2'});
    expect(found).toMatchObject([{issueId,outcome:'FAILED',history:[{state:'FIXED'},{state:'VERIFIED'}]}]);
  } finally {
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('旧 QUICK 和新脚本问题可追溯但默认隔离，更正分类保留原分析',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'cpm-categories-'));
  const store=new Store(dir);
  try {
    const log=new IssueLog(store);
    const issueId='ISS-AABBCCDD';
    store.put('issue',issueId,{issueId,title:'快速浏览器批量操作',caseId:'QUICK',actual:'找不到按钮',
      category:'UI_SELECTOR_OR_RENDER',state:'OPEN',history:[]});
    log.handle(issueCommand.parse({kind:'add',category:'script',title:'定位',actual:'无匹配'}));
    log.handle({kind:'add',title:'预览',actual:'Unsafe referer of requests'});
    expect(log.handle({kind:'list'})).toMatchObject([{category:'environment'}]);
    expect(log.handle({kind:'list',category:'script'})).toHaveLength(2);
    expect(log.handle({kind:'list',issueId})).toMatchObject([{defectCategory:'UI_SELECTOR_OR_RENDER'}]);
    log.handle({kind:'update',issueId,category:'business',note:'证实业务渲染异常'});
    expect(log.handle({kind:'list',category:'business',caseId:'QUICK'})).toMatchObject([
      {issueId,defectCategory:'UI_SELECTOR_OR_RENDER',history:[{category:'business'}]}
    ]);
    expect(()=>issueCommand.parse({kind:'list',category:'other'})).toThrow();
  } finally {
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
