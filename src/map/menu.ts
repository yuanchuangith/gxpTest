import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { root } from '../config.js';

const route=z.string().regex(/^[a-z0-9_][a-z0-9_.-]{0,119}$/i);
const label=z.string().trim().min(1).max(100);
export const menuMapSchema=z.object({
  version:z.literal(1),
  entries:z.array(z.object({
    module:z.enum(['dms','rms']),route,title:label,path:z.array(label),
    container:label,open:z.enum(['menu','route','candidate']),buttons:z.array(label),
    aliases:z.array(route).optional(),requiresRow:z.literal(true).optional()
  }).strict()).min(1)
}).strict().superRefine(({entries},ctx)=>{
  const keys=new Set<string>();
  entries.forEach((entry,index)=>{
    if(entry.container!=='pageContainer_'+entry.route)ctx.addIssue({code:'custom',
      path:['entries',index,'container'],message:'容器与页面路由不一致'});
    if(entry.open==='candidate'?(entry.path.length||entry.buttons.length||entry.aliases?.length):!entry.path.length)
      ctx.addIssue({code:'custom',path:['entries',index,'path'],message:'仅候选页面允许空路径，候选不得登记按钮或别名'});
    for(const key of [entry.route,...entry.aliases??[]]){
      const id=entry.module+':'+key;
      if(keys.has(id))ctx.addIssue({code:'custom',path:['entries',index],message:'重复的菜单路由或别名：'+id});
      keys.add(id);
    }
  });
});
export type MenuEntry=z.infer<typeof menuMapSchema>['entries'][number];
const catalog=menuMapSchema.parse(JSON.parse(readFileSync(path.join(root,'modules/common/menu-map.json'),'utf8')));
const index=new Map<string,MenuEntry[]>();
for(const entry of catalog.entries)for(const key of [entry.route,...entry.aliases??[]]){
  const matches=index.get(key)??[];
  matches.push(entry);
  index.set(key,matches);
}

// Shared logical aliases such as "todo" need the caller's module to disambiguate.
export function menuEntry(route:string,module?:string):MenuEntry|undefined{
  const matches=index.get(route);
  return module?matches?.find(e=>e.module===module):matches?.length===1?matches[0]:undefined;
}

/** Only a known parent list can qualify a toolbar entry as navigation. */
export function menuParent(entry:MenuEntry){
  const matches=catalog.entries.filter(parent=>parent.module===entry.module&&parent.open!=='candidate'&&
    parent.path.length===entry.path.length-1&&parent.path.every((part,i)=>part===entry.path[i]));
  return matches.length===1?matches[0]:undefined;
}

// These are form openers, not all the buttons listed in a business map.
export const openActions=new Set(['新增','变更','修订','分发信息调整','申请','记录使用申请']);

/** A menu label alone is not a path to a row editor or a route-only page. */
export function hasMenuPath(route:string,module?:string):boolean{
  // The legacy monitor has a verified grid and menu name, no published page route.
  if(route==='taskMonitor')return module==='dms'||module==='rms';
  const entry=menuEntry(route,module);
  if(!entry||entry.requiresRow||entry.open==='candidate')return false;
  const parent=menuParent(entry);
  const label=entry.path.at(-1)!;
  if(!parent)return entry.open==='menu'&&!openActions.has(label);
  return (!openActions.has(label)||parent.buttons.includes(label))&&hasMenuPath(parent.route,parent.module);
}
