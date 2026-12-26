import { realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Page, Frame, Locator } from 'playwright';
import { assertMember, auditPresent, handleAudit, selectIdentity, tableAction, type Audit } from '../adapters/business.js';
import { Component, scopeOf } from '../adapters/component.js';
import { fillBatch } from '../adapters/batch.js';
import { searchTable } from '../adapters/form.js';
import { inventory, maskedFields, one, quoted, readState } from '../adapters/dom.js';
import { observePage } from '../map/learn-page.js';
import type { MenuCache } from '../map/learning.js';
import { menuEntry } from '../map/menu.js';
import { followMenu, spaAddress } from './menu.js';
import { taskColumns, type TableBinding } from '../adapters/task-table.js';
import { Sessions, challengeSelector, challengeText } from './session.js';
import { watchReceipt, type ReceiptWatch } from './receipt.js';
import { publicPage } from './live.js';
import type { TabControl } from './control.js';
import { accountKey, type AccountPolicy, type Settings } from '../config.js';
import { extractJsonPath, redact, type NetworkRecord, type TelemetrySnapshot } from './telemetry.js';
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

// Lock a whole browser action, including its checks, side effects and signature.
// The controller handles nested calls on the same physical tab.
const runTab=Symbol('runTab');
function tabAction<Args extends unknown[],T>(action:(this:BrowserDriver,role:string,...args:Args)=>Promise<T>){
  return function(this:BrowserDriver,role:string,...args:Args){
    return this[runTab](role,()=>action.call(this,role,...args));
  };
}

export class BrowserDriver {
  private readonly sessions: Sessions;
  private readonly control?:TabControl;
  private readonly seen = new WeakMap<Page,Set<string>>();

  private readonly audit?:Audit;
  private readonly roleAudits?:Map<string,Audit>;
  constructor(private readonly config: BrowserOptions, options: {
    autoLogin?:boolean; environment?:string; automation?:AccountPolicy; sessions?:Sessions; audit?:Audit; roleAudits?:Map<string,Audit>;
    pendingWrite?:(role:string)=>boolean; control?:TabControl;
  } = {}) {
    this.sessions = options.sessions ?? new Sessions(config, options.autoLogin, options.environment, options.automation,options.pendingWrite);
    this.audit=options.audit;
    this.roleAudits=options.roleAudits;
    this.control=options.control;
  }

  async [runTab]<T>(role:string,work:()=>Promise<T>):Promise<T>{
    const {runId}=this.sessions;
    if(!this.control||!runId)return work();
    return this.control.run(runId,this.sessions.sessionKey(role),work);
  }

  // Call between actions only. Never sign in or open a page to hand it off.
  async requestHuman(role:string):Promise<void>{
    const {runId}=this.sessions;
    if(!this.control||!runId)throw new Blocked('当前批次未启用人工接管');
    const identity=this.sessions.sessionKey(role);
    const entry=this.sessions.get(role);
    if(entry.owner!==this.sessions||this.sessions.livePage(identity)!==entry.page||
       !await publicPage(entry.page,this.config.identitySelector,identity).catch(()=>false)||
       this.sessions.livePage(identity)!==entry.page||entry.owner!==this.sessions)
      throw new Blocked('只能接管当前泳道已核实的无头业务页，认证或敏感页不可接管');
    await this.control.request(runId,identity);
  }

  // Share the dedicated session, never another batch's page mapping or audit value.
  forBatch(components:BrowserOptions['components'],audit:Audit){
    return new BrowserDriver({...this.config,components},{sessions:this.sessions,control:this.control,audit});
  }

  forTask(components:BrowserOptions['components'],roleAudits:Map<string,Audit>){
    return new BrowserDriver({...this.config,components},{sessions:this.sessions,control:this.control,roleAudits});
  }

  forLane(config:Settings,pendingWrite?:(role:string)=>boolean,runId?:string):BrowserDriver{
    const sessions=this.sessions.forLane(config,pendingWrite,runId);
    return new BrowserDriver(sessions.config,{sessions,control:this.control});
  }
  prewarm(){return this.sessions.prewarm()}
  waitForHandback(){
    const {runId}=this.sessions;
    if(runId&&this.control?.has(runId))return this.control.drain(runId);
  }
  abortLane(){return this.sessions.abortLane()}
  hasOpenSessions(){return this.sessions.hasOpenSessions()}

  ready(role:string){return this.sessions.ready(role)}
  @tabAction
  async assertClean(role:string) {
    const {page}=this.sessions.get(role);
    if(this.sessions.drafts.has(page)||await page.locator('[data-unsaved=true]:visible,.ant-modal:visible,.layui-layer:visible').count())
      throw new Blocked('请本人先处理专用窗口内未保存的草稿或弹窗，再登记新批次');
  }

  @tabAction
  login(role:string, headless?:boolean,manual=false) { return this.sessions.login(role, headless,{manual}); }
  @tabAction
  openTestBrowser(role:string,options:{headless?:boolean;autoLogin?:boolean}={}) {
    return this.sessions.login(role,options.headless,{manual:options.autoLogin===false});
  }
  livePage(identity:string){return this.sessions.livePage(identity)}
  isHeadless(role:string){return this.sessions.get(role).headless}
  @tabAction
  session(role:string, fresh=false) { return this.sessions.session(role, fresh); }
  @tabAction
  watchReceipt(role:string,step?:UiStep){
    return watchReceipt(this.sessions.get(role).page,this.sessions.check,step);
  }
  @tabAction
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

  @tabAction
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

  @tabAction
  async reload(role:string) {
    const {page} = this.sessions.get(role);
    await page.reload({waitUntil:'domcontentloaded'});
    this.seen.delete(page);
    await this.session(role);
  }

  @tabAction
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

  @tabAction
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

  @tabAction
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

  @tabAction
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

  @tabAction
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

  @tabAction
  async discoverLearning(role:string,steps:UiStep[]) {
    await this.session(role);
    return observePage(this.sessions.get(role).page,this.config,steps,this.sessions.check);
  }

  private resolve(page: Page, component:string) {
    return Component.resolve(page,component,this.config,this.sessions.check);
  }

  @tabAction
  async inspect(role:string,component:string) {
    await this.session(role);
    const {page} = this.sessions.get(role);
    return (await this.resolve(page,component)).inspect();
  }

  @tabAction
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

  @tabAction
  async readChoices(role:string,component:string,file?:string) {
    await this.session(role);
    const control=await this.resolve(this.sessions.get(role).page,component);
    return control.readChoices(file?()=>this.screenshot(role,file):undefined);
  }

  @tabAction
  async assertMemberControl(role:string,component:string){
    const spec=this.config.components[component];
    if(spec?.kind==='member'||spec?.picker)return;
    const target=(await (await this.resolve(this.sessions.get(role).page,component)).businessTarget())!;
    if(!await target.evaluate(n=>{
      const picker='.inbiz-EformMemberSelect,[role=combobox],.ant-select,[data-type=member]';
      return n.matches(picker)||!!n.querySelector(picker);
    }))throw new Blocked('未识别为人员选择控件：'+component);
  }

  @tabAction
  async receiptValue(role:string,component:string){
    return (await this.resolve(this.sessions.get(role).page,component)).receiptValue();
  }

  @tabAction
  async receiptSignal(role:string,component:string,text?:string|RegExp){
    return (await this.resolve(this.sessions.get(role).page,component)).signal(text);
  }

  @tabAction
  async marker(role:string,component:string){
    const field=await (await this.resolve(this.sessions.get(role).page,component)).businessTarget(true);
    if(!field||!await field.isVisible())return;
    return (await readState(field)).value??'';
  }

  @tabAction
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

  @tabAction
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
    return ()=>this[runTab](role,async()=>{
      try{
        if(!await dialog.isVisible()||await modal.count()!==1||
          !await modal.evaluate((el,original)=>el===original,dialog))throw new Blocked('新增弹窗已变化，不自动关闭');
        const cancel=await one(modal.getByRole('button',{name:/^取\s*消$/}),'空白弹窗取消',this.config.timeoutMs);
        await this.session(role);
        await cancel.click();
        await dialog.waitForElementState('hidden',{timeout:this.config.timeoutMs});
      }finally{await dialog.dispose()}
    });
  }

  @tabAction
  async openMenu(role:string,pageKey:string,label?:string,module?:string,cache?:MenuCache) {
    const entry=menuEntry(pageKey,module);
    const direct=this.config.pages[pageKey]?pageKey:entry?.route;
    await this.assertClean(role);
    if(direct&&this.config.pages[direct]){
      await this.execute(role,{action:'open',component:direct});
      return label??entry?.title??pageKey;
    }
    await this.session(role);
    const account=this.sessions.get(role);
    const {page}=account;
    const actual=await followMenu(page,pageKey,entry,label,this.config.timeoutMs,this.sessions.check,
      async()=>{await this.session(role)},cache,account);
    this.seen.delete(page);
    return actual;
  }

  @tabAction
  async readTasks(role:string,component:string,search?:{taskId?:string;instanceId?:string}):Promise<{id:string;node:string;assignee:string;result?:string}[]> {
    await this.sessions.stepSession(role);
    const columns = this.config.components[component]?.taskColumns;
    if (!columns) throw new Blocked('任务表缺少 taskColumns 配置：' + component);
    const {page} = this.sessions.get(role);
    const grid = await (await this.resolve(page,component)).target();
    const timeout = this.config.timeoutMs;
    await grid.waitFor({state:'visible',timeout});
    const searched=search&&await searchTable(grid,search,async()=>{await this.sessions.beforeAction(role)});
    const loading=grid.locator('[aria-busy=true]:visible,.ant-spin-spinning:visible');
    if(searched)await loading.first().waitFor({state:'hidden',timeout});
    if (await loading.count()) {
      throw new Blocked('任务表正在刷新，无法确认实际待办');
    }
    let rows = grid.locator(columns.row).filter({visible:true});
    if(searched&&search?.taskId){
      const {frame}=await scopeOf(page,this.config.components[component],this.config,this.sessions.check);
      rows=rows.filter({has:frame.locator(columns.id).and(frame.getByText(search.taskId,{exact:true}))});
    }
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
    await this.sessions.beforeAction(role);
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

  private async upload(role:string, step:UiStep, control:Component,external?:ReceiptWatch) {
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
    const watch=external??await this.watchReceipt(role,step);
    try{
      await input.setInputFiles(file);
      await watch.wait(filename.waitFor({state:'visible',timeout}));
      await watch.wait(ready.waitFor({state:'visible',timeout}));
    }finally{if(!external)await watch.close()}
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

  @tabAction
  async visiblePages(role:string):Promise<string[]> {
    await this.session(role);
    return this.sessions.get(role).page.mainFrame().locator('[class*="pageContainer_"]:visible')
      .evaluateAll(nodes=>Array.from(new Set(nodes.flatMap(node=>
        Array.from(node.classList).filter(c=>c.startsWith('pageContainer_'))))));
  }

  /** A single role check for independent text inputs only. Not a general-purpose fast path. */
  @tabAction
  async executeBatch(role:string, steps:UiStep[], options:{emptyOnly?:boolean}={}) {
    const start = performance.now();
    await this.sessions.stepSession(role);
    const {page} = this.sessions.get(role);
    if(options.emptyOnly)this.sessions.drafts.add(page);
    const timings = await fillBatch(page,this.config,this.sessions.check,steps,options.emptyOnly===true);
    return {...timings,ms:Math.round(performance.now()-start)};
  }

  @tabAction
  async execute(role:string,step:UiStep,signal?:Locator,external?:ReceiptWatch):Promise<string|void> {
    const session=await this.sessions.stepSession(role);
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
      const menu=menuEntry(key);
      if(spaAddress(page.url(),url,menu)){
        await this.assertClean(role);
        await followMenu(page,key,menu,menu?.title,this.config.timeoutMs,this.sessions.check,
          async()=>{await this.session(role)},undefined,this.sessions.get(role),url);
      }else await page.goto(url,{waitUntil:'domcontentloaded'});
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
      } else if (action==='upload') await this.upload(role,step,control,external);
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
        let watch=external;
        try{
          await control.interact(step,async()=>{
            await verify();
            if(step.write&&action==='click')watch??=await this.watchReceipt(role,step);
          });
          let receipt:Locator|undefined;
          if(step.write&&spec.readySelector){
            const {frame}=await scopeOf(page,spec,this.config,this.sessions.check);
            receipt=frame.locator(spec.readySelector).filter({visible:true});
          }
          const observe=<T>(reading:Promise<T>)=>watch?watch.wait(reading):reading;
          if(audit){
            const waitForDialog=receipt?this.config.timeoutMs:Math.min(800,this.config.timeoutMs);
            if(spec.auditActivity||await observe(auditPresent(page,waitForDialog,receipt??signal)))
              await handleAudit(page,undefined,audit,this.config.timeoutMs,verify,this.sessions.check,receipt??signal,watch);
          }
          if(receipt)await observe(one(receipt,'保存回执：'+key,this.config.timeoutMs));
        }finally{if(!external)await watch?.close()}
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

  @tabAction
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

  private masks(page:Page){
    return page.frames().flatMap(frame => {
      try{this.sessions.check(frame.url())}catch{return [frame.locator('html')]}
      return [frame.locator(privateFields),frame.getByText(privateText),frame.locator(notices).filter({hasText:privateText}),
        frame.locator(dialogs+',form').filter({has:frame.locator(authInputs).filter({visible:true})}),
        ...(this.config.orgIdSelector ? [frame.locator(this.config.orgIdSelector)] : []),
        frame.locator(this.config.identitySelector),frame.locator(this.config.orgSelector)];
    });
  }

  /** A watchdog is an observer: it must not invoke session(), hover, recover or log in. */
  async diagnosticPage(role:string,filename:string):Promise<{
    pathname?:string;modalTitles?:string[];toasts?:string[];loading?:boolean;requests?:unknown[];
    consoleErrors?:unknown[];screenshot?:string;hidden?:boolean;
  }> {
    try{
      const entry=this.sessions.get(role);
      const {page,pin}=entry;
      if(!pin||!entry.headless)return {hidden:true};
      const url=page.url(),{pathname,hash}=new URL(url);
      if(/(?:^|\/)(?:login|signin|oauth|otp|mfa|captcha|auth)(?:\/|$)/i.test(pathname+hash))return {hidden:true};
      const safe=async()=>{
        if(this.sessions.get(role)!==entry||entry.owner!==this.sessions||entry.role!==role||
          entry.authenticating||page.url()!==url)return false;
        for(const frame of page.frames())this.sessions.check(frame.url());
        return publicPage(page,this.config.identitySelector,accountKey(pin.identity));
      };
      if(!await safe())return {hidden:true};
      const facts=await page.evaluate(()=>{
        const visible=(s:string)=>[...document.querySelectorAll<HTMLElement>(s)]
          .filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
        const labels=(s:string)=>visible(s).slice(-5).map(n=>n.innerText.trim().slice(0,200)).filter(Boolean);
        return {modalTitles:labels('.ant-modal-title,.layui-layer-title,.ant-drawer-title,[role=dialog] [role=heading]'),
          toasts:labels('.ant-message-notice,.ant-message-error,.ant-notification-notice,[role=alert]'),
          loading:visible('.ant-spin-spinning,[aria-busy=true]').length>0};
      });
      const result={pathname:redact(pathname),loading:facts.loading,modalTitles:facts.modalTitles.map(redact),
        toasts:facts.toasts.map(redact),...entry.telemetry.diagnostics()};
      const mask=this.masks(page);
      for(const frame of page.frames())mask.push(frame.locator('input,textarea,[contenteditable=true],canvas'));
      const png=await page.screenshot({mask,maskColor:'#475569',caret:'initial',timeout:650}).catch(()=>undefined);
      if(!await safe())return {hidden:true};
      if(!png)return result;
      await writeFile(filename,png,{flag:'wx',mode:0o600});
      return {...result,screenshot:filename};
    }catch{return {hidden:true}}
  }

  @tabAction
  async screenshot(role:string,file?:string) {
    await this.sessions.session(role, !file, !!file);
    const {page} = this.sessions.get(role);
    const png = await page.screenshot({path:file, mask:this.masks(page), maskColor:'#475569', animations:file?'disabled':'allow'});
    if (!file) this.sessions.check(page.url());
    return png;
  }
}
