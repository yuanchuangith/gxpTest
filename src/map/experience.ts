import { z } from 'zod';
import { Blocked } from '../types.js';
import type { Plan } from '../engine/model.js';
import type { LookClient } from '../integrations/index.js';
import type { Store } from '../storage/index.js';
import { sampleMap } from '../plans/samples.js';

// Candidate hints are published component keys, not selectors. They never alter
// a plan, authorize a click or override the curated map.
const stable=z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{1,71}$/)
  .refine(s=>!/(?:pass(word)?|token|cookie|secret|auth|signature|^e\d+$|^ref\d+$|[a-f\d]{24}|-\d{6,})/i.test(s));
export const visibleFeature=z.object({marker:stable,control:stable,componentKey:stable}).strict();
export const knowledgeQuery=z.object({planId:z.string().uuid(),marker:stable.optional()}).strict();
type Feature=z.infer<typeof visibleFeature>;
type Look=Pick<LookClient,'verifyScope'|'verifyPublication'|'currentScope'|'discover'>;
type Hint=Feature & {observations:number;lastTrace:string;lastVerified:string};

export class Experience {
  constructor(private store:Store){}
  private async scope(plan:Plan,look:Look,marker:string){
    if(!plan.parameters)throw new Blocked('缺少样板或发布依据');
    const map=sampleMap(plan.parameters);
    await look.verifyScope();
    const scope=await look.currentScope();
    const pins=await look.verifyPublication([map.action],'current_published');
    const pin=pins.find(p=>p.code===map.action);
    if(!pin)throw new Blocked('经验缺少当前动作发布依据');
    const id=JSON.stringify([scope.project_id,scope.app_id,map.page,pin.refId,pin.designId,pin.data,pin.csharp,marker]);
    return {map,id};
  }
  async record(look:Look,plan:Plan,traceId:string,hint:Feature){
    const {map,id}=await this.scope(plan,look,hint.marker);
    if(!Object.hasOwn(map.controls,hint.control))throw new Blocked('未知业务控件');
    let keys=this.store.find<string[]>('published-controls',id);
    if(!keys){
      const metadata=await look.discover(map.page);
      const names=metadata.actions.flatMap(action=>action.components.map(c=>c.key));
      keys=[...new Set(names.filter(k=>stable.safeParse(k).success))];
      if(!metadata.partial)this.store.put('published-controls',id,keys);
    }
    if(!keys.includes(hint.componentKey)||!keys.includes(hint.marker))
      throw new Blocked('页面特征或候选控件未在当前发布元数据中核实');
    const hints=this.store.find<Hint[]>('experience',id)??[];
    const compatible=hints.find(r=>r.control===hint.control&&r.componentKey===hint.componentKey);
    const observations=compatible?compatible.observations+Number(compatible.lastTrace!==traceId):1;
    const next={...hint,observations,lastTrace:traceId,lastVerified:new Date().toISOString()};
    this.store.put('experience',id,[...hints.filter(r=>r.control!==hint.control),next]);
    return {control:hint.control,observations,review:observations>=2?'待人工纳入标准地图':'候选待复验'};
  }
  async query(plan:Plan,look?:Look,marker?:string){
    if(!plan.parameters)throw new Blocked('当前计划没有标准样板');
    const map=sampleMap(plan.parameters);
    const standard={page:map.page,menu:map.menu,action:map.action,checks:map.checks,
      controls:Object.entries(map.controls).map(([key,c])=>[key,c.label??c.kind])};
    if(!marker||!look)return {standard};
    const {id}=await this.scope(plan,look,marker);
    const candidates=(this.store.find<Hint[]>('experience',id)??[]).map(({lastTrace:_drop,...h})=>h);
    return {standard,candidates};
  }
}
