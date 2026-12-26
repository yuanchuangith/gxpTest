import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Page, Frame, Locator } from 'playwright';
import { assertMember, auditPresent, handleAudit, selectIdentity, tableAction, type Audit } from '../adapters/business.js';
import { Component, scopeOf } from '../adapters/component.js';
import { fillBatch } from '../adapters/batch.js';
import { inventory, maskedFields, one, quoted, readState } from '../adapters/dom.js';
import { observePage } from '../map/learn-page.js';
import { taskColumns, type TableBinding } from '../adapters/task-table.js';
import { Sessions, challengeSelector, challengeText } from './session.js';
import type { AccountPolicy } from '../config.js';
import { extractJsonPath, type NetworkRecord, type TelemetrySnapshot } from './telemetry.js';
import { AssertionFailure, Blocked, type BrowserOptions, type UiStep } from '../types.js';

const dialogs='.ant-modal,.layui-layer,[role=dialog],[role=alertdialog]';
const errorBoxes='.ant-message-error,.ant-alert-error,.ant-notification-notice-error,.ant-form-item-explain-error,'+
  '.ant-modal-confirm-error,.ant-result-error,.ant-modal-error,.layui-layer-error,.error';
const notices=errorBoxes+','+dialogs+',[role=alert],.ant-message-notice,.ant-notification-notice';
const authInputs=maskedFields+','+challengeSelector+',input[autocomplete=username],'+
  'input[name*="password" i],input[name*="token" i],input[name*="secret" i]';
const privateFields=authInputs+',input[type=email],input[type=tel],[data-sensitive],[data-private],.gui-signature,.inbiz-EformMemberSelect';
// Do not copy a whole backend exception (including SQL or echoed authentication
// data) into a report just because it was displayed as a toast.
const privateText=new RegExp(challengeText.source+'|'+
  /密码|口令|密钥|凭据|电子签名|password|passwd|passcode|authorization|cookie|token|bearer|secret|\bpwd\b|https?:\/\/|\b(?:SQL|SELECT|UPDATE|DELETE FROM|INSERT INTO)\b|[?&]\w+=/i.source,'i');

async function cell(row: Locator, selector:string, timeout:number) {
  const field = await one(row.locator(selector).filter({visible:true}),'任务列',timeout);
  const value = (await field.innerText()).trim();
  if (!value) throw new Blocked('任务信息不完整');
  return value;
}

export class BrowserDriver {
  private readonly sessions: Sessions;
  private readonly seen = new WeakMap<Page,Set<string>>();

  private readonly audit?:Audit;
  private readonly roleAudits?:Map<string,Audit>;
  constructor(private readonly config: BrowserOptions, options: {
    autoLogin?:boolean; environment?:string; automation?:AccountPolicy; sessions?:Sessions; audit?:Audit; roleAudits?:Map<string,Audit>
  } = {}) {
    this.sessions = options.sessions ?? new Sessions(config, options.autoLogin, options.environment, options.automation);
    this.audit=options.audit;
    this.roleAudits=options.roleAudits;
  }

  // Share the dedicated session, never another batch's page mapping or audit value.
  forBatch(components:BrowserOptions['components'],audit:Audit){
    return new BrowserDriver({...this.config,components},{sessions:this.sessions,audit});
  }

  forTask(components:BrowserOptions['components'],roleAudits:Map<string,Audit>){
    return new BrowserDriver({...this.config,components},{sessions:this.sessions,roleAudits});
  }

  ready(role:string){return this.sessions.ready(role)}
  async assertClean(role:string) {
    const {page}=this.sessions.get(role);
    if(this.sessions.drafts.has(page)||await page.locator('[data-unsaved=true]:visible,.ant-modal:visible,.layui-layer:visible').count())
      throw new Blocked('请本人先处理专用窗口内未保存的草稿或弹窗，再登记新批次');
  }

  login(role:string, headless?:boolean,manual=false) { return this.sessions.login(role, headless,{manual}); }
  openTestBrowser(role:string,options:{headless?:boolean;autoLogin?:boolean}={}) {
    return this.sessions.login(role,options.headless,{manual:options.autoLogin===false,interactive:true});
  }
  session(role:string, fresh=false) { return this.sessions.session(role, fresh); }
  learn(role:string,page:string,mode:'start'|'stop') { return this.sessions.learn(role,page,mode); }
  close() { return this.sessions.close(); }

  telemetry(role:string, sinceTs=0): TelemetrySnapshot {
    return this.sessions.get(role).telemetry.snapshot(sinceTs);
  }

  requestFacts(role:string,sinceTs:number){
    return this.sessions.get(role).telemetry.requestFacts(sinceTs,this.config.allowedOrigins);
  }

  latestApi(role:string, urlPattern:string, sinceTs=0): NetworkRecord | undefined {
    return this.sessions.get(role).telemetry.latestMatching(urlPattern, sinceTs);
  }

  async waitForApi(role:string, urlPattern:string, timeoutMs?:number, sinceTs=0): Promise<NetworkRecord> {
    const {telemetry} = this.sessions.get(role);
    const deadline = Date.now() + (timeoutMs ?? this.config.timeoutMs);
    while (Date.now() < deadline) {
      const hit = telemetry.latestMatching(urlPattern, sinceTs);
      if (hit) return hit;
      await wait(40);
    }
    throw new Blocked(`等待接口响应超时：${urlPattern}`);
  }

  captureApiValue(role:string, urlPattern:string, jsonPath:string, sinceTs=0): string {
    const hit = this.latestApi(role, urlPattern, sinceTs);
    if (!hit || hit.responseJson === undefined) throw new Blocked(`未捕获到匹配接口 JSON：${urlPattern}`);
    const val = extractJsonPath(hit.responseJson, jsonPath);
    if (val === undefined || !val.trim()) throw new Blocked(`接口响应中未找到路径：${jsonPath}`);
    return val;
  }

  async reload(role:string) {
    const {page} = this.sessions.get(role);
    await page.reload({waitUntil:'domcontentloaded'});
    this.seen.delete(page);
    await this.session(role);
  }

  async selectMember(role:string, componentOrSelector:string, keyword:string, exactLabel?:string) {
    const {page} = this.sessions.get(role);
    const timeout = this.config.timeoutMs;
    const spec=this.config.components[componentOrSelector];
    const {frame}=await scopeOf(page,spec??{},this.config,this.sessions.check);
    const target=spec?await (await this.resolve(page,componentOrSelector)).target()
      :await one(frame.locator(componentOrSelector).filter({visible:true}),'成员选择控件',timeout);
    try{
      await selectIdentity(frame,target,spec??{},keyword,timeout,async()=>{await this.session(role)},exactLabel,spec?.kind==='department');
    }catch(e){
      if(e instanceof Blocked)throw e;
      throw new Blocked('选人未完成，请检查账号、弹窗和选中结果');
    }
  }

  async clickDynamic(role:string, options:{component?:string; selector?:string; label?:string; scope?:string}) {
    if (options.component && !options.selector && !options.label) {
      return this.execute(role, {action:'click', component:options.component});
    }
    const {page} = this.sessions.get(role);
    const timeout = this.config.timeoutMs;
    const root = options.scope ? await one(page.locator(options.scope).filter({visible:true}), '页面范围', timeout) : page;
    const target = options.selector
      ? root.locator(options.selector).filter({visible:true}).first()
      : root.getByRole('button', {name:options.label!}).or(root.getByText(options.label!, {exact:true})).filter({visible:true}).first();
    await target.waitFor({state:'visible', timeout});
    await target.click();
  }

  async fillDynamic(role:string, options:{component?:string; selector?:string; label?:string; scope?:string; value:string}) {
    if (options.component && !options.selector && !options.label) {
      return this.execute(role, {action:'fill', component:options.component, value:options.value});
    }
    const {page} = this.sessions.get(role);
    const timeout = this.config.timeoutMs;
    const root = options.scope ? await one(page.locator(options.scope).filter({visible:true}), '页面范围', timeout) : page;
    const target = options.selector
      ? root.locator(options.selector).filter({visible:true}).first()
      : root.getByLabel(options.label!, {exact:false}).filter({visible:true}).first();
    await target.waitFor({state:'visible', timeout});
    await target.fill(options.value);
    await target.blur();
  }

  async quickSnapshot(role:string) {
    const {page, telemetry} = this.sessions.get(role);
    let loggedIn = true;
    let sessionInfo: unknown;
    try {
      sessionInfo = await this.session(role);
    } catch (err) {
      loggedIn = false;
      sessionInfo = { error: err instanceof Error ? err.message : String(err) };
    }
    const info = await page.evaluate(() => {
      const isVis = (el: Element) => !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
      const containers = [...document.querySelectorAll('[class*="pageContainer_"]')]
        .filter(isVis)
        .flatMap(n => [...n.classList].filter(c => c.startsWith('pageContainer_')));
      const buttons = [...document.querySelectorAll('button,[role=button]')]
        .filter(isVis)
        .map(b => (b as HTMLElement).innerText?.trim())
        .filter(Boolean)
        .slice(0, 40);
      const modals = [...document.querySelectorAll('.ant-modal-title,.ant-drawer-title')]
        .filter(isVis)
        .map(m => (m as HTMLElement).innerText?.trim())
        .filter(Boolean);
      const toasts = [...document.querySelectorAll('.ant-message-notice,.ant-notification-notice,.ant-form-item-explain-error')]
        .filter(isVis)
        .map(t => (t as HTMLElement).innerText?.trim())
        .filter(Boolean);
      return { url: location.href, title: document.title, containers: [...new Set(containers)], buttons: [...new Set(buttons)], modals, toasts };
    });
    const controls = await inventory(page.mainFrame());
    return { loggedIn, session: sessionInfo, ...info, controlCount: controls.length, controls: controls.slice(0, 80), telemetry: telemetry.snapshot(Date.now() - 30000) };
  }

  async discover(role:string) {
    await this.session(role);
    const {page} = this.sessions.get(role);
    const frames = [];
    for (const frame of page.frames()) {
      try { this.sessions.check(frame.url()); } catch { continue; }
      const pages = await frame.locator('[class*="pageContainer_"]:visible').evaluateAll(nodes=>
        nodes.map(n=>Array.from(n.classList).find(c=>c.startsWith('pageContainer_'))));
      const controls = await inventory(frame);
      const main = frame===page.mainFrame();
      if (!pages.length) frames.push({main,pages,controls});
      for (const container of new Set(pages)) {
        if (!container) continue;
        frames.push({main,pages:[container],controls:controls.filter(c=>c.container===container)});
      }
    }
    return {origin:new URL(page.url()).origin,frames};
  }

  async discoverLearning(role:string,steps:UiStep[]) {
    await this.session(role);
    return observePage(this.sessions.get(role).page,this.config,steps,this.sessions.check);
  }

  private resolve(page: Page, component:string) {
    return Component.resolve(page,component,this.config,this.sessions.check);
  }

  async inspect(role:string,component:string) {
    await this.session(role);
    const {page} = this.sessions.get(role);
    return (await this.resolve(page,component)).inspect();
  }

  async readForm(role:string,components:string[]) {
    await this.session(role);
    const {page}=this.sessions.get(role);
    return Object.fromEntries(await Promise.all(components.map(async name=>{
      const control=await this.resolve(page,name);
      const target=(await control.businessTarget())!;
      const {value,valueKind,visible,disabled,readOnly,required}=await readState(target);
      if(value&&value.length>2048)throw new Blocked('请限定单个业务字段：'+name);
      return [name,{value,valueKind,visible,disabled,readOnly,required}] as const;
    })));
  }

  async readChoices(role:string,component:string,file?:string) {
    await this.session(role);
    const control=await this.resolve(this.sessions.get(role).page,component);
    return control.readChoices(file?()=>this.screenshot(role,file):undefined);
  }

  async assertMemberControl(role:string,component:string){
    const spec=this.config.components[component];
    if(spec?.kind==='member'||spec?.picker)return;
    const target=(await (await this.resolve(this.sessions.get(role).page,component)).businessTarget())!;
    if(!await target.evaluate(n=>{
      const picker='.inbiz-EformMemberSelect,[role=combobox],.ant-select,[data-type=member]';
      return n.matches(picker)||!!n.querySelector(picker);
    }))throw new Blocked('未识别为人员选择控件：'+component);
  }

  async receiptValue(role:string,component:string){
    return (await this.resolve(this.sessions.get(role).page,component)).receiptValue();
  }

  async receiptSignal(role:string,component:string,text?:string|RegExp){
    return (await this.resolve(this.sessions.get(role).page,component)).signal(text);
  }

  async marker(role:string,component:string){
    const field=await (await this.resolve(this.sessions.get(role).page,component)).businessTarget(true);
    if(!field||!await field.isVisible())return;
    return (await readState(field)).value??'';
  }

  async taskBinding(role:string,name:string,prior?:TableBinding){
    await this.session(role);
    const {page}=this.sessions.get(role);
    const spec=this.config.components[name]??{};
    const control=await this.resolve(page,name);
    const completed=name==='completedTasks';
    const direct=await control.businessTarget(true);
    if(direct||spec.selector)return taskColumns(direct??await control.target(),completed,prior);
    const {scope}=await scopeOf(page,spec,this.config,this.sessions.check);
    const tables=scope.locator('table:visible,[role=grid]:visible:not(:has(table))');
    await tables.first().waitFor({state:'visible',timeout:this.config.timeoutMs});
    const found=[];
    for(const table of await tables.all()){
      const anchor=await table.evaluate(el=>{
        const root=el.closest('[data-component-key],[controlid]');
        if(!root)return;
        const attribute=root.hasAttribute('data-component-key')?'data-component-key':'controlid';
        return {attribute,value:root.getAttribute(attribute)};
      });
      if(!anchor?.value)continue;
      const selector='['+anchor.attribute+'='+quoted(anchor.value)+']';
      if(await scope.locator(selector).count()!==1)continue;
      try{found.push({selector,binding:await taskColumns(table,completed,prior,true)})}
      catch(error){if(!(error instanceof Blocked))throw error}
    }
    if(found.length!==1)throw new Blocked('无法从实际表头唯一识别任务表：'+name);
    this.config.components[name]={...spec,selector:found[0].selector};
    return found[0].binding;
  }

  async openBlank(role:string,component:string) {
    await this.assertClean(role);
    const {page}=this.sessions.get(role);
    const spec=this.config.components[component]??{};
    const {frame}=await scopeOf(page,spec,this.config,this.sessions.check);
    const modal=frame.locator('.ant-modal:visible,.layui-layer:visible,[role=dialog]:visible:not(:has(.ant-modal))');
    if(await modal.count())throw new Blocked('已有弹窗，不接管其他表单');
    const button=(await (await this.resolve(page,component)).businessTarget())!;
    if(!await button.evaluate(n=>!n.closest('form,[role=dialog],tbody')&&
        /^(新增|添加|新增关联|新增历史关联|新增水印)$/.test((n.textContent??'').replace(/\s/g,''))))
      throw new Blocked('仅可进入独立空白新增弹窗');
    await this.session(role);
    await button.click();
    const dialog=await (await one(modal,'本次新增弹窗',this.config.timeoutMs)).elementHandle();
    return async()=>{
      try{
        if(!await dialog.isVisible()||await modal.count()!==1||
          !await modal.evaluate((el,original)=>el===original,dialog))throw new Blocked('新增弹窗已变化，不自动关闭');
        const cancel=await one(modal.getByRole('button',{name:/^取\s*消$/}),'空白弹窗取消',this.config.timeoutMs);
        await this.session(role);
        await cancel.click();
        await dialog.waitForElementState('hidden',{timeout:this.config.timeoutMs});
      }finally{await dialog.dispose()}
    };
  }

  async openMenu(role:string,pageKey:string,label?:string) {
    await this.session(role);
    await this.assertClean(role);
    const {page}=this.sessions.get(role);
    const items=page.locator('[role=menuitem],.ant-menu-item,.edocMenu-normalItem,.inbiz-menu-item').filter({visible:true});
    const byKey=items.and(page.locator('[data-form-navigation-address='+quoted(pageKey)+'],[data-component-key='+quoted(pageKey)+']'));
    const target=label&&!await byKey.count()?items.and(page.getByText(label,{exact:true}))
      .or(items.filter({has:page.getByText(label,{exact:true})})):byKey;
    const menu=await one(target,'菜单入口 '+pageKey,this.config.timeoutMs);
    const actual=await menu.evaluate(n=>{
      if(n.closest('form,tbody,[role=dialog]'))return;
      return (n.textContent??'').trim();
    });
    if(!actual||actual.length>80)throw new Blocked('未确定导航菜单范围：'+pageKey);
    await menu.click();
    return actual;
  }

  async readTasks(role:string,component:string):Promise<{id:string;node:string;assignee:string;result?:string}[]> {
    await this.session(role);
    const columns = this.config.components[component]?.taskColumns;
    if (!columns) throw new Blocked('任务表缺少 taskColumns 配置：' + component);
    const {page} = this.sessions.get(role);
    const grid = await (await this.resolve(page,component)).target();
    const timeout = this.config.timeoutMs;
    await grid.waitFor({state:'visible',timeout});
    if (await grid.locator('[aria-busy=true]:visible,.ant-spin-spinning:visible').count()) {
      throw new Blocked('任务表正在刷新，无法确认实际待办');
    }
    const rows = grid.locator(columns.row).filter({visible:true});
    const results = [];
    const ids = new Set<string>();
    for(const row of await rows.all()) {
      const [id,node,assignee] = await Promise.all([columns.id,columns.node,columns.assignee]
        .map(selector=>cell(row,selector,timeout)));
      if (ids.has(id)) throw new Blocked('任务 ID 不唯一');
      ids.add(id);
      if (columns.result) results.push({id,node,assignee,result:await cell(row,columns.result,timeout)});
      else results.push({id,node,assignee});
    }
    return results;
  }

  private async verify(role:string, step:UiStep) {
    const {page} = this.sessions.get(role);
    await this.sessions.session(role,Boolean(step.write));
    for(const guard of step.guards ?? []) {
      const control = await this.resolve(page,guard.component);
      const spec=this.config.components[guard.component];
      const audit=this.roleAudits?.get(role)??this.audit;
      if(audit&&spec?.kind==='member'&&guard.value===audit.identity.accountId){
        const {frame}=await scopeOf(page,spec,this.config,this.sessions.check);
        await assertMember(frame,await control.target(),spec,guard.value);
        continue;
      }
      if (await control.capture() !== guard.value) throw new Blocked('目标归属不一致：' + guard.component);
    }
    this.sessions.check(page.url());
  }

  private async upload(role:string, step:UiStep, control:Component) {
    if (!step.value || step.write !== 'upload') throw new Blocked('请指定授权上传的测试附件');
    if (path.isAbsolute(step.value) || step.value.includes(':')) throw new Blocked('仅支持测试附件相对路径');
    const dir = await realpath(this.config.fixtureDir);
    const file = await realpath(path.join(dir, step.value));
    const relative = path.relative(dir,file);
    if (path.isAbsolute(relative) || relative.startsWith('..') || !(await stat(file)).isFile()) {
      throw new Blocked('上传文件必须属于测试附件目录');
    }
    const root = await control.target();
    const timeout = this.config.timeoutMs;
    const input = await one(root.locator(':scope:is(input[type=file]),input[type=file]'),'上传控件',timeout);
    const basename = path.basename(file);
    const filename = root.getByText(basename,{exact:true});
    const selector = this.config.components[step.component]?.readySelector;
    // Revision forms can have previous attachments. Only a *new* completion
    // marker for the expected file is allowed to satisfy this step.
    const ready = selector
      ? root.locator(selector.replaceAll('{{filename}}',()=>quoted(basename)))
      : root.locator('.ant-upload-list-item-done').filter({hasText:basename});
    if (await filename.count() || await ready.filter({visible:true}).count()) {
      throw new Blocked('目标附件或完成标记已经存在，请配置当前修订的唯一上传目标');
    }
    await this.verify(role,step);
    await input.setInputFiles(file);
    await filename.waitFor({state:'visible',timeout});
    await ready.waitFor({state:'visible',timeout});
  }

  private async preview(role:string, step:UiStep, control:Component) {
    const selector = this.config.components[step.component]?.readySelector;
    if (!selector) throw new Blocked('需要预览正文加载完成标识 readySelector');
    const {context,page} = this.sessions.get(role);
    const started = new Set(context.pages());
    const loaded = async (frame:Frame) => {
      if (frame.url()==='about:blank') return false;
      this.sessions.check(frame.url());
      return !!await frame.locator(selector).filter({visible:true}).count();
    };
    if ((await Promise.all(page.frames().map(loaded))).some(Boolean)) throw new Blocked('已有预览窗口，请先关闭');
    await control.interact({...step,action:'click'},()=>this.verify(role,step));
    const end = Date.now() + this.config.timeoutMs;
    while (Date.now() < end) {
      for (const target of context.pages()) {
        if (target !== page && started.has(target)) continue;
        if ((await Promise.all(target.frames().map(loaded))).some(Boolean)) {
          if (target !== page) await target.close();
          else {
            const close = this.config.components[step.component]?.closePreviewSelector;
            if (close) {
              const button = await one(page.locator(close).filter({visible:true}),'预览关闭按钮',this.config.timeoutMs);
              await button.click();
              await button.waitFor({state:'hidden'});
            }
          }
          return;
        }
      }
      await wait(80);
    }
    throw new Blocked('预览正文未加载或未找到完成标记');
  }

  async visiblePages(role:string):Promise<string[]> {
    await this.session(role);
    return this.sessions.get(role).page.mainFrame().locator('[class*="pageContainer_"]:visible')
      .evaluateAll(nodes=>Array.from(new Set(nodes.flatMap(node=>
        Array.from(node.classList).filter(c=>c.startsWith('pageContainer_'))))));
  }

  /** A single role check for independent text inputs only. Not a general-purpose fast path. */
  async executeBatch(role:string, steps:UiStep[], options:{emptyOnly?:boolean}={}) {
    const start = performance.now();
    await this.session(role);
    const {page} = this.sessions.get(role);
    if(options.emptyOnly)this.sessions.drafts.add(page);
    const timings = await fillBatch(page,this.config,this.sessions.check,steps,options.emptyOnly===true);
    return {...timings,ms:Math.round(performance.now()-start)};
  }

  async execute(role:string,step:UiStep,signal?:Locator):Promise<string|void> {
    const session=await this.session(role);
    const {page} = this.sessions.get(role);
    const {component:key,action} = step;
    if (action === 'open') {
      const target = this.config.pages[key];
      if (!target) throw new Blocked('未登记页面入口：'+key);
      const url = new URL(target,this.config.baseUrl).href;
      this.sessions.check(url);
      if (step.guards?.length) await this.verify(role,step);
      const ready=this.config.components[key]?.readySelector;
      if(ready && page.url()===url && await page.locator(ready).filter({visible:true}).count()===1)return;
      if(this.audit||this.roleAudits)await this.assertClean(role);
      await page.goto(url,{waitUntil:'domcontentloaded'});
      if(ready)await one(page.locator(ready).filter({visible:true}),'业务页面就绪标识',this.config.timeoutMs);
      this.seen.delete(page);
      await this.session(role);
      return;
    }
    const seen = this.seen.get(page) ?? new Set<string>();
    this.seen.set(page,seen);
    const control = await this.resolve(page,key);
    const verify = () => this.verify(role,step);
    try {
      const spec=this.config.components[key]??{};
      if (['selectMember','selectDepartment','pickRecord','editRow','assertRow'].includes(action)){
        const {frame}=await scopeOf(page,spec,this.config,this.sessions.check);
        const root=await control.target();
        if(action==='selectMember'||action==='selectDepartment'){
          if(!step.value)throw new Blocked('缺少人员或部门目标');
          await selectIdentity(frame,root,spec,step.value,this.config.timeoutMs,verify,undefined,action==='selectDepartment');
        }else await tableAction(frame,root,spec,step,this.config.timeoutMs,verify);
      }else if (action.startsWith('assert') || action==='wait' || action==='capture') {
        if (step.guards?.length) await verify();
        if (action==='capture') return await control.capture();
        const observed=await control.assert(step,seen.has(key));
        if(observed){seen.add(key);return observed}
      } else if (action==='upload') await this.upload(role,step,control);
      else if (action==='preview') await this.preview(role,step,control);
      else {
        if(step.rejection){
          if(action!=='click'||!step.write||!step.guards?.length||await auditPresent(page))
            throw new Blocked('预期拦截前无法确认原单或弹窗归属');
          const message=await this.resolve(page,step.rejection.component);
          let watch:Awaited<ReturnType<Component['watchMessage']>>|undefined;
          try{
            await control.interact(step,async()=>{await verify();watch=await message.watchMessage()});
            return await watch!.read();
          } finally {await watch?.close()}
        }
        const audit=step.write&&action==='click'?(this.roleAudits?.get(role)??this.audit):undefined;
        if(audit&&(audit.identity.accountId!==session.identity||!step.guards?.length||await auditPresent(page)))
          throw new Blocked('无法确认审计弹窗归属');
        await control.interact(step,verify);
        let receipt:Locator|undefined;
        if(step.write&&spec.readySelector){
          const {frame}=await scopeOf(page,spec,this.config,this.sessions.check);
          receipt=frame.locator(spec.readySelector).filter({visible:true});
        }
        if(audit){
          // When a save already has a visible receipt there is no reason to wait for a dialog.
          const waitForDialog=receipt?this.config.timeoutMs:Math.min(800,this.config.timeoutMs);
          if(spec.auditActivity||await auditPresent(page,waitForDialog,receipt??signal))
            await handleAudit(page,undefined,audit,this.config.timeoutMs,verify,this.sessions.check,receipt??signal);
        }
        if(receipt)await one(receipt,'保存回执：'+key,this.config.timeoutMs);
      }
      if (['menuItem','openForm','filePicker'].includes(this.config.components[key]?.kind ?? '')) {
        await this.session(role);
      }
      if (action !== 'assertHidden') seen.add(key);
    } catch (e) {
      if (e instanceof Blocked || e instanceof AssertionFailure) throw e;
      // Do not pass Playwright's screenshots, HTML previews or typed values to the caller.
      throw new Blocked(key+' '+action+' 未完成，检查控件可操作性、登录状态与页面反馈');
    }
  }

  async visibleErrors(role:string){
    await this.session(role,true);
    const {page}=this.sessions.get(role);
    const errors:string[]=[];
    for(const frame of page.frames()){
      try{this.sessions.check(frame.url())}catch{continue}
      const messages=await frame.locator(notices).filter({visible:true}).evaluateAll((nodes,s)=>{
        const redacted=new RegExp(s.privateText,'i');
        return nodes.slice(-20).flatMap(n=>{
          const text=(n as HTMLElement).innerText.trim().replace(/\s+/g,' ');
          if(!text||(!n.matches(s.errorBoxes)&&
              !/失败|错误|出错|异常|不允许|无权|权限不足|未找到|超时|服务不可用|\b(?:error|failed|forbidden|exception)\b/i.test(text)))return [];
          const box=n.closest(s.dialogs)??n;
          return [n.closest(s.privateFields)||box.querySelector(s.privateFields)||redacted.test(box.textContent??'')?
            '页面报错（敏感内容已隐藏）':text.slice(0,180)];
        });
      },{errorBoxes,dialogs,privateFields,privateText:privateText.source});
      errors.push(...messages);
    }
    return errors;
  }

  async screenshot(role:string,file?:string) {
    await this.session(role, !file);
    const {page} = this.sessions.get(role);
    const mask = page.frames().flatMap(frame => {
      try{this.sessions.check(frame.url())}catch{return [frame.locator('html')]}
      return [frame.locator(privateFields),frame.getByText(privateText),frame.locator(notices).filter({hasText:privateText}),
        frame.locator(dialogs+',form').filter({has:frame.locator(authInputs).filter({visible:true})}),
        ...(this.config.orgIdSelector ? [frame.locator(this.config.orgIdSelector)] : []),
        frame.locator(this.config.identitySelector),frame.locator(this.config.orgSelector)];
    });
    const png = await page.screenshot({path:file, mask, maskColor:'#475569', animations:file?'disabled':'allow'});
    if (!file) this.sessions.check(page.url());
    return png;
  }
}
