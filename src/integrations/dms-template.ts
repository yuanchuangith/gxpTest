import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { AssertionFailure, Blocked, key } from '../types.js';
import type { DbAssertionResult } from './assert.js';
import type { Scope } from './catalog.js';
import { checkDmsAcceptance, dmsBindings } from './dms-acceptance.js';
import { value, type Records, type Values } from './records.js';

const fileCode=z.string().max(160).regex(/^UAT-[\p{L}\p{N}][\p{L}\p{N}._:/-]*$/u);
const a4={template:z.literal('dmsA4Draft'),fileCode,draftId:key,sourceDetailId:key};
export const dmsTemplate=z.union([
  z.object({...a4,stage:z.literal('bothBlank')}).strict(),
  z.object({...a4,stage:z.literal('onlySecond'),baselineId:z.string().uuid()}).strict(),
  z.object({template:z.literal('dmsB4Lineage'),fileCode}).strict(),
  z.object({template:z.literal('dmsB5Reopen'),fileCode}).strict()
]);
type Check=z.infer<typeof dmsTemplate>;
const actor=z.object({
  orgId:key.optional(),loginAccount:z.string().max(160).regex(/^[\p{L}\p{N}_][\p{L}\p{N}_.:@+-]*$/u)
}).strict();

export function isDmsTemplate(spec:{template:string}):spec is Check {
  return ['dmsA4Draft','dmsB4Lineage','dmsB5Reopen'].includes(spec.template);
}

type Baseline={scope:Scope;orgId:string;runId?:string;values:Values};

// An id refers to the actual Look result held by this client. It never encodes
// caller-provided observations and cannot be used as a UI rejection receipt.
export class DmsTemplateChecks {
  private readonly drafts=new Map<string,Baseline>();
  clear() {this.drafts.clear()}

  async verify(rows:Records,scope:Scope,orgId:string,spec:Check,vars:Values,runId?:string):Promise<DbAssertionResult> {
    const who=actor.safeParse(vars);
    if (!who.success||!key.safeParse(orgId).success||(who.data.orgId&&who.data.orgId!==orgId))
      throw new Blocked('DMS 命名断言仅接收已核实的 loginAccount 和同一机构 orgId');
    const {loginAccount}=who.data;
    const {fileCode}=spec;
    const bind=async(name:string,inputs:Values)=>{
      const result=await checkDmsAcceptance(rows,name,inputs);
      if (!result) throw new Blocked('未返回本次核验的来源绑定：'+name);
      return result;
    };
    let extracted:Values;
    if (spec.template==='dmsA4Draft') {
      const inputs={loginAccount,newRecordId:spec.draftId,a4SourceDetailId:spec.sourceDetailId};
      if (spec.stage==='bothBlank') {
        const source=await bind('dms.a4.nativeSource',inputs);
        if (source.newFileCode!==fileCode) throw new Blocked('A4 编号与本次变更明细不符');
        const draft=await bind('dms.a4.bothBlank',{...inputs,...source});
        const baselineId=randomUUID();
        if (this.drafts.size>=128) this.drafts.delete(this.drafts.keys().next().value!);
        this.drafts.set(baselineId,{scope,orgId,runId,values:{...inputs,...source,...draft}});
        extracted={baselineId,...source,...draft,newRecordId:inputs.newRecordId};
      } else {
        const prior=this.drafts.get(spec.baselineId);
        if (!prior||prior.orgId!==orgId||prior.runId!==runId||!isDeepStrictEqual(prior.scope,scope)||
            prior.values.newFileCode!==fileCode||Object.entries(inputs).some(([k,v])=>prior.values[k]!==v))
          throw new Blocked('需要同一执行器、任务、项目、账号、机构和原草稿的双空核验回执');
        await checkDmsAcceptance(rows,'dms.a4.onlySecond',prior.values);
        const source=await bind('dms.a4.nativeSource',inputs);
        for (const name of dmsBindings['dms.a4.nativeSource']) {
          if (value(source,name)!==prior.values[name]) throw new AssertionFailure('A4 变更来源已改变：'+name);
        }
        extracted={...source,newRecordId:inputs.newRecordId};
        for (const name of dmsBindings['dms.a4.bothBlank']) extracted[name]=prior.values[name];
      }
    } else if (spec.template==='dmsB4Lineage') {
      extracted=await bind('dms.b4.lineage',{loginAccount,b4FileCode:fileCode});
    } else {
      extracted=await bind('dms.b5.reopen',{loginAccount,b5FileCode:fileCode});
    }
    // The assertion subject is one main row and its two independently keyed children.
    return {name:spec.template,mode:'sql',passed:true,rowCount:3,extracted,diffs:[]};
  }
}
