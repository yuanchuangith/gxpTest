import { Blocked } from '../types.js';
import type { Branch } from './contract.js';
import { aRules } from './dms-a.js';
import { bRules } from './dms-b.js';
import { qaRules } from './dms-qa.js';
import { historyRules } from './dms-history.js';
import { dmsSteps } from './dms-steps.js';
export { a4DraftAttempt, verifyA4Receipt } from './dms-a.js';

const catalog=(draftTests:boolean)=>[...aRules(draftTests),...bRules(draftTests),...qaRules,...historyRules];
const original=new Map(catalog(true).map(item=>[item.definition.id,item]));
const direct=new Map(catalog(false).map(item=>[item.definition.id,item]));
const omitted:Record<string,string>={
  'A4.children':'两次暂存新增主单及草稿库值',
  'B5.reopen':'按主键重开修订草稿并核对回显',
  'B5.main':'修订主件暂存及重开回显',
  'B5.child':'修订拷贝行暂存及重开回显'
};

export async function dmsBranches(draftTests=false):Promise<Branch[]> {
  const dedicated:Record<string,Branch['cases']>=await dmsSteps(draftTests);
  return [...(draftTests?original:direct).values()].map(({definition})=>{
    const branch=structuredClone(definition);
    if(!draftTests&&omitted[branch.id])branch.omittedDraftChecks=[omitted[branch.id]];
    if(!draftTests&&branch.id==='B5.reopen')branch.hold='未要求草稿专项，跳过暂存、重开与草稿断言';
    else if(dedicated[branch.id])branch.cases=dedicated[branch.id];
    return branch;
  });
}

export function verifyDms(branch:Branch,facts:Record<string,unknown>):void {
  if(branch.hold)throw new Blocked(branch.hold);
  // Stored tasks predating direct launch keep their original evidence schema.
  const entry=(branch.omittedDraftChecks?direct:original).get(branch.id);
  if (!entry || entry.definition.itemId!==branch.itemId) throw new Blocked('未登记的 DMS 验收分支');
  entry.verify(facts);
}
