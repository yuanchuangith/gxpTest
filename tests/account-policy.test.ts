import { expect, it } from 'vitest';
import { AccountPolicyBlocked, allowsSelfReview, approvalMember, assertAccountAllowed, canSelfReview, configSchema,
  filterAllowedAccounts, isAccountAllowed, loadConfig, root, sampleSelfReview } from '../src/config.js';
import { join } from 'node:path';

const parse=configSchema.shape.automation;
it('空授权沿用账号策略，不授权其他起草人，显式关闭仍阻止选人和自审',()=>{
  const cfg=loadConfig(join(root,'config/environments.example.json'));
  cfg.browser.roles.drafter.identity='yuan1';
  cfg.automation={allowSelfReview:true,accountId:'yuan1',allowedAccounts:['yuan1','yuan3'],selfReviewGrants:[]};
  cfg.workflow.change.nodes.review={roles:['drafter'],agree:'agree',sendBack:'sendBack',fields:[],readOnly:[]};
  const pick=()=>approvalMember(cfg,'drafter','yuan1',{flow:'change',node:'review'},'O');
  expect(pick()).toBe('yuan1');
  expect(canSelfReview(cfg,'drafter','yuan1','change','review','O')).toBe(true);
  expect(canSelfReview(cfg,'drafter','yuan3','change','review','O')).toBe(false);
  expect(canSelfReview(cfg,'drafter','yuan1','change','missing','O')).toBe(false);
  expect(sampleSelfReview(cfg,'yuan1','change','O')).toBe(true);
  cfg.automation.allowSelfReview=false;
  expect(pick).toThrow('未获');
  expect(canSelfReview(cfg,'drafter','yuan1','change','review','O')).toBe(false);
  expect(sampleSelfReview(cfg,'yuan1','change','O')).toBe(false);
});
it('账号策略忽略首尾空格和大小写，精确匹配且排除优先，保留首次拼写和候选顺序',()=>{
  const policy=parse.parse({
    allowedAccounts:[' yuan1 ','Yuan1','yuan2','yUAN'],excludedAccounts:['yuan',' Yuan '],
    dualSignAccounts:['yuan',' yuan2 ','YUAN2','yuan1']
  })!;
  expect(policy.allowedAccounts).toEqual(['yuan1','yuan2','yUAN']);
  expect(policy.excludedAccounts).toEqual(['yuan']);
  expect(policy.dualSignAccounts).toEqual(['yuan','yuan2','yuan1']);
  expect(filterAllowedAccounts(policy,policy.dualSignAccounts!)).toEqual(['yuan2','yuan1']);
  expect(isAccountAllowed(policy,' YUAN1 ')).toBe(true);
  for(const id of ['yuan',' Yuan ','yuan11','xyuan1']){
    expect(isAccountAllowed(policy,id)).toBe(false);
    expect(()=>assertAccountAllowed(policy,id,'登记')).toThrow(AccountPolicyBlocked);
    expect(allowsSelfReview(policy,id)).toBe(false);
  }
  expect(()=>assertAccountAllowed(policy,'Yuan')).toThrow('仅允许使用：yuan1、yuan2');
});

it('旧配置未设名单或误放行时仍拒绝完整账号 yuan，不按前缀排除',()=>{
  for(const policy of [undefined,{}, {allowedAccounts:['yuan','yuan1','xyuan']}]) {
    expect(isAccountAllowed(policy,' YuAn ')).toBe(false);
    expect(()=>assertAccountAllowed(policy,'yuan')).toThrow(AccountPolicyBlocked);
    expect(allowsSelfReview(policy,'YUAN')).toBe(false);
    expect(filterAllowedAccounts(policy,['Yuan','yuan1','xyuan'])).toEqual(['yuan1','xyuan']);
  }
});

it('未设名单时保留其他站点账号；只设排除名单仍严格限制该账号',()=>{
  expect(isAccountAllowed(undefined,'other')).toBe(true);
  const policy={allowedAccounts:[],excludedAccounts:[' Yuan ',' Other2 ']};
  expect(filterAllowedAccounts(policy,['yuan','yuan1','other'])).toEqual(['yuan1','other']);
  expect(isAccountAllowed(policy,'YUAN')).toBe(false);
  expect(isAccountAllowed(policy,'other2')).toBe(false);
});
