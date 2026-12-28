import { MissingNavigation } from '../adapters/dom.js';
import type { Settings } from '../config.js';
import { hasMenuPath, menuEntry, openActions } from '../map/menu.js';
import { Blocked } from '../types.js';
import type { BrowserDriver } from './index.js';

type Navigator=Pick<BrowserDriver,'execute'>&Partial<Pick<BrowserDriver,'assertClean'>>;
interface Options {
  module?:string;
  before?:()=>Promise<void>;
  mapped?:()=>Promise<unknown>;
}

/** Keep planning and execution aligned for logical names and published routes. */
export function configuredPage(config:Settings,page:string,module?:string){
  const entry=menuEntry(page,module);
  const names=[page,entry?.route??page,...entry?.aliases??[]];
  const path=names.map(k=>config.navigation[k]).find(steps=>steps?.length);
  const direct=names.find(k=>config.browser.pages[k]);
  return {path,direct};
}

/** The configured route has priority. Only a failed locator probe for a
 * navigation click, before opening any form, can switch to the menu map.
 * A failed click, guard, identity check or post-click wait is never retried. */
export async function navigatePage(driver:Navigator,config:Settings,role:string,page:string,options:Options={}){
  if(menuEntry(page,options.module)?.requiresRow)throw new Blocked('须先按本单业务键唯一定位数据行：'+page);
  const {path,direct}=configuredPage(config,page,options.module);
  if(path){
    await driver.assertClean?.(role);
    let mayDiscover=hasMenuPath(page,options.module);
    for(const step of path){
      await options.before?.();
      const spec=config.browser.components[step.component];
      const kind=spec?.kind;
      try{
        await driver.execute(role,step);
      }catch(error){
        if(!(error instanceof MissingNavigation)||!mayDiscover||step.action!=='click'||step.write||
            step.guards?.length||kind!=='menuItem'&&kind!=='openForm')throw error;
        await options.before?.();
        await driver.assertClean?.(role);
        if(options.mapped)await options.mapped();
        else await driver.execute(role,{action:'open',component:page});
        return;
      }
      if(step.write||step.action==='click'&&(kind!=='menuItem'||openActions.has(spec.label??''))||
          step.action==='open'&&openActions.has(menuEntry(step.component,options.module)?.path.at(-1)??''))mayDiscover=false;
    }
    return;
  }
  await options.before?.();
  if(direct||!options.mapped)await driver.execute(role,{action:'open',component:direct??page});
  else await options.mapped();
}
