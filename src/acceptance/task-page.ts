import { Blocked, key, type UiStep } from '../types.js';
import { auditRoles } from '../adapters/business.js';
import { component, Learning, type Discovery } from '../map/learning.js';
import { menuEntry } from '../map/menu.js';
import { navigatePage } from '../browser/navigation.js';
import type { LookClient } from '../integrations/index.js';
import { BindingConflict } from '../integrations/transport.js';
import { HangTimeout } from '../storage/diagnostics.js';
import { activeEdit, type Current, type TaskState } from './state.js';
import { isDraftControl } from './native.js';
import { learningScope, type Runtime } from './dedicated.js';

type Published=Awaited<ReturnType<LookClient['discover']>>;
const sensitive=/password|passwd|token|cookie|secret|signature|credential|auth|captcha|^otp$|^mfa$|^audit|^login|密码|签名|验证码/i;
const stable=(s:string)=>key.safeParse(s).success&&!sensitive.test(s);

export function count(t:TaskState,name:string,n=1){
  t.metrics[name]=(t.metrics[name]??0)+n;
}

/** One role, one pinned publication set. Page hints never become executable selectors. */
export function taskPage(runtime:Runtime,t:TaskState,c:Current,role:string){
  const {config,store}=runtime;
  const scope=()=>learningScope(config,t,c,'assisted',role);
  const learner=new Learning(store);
  let learned=learner.bindings(scope());
  const base=config.browser.components;
  const components={...base};
  const active=new Set<string>();
  const audits=auditRoles(c.identities??t.identities,config.automation);
  for(const audit of audits.values()){
    audit.running=()=>t.status==='RUNNING'&&!runtime.signal?.aborted;
    audit.onConfirmed=n=>count(t,'auditCount',n);
  }
  const driver=runtime.browser().forTask(components,audits);
  const observed=new Map<string,Discovery>();
  const cache=new Map<string,Published>();
  const moduleOf=(page:string)=>menuEntry(page)?.module??(c.id.startsWith('E')?'rms':'dms');
  let route=c.page;

  async function metadata(page:string){
    const known=cache.get(page);
    if(known)return known;
    const at=Date.now();
    try{
      const look=await runtime.look();
      let pins=c.pins!;
      const meta=await look.discover(page,pins.map(p=>p.code));
      if(meta.publicationRefreshed&&meta.actions.some(a=>!pins.some(p=>p.code===a.code&&p.refId===a.refId)))
        throw new BindingConflict('刷新后无法确认原发布动作身份');
      if(meta.publicationRefreshed&&meta.actions.some(a=>pins.some(p=>p.code===a.code&&p.designId!==a.designId))){
        // Metadata was re-read, not the UI operation. Rebind only the same
        // actions and discard locators learned against the previous design.
        if(c.pending||c.receipts.length)throw new BindingConflict('写入后不能更换本分支发布版本');
        const fresh=await look.verifyPublication(pins.map(p=>p.code),'current_published');
        if(c.pending||c.receipts.length||fresh.length!==pins.length||
           fresh.some(a=>!pins.some(p=>p.code===a.code&&p.refId===a.refId))||
           meta.actions.some(a=>!fresh.some(p=>p.code===a.code&&p.refId===a.refId&&p.designId===a.designId)))
          throw new BindingConflict('刷新后无法确认原发布动作和当前版本');
        pins=c.pins=fresh;
        cache.clear();observed.clear();
        for(const k of active)reset(k);
        learned=learner.bindings(scope());
      }
      const actions=meta.actions.filter(a=>pins.some(p=>p.code===a.code&&p.refId===a.refId&&p.designId===a.designId));
      const scoped={...meta,actions};
      cache.set(page,scoped);
      return scoped;
    }finally{count(t,'lookMs',Date.now()-at)}
  }

  function optionalMetadata(page:string){
    return metadata(page).catch(error=>{
      if(error instanceof BindingConflict||error instanceof HangTimeout)throw error;
      return undefined;
    });
  }

  async function discover(page:string){
    const scan=await driver.discover(role);
    const containers=scan.frames.flatMap(f=>f.pages).filter((n):n is string=>!!n);
    const canonical=menuEntry(page,moduleOf(page))?.route??page;
    const matches=containers.filter(n=>[page,canonical].some(key=>n.split('--')[0]==='pageContainer_'+key));
    if(containers.length&&!matches.length)throw new Blocked('当前窗口未显示目标页面：'+page);
    if(matches.length>1)throw new Blocked('当前窗口显示多个目标页面：'+page);
    if(route!==canonical)for(const k of active)reset(k);
    route=canonical;
    const controls=scan.frames.flatMap(f=>f.controls)
      .filter(v=>v.visible&&v.key&&stable(v.key)&&(!matches.length||matches.includes(v.container??'')));
    const meta=await optionalMetadata(canonical);
    const published=meta?.actions.flatMap(a=>a.components.filter(v=>stable(v.key)&&!sensitive.test(v.label))
      .map(v=>({key:v.key,label:v.label?.slice(0,100),type:v.type,action:a.code})))??[];
    return {page,visible:controls.slice(0,60).map(({key,kind})=>({key,kind})),
      published:published.slice(0,60),partial:!meta||meta.partial||controls.length>60||published.length>60,
      ...(meta?.publicationRefreshed?{publicationRefreshed:meta.publicationRefreshed}:{}),
      ...(meta?{}:{notice:'Look 未提供当前页提示，仅显示可见控件'})};
  }

  async function open(page:string){
    const module=moduleOf(page);
    const canonical=menuEntry(page,module)?.route??page;
    // A returned form may already be on the requested route with an open
    // picker. Do not re-run its configured navigation or reload its URL.
    if(await driver.retainOpenPicker(role,canonical)){
      if(route!==canonical)for(const k of active)reset(k);
      route=canonical;
      return;
    }
    await navigatePage(driver,config,role,page,{module,mapped:async()=>{
      const hint=runtime.maps?.getMap(module).pages[canonical];
      const menu=learner.menu(scope(),module,page,()=>count(t,'mappingHits'));
      await driver.openMenu(role,page,hint?.title,module,menu);
    }});
    route=canonical;
    for(const k of active)reset(k);
  }

  function reset(k:string){
    if(base[k])components[k]=base[k];else delete components[k];
    active.delete(k);
  }

  async function locate(steps:UiStep[]){
    const matches=new Map<string,Discovery>();
    const requested=steps.filter(s=>!active.has(s.component)||s.write);
    if(!requested.length)return matches;
    for(const {component:k} of requested){
      const existing=base[k];
      if(existing?.selector||existing?.scope||existing?.frame)continue;
      if(learned[k])components[k]={...existing,...learned[k]};
    }
    const found=await driver.discoverLearning(role,requested);
    for(const d of found)matches.set(d.control,d);
    const missing:UiStep[]=[];
    for(const s of requested){
      const k=s.component;
      const match=matches.get(k);
      if(learned[k]&&components[k]?.selector===learned[k].selector){
        if(match){count(t,'mappingHits');active.add(k);continue}
        // This is still only a locator probe. No browser interaction has been dispatched.
        learner.invalidate(scope(),k);delete learned[k];reset(k);
        missing.push(s);
      }else if(match)use(match);
      else if(!base[k]?.selector)missing.push(s);
    }
    if(!missing.length)return matches;
    if(!route){
      const pages=(await driver.visiblePages(role)).map(v=>v.slice('pageContainer_'.length).split('--')[0])
        .filter(v=>stable(v)&&!['top','left','bottom'].includes(v));
      if(pages.length===1)route=pages[0];
    }
    if(route&&!cache.has(route)){
      // A direct label or configured control is still usable when a route has no Look page.
      await optionalMetadata(route);
    }
    const hints=route?runtime.maps?.getMap(moduleOf(route)).pages[route]:undefined;
    const published=route?cache.get(route)?.actions.flatMap(a=>a.components):undefined;
    for(const s of missing){
      const k=s.component;
      const suggested=hints?.components[k];
      const known=published?.filter(p=>p.key===k||p.key===suggested?.key)??[];
      const labels=new Set(known.map(p=>p.label).filter(v=>v&&!sensitive.test(v)));
      const label=base[k]?.label??(labels.size===1?[...labels][0]:suggested?.label);
      if(label&&!sensitive.test(label))components[k]={...base[k],label};
    }
    const retry=await driver.discoverLearning(role,missing);
    for(const d of retry){matches.set(d.control,d);use(d)}
    return matches;
  }

  function use(d:Discovery){
    const k=d.control;
    if(!base[k]?.selector&&!base[k]?.scope&&!base[k]?.frame)
      components[k]={...components[k],...component(d)};
    active.add(k);
    observed.set(k,d);
  }

  async function writeTarget(step:UiStep,objectId:string){
    // A write always probes the current object, even for a warm selector.
    const pins=c.pins;
    let target=(await locate([step])).get(step.component);
    if(!target||target.kind!=='button'||target.objectId!==objectId)
      throw new Blocked('写入按钮与当前单据无法唯一关联：'+step.component);
    const meta=await metadata(target.page);
    if(c.pins!==pins){
      const current=(await locate([step])).get(step.component);
      if(!current||current.kind!=='button'||current.page!==target.page||current.objectId!==objectId)
        throw new Blocked('刷新后写入按钮与当前单据无法唯一关联：'+step.component);
      target=current;
    }
    const controls=meta.actions.flatMap(a=>a.components
      .filter(v=>v.key===target.componentKey&&v.handler&&/^(on)?(click|submit)$/i.test(v.event??''))
      .map(v=>({action:a,control:v})));
    if(controls.length!==1||controls[0].action.partial)
      throw new Blocked('写入按钮未唯一匹配本分支发布事件：'+step.component);
    const {control,action}=controls[0];
    const mainPage=!!activeEdit(t,c)||['wenjianbiangengliucheng','newdocument','documentreversion','dayinshenqing'].includes(target.page);
    if(t.draftTests===false&&step.write==='save'&&
       (isDraftControl(control.key)||/^(存草稿|保存草稿|暂存主单)$/.test(control.label?.trim()??'')||
        mainPage&&control.label?.trim()==='暂存'))
      throw new Blocked('未要求草稿专项，已停止主单暂存');
    const verbs={save:/保存|暂存|save/i,create:/新[增建]|创建|create|add/i,submit:/发起|提交|重提|submit/i,
      approve:/同意|通过|agree|approve/i,return:/退回|驳回|sendback|return/i};
    const effect=step.write;
    if(!effect||effect==='upload'||!verbs[effect].test(control.label||control.key))
      throw new Blocked('写入类型与已发布按钮不符');
    observed.set(step.component,{...target,actionCode:action.code});
  }

  async function learn(){
    if(!observed.size)return;
    const candidates=[...observed.values()].filter(d=>d.kind!=='button'||c.receipts.some(r=>
      r.control===d.control&&r.objectId===d.objectId&&r.role===role));
    if(!candidates.length)return;
    await learner.learn(scope(),candidates,{discover:metadata});
    observed.clear();
  }
  return {driver,components,locate,open,discover,learn,writeTarget};
}
export type TaskPage=ReturnType<typeof taskPage>;
