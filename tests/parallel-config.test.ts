import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { allowsSelfReview, laneConfig, lanesFor, loadConfig, root } from '../src/config.js';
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

it.each([
  {maxConcurrency:0},{maxConcurrency:5},{maxConcurrency:1.5},
  {lanes:[first,{...second,id:'w1'}]},
  {lanes:[first,{...second,prefix:first.prefix}]},
  {lanes:[first,{...second,dualSignAccounts:[...second.dualSignAccounts,' YUAN1 ']}]},
  {lanes:[first,{...second,dualSignAccounts:[...second.dualSignAccounts,'yuan5']}]},
  {lanes:[first,{...second,dualSignAccounts:[...second.dualSignAccounts,' yUan ']}]},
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
