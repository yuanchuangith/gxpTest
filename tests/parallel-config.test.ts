import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { allowsSelfReview, approvalMember, canSelfReview, laneAllowsRole, laneConfig, lanesFor, loadConfig, maySelfReview,
  root, sampleSelfReview, selfReviewNodes } from '../src/config.js';
import { Blocked } from '../src/types.js';

const allowed=['yuan1','yuan2','yuan3','yuan4'];
const first={id:'W1',prefix:'W1-',drafter:'yuan1',reviewer:'yuan2',dualSignAccounts:allowed.slice(0,2)};
const second={id:'W2',prefix:'W2-',drafter:'yuan3',reviewer:'yuan4',dualSignAccounts:allowed.slice(2)};
const homes:string[]=[];
function config(parallel?:unknown,allowedAccounts=allowed,other:object={}){
  const dir=mkdtempSync(join(tmpdir(),'gxp-lane-'));
  homes.push(dir);vi.stubEnv('CPMTEST_HOME',dir);
  const cfg=JSON.parse(readFileSync(join(root,'config/environments.example.json'),'utf8'));
  cfg.browser.roles={drafter:{identity:'yuan1',account:'draft'},reviewer:{identity:'yuan2',account:'review'}};
  cfg.automation={accountId:'yuan1',allowedAccounts,parallel,...other};
  const file=join(dir,'config.json');
  writeFileSync(file,JSON.stringify(cfg));
  return loadConfig(file);
}
afterEach(()=>{
  vi.unstubAllEnvs();
  for(const dir of homes.splice(0))rmSync(dir,{recursive:true,force:true});
});

it('无并行配置或 maxConcurrency=1 沿用单路；两号默认分流单人、整对租用双签',()=>{
  expect(lanesFor(config(),true)).toEqual([]);
  expect(lanesFor(config({maxConcurrency:1}),true)).toEqual([]);
  const c=config({},allowed.slice(0,2));
  expect(c.automation?.parallel?.maxConcurrency).toBe(2);
  expect(lanesFor(c)).toEqual([first]);
  const lanes=lanesFor(c,true);
  expect(lanes.map(l=>[l.id,l.prefix,l.dualSignAccounts])).toEqual([['W1','W1-',['yuan1']],['W2','W2-',['yuan2']]]);
  expect(laneConfig(c,lanes[1]).browser.roles.drafter.identity).toBe('yuan2');
  expect(c.browser.roles.drafter.identity).toBe('yuan1');
});

it('四号两泳道，单独绑定角色、账号策略与双签池，父配置不变',()=>{
  const c=config({maxConcurrency:4,lanes:[first,second]});
  const snapshot=structuredClone(c);
  const [a,b]=lanesFor(c).map(l=>laneConfig(c,l));
  expect([a,b].map(l=>[l.browser.roles.drafter.identity,l.browser.roles.reviewer.identity])).toEqual([
    ['yuan1','yuan2'],['yuan3','yuan4']
  ]);
  expect(b.automation).toMatchObject({accountId:'yuan1',allowedAccounts:['yuan3','yuan4'],dualSignAccounts:['yuan3','yuan4']});
  expect(allowsSelfReview(a.automation,'yuan1')).toBe(true);
  expect(allowsSelfReview(b.automation,'yuan3')).toBe(false);
  expect(b.automation?.parallel).toBeUndefined();
  expect(c).toEqual(snapshot);
});

it('两对账号只在独立单人任务中拆成四个固定身份，保留旧双路和原凭据目录',()=>{
  const pair=config({maxConcurrency:2,lanes:[first,second]});
  expect(lanesFor(pair,true)).toEqual([first,second]);
  const c=config({maxConcurrency:4,lanes:[first,second]});
  const solo=lanesFor(c,true);
  expect(solo.map(l=>[l.id,l.prefix,l.dualSignAccounts])).toEqual([
    ['W1-A','W1-A-',['yuan1']],['W1-B','W1-B-',['yuan2']],
    ['W2-A','W2-A-',['yuan3']],['W2-B','W2-B-',['yuan4']]
  ]);
  expect(solo.map(l=>laneAllowsRole(c,l,'drafter'))).toEqual([true,false,true,false]);
  expect(solo.map(l=>laneAllowsRole(c,l,'reviewer'))).toEqual([false,true,false,true]);
  c.automation!.parallel!.singleRoles={YUAN2:['drafter'],yuan4:[]};
  expect(solo.map(l=>laneAllowsRole(c,l,'drafter'))).toEqual([false,true,false,false]);
  for(const lane of solo){
    const scoped=laneConfig(c,lane);
    expect(scoped.browser.roles.drafter).toMatchObject({account:'draft',identity:lane.drafter});
    expect(scoped.automation?.dualSignAccounts).toEqual([lane.drafter]);
    expect(allowsSelfReview(scoped.automation,lane.drafter)).toBe(false);
  }
});

it('四号示例按原策略起步，启用非空授权后起草账号、组织、角色、流程和节点逐项匹配',()=>{
  const cfg=JSON.parse(readFileSync(join(root,'config/environments.example.json'),'utf8'));
  const overlay=JSON.parse(readFileSync(join(root,'config/four-accounts.example.json'),'utf8'));
  for(const role of Object.keys(cfg.browser.roles))cfg.browser.roles[role].identity=role==='drafter'?'yuan1':'yuan2';
  cfg.workflow.change.nodes={'复核':{roles:['drafter','departmentReviewer']},'审批':{roles:['drafter']}};
  const dir=mkdtempSync(join(tmpdir(),'gxp-grants-'));
  homes.push(dir);
  const file=join(dir,'config.json');
  const read=()=>{
    writeFileSync(file,JSON.stringify({...cfg,...overlay}));
    return loadConfig(file);
  };
  const c=read();
  expect(lanesFor(c,true).every(l=>laneAllowsRole(c,l,'drafter'))).toBe(true);
  expect(allowsSelfReview(c.automation,'yuan1')).toBe(true);
  expect(allowsSelfReview(c.automation,'yuan3')).toBe(false);
  const grant={identity:'yuan3',orgId:'ORG',role:'drafter',flow:'change',node:'复核'};
  for(const invalid of [{identity:'yuan4'},{identity:'yuan'},{orgId:'@login'},{role:'qaReviewer'},{node:'不存在'}]){
    overlay.automation.selfReviewGrants=[{...grant,...invalid}];
    expect(read).toThrow();
  }
  overlay.automation.selfReviewGrants=[grant];
  const restricted=read();
  const w1=laneConfig(restricted,first);
  expect(allowsSelfReview(w1.automation,'yuan1')).toBe(false);
  expect(selfReviewNodes(w1,'drafter','yuan1','ORG')).toEqual([]);
  expect(approvalMember(w1,'drafter','yuan1',{flow:'change',node:'复核'},'ORG')).toBe('yuan2');
  overlay.automation.selfReviewGrants=[grant,{...grant,identity:'yuan1',node:'审批'}];
  const parent=read();
  const [a,b]=lanesFor(parent).map(l=>laneConfig(parent,l));
  expect(selfReviewNodes(a,'drafter','yuan1','ORG')).toEqual([{flow:'change',node:'审批'}]);
  expect(selfReviewNodes(b,'drafter','YUAN3','ORG')).toEqual([{flow:'change',node:'复核'}]);
  expect(selfReviewNodes(b,'departmentReviewer','yuan3','ORG')).toEqual([]);
  expect(selfReviewNodes(b,'drafter','yuan3','OTHER')).toEqual([]);
  expect(selfReviewNodes(b,'drafter','yuan3')).toEqual([]);
  expect(maySelfReview(b,'drafter','yuan3','change','复核')).toBe(true);
  expect(canSelfReview(b,'drafter','yuan3','revision','复核','ORG')).toBe(false);
  expect(canSelfReview(b,'drafter','yuan1','change','审批','ORG')).toBe(false);
  expect(sampleSelfReview(b,'yuan3','change')).toBe(false);
  const another={...b.automation!.selfReviewGrants![0],orgId:'OTHER',node:'审批'};
  b.automation!.selfReviewGrants!.push(another);
  expect(sampleSelfReview(b,'yuan3','change')).toBe(false);
  another.orgId='ORG';
  expect(sampleSelfReview(b,'yuan3','change')).toBe(true);
  expect(sampleSelfReview(b,'yuan3','change','@login')).toBe(false);
  expect(sampleSelfReview(b,'yuan3','change','ORG')).toBe(true);
  b.automation!.allowSelfReview=false;
  expect(selfReviewNodes(b,'drafter','yuan3','ORG')).toEqual([]);
});

it.each([
  {maxConcurrency:0},{maxConcurrency:5},{maxConcurrency:1.5},
  {lanes:[first,{...second,id:'w1'}]},
  {lanes:[first,{...second,prefix:first.prefix}]},
  {lanes:[first,{...second,dualSignAccounts:[...second.dualSignAccounts,' YUAN1 ']}]},
  {lanes:[first,{...second,dualSignAccounts:[...second.dualSignAccounts,'yuan5']}]},
  {lanes:[first,{...second,dualSignAccounts:[...second.dualSignAccounts,' yUan ']}]},
  {lanes:[first,second],singleRoles:{yuan5:['drafter']}},
  {lanes:[first,second],singleRoles:{yuan1:['undefinedRole']}},
  {lanes:[first,second],singleRoles:{yuan1:[],Yuan1:['drafter']}},
  {lanes:[{...first,reviewer:'yuan1'}]},
  {lanes:[{...first,reviewer:'@login'}]},
  {lanes:[{...first,dualSignAccounts:['yuan1','yuan3']}]}
])('loadConfig 拒绝无效泳道 %j',parallel=>{
  const load=()=>config(parallel,[...allowed,'yuan']);
  expect(load).toThrow(Blocked);
  expect(load).toThrow(/并行配置无效/);
});
it('并行池只接收明确在白名单且未排除的账号，硬超时须晚于警告',()=>{
  expect(()=>config({lanes:[first]},[])).toThrow(/allowedAccounts/);
  expect(()=>config({lanes:[first]},allowed,{excludedAccounts:['yuan2']})).toThrow(/排除/);
  expect(()=>config(undefined,allowed,{hangThresholdMs:120,hardTimeoutMs:80})).toThrow(/硬超时/);
});
