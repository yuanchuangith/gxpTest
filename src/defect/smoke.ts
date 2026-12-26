import { existsSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { BrowserDriver } from '../browser/index.js';
import type { Batch } from '../engine/model.js';
import type { LookClient } from '../integrations/index.js';
import { folder } from '../reports/index.js';

type ActionState={
  actionCode:string; syncStatus:string; publishedDesignId?:string; draftDesignId?:string;
};
export type SmokeFailure={
  page:string; reason:string; pageErrors:string[]; screenshot?:string;
  xhr:{at:string;method:string;status:number;durationMs:number;actionCode?:string}[];
  actions:ActionState[]; tables:string[];
};

export async function smokePageErrors(driver:BrowserDriver,role:string):Promise<string[]>{
  return [...new Set(await driver.visibleErrors(role))].slice(0,6);
}

const id=z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/);
const pin=z.object({code:id,refId:id,designId:id});
const version=z.object({design_id:id,ref_id:id.optional()});
const versions=z.object({
  action:z.object({action_code:id,ref_id:id}).optional(),sync_status:id,
  current_published:version.nullish(),current_draft:version.nullish()
});

// Prefer the exact publication pinned by the runner. A diagnostic lookup can
// fail independently of the UI; it must not discard the observed release.
async function actionState(look:LookClient|undefined,b:Batch,code:string):Promise<ActionState>{
  const pins=Array.isArray(b.publication)?b.publication:[];
  const bound=pin.safeParse(pins.find(p=>p?.code===code)).data;
  const state:ActionState={actionCode:code,syncStatus:'unavailable',publishedDesignId:bound?.designId};
  if(!look)return state;
  try{
    let ref=bound?.refId;
    if(!ref){
      const raw=await look.readRaw('resolve_action',{identifier:code});
      const matches=z.array(z.object({action_code:id,ref_id:id,application_id:id.nullish()})).parse(raw.matches)
        .filter(a=>a.action_code===code&&(!a.application_id||a.application_id===b.config.look.appId));
      if(matches.length!==1)return state;
      ref=matches[0].ref_id;
    }
    const v=versions.parse(await look.readRaw('get_design_versions',{ref_id:ref}));
    if(v.action&&(v.action.action_code!==code||v.action.ref_id!==ref))return state;
    if([v.current_draft,v.current_published].some(d=>d?.ref_id&&d.ref_id!==ref))return state;
    if(bound&&bound.designId!==v.current_published?.design_id)return {...state,syncStatus:'publication_changed'};
    return {...state,syncStatus:v.sync_status,publishedDesignId:v.current_published?.design_id,
      draftDesignId:v.current_draft?.design_id};
  }catch{return state}
}

function failedRequests(driver:BrowserDriver,b:Batch,role:string):SmokeFailure['xhr']{
  if(!b.startedAt)return [];
  try{
    return driver.requestFacts(role,Date.parse(b.startedAt)).filter(r=>!r.ok)
      .slice(-6).map(({at,method,status,durationMs,actionCode})=>({
      at,method,status,durationMs,actionCode:actionCode&&b.plan.actions.includes(actionCode)?actionCode:undefined
    }));
  }catch{return []} // The browser can already be closed.
}

async function picture(driver:BrowserDriver,b:Batch,role:string){
  const file=b.results[0]?.screenshot;
  const dir=folder(b);
  if(file&&basename(file)===file&&existsSync(join(dir,file)))return join(dir,file);
  if(!b.startedAt)return;
  // Failures before the first case do not have a runner screenshot.
  try{
    if(!driver.ready(role).open)return;
    const output=join(dir,'smoke-failure.png');
    mkdirSync(dir,{recursive:true});
    await driver.screenshot(role,output);
    return output;
  }catch{return undefined}
}

export async function smokeFailure(driver:BrowserDriver,look:LookClient|undefined,b:Batch):Promise<SmokeFailure>{
  const role=b.plan.roles[0];
  const {page,tables}=b.plan.smoke!;
  // A failed Look connection can precede browser dispatch. In that case the
  // open tab still belongs to the previous operation and is not evidence.
  const pageErrors=b.startedAt?await smokePageErrors(driver,role).catch(()=>[]):[];
  const xhr=failedRequests(driver,b,role);
  const screenshot=await picture(driver,b,role);
  const codes=[...new Set(b.plan.actions)].slice(0,4);
  const actions=await Promise.all(codes.map(code=>actionState(look,b,code)));
  return {page,reason:(b.message??b.results[0]?.message??'快测未完成').slice(0,250),pageErrors,xhr,screenshot,actions,
    tables:[...new Set(tables)].filter(t=>id.safeParse(t).success).slice(0,12)};
}
