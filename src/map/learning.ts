import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import type { LookClient } from '../integrations/index.js';
import type { Store } from '../storage/index.js';
import { Blocked, key, type BrowserOptions } from '../types.js';
import { accountKey } from '../config.js';

// Discovery is a structured observation, never a locator supplied by a page or a host.
const sensitive = /password|passwd|token|cookie|secret|signature|credential|auth|captcha|^otp$|^mfa$|^audit|^login/i;
const stable = key.refine(s=>/^[a-z0-9_][a-z0-9_-]{0,95}$/i.test(s) &&
  !sensitive.test(s) && !/^(?:e|ref)\d+$|[a-f0-9]{24}|--|-\d{6,}/i.test(s));
const attribute = z.enum(['data-component-key','controlid']);
const anchor = z.object({attribute,key:stable}).strict();
export const objectKey = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,95}$/i).refine(s=>!sensitive.test(s));
const location = z.object({
  page:stable, control:stable, componentKey:stable, attribute,
  kind:z.enum(['field','choice','button','table','file','text']),
  frame:anchor.optional(), container:anchor.optional(), actionCode:stable.optional()
}).strict();
export const discoverySchema = location.extend({
  visible:z.literal(true), matches:z.literal(1), objectId:objectKey.optional()
}).strict();
export type Discovery = z.infer<typeof discoverySchema>;
type Binding = z.infer<typeof location> & {actionCode:string};
type Recovery = {
  control:string; excluded:string[];
  first?:{runId:string; evidence:string};
};
type Registry = {
  verified:Array<Binding & {observedIn?:string}>;
  conflicts:string[];
  // Older registries have only the list of conflicts. They can requalify too.
  recovery?:Recovery[];
};

export interface LearningScope {
  environment:string; origin?:string; projectId:string; appId:string; orgId:string; role:string; identity?:string;
  host:string; mode:string; branchId:string; runId:string;
  publications:Array<{code:string;refId:string;designId:string}>;
  receipts?:Array<{control:string;objectId:string}>;
}

export function registryKey(s:LearningScope) {
  const target = [s.environment,s.projectId,s.appId,s.orgId,s.role,s.host,s.mode,s.branchId];
  if(s.origin)target.push(s.origin);
  if(s.identity!==undefined)target.push(accountKey(s.identity));
  const pins = s.publications.map(p=>[p.code,p.refId,p.designId]).sort((a,b)=>a[0].localeCompare(b[0]));
  if (!pins.length || new Set(pins.map(p=>p[0])).size!==pins.length ||
      [...target,...pins.flat()].some(v=>!v?.trim()||v.startsWith('@'))) return;
  return JSON.stringify([...target,pins]);
}

export type MenuPath=Array<{kind:'top'|'left'|'item'|'address'|'entry';label:string}>;
export type MenuCache={
  path?:MenuPath; hit:()=>void; save:(path:MenuPath)=>void; invalidate:()=>void
};

const knownTypes:Record<Discovery['kind'],RegExp> = {
  field:/^(?:input|textbox|textarea|inputnumber|number|numberbox|date|datepicker|textinput|multilinetext)$/,
  choice:/^(?:select|radio|radiogroup|checkbox|checkboxgroup|dropdown|combobox|singlechoice|multiselect|memberselect|departmentselect)$/,
  button:/^(?:button|btn|submit|linkbutton|actionbutton)$/,
  table:/^(?:table|tables|formtables|grid|datagrid|list)$/,
  file:/^(?:upload|file|fileupload|attachment)$/,
  text:/^(?:text|label|display|statictext|displaytext|output)$/
};

type PublishedPage = Awaited<ReturnType<LookClient['discover']>>;
function confirmed(scope:LearningScope, candidate:Discovery, meta:PublishedPage) {
  if (meta.route!==candidate.page) return;
  const {matches,visible,objectId,...binding} = candidate;
  const writes = candidate.kind==='button'||candidate.kind==='file'||(candidate.kind==='table'&&!!objectId);
  if (writes && (!objectId || !scope.receipts?.some(r=>r.control===candidate.control && r.objectId===objectId))) return;

  // Keys on unrelated actions in the same page do not establish the intended operation.
  const actions = meta.actions.filter(a=>
    (!candidate.actionCode||candidate.actionCode===a.code) &&
    scope.publications.some(p=>p.code===a.code&&p.refId===a.refId&&p.designId===a.designId) &&
    a.components.some(c=>c.key===candidate.componentKey));
  if (actions.length!==1 || actions[0].partial || (meta.partial && !candidate.actionCode)) return;
  const action = actions[0];
  const controls = action.components.filter(c=>c.key===candidate.componentKey);
  if (!controls.every(c=>knownTypes[candidate.kind].test(c.type.toLowerCase().replace(/[-_]/g,'').replace(/^(?:inbiz)?eform/,'')))) return;
  const handlers = new Set(controls.filter(c=>c.event && /^(?:on)?(?:click|change|upload|submit)$/i.test(c.event) && c.handler)
    .map(c=>c.handler));
  if (writes && handlers.size!==1) return;
  const target={...binding,actionCode:action.code};
  const components=controls.map(c=>JSON.stringify([c.type,c.label,c.group,c.node,c.event,c.handler])).sort();
  // Compare only stable metadata, never persist the business object or receipt.
  const evidence=JSON.stringify([target,meta.pageId,meta.outId,writes,components]);
  return {target,evidence};
}

function disagrees(a:Binding|Discovery,b:Binding|Discovery) {
  return a.page!==b.page || a.componentKey!==b.componentKey || a.attribute!==b.attribute ||
    a.kind!==b.kind || !isDeepStrictEqual(a.frame,b.frame) || !isDeepStrictEqual(a.container,b.container) ||
    (a.actionCode && b.actionCode && a.actionCode!==b.actionCode);
}

function quarantine(registry:Registry,control:string,runId:string) {
  const old=registry.verified.find(entry=>entry.control===control);
  const pending=registry.recovery?.find(entry=>entry.control===control);
  const excluded=new Set([runId,...pending?.excluded??[]]);
  if(old?.observedIn)excluded.add(old.observedIn);
  if(pending?.first)excluded.add(pending.first.runId);
  registry.verified=registry.verified.filter(entry=>entry.control!==control);
  if(!registry.conflicts.includes(control))registry.conflicts.push(control);
  registry.recovery=[...registry.recovery?.filter(entry=>entry.control!==control)??[],{control,excluded:[...excluded]}];
}

function requalified(registry:Registry,control:string,runId:string,evidence:string) {
  if(!registry.conflicts.includes(control))return true;
  const trials=registry.recovery??=[];
  let trial=trials.find(entry=>entry.control===control);
  if(!trial){
    trial={control,excluded:[]};
    trials.push(trial);
  }
  if(trial.excluded.includes(runId))return false;
  if(trial.first?.runId===runId){
    if(trial.first.evidence!==evidence)quarantine(registry,control,runId);
    return false;
  }
  if(trial.first?.evidence!==evidence){
    if(trial.first)trial.excluded.push(trial.first.runId);
    trial.first={runId,evidence};
    return false;
  }
  registry.conflicts=registry.conflicts.filter(key=>key!==control);
  registry.recovery=trials.filter(entry=>entry.control!==control);
  return true;
}

function selector(thing:z.infer<typeof anchor>) {
  return '['+thing.attribute+'="'+thing.key+'"]';
}
// Page IDs have a runtime suffix; match the entire route token, not a substring of another route.
export function pageContainer(route:string) {
  if(!key.safeParse(route).success)throw new Blocked('页面路由不合法');
  const token = 'pageContainer_'+route;
  return ':is([class~="'+token+'"],[class^="'+token+'--"],[class*=" '+token+'--"])';
}
export function component(binding:Binding|Discovery):BrowserOptions['components'][string] {
  let scope=pageContainer(binding.page);
  if (binding.container) scope += ' '+selector(binding.container);
  return {
    scope, selector:selector({attribute:binding.attribute,key:binding.componentKey}),
    ...(binding.frame ? {frame:'iframe'+selector(binding.frame)} : {})
  };
}

export class Learning {
  constructor(private store:Store) {}

  /** Cache static menu labels and navigation regions only. No URLs, user input or business IDs. */
  menu(scope:LearningScope,module:string,page:string,hit=()=>{}):MenuCache|undefined {
    const registry=registryKey(scope);
    if(!registry||!scope.identity||!scope.origin||!key.safeParse(page).success)return;
    const id=JSON.stringify([registry,module]);
    const read=()=>this.store.find<Record<string,MenuPath>>('verified-menus',id)??{};
    return {
      get path(){return read()[page]},hit,
      save:path=>this.store.put('verified-menus',id,{...read(),[page]:path}),
      invalidate:()=>{
        const paths=read();
        delete paths[page];
        this.store.put('verified-menus',id,paths);
      }
    };
  }

  list(scope:LearningScope) {
    const id = registryKey(scope);
    const verified = id ? this.store.find<Registry>('verified-bindings',id)?.verified ?? [] : [];
    return verified.map(({observedIn,...binding})=>binding);
  }

  bindings(scope:LearningScope):BrowserOptions['components'] {
    return Object.fromEntries(this.list(scope).map(b=>[b.control,component(b)]));
  }

  invalidate(scope:LearningScope,control:string):void {
    const id=registryKey(scope);
    if(!id)return;
    const registry=this.store.find<Registry>('verified-bindings',id);
    if(!registry?.verified.some(entry=>entry.control===control))return;
    quarantine(registry,control,scope.runId);
    this.store.put('verified-bindings',id,registry);
  }

  async learn(scope:LearningScope,candidates:Discovery[],look:Pick<LookClient,'discover'>) {
    const id = registryKey(scope);
    const observed = z.array(discoverySchema).parse(candidates);
    if (!id || !key.safeParse(scope.runId).success || !observed.length) return {registered:[],conflicts:[],rejected:observed.length};
    const pages = new Map<string,PublishedPage>();
    const actions=scope.publications.map(p=>p.code);
    for (const page of new Set(observed.map(c=>c.page))) pages.set(page,await look.discover(page,actions));

    // Read after async discovery. The update below is synchronous for all writers in the service.
    const registry:Registry = this.store.find<Registry>('verified-bindings',id) ?? {verified:[],conflicts:[]};
    const registered:string[] = [];
    let rejected = 0;
    for (const control of new Set(observed.map(c=>c.control))) {
      const group=observed.filter(c=>c.control===control);
      const checks=group.map(c=>confirmed(scope,c,pages.get(c.page)!));
      const proof=checks[0];
      const old=registry.verified.find(entry=>entry.control===control);
      const mismatch=group.some((candidate,i)=>disagrees(group[0],candidate) ||
        (checks[i] && proof && checks[i].evidence!==proof.evidence) ||
        (old && (disagrees(old,checks[i]?.target??candidate) ||
          !pages.get(candidate.page)!.actions.some(a=>a.code===old.actionCode &&
            scope.publications.some(p=>p.code===a.code&&p.refId===a.refId&&p.designId===a.designId)))));
      if(mismatch)quarantine(registry,control,scope.runId);
      if(mismatch || !proof || checks.some(c=>!c) || !requalified(registry,control,scope.runId,proof.evidence)){
        rejected+=group.length;
        continue;
      }
      registry.verified=registry.verified.filter(entry=>entry.control!==control);
      registry.verified.push({...proof.target,observedIn:scope.runId});
      registered.push(control);
    }
    this.store.put('verified-bindings',id,registry);
    return {registered,conflicts:registry.conflicts,rejected};
  }
}
