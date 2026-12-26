import type { ElementHandle, JSHandle, Page } from 'playwright';
import { Blocked, type BrowserOptions, type Step, type UiStep } from '../types.js';
import { scopeOf, type OriginCheck } from './component.js';
import { authFields, quoted, type Scope } from './dom.js';

type Field = UiStep & {value:string};
type Spec = BrowserOptions['components'][string];
type Input = ElementHandle<HTMLInputElement | HTMLTextAreaElement>;
type EmptyGuard = {prepare:(index:number)=>boolean; finish:()=>boolean; close:()=>void};
const plainKinds = new Set(['text','input','textarea','plainText','number','password']);

// A scope change, guarded step or repeat starts a new group. The runner and
// browser must agree about the boundary before the first field is touched.
export function textGroup(steps:Step[], start:number, components:BrowserOptions['components']){
  const group:Field[]=[];
  const fields=new Set<string>();
  const head=steps[start];
  if(head?.action!=='fill')return group;
  const first=components[head.component];
  for(let i=start;i<steps.length;i++){
    const step=steps[i];
    if(step.action!=='fill'||step.write||step.guards?.length||step.saveAs||
      step.value===undefined||fields.has(step.component))break;
    const spec=components[step.component];
    if(spec?.frame!==first?.frame||spec?.scope!==first?.scope||
      (spec?.kind&&!plainKinds.has(spec.kind))||spec?.options||spec?.taskColumns)break;
    fields.add(step.component);
    group.push({...step,value:step.value});
  }
  return group;
}

function textInput(scope: Scope, key:string, spec?:Spec) {
  const name = quoted(key);
  const root = scope.locator(spec?.selector ||
    '[data-component-key='+name+'],[controlid='+name+'],[data-form-navigation-address='+name+']');
  const byKey = root.locator(':scope:is(input,textarea),input,textarea');
  const matches = !spec?.selector && spec?.label
    ? byKey.or(scope.getByLabel(spec.label,{exact:true})) : byKey;
  return matches.filter({visible:true});
}

/**
 * Resolve all fields before the first interaction. Keep references only for the lifetime
 * of this batch: a replacement DOM node must not inherit permission to receive a value.
 */
export async function fillBatch(page: Page, config: BrowserOptions, check: OriginCheck,
  requested: UiStep[], _emptyOnly:boolean) {
  if(!requested.length)throw new Blocked('填写组不能为空');
  const steps=textGroup(requested,0,config.components);
  if(steps.length!==requested.length)
    throw new Blocked(requested[steps.length].component+' 不属于本组独立输入框');
  const first = config.components[steps[0].component] ?? {};
  const {frame,scope} = await scopeOf(page,first,config,check);
  const inputs: Input[] = [];
  let guard: JSHandle<EmptyGuard> | undefined;
  let moved = false, failed = steps[0].component, count = 0;
  const invalidate = () => { moved = true; };
  const ensurePage = () => {
    if (moved || page.isClosed() || frame.isDetached()) throw new Blocked('填写时页面发生跳转');
    check(page.url());
    check(frame.url());
  };
  page.on('framenavigated',invalidate);
  try {
    const resolved = await Promise.allSettled(steps.map(s =>
      textInput(scope,s.component,config.components[s.component]).elementHandle({timeout:config.timeoutMs})));
    for (const result of resolved) if (result.status==='fulfilled') inputs.push(result.value as Input);
    const unresolved = resolved.findIndex(r=>r.status==='rejected');
    if (unresolved >= 0) {
      failed = steps[unresolved].component;
      throw new Blocked('未能定位唯一可见输入框');
    }
    ensurePage();
    const issue = await frame.evaluate(({inputs,authFields})=>{
      for (const [index,input] of inputs.entries()) {
        if (inputs.indexOf(input)!==index) return {index,reason:'多个字段指向同一个输入框'};
        if (!input.isConnected || !input.matches('input:not([type]),input[type=text],input[type=number],input[type=password],textarea')
          || input.matches(':disabled,[readonly],[aria-readonly=true],[aria-disabled=true],[list],'+
            '[role=combobox],[aria-controls],[aria-haspopup],[autocomplete=username],'+authFields)
          || input.closest('.ant-picker,.ant-calendar-picker,.ant-select,.inbiz-EformMemberSelect,'+
            '.ant-cascader-picker,.eformDatePicker')) {
          return {index,reason:'不是可独立编辑的普通文本框'};
        }
      }
    },{inputs,authFields});
    if (issue) {
      failed=steps[issue.index].component;
      throw new Blocked(issue.reason);
    }
    const start=performance.now();
    // Only reads are parallel. Focus, native Playwright input, and blur stay in page order.
    for (const [index,step] of steps.entries()) {
      failed=step.component;
      const input=inputs[index];
      ensurePage();
      if (guard) {
        // Focus can itself trigger a default. A beforeinput guard closes the gap between
        // the last read and Chromium inserting text; never erase a value to retry.
        const ready = await guard.evaluate((g,i)=>g.prepare(i),index);
        if (!ready) throw new Blocked('已有关联回填或无法聚焦，禁止覆盖');
        ensurePage();
      }
      await input.fill(step.value,{timeout:config.timeoutMs});
      if (guard) {
        if (!await guard.evaluate(g=>g.finish())) throw new Blocked('填入前已有值，已阻止覆盖');
      } else await input.evaluate(field=>field.blur());
      count++;
    }
    ensurePage();
    const filled=performance.now();
    const mismatch = await frame.evaluate(({inputs,values})=>inputs.findIndex((input,index)=>
      !input.isConnected || input.value !== values[index]),{inputs,values:steps.map(s=>s.value)});
    if (mismatch!==-1) {
      failed=steps[mismatch].component;
      throw new Blocked('失焦后的值与输入不一致');
    }
    return {count,fillMs:Math.round(filled-start),verifyMs:Math.round(performance.now()-filled)};
  } catch (err) {
    const reason = err instanceof Blocked ? err.message : '控件不可填写或页面已变化';
    throw new Blocked('批量填写中断于 '+failed+'；已输入 '+count+'/'+steps.length+'；'+reason);
  } finally {
    page.off('framenavigated',invalidate);
    if (guard) {
      await guard.evaluate(g=>g.close()).catch(()=>{ /* navigated away */ });
      await guard.dispose();
    }
    await Promise.allSettled(inputs.map(input=>input.dispose()));
  }
}
