import type { Frame, Locator, Page } from 'playwright';
import { setTimeout as wait } from 'node:timers/promises';
import { AssertionFailure, Blocked, type BrowserOptions, type UiStep } from '../types.js';
import { one, quoted, readState, type Scope } from './dom.js';
import { choose, chooseFile, fillControl, rowFor } from './form.js';
import { readOptions } from './native-ui.js';
import { collectChoices } from './options.js';

type Spec = BrowserOptions['components'][string];
export type OriginCheck = (url: string) => void;

async function retry<T>(probe: () => Promise<T | undefined>, timeout: number) {
  const start = Date.now();
  do {
    const seen = await probe();
    if (seen !== undefined) return seen;
    const remaining = timeout - (Date.now() - start);
    if (remaining <= 0) break;
    await wait(Math.min(remaining, Math.min(160, 30 + (timeout - remaining) / 4)));
  } while(true);
}

/** Resolve a visible page instance before searching for the control, including in subforms. */
export async function scopeOf(page: Page, spec: Spec, config: BrowserOptions, check: OriginCheck) {
  const timeout = config.timeoutMs;
  let frame = page.mainFrame();
  if (spec.frame) {
    const locator = await one(frame.locator(spec.frame).filter({visible:true}), '目标 iframe',timeout);
    const nested = await (await locator.elementHandle()).contentFrame();
    if (!nested) throw new Blocked('目标 iframe 暂不可读取');
    check(nested.url());
    frame = nested;
  }
  const scopeSelector = spec.scope || config.pageSelector;
  const scope: Scope = scopeSelector
    ? await one(frame.locator(scopeSelector).filter({visible:true}),'当前页面范围',timeout)
    : frame;
  return {scope,frame};
}

function controlCandidates(scope: Scope, spec: Spec, key: string) {
  if (spec.kind==='openForm') {
    if (!spec.scope || !spec.label || !['新增','变更'].includes(spec.label)) {
      throw new Blocked('打开表单必须限定已生效文件视图及“新增”或“变更”');
    }
    const button = scope.locator('button:visible:not(tbody *,form *,[role=dialog] *)');
    return [button.filter({hasText:new RegExp('^\\s*'+spec.label.split('').join('\\s*')+'\\s*$')})];
  }
  if (spec.kind === 'menuItem' && spec.label) {
    const text = scope.getByText(spec.label,{exact:true}).filter({visible:true});
    const menuSel = '.ant-menu-item,.ant-menu-submenu-title,.edocMenu-normalItem,.edocMenu-popoverItem,'+
      '.edocMenu-collMenuHeader,.inbiz-menu-item,[class*="menuItem"],[class*="Menu-item"]';
    const candidates = [
      scope.getByRole('menuitem',{name:spec.label,exact:true}).filter({visible:true}),
      scope.locator(menuSel).filter({has:text}).filter({visible:true}),
      scope.locator(menuSel).and(text)
    ];
    if (['.pageContainer_top','.pageContainer_left'].includes(spec.scope ?? '')) {
      candidates.push(text.and(scope.locator(':not(button,button *,[role=button],[role=button] *,form *,tbody *,[role=dialog] *)')));
      candidates.push(text);
    }
    return candidates;
  }
  if (spec.selector) return [scope.locator(spec.selector)];
  const escaped = quoted(key);
  const candidates = [
    scope.locator('[data-component-key=' + escaped + ']'),
    scope.locator('[controlid=' + escaped + ']'),
    scope.locator('[data-form-navigation-address=' + escaped + ']'),
  ];
  if (spec.label) candidates.push(scope.getByLabel(spec.label,{exact:true}));
  return candidates;
}

/** Only invert an option map when the display label identifies exactly one raw code. */
function toCode(label: string, spec: Spec) {
  if (!label) return '';
  if (!spec.options) return label;
  const matched = Object.entries(spec.options).filter(([,name]) => name === label);
  if (matched.length !== 1) throw new Blocked('控件显示值无法唯一映射到原码');
  return matched[0][0];
}

export class Component {
  private constructor(
    private readonly frame: Frame,
    private readonly scope: Scope,
    private readonly spec: Spec,
    private readonly key: string,
    private readonly timeout: number,
    private readonly check: OriginCheck
  ) {}

  static async resolve(page: Page, key: string, config: BrowserOptions, check: OriginCheck) {
    const spec: Spec = config.components[key] ?? {};
    const {scope, frame} = await scopeOf(page, spec, config, check);
    return new Component(frame,scope,spec,key,config.timeoutMs,check);
  }

  private async find() {
    this.check(this.frame.url());
    for (const candidate of controlCandidates(this.scope,this.spec,this.key)) {
      const count = await candidate.count();
      if (count > 1) throw new Blocked('组件 ' + this.key + ' 不唯一，请设置 scope 或 frame');
      if (count === 1) return candidate;
    }
  }

  async target() {
    const result = await retry(() => this.find(), this.timeout);
    if (!result) throw new Blocked('组件未定位：' + this.key);
    return result;
  }

  // This is only a wake-up signal. The caller still verifies the unique
  // control, value and business owner after the dialog/receipt race.
  signal(text?:string|RegExp){
    const [first,...more]=controlCandidates(this.scope,this.spec,this.key);
    const target=more.reduce((all,next)=>all.or(next),first).filter({visible:true});
    return text?target.filter({hasText:text}):target;
  }

  async inspect() {
    const state = await readState(await this.target());
    return { component:this.key, ...state };
  }

  async businessTarget(optional=false) {
    const target=optional?await this.find():await this.target();
    if(!target)return;
    if(await target.evaluate(el=>{
      const protectedFields='input[type=password],input.gxpPassword,[autocomplete=username],[autocomplete=one-time-code],'+
        '[autocomplete=current-password],[autocomplete=new-password],[name*="captcha" i],[placeholder*="验证码"],'+
        '.gui-signature,[data-private],[data-sensitive]';
      return !!el.closest(protectedFields)||!!el.querySelector(protectedFields)||
        !!el.closest('form:has(input[type=password]),.ant-modal:has(input.gxpPassword),.layui-layer:has(.gui-signature)');
    }))throw new Blocked('登录、留痕及敏感控件不能作为普通业务字段');
    return target;
  }

  async receiptValue(){
    const target=await this.businessTarget(true);
    if(!target)return;
    const state=await readState(target);
    if(!state.visible)return;
    if(await target.evaluate(n=>{
      const interactive='input:enabled:not([readonly]),textarea:enabled:not([readonly]),select:enabled,'+
        'button,[role=button],[contenteditable=true]';
      return n.matches(interactive)||!!n.querySelector(interactive);
    }))throw new Blocked('业务回执必须来自独立只读字段');
    return state.value?.trim();
  }

  async readChoices(picture?:()=>Promise<unknown>){
    return collectChoices((await this.businessTarget())!,this.frame,this.timeout,picture);
  }

  private async current() {
    const target = this.spec.valueSelector ? this.scope.locator(this.spec.valueSelector) : await this.find();
    if (!target || !await target.count()) return;
    if (await target.count() !== 1) throw new Blocked('取值目标不唯一：' + this.key);
    const state = await readState(target);
    if (state.valueKind === 'unknown' || state.value === undefined) return;
    if (state.valueKind === 'label') {
      if (!state.visible && !state.value) return;
      return toCode(state.value,this.spec);
    }
    return state.value;
  }

  /** Captures and business guards require a positive, readable, non-empty value. */
  async capture() {
    const value = await retry(async () => (await this.current())?.trim() || undefined, this.timeout);
    if (value === undefined) throw new Blocked('未能读取非空字段：' + this.key);
    return value;
  }

  /** Arm before the click: a stale validation banner must not satisfy a second attempt. */
  async watchMessage() {
    this.check(this.frame.url());
    const root = 'elementHandle' in this.scope ? await this.scope.elementHandle() : undefined;
    const escaped = quoted(this.key);
    const selector = this.spec.selector ??
      '[data-component-key=' + escaped + '],[controlid=' + escaped + '],[data-form-navigation-address=' + escaped + ']';
    const watcher = await this.frame.evaluateHandle(({root,selector,timeout})=>{
      const container = root ?? document;
      const current = () => [...container.querySelectorAll<HTMLElement>(selector)].filter(n=>
        n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden' && n.innerText.trim());
      const prior = new Map(current().map(n=>[n,n.innerText.trim()]));
      let finish: (text:string)=>void;
      const result = new Promise<string>(resolve=>{ finish=resolve });
      const observer = new MutationObserver(()=>{
        const visible = current();
        for(const node of prior.keys()) if(!visible.includes(node)) prior.delete(node);
        if(visible.length===1 && prior.get(visible[0])!==visible[0].innerText.trim())
          end(visible[0].innerText.trim().slice(0,600));
      });
      const timer = setTimeout(()=>end(''),timeout);
      function end(text:string){clearTimeout(timer);observer.disconnect();finish(text)}
      observer.observe(container,{childList:true,subtree:true,characterData:true,attributes:true});
      return {result,end};
    }, {root,selector:selector.replace(/:visible$/,''),timeout:this.timeout});
    await root?.dispose();
    return {
      read:()=>watcher.evaluate(w=>w.result),
      close:async()=>{await watcher.evaluate(w=>w.end('')).catch(()=>{});await watcher.dispose()}
    };
  }

  private async options(root: Locator, raw=false) {
    const current = await readState(root);
    const normalize=(o:{label:string;value?:string;disabled:boolean})=>{
      if(raw && o.value===undefined)
        throw new Blocked('列表只有显示文字，无法独立核对原码：'+this.key);
      return {...o,value:o.value??toCode(o.label,this.spec)};
    };
    if (current.options.length) {
      return current.options.map(normalize);
    }
    if (await root.evaluate(n => n.tagName === 'SELECT' || !!n.querySelector('select'))) return [];
    if(raw)return collectChoices(root,this.frame,this.timeout);
    const selector = root.locator('.ant-select-selector');
    if (!await selector.count()) throw new Blocked('没有可读取的选项控件：' + this.key);
    const panel = this.frame.locator('.ant-select-dropdown:visible');
    if (!await panel.count()) await selector.click();
    try {
      await one(panel, '下拉选项面板',this.timeout);
      const text = panel.locator('.ant-select-item-option-content:visible');
      await text.first().or(panel.locator('.ant-empty:visible').first()).first()
        .waitFor({state:'visible',timeout:this.timeout});
      const {rows,partial}=await panel.evaluate(readOptions);
      if(partial)throw new Blocked('虚拟列表未读全，不能按当前可见选项判定');
      return rows.map(o=>normalize({...o,value:o.value??undefined}));
    } finally {
      if (await panel.isVisible()) await selector.press('Escape');
    }
  }

  async assert(step: UiStep, seen: boolean) {
    const value = step.value;
    let choices:UiStep['choices'];
    let observed = false;
    const matches = await retry(async () => {
      if (step.action === 'assertEmpty' || step.action === 'assertValue') {
        const current = await this.current();
        observed ||= current !== undefined;
        return current !== undefined && current === (step.action === 'assertEmpty' ? '' : value) || undefined;
      }
      const root = await this.find();
      if (!root) return step.action === 'assertHidden' && seen || undefined;
      observed = true;
      const visible = await root.isVisible();
      if (step.action === 'assertHidden') return !visible || undefined;
      if (!visible) return;
      switch (step.action) {
        case 'wait': case 'assertVisible': return true;
        case 'assertMessage':
          if (!value) throw new Blocked('缺少期望的提示文字');
          return (await root.innerText()).includes(value) || undefined;
        case 'assertText': return (await root.innerText()).trim() === value || undefined;
        case 'assertOptions':
          if (value === undefined) throw new Blocked('缺少期望的选项');
          return (await this.options(root)).map(o=>o.value).join(',') === value || undefined;
        case 'assertChoices': {
          if(!step.choices?.length)throw new Blocked('缺少待核对的原码和文字');
          choices=await this.options(root,true);
          return choices.length===step.choices.length && step.choices.every((expected,i)=>{
            const actual=choices![i];
            return actual.value===expected.value && actual.label===expected.label &&
              (expected.disabled===undefined || actual.disabled===expected.disabled);
          }) || undefined;
        }
        case 'assertReadOnly': {
          const state = await readState(root);
          return (state.readOnly || state.disabled) === (value !== 'false') || undefined;
        }
        case 'assertRequired': return (await readState(root)).required === (value !== 'false') || undefined;
        default: throw new Blocked('不支持的断言：' + step.action);
      }
    },this.timeout);
    if (matches) return choices?JSON.stringify(choices):undefined;
    if (!observed || step.action === 'wait') throw new Blocked('无法验证目标或取值：' + this.key);
    if (choices) throw new AssertionFailure(this.key+' 的选项原码、名称或顺序不符：'+JSON.stringify(choices));
    throw new AssertionFailure(this.key + ' 未满足 ' + step.action);
  }

  async interact(step: UiStep, verify: () => Promise<void>) {
    const target = await this.target();
    await target.waitFor({state:'visible',timeout:this.timeout});
    const {action,value} = step;
    if (['fill','select','selectRow'].includes(action) && value === undefined) {
      throw new Blocked('缺少操作值：' + this.key);
    }
    if (action === 'selectRow') {
      const row = await rowFor(target,value!,this.frame,this.timeout,verify,!step.ordinal);
      if(step.ordinal && !await row.evaluate((node,ordinal)=>{
        const visibleRows=[...node.parentElement!.querySelectorAll(':scope > tr,:scope > [role=row]')]
          .filter(r=>r.getClientRects().length && !r.classList.contains('ant-table-measure-row'));
        return visibleRows[ordinal-1]===node;
      },step.ordinal)) throw new Blocked('业务键与页面行号不符：'+this.key);
      await verify();
      if (this.spec.kind === 'rowCheckbox') return row.getByRole('checkbox').check();
      if (this.spec.kind === 'rowOpen') return row.dblclick();
      return row.click();
    }
    await verify();
    switch (action) {
      case 'click': return target.click();
      case 'fill': return fillControl(target,value!,this.frame,this.timeout);
      case 'select':
        if (this.spec.kind==='filePicker') {
          return chooseFile(target,value!,this.frame,this.timeout,verify,this.spec.label,this.spec.readySelector);
        }
        return choose(target,value!,this.spec.options?.[value!] ?? value!,this.frame,this.timeout);
      case 'clear': {
        if (await target.locator('.ant-select,.ant-picker').count()) {
          await target.hover();
          return target.locator('.ant-select-clear,.ant-picker-clear').click();
        }
        return fillControl(target,'',this.frame,this.timeout);
      }
      default: throw new Blocked('未支持交互：' + action);
    }
  }
}
