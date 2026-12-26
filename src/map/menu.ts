import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { root } from '../config.js';

const route=z.string().regex(/^[a-z0-9_][a-z0-9_.-]{0,119}$/i);
const label=z.string().trim().min(1).max(100);
export const menuMapSchema=z.object({
  version:z.literal(1),
  entries:z.array(z.object({
    module:z.enum(['dms','rms']),route,title:label,path:z.array(label).min(1),
    container:label,open:z.enum(['menu','route']),buttons:z.array(label),
    aliases:z.array(route).optional()
  }).strict()).min(1)
}).strict().superRefine(({entries},ctx)=>{
  const keys=new Set<string>();
  entries.forEach((entry,index)=>{
    if(entry.container!=='pageContainer_'+entry.route)ctx.addIssue({code:'custom',
      path:['entries',index,'container'],message:'容器与页面路由不一致'});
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
  const matches=catalog.entries.filter(parent=>parent.module===entry.module&&
    parent.path.length===entry.path.length-1&&parent.path.every((part,i)=>part===entry.path[i]));
  return matches.length===1?matches[0]:undefined;
}
