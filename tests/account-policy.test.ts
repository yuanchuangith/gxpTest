import { expect, it } from 'vitest';
import { AccountPolicyBlocked, allowsSelfReview, assertAccountAllowed, configSchema,
  filterAllowedAccounts, isAccountAllowed } from '../src/config.js';

const parse=configSchema.shape.automation;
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
