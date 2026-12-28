import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Blocked, type LookOptions } from '../types.js';
import type { Reader } from './transport.js';

const id = z.string().trim().min(1);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const scopeShape = z.object({
  project_id: id, app_id: id, database_scope: fingerprint, environment: id,
  activation_id: id, profile_revision: id, site_out_id: id.optional()
});
export type Scope = z.infer<typeof scopeShape>;
const identity = z.object({action_code: id, ref_id: id, application_id: id.nullish(),
  action_name: z.string(), action_type: id});
type Identity = z.infer<typeof identity>;
const stamps = z.object({data_sha256: fingerprint, csharp_sha256: fingerprint});
const published = z.object({
  action: identity,
  current_published: stamps.extend({
    design_id: id, ref_id: id, version: z.literal('published'), used_by_runtime: z.literal(true),
    evidence_binding: z.record(z.string())
  }).nullable(),
  sync_status: z.string(),
  publication_verification: z.object({status: z.string(), published_matches_saved: z.boolean().nullable()}).optional()
});
const targetShape = z.object({
  action_code: id, ref_id: id,
  expected_saved: z.object({schema_version: z.literal(1), environment_scope: id,
    ref_id: id, draft_design_id: id, saved: stamps, before: stamps.optional()})
});
type Target = z.infer<typeof targetShape>;

export async function project(reader: Reader, expected?: Pick<LookOptions,'projectId'|'appId'>): Promise<Scope> {
  const page = await reader.read('search_pages', {query: 'newdocument', limit: 5}, z.object({
    evidence_binding: scopeShape, matches: z.array(z.object({route: id, application_id: id}))
  }));
  const s = page.evidence_binding;
  if (!['development', 'test', 'uat', 'staging'].includes(s.environment.toLowerCase()) ||
      (expected && (expected.projectId !== s.project_id || expected.appId !== s.app_id)) ||
      page.matches.filter(p => p.application_id === s.app_id && p.route === 'newdocument').length !== 1) {
    throw new Blocked('Look 测试项目、应用或文件新增页面未唯一匹配');
  }
  return s;
}

function actionBinding(s: Scope, action: Identity) {
  if (action.application_id === s.app_id) return s;
  if (action.action_type !== 'public' || action.application_id) throw new Blocked('动作不属于当前应用');
  // Platform-level public actions have no app/site; retain the project and database scope.
  const {app_id, site_out_id, ...globalScope} = s;
  return globalScope;
}

async function version(reader: Reader, s: Scope, action: Identity, target?: Target) {
  const binding = actionBinding(s, action);
  const r = await reader.read('get_design_versions', {
    ref_id: action.ref_id, expected_binding: {...binding, action_ref_id: action.ref_id},
    ...(target ? {expected_saved: target.expected_saved} : {})
  }, published);
  const p = r.current_published;
  if (!p || r.action.action_code !== action.action_code || r.action.ref_id !== action.ref_id ||
      p.ref_id !== action.ref_id || p.evidence_binding.design_id !== p.design_id ||
      p.evidence_binding.artifact_role !== 'published' || p.evidence_binding.action_ref_id !== action.ref_id ||
      Object.entries(binding).some(([k,v]) => p.evidence_binding[k] !== v)) {
    throw new Blocked(`Look 未取得 ${action.action_code} 在指定范围内的当前发布版`);
  }
  return {r, p};
}

// A checklist tests the live release. A single handoff can instead require proof
// that a particular save reached the runtime, including the original draft checks.
export type PublicationSource = 'current_published' | unknown[];
export async function publications(reader: Reader, s: Scope, codes: string[], source: PublicationSource) {
  const parsed = targetShape.array().safeParse(source === 'current_published' ? [] : source);
  if (!parsed.success) throw new Blocked('Write 保存回执缺少完整 expected_saved');
  const byCode = new Map<string, Target>();
  for (const t of parsed.data) {
    const old = byCode.get(t.action_code);
    if (t.ref_id !== t.expected_saved.ref_id || (old && JSON.stringify(old) !== JSON.stringify(t))) {
      throw new Blocked('Write 发布目标冲突，需选择本轮唯一回执');
    }
    byCode.set(t.action_code, t);
  }
  const pins = [];
  const all = new Set([...codes, ...byCode.keys()]);
  if (!all.size) throw new Blocked('未指定当前测试动作');
  async function pin(code:string) {
    const target = byCode.get(code);
    const search = await reader.read('resolve_action', {identifier:code}, z.object({
      resolution_mode: z.literal('exact_identifier'), matches: z.array(identity)
    }));
    const matches = search.matches.filter(a => a.action_code === code &&
      (a.application_id === s.app_id || (a.action_type === 'public' && !a.application_id)) &&
      (!target || target.ref_id === a.ref_id));
    if (matches.length !== 1) throw new Blocked(`动作 ${code} 未唯一匹配`);
    const {r,p} = await version(reader, s, matches[0], target);
    if (target) {
      if (r.publication_verification?.status !== 'published_expected' ||
          r.publication_verification.published_matches_saved !== true) {
        throw new Blocked(`动作 ${code} 的当前发布版与 Write 本轮保存回执不一致`);
      }
    } else if (source !== 'current_published' && r.sync_status !== 'synchronized') {
      throw new Blocked(`动作 ${code} 缺少本轮回执且草稿未与发布同步`);
    }
    return {code, refId:p.ref_id, designId:p.design_id, data:p.data_sha256, csharp:p.csharp_sha256,
      evidence: target ? 'published_expected' : 'published_baseline'};
  }
  // Bound independent reads, retain stable ordering and drain the entire slice
  // before returning control. No publication decision is reused across writes.
  const ordered=[...all].sort();
  for(let i=0;i<ordered.length;i+=3){
    const group=await Promise.allSettled(ordered.slice(i,i+3).map(pin));
    for(const result of group){
      if(result.status==='rejected')throw result.reason;
      pins.push(result.value);
    }
  }
  return pins;
}

export function sameRelease(pins:Awaited<ReturnType<typeof publications>>, previous:unknown) {
  // A 0.7.0 checkpoint may describe the very same release using its Write receipt.
  if (!Array.isArray(previous)) return false;
  return isDeepStrictEqual(pins,previous.map(pin=>pin?.evidence==='published_expected'
    ? {...pin,evidence:'published_baseline'} : pin));
}

const facts = z.object({
  component: z.object({component_key:z.string(), component_type:z.string(), label:z.string()}).optional(),
  event_binding: z.object({event_name:z.string(), target_group_key:z.string().nullish()}).optional(),
  called_action: z.object({kind:z.string(),code:z.string().nullish()}).optional()
});
const pageListing=z.object({resolution_status:z.literal('unique'),actions:z.array(identity),
  evidence_binding:scopeShape.extend({page_id:id,page_out_id:id,route:id})});
const candidate=z.object({page_id:id,out_id:id,application_id:id,route:id});

// Look also reports unverified_fields: ["page_id"] when a route names
// multiple active rows. Verify each ID and use only common published actions;
// no one page's extension data is representative of the other candidates.
async function pageActions(reader:Reader,s:Scope,route:string,resolveIds:boolean){
  const load=async(page?:z.infer<typeof candidate>)=>{
    const expected=page?{...s,route,page_id:page.page_id,page_out_id:page.out_id}:s;
    const listing=await reader.read('list_page_actions',{
      page_identifier:page?.page_id??route,limit:50,expected_binding:expected
    },pageListing);
    const b=listing.evidence_binding;
    if(b.route!==route||!isDeepStrictEqual(scopeShape.parse(b),s)||
        page&&(b.page_id!==page.page_id||b.page_out_id!==page.out_id))throw new Blocked('页面或应用不匹配');
    return {pageId:b.page_id,outId:b.page_out_id,pageIds:undefined,actions:listing.actions};
  };
  if(!resolveIds)return load();
  const result=await reader.read('search_pages',{query:route,limit:50},
    z.object({matches:z.array(z.record(z.unknown())),evidence_binding:scopeShape}));
  if(!isDeepStrictEqual(result.evidence_binding,s)||result.matches.length>=50)
    throw new Blocked('Look 页面候选范围不一致或不完整：'+route);
  const pages=result.matches.filter(p=>p.route===route&&p.application_id===s.app_id).map(p=>candidate.parse(p));
  if(!pages.length)throw new Blocked('当前应用没有匹配的发布页面：'+route);
  if(pages.length===1)return load(pages[0]);
  const common=new Map<string,Identity>();
  for(const [i,page] of pages.entries()){
    const {actions}=await load(page);
    if(actions.length>=50||new Set(actions.map(a=>a.action_code)).size!==actions.length)
      throw new Blocked('同路由动作清单不完整或未唯一匹配：'+route);
    if(!i){
      for(const a of actions)if(a.application_id===s.app_id)common.set(a.action_code,a);
    }else for(const [code,a] of common){
      if(!actions.some(b=>b.action_code===code&&b.ref_id===a.ref_id&&b.application_id===s.app_id))
        common.delete(code);
    }
  }
  if(!common.size)throw new Blocked('同路由页面没有一致的发布动作：'+route);
  return {pageId:undefined,outId:undefined,pageIds:pages.map(p=>p.page_id),actions:[...common.values()]};
}

export async function discover(reader: Reader, s: Scope, route: string, actionCodes?:string[],resolveIds=false) {
  const listing = await pageActions(reader,s,route,resolveIds);
  const actions = [];
  for (const a of listing.actions) {
    if(actionCodes&&!actionCodes.includes(a.action_code))continue;
    const {p} = await version(reader, s, a);
    // Bounded navigation hints. Lack of a matched node is not proof of absence.
    const nodes = await reader.read('inspect_action', {
      identifier:a.ref_id, version:'published', expected_binding:p.evidence_binding,
      terms:['componentsVariable-', 'CallPublicAction'], max_nodes:20, max_output_bytes:65536
    }, z.object({
      nodes:z.array(z.object({group_key:id, node_key:id, facts})),
      evidence_complete: z.boolean().optional(), nodes_truncated:z.boolean().optional(),
      match_page:z.object({has_more:z.boolean()}).optional()
    }));
    const components = nodes.nodes.flatMap(n => !n.facts.component ? [] : [{
      key:n.facts.component.component_key.replace(/^componentsVariable-/, ''),
      label:n.facts.component.label, type:n.facts.component.component_type,
      event:n.facts.event_binding?.event_name, handler:n.facts.event_binding?.target_group_key,
      group:n.group_key,node:n.node_key
    }]);
    const calls = nodes.nodes.flatMap(({facts:f}) => f.called_action?.kind === 'public' &&
      f.called_action.code ? [f.called_action.code] : []);
    actions.push({code:a.action_code,name:a.action_name.trim(),refId:a.ref_id,designId:p.design_id,
      partial: !nodes.evidence_complete || nodes.nodes_truncated === true || nodes.match_page?.has_more === true,
      components, publicActions:[...new Set(calls)]});
  }
  return {route,pageId:listing.pageId,outId:listing.outId,pageIds:listing.pageIds,source:'published_hints',
    partial:!listing.pageId||listing.actions.length===50||actions.some(a=>a.partial),actions};
}
