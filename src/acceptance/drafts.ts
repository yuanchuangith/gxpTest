import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { Blocked, AssertionFailure, key } from '../types.js';
import type { Ledger } from '../importer/acceptance.js';
import type { Branch } from './contract.js';

const scalar = z.union([z.string().max(300),z.number().finite(),z.boolean(),z.null()]);
const assertion = z.discriminatedUnion('op',[
  z.object({field:key,op:z.literal('equals'),value:scalar}).strict(),
  z.object({field:key,op:z.enum(['same','different']),other:key}).strict(),
  z.object({field:key,op:z.literal('count'),value:z.number().int().min(0)}).strict()
]);
export type Assertion = z.infer<typeof assertion>;
const assertions = z.array(assertion).min(1).max(32);
const recipe = z.object({recipe:key,rule:key,assertions:assertions.optional()}).strict();

// Existing callers supplement one existing item. A new item names complete recipes,
// never page instructions, field locators, business targets, or script fragments.
export const draftSchema = z.union([
  z.object({itemId:key, recipe:key, rule:key, assertions}).strict(),
  z.object({itemId:key, compose:z.array(recipe).min(1).max(32)}).strict()
]);
export type Draft = z.infer<typeof draftSchema>;
export const draftsSchema = z.array(draftSchema).max(300);

export function checkAssertions(assertions:Assertion[], facts:Record<string,unknown>) {
  for(const a of assertions){
    if(!Object.hasOwn(facts,a.field)||('other' in a && !Object.hasOwn(facts,a.other)))
      throw new Blocked('缺少草案要求的观测值：'+a.field);
    const actual=facts[a.field];
    const ok=a.op==='count'?Array.isArray(actual)&&actual.length===a.value:
      a.op==='equals'?actual===a.value:
      isDeepStrictEqual(actual,facts[a.other])===(a.op==='same');
    if(!ok)throw new AssertionFailure('预先定义的断言未通过：'+a.field+' / '+a.op);
  }
}

type Item = Ledger['items'][number];
function sameTopic(_ledger:Ledger) {
  return true;
}

// The original inventory also has preparation and evidence-only items without a
// printed rule number. Their IDs alone must never opt a different list into writes.
const originalTitles:Record<string,string>={
  A1:'变更明细可用', A2:'新增带值', A3:'正式生效', A5:'同类对照', A6:'留存基线',
  B23:'是否图纸', 'C6.3':'已知差异留证'
};

export function sourceGap(ledger:Ledger, item:Item, branch:Branch) {
  if(!sameTopic(ledger))return '主清单或人工规则不属于记录类型及限制编辑功能';
  if(item.references.length) {
    if(!item.references.some(id=>branch.rules.includes(id)))return '主项与验收规则编号不一致';
  } else if(originalTitles[item.id]!==item.title) return '缺少与主项关联的人工规则或原始来源';
}

function assertFields(branch:Branch, tests:Assertion[]) {
  for(const a of tests) {
    if(!Object.hasOwn(branch.facts,a.field) ||
      ('other' in a && (!Object.hasOwn(branch.facts,a.other)||a.other===a.field)))
      throw new Blocked('草案引用了未知或重复的观测字段：'+a.field);
  }
}

export interface Claims {
  itemIds:string[];
  assertions:Assertion[];
  aliasAssertions:Record<string,Assertion[]>;
}

export function compileDrafts(ledger:Ledger, items:Item[], catalog:Branch[], drafts:Draft[], actions:Set<string>) {
  const byId=new Map(catalog.map(b=>[b.id,b]));
  const selected=new Map(items.map(item=>[item.id,item]));
  const originals=new Map(ledger.items.map(item=>[item.id,item]));
  const claims=new Map<string,Claims>();
  const composed=new Map<string,Branch[]>();
  function claim(branch:Branch,itemId:string,tests:Assertion[]) {
    assertFields(branch,tests);
    const entry:Claims=claims.get(branch.id)??{itemIds:[],assertions:[],aliasAssertions:{}};
    if(!entry.itemIds.includes(itemId)){
      if(itemId===branch.itemId)entry.itemIds.unshift(itemId);
      else entry.itemIds.push(itemId);
    }
    if(tests.length) {
      const target=branch.itemId===itemId ? entry.assertions : entry.aliasAssertions[itemId]??=[];
      for(const test of tests)if(!target.some(x=>isDeepStrictEqual(x,test)))target.push(test);
      if(target.length>32)throw new Blocked('单分支补充断言超过 32 条：'+branch.id);
    }
    claims.set(branch.id,entry);
  }
  for(const b of catalog)if(selected.has(b.itemId))claim(b,b.itemId,[]);
  for(const draft of drafts) {
    const item=selected.get(draft.itemId);
    if(!item || item.status==='挂起' || !sameTopic(ledger))throw new Blocked('草案主项未选定、已挂起或主题不符：'+draft.itemId);
    if(!('compose' in draft)){
      const b=byId.get(draft.recipe);
      if(!b || b.itemId!==item.id || b.hold || !ledger.rules[draft.rule] || !b.rules.includes(draft.rule) ||
          sourceGap(ledger,item,b)) throw new Blocked('草案未绑定该主项的操作及规则：'+draft.recipe);
      claim(b,item.id,draft.assertions);
      continue;
    }
    if(catalog.some(b=>b.itemId===item.id) || /^F\d/.test(item.id) || composed.has(item.id))
      throw new Blocked('组合仅允许为未登记的业务主项声明一次：'+item.id);
    const branches:Branch[]=[];
    const rules=new Set<string>();
    // A–D are DMS, E is RMS. New sections may name one domain but cannot mix both.
    let domain=/^[A-D]/.test(item.id)?'dms':item.id.startsWith('E')?'rms':undefined;
    for(const part of draft.compose){
      const b=byId.get(part.recipe);
      if(!b || b.hold || b.original || originalTitles[b.itemId] ||
          !item.references.includes(part.rule) || !b.rules.includes(part.rule) || !ledger.rules[part.rule])
        throw new Blocked('组合缺少对应人工规则，或该分支限定原主项：'+part.recipe);
      const original=originals.get(b.itemId);
      if(original && (original.status==='挂起'||sourceGap(ledger,original,b)))
        throw new Blocked('组合来源已挂起或不匹配：'+part.recipe);
      const app=b.itemId.startsWith('E')?'rms':'dms';
      if(domain && domain!==app)throw new Blocked('组合不能跨业务模块：'+item.id);
      domain=app;
      if(!b.actions.some(code=>actions.has(code)))throw new Blocked('组合缺少指定版本的关联动作：'+part.recipe);
      rules.add(part.rule);
      claim(b,item.id,part.assertions??[]);
      if(!branches.includes(b))branches.push(b);
    }
    if(item.references.some(rule=>!rules.has(rule)))throw new Blocked('组合未覆盖主项声明的全部人工规则：'+item.id);
    composed.set(item.id,branches);
  }
  return {claims,composed};
}
