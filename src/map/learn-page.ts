import type { Frame, Page } from 'playwright';
import { maskedFields } from '../adapters/dom.js';
import type { BrowserOptions, UiStep } from '../types.js';
import { discoverySchema, objectKey, type Discovery } from './learning.js';

async function frameKey(frame:Frame, selectors:string[]) {
  const element = await frame.frameElement();
  try {
    return await element.evaluate((node,selectors)=>{
      if (!(node instanceof HTMLIFrameElement)) return;
      const attribute = node.hasAttribute('data-component-key') ? 'data-component-key' : 'controlid';
      const key = node.getAttribute(attribute);
      if (!key || !node.getClientRects().length) return;
      const matches = Array.from(document.querySelectorAll('iframe')).filter(f=>f.getAttribute(attribute)===key);
      if (matches.length!==1) return;
      const selected = selectors.filter(selector=>{
        try { return node.matches(selector) && document.querySelectorAll(selector).length===1; }
        catch { return false; }
      });
      return {anchor:{attribute,key},selected};
    },selectors);
  } finally {
    await element.dispose();
  }
}

// Only planned controls may become bindings. Match in the live document without
// transferring field contents, arbitrary labels, HTML, or selectors to storage.
export async function observePage(page:Page, config:BrowserOptions, steps:UiStep[], check:(url:string)=>void) {
  const intents = steps.flatMap(step=>{
    const spec = config.components[step.component];
    if (['open','assertHidden','wait'].includes(step.action) ||
        ['menuItem','openForm','filePicker'].includes(spec?.kind??'')) return [];
    const guards = (step.guards??[]).filter(g=>{
      const hint = config.components[g.component];
      return (hint?.kind==='recordKey'||/(?:id|code|instance|recordkey)$/i.test(g.component)) &&
        objectKey.safeParse(g.value).success;
    }).map(g=>({component:g.component,expected:g.value,selector:config.components[g.component]?.selector}));
    if (step.write && !guards.length) return [];
    return [{
      control:step.component, action:step.action, write:!!step.write,
      label:spec?.label, selector:spec?.selector, scope:spec?.scope??config.pageSelector,
      frame:spec?.frame, guards
    }];
  });
  if (!intents.length) return [];
  const observations:Discovery[] = [];
  for (const frame of page.frames()) {
    try { check(frame.url()); } catch { continue; }
    if (frame.parentFrame() && frame.parentFrame()!==page.mainFrame()) continue;
    const info = frame.parentFrame() ? await frameKey(frame,intents.flatMap(i=>i.frame?[i.frame]:[])) : undefined;
    if (frame.parentFrame() && !info) continue;
    const local = intents.filter(i=>!i.frame || info?.selected.includes(i.frame));
    if (!local.length) continue;
    const candidates = await frame.evaluate(({intents,masked,anchor})=>{
      const keySelector = '[data-component-key],[controlid]';
      const pageSelector = '[class*="pageContainer_"]';
      const dialogSelector = '[role="dialog"],.ant-modal,.ant-drawer,.layui-layer';
      const visible = (n:Element)=>!!n.getClientRects().length && getComputedStyle(n).visibility==='visible'
        && !n.closest('[hidden],[inert],[aria-hidden=true]');
      const identify = (n:Element)=>{
        const attribute = n.hasAttribute('data-component-key') ? 'data-component-key' : 'controlid';
        return {attribute,key:n.getAttribute(attribute)};
      };
      const byKey = (root:Element, n:Element)=>{
        const {attribute,key} = identify(n);
        return !!key && root.querySelectorAll('['+attribute+'="'+CSS.escape(key)+'"]').length===1;
      };
      const matches = (n:Element, control:string, selector?:string, label?:string)=>{
        if (selector) return n.matches(selector);
        if (identify(n).key===control) return true;
        if (!label) return false;
        const linked = n.closest('.ant-form-item,.inbiz-decorator-container')?.querySelector('label');
        return n.getAttribute('aria-label')===label || linked?.textContent?.trim()===label ||
          (n.matches('button,[role="button"]') && n.textContent?.trim()===label);
      };
      const eligible=(n:Element)=>n.matches(keySelector)&&visible(n)&&
        !n.matches(masked) && !n.querySelector(masked) && !n.closest('tr,[role="row"],.gui-signature');
      let inventory:Element[]|undefined;
      // A verified selector or a stable key needs no inventory of other controls.
      // Only a new, label-based discovery needs to enumerate the page once.
      const controls=(control:string,selector?:string,label?:string)=>{
        if(!selector&&label){
          inventory??=Array.from(document.querySelectorAll(keySelector)).filter(eligible);
          return inventory.filter(n=>matches(n,control,undefined,label));
        }
        const key=CSS.escape(control);
        const query=selector??'[data-component-key="'+key+'"],[controlid="'+key+'"]';
        return Array.from(document.querySelectorAll(query)).filter(n=>eligible(n)&&matches(n,control,selector));
      };
      const found = [];
      for (const intent of intents) {
        try {
          const options = controls(intent.control,intent.selector,intent.label)
            .filter(n=>!intent.scope||n.closest(intent.scope));
          if (options.length!==1) continue;
          const node = options[0];
          const root = node.closest(pageSelector);
          const token = root && [...root.classList].find(t=>t.startsWith('pageContainer_'));
          if (!root || !token || root===node) continue;
          const route = token.slice('pageContainer_'.length).split('--')[0];
          if (['top','left','bottom'].includes(route)) continue;
          const pageId='pageContainer_'+CSS.escape(route);
          const pages = Array.from(document.querySelectorAll(
            '[class~="'+pageId+'"],[class^="'+pageId+'--"],[class*=" '+pageId+'--"]')).filter(visible);
          if (pages.length!==1) continue;
          const dialog = node.closest(dialogSelector);
          if (dialog && (!root.contains(dialog) || dialog===node || !byKey(root,dialog))) continue;
          if (!byKey(dialog??root,node)) continue;
          const {attribute,key} = identify(node);
          const has = (css:string)=>node.matches(css)||!!node.querySelector(css);
          const kind = has('table,[role=grid],.VirtualTable') ? 'table'
            : has('input[type=file]') ? 'file'
            : has('select,[role=combobox],input[type=radio],input[type=checkbox],.ant-select') ? 'choice'
            : has('button,[role=button],input[type=submit],input[type=button]') ? 'button'
            : has('input,textarea') ? 'field' : 'text';
          if (intent.write && kind!=='button' && kind!=='file' && kind!=='table') continue;
          if ((intent.action==='fill'&&kind!=='field') || (intent.action==='select'&&kind!=='choice')) continue;
          let objectId:string|undefined;
          for (const guard of intent.guards) {
            const owners = controls(guard.component,guard.selector).filter(n=>n.closest(pageSelector)===root &&
              (!n.closest(dialogSelector)||n.closest(dialogSelector)===dialog));
            if (owners.length!==1) continue;
            const g = owners[0];
            const input = g.matches('input,textarea,select') ? g : g.querySelector('input,textarea,select');
            const raw = g.getAttribute('data-value') ?? (input as HTMLInputElement|null)?.value ?? g.textContent?.trim();
            if (raw===guard.expected) {objectId=guard.expected;break;}
          }
          if ((intent.write||intent.guards.length||kind==='button'||kind==='file') && !objectId) continue;
          found.push({page:route,control:intent.control,attribute,componentKey:key,kind,
            visible:true,matches:1,objectId,frame:anchor,container:dialog?identify(dialog):undefined});
        } catch {
          // Existing Playwright-only locators are not CSS. Do not guess a replacement.
        }
      }
      return found;
    },{intents:local,masked:maskedFields,anchor:info?.anchor});
    for (const candidate of candidates) {
      const parsed = discoverySchema.safeParse(candidate);
      if (parsed.success) observations.push(parsed.data);
    }
  }
  // The same logical target in multiple frames is ambiguous, even if each frame was unique.
  const byControl = new Map<string,Discovery|null>();
  for (const entry of observations) {
    const old = byControl.get(entry.control);
    if (!old && old!==null) byControl.set(entry.control,entry);
    else if (JSON.stringify(old)!==JSON.stringify(entry)) byControl.set(entry.control,null);
  }
  return [...byControl.values()].filter((v):v is Discovery=>v!==null);
}
