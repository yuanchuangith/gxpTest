import { Blocked } from '../types.js';
import type { Branch } from './contract.js';
import { aRules } from './dms-a.js';
import { bRules } from './dms-b.js';
import { qaRules } from './dms-qa.js';
import { historyRules } from './dms-history.js';
import { dmsSteps } from './dms-steps.js';
export { verifyA4Receipt } from './dms-a.js';

const catalog=[...aRules,...bRules,...qaRules,...historyRules];
const checks=new Map(catalog.map(item=>[item.definition.id,item]));

export async function dmsBranches():Promise<Branch[]> {
  const dedicated:Record<string,Branch['cases']>=await dmsSteps();
  return catalog.map(({definition})=>{
    const branch=structuredClone(definition);
    if (dedicated[branch.id]) branch.cases=dedicated[branch.id];
    return branch;
  });
}

export function verifyDms(branch:Branch,facts:Record<string,unknown>):void {
  const entry=checks.get(branch.id);
  if (!entry || entry.definition.itemId!==branch.itemId) throw new Blocked('未登记的 DMS 验收分支');
  entry.verify(facts);
}
