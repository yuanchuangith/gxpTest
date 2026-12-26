import { mkdir, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { Blocked, type BrowserOptions, type UiStep } from '../types.js';
import { one } from '../adapters/dom.js';
import { resolveRoleCredential, type ResolvedCredential } from '../credentials.js';
import { AccountPolicyBlocked, assertAccountAllowed, type AccountPolicy } from '../config.js';
import { PageTelemetry } from './telemetry.js';

interface Session { identity:string; orgName:string; orgId?:string }
interface Account {
  page:Page; context:BrowserContext; telemetry:PageTelemetry; headless:boolean; pin?:Session;
  minimized:boolean; authenticating?:boolean; attempted?:boolean;
}
type LoginState={loggedIn:boolean;autoLoginAttempted:boolean;captchaRequired?:boolean;message?:string};
type NavControl = { kind:'menuItem'|'openForm'; label:string; scope?:string };
export const challengeSelector=[
  '[autocomplete~=one-time-code]', '[data-sitekey]', 'iframe[src*="captcha" i]', 'iframe[title*="captcha" i]',
  'img[src*="verify" i]', 'img[src*="captcha" i]', '.g-recaptcha', '.h-captcha',
  ...['captcha','otp','mfa','2fa','smsCode','sms_code','verifyCode','verificationCode','验证码','动态口令','动态码']
    .flatMap(term=>['id','name','placeholder','aria-label'].map(attr=>'input['+attr+'*="'+term+'" i]'))
].join(',');
export const challengeText=/验证码|动态口令|一次性密[码钥]|双因素认证|多因素认证|二次验证|滑动验证|身份验证器|\b(?:OTP|MFA|2FA|captcha|one[- ]time (code|password)|verification code)\b/i;
const challenge=(attempted=false)=>({loggedIn:false,autoLoginAttempted:attempted,captchaRequired:true,
  message:'检测到验证码、OTP 或多因素验证，已停止。请本人在专用窗口完成验证。'});
function verification(frame:Page|import('playwright').Frame,custom?:string){
  const fields=frame.locator(challengeSelector).or(frame.getByText(challengeText));
  return (custom?fields.or(frame.locator(custom)):fields).filter({visible:true}).first();
}
async function needsOwner(page:Page,custom?:string){
  return (await Promise.all(page.frames().map(frame=>verification(frame,custom).isVisible()))).some(Boolean);
}

// A headless process cannot reveal its current tab for a human challenge. For an
// interactive background login, minimize Chrome itself so the very same tab can
// be restored without a second login, a refreshed challenge or a profile copy.
async function windowState(page:Page,windowState:'minimized'|'normal'){
  const cdp=await page.context().newCDPSession(page);
  try{
    const {windowId}=await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds',{windowId,bounds:{windowState}});
  }finally{await cdp.detach()}
}
const effectiveScope = '[class*="pageContainer_"]:visible:has(button:text-is("变更")):has(button:text-is("新增"))';

function secureOrigin(url: string) {
  try {
    const target = new URL(url);
    if (/^https?:$/.test(target.protocol) && !target.username && !target.password) {
      return target.origin;
    }
  } catch { /* never echo URL arguments */ }
  throw new Blocked('浏览器仅接受登记过的 HTTP(S) 站点');
}

async function marker(page: Page, selector: string, description: string, timeout: number) {
  const locator = await one(page.locator(selector).filter({visible:true}),description,timeout);
  const text = (await locator.innerText()).trim();
  if (!text || text === '@login') throw new Blocked('无法读取' + description);
  return text;
}

export class Sessions {
  readonly drafts=new WeakSet<Page>();
  private readonly accounts = new Map<string, Account>();
  private readonly hovered = new WeakMap<Page, string>();
  private readonly origins: Set<string>;
  private org?: {orgName:string;orgId?:string};
  private learning?: {role:string; page:string; steps:UiStep[]; menus:NavControl[]};

  constructor(readonly config: BrowserOptions, private readonly autoLogin = true, private readonly environment?:string,
    private readonly automation?:AccountPolicy) {
    this.origins = new Set(config.allowedOrigins.map(secureOrigin));
    this.check(config.baseUrl);
  }

  check = (url: string) => {
    if (!this.origins.has(secureOrigin(url))) throw new Blocked('已阻止未登记的站点');
  };

  private role(role: string) {
    const item = this.config.roles[role];
    if (!item || !/^[\w-][\w.-]*$/.test(item.account) || item.account.endsWith('.')) {
      throw new Blocked('未配置测试账号或账号目录不合法：' + role);
    }
    return item;
  }

  get(role: string) {
    const account = this.accounts.get(this.role(role).account);
    if (!account || account.page.isClosed()) throw new Blocked('请先登录测试账号：' + role);
    this.check(account.page.url());
    return account;
  }

  ready(role:string) {
    const entry=this.accounts.get(this.role(role).account);
    return {open:!!entry&&!entry.page.isClosed(),pinned:!!entry?.pin&&!entry.page.isClosed()};
  }

  async login(role:string,background?:boolean,{manual=false,interactive=false}={}){
    const requested=background??this.config.headless??false;
    const minimized=interactive&&requested;
    const headless=requested&&!minimized;
    const {account,identity} = this.role(role);
    if(identity!=='@login')assertAccountAllowed(this.automation,identity,'当前角色');
    const opened=this.accounts.get(account);
    const inspect=async(entry:Account,reused:boolean)=>{
      const show=async(minimize:boolean)=>{
        if(entry.headless||entry.minimized===minimize)return;
        await windowState(entry.page,minimize?'minimized':'normal');
        entry.minimized=minimize;
      };
      try{
        this.check(entry.page.url());
        const state=await this.loginState(role,entry,this.autoLogin&&!manual,!reused);
        this.check(entry.page.url());
        if(state.loggedIn){
          if(entry.pin&&entry.authenticating)await this.session(role,true);
          entry.authenticating=false;
          entry.attempted=false;
          // Rechecking a ready role must not repeatedly move or focus its window.
          if(interactive&&background!==undefined)await show(background);
        }else{
          if(!headless&&entry.headless)
            throw new Blocked('该账号已有后台页面。请先核对原测试窗口和未保存内容，再重启执行器进行本人登录。');
          await show(false);
        }
        return {role,readyForLogin:!entry.headless,reused,headless:entry.headless,
          background:state.loggedIn&&(entry.headless||entry.minimized),...state};
      }catch(error){
        await show(false).catch(()=>{});
        if(error instanceof Blocked)throw error;
        // Playwright errors can include the exact text passed to fill().
        throw new Blocked('专用窗口登录未完成，请本人核对页面与登录状态，不重复提交');
      }
    };
    if(opened&&!opened.page.isClosed())return inspect(opened,true);
    if(opened)await opened.context.close();
    const {config} = this;
    await mkdir(config.profileDir,{recursive:true});
    const parent = await realpath(config.profileDir);
    const dir = resolve(parent,account);
    await mkdir(dir,{recursive:true});
    if (dirname(await realpath(dir)) !== parent) throw new Blocked('不允许测试目录链接到其他目录');
    const {chromium}=await import('playwright');
    const args=['--no-first-run','--no-default-browser-check'];
    if(minimized){
      args.push('--start-minimized');
      // Minimized Chrome on Windows can drop to one frame per second after
      // typing. Playwright needs consecutive frames to verify a stable target.
      if(process.platform==='win32')args.push('--disable-frame-rate-limit');
    }
    const context = await chromium.launchPersistentContext(dir,{
      channel:config.channel ?? 'chrome', headless, serviceWorkers:'block',
      viewport:{width:1440,height:940},acceptDownloads:false,
      args,
      timeout:Math.max(config.timeoutMs,15000)
    });
    let entry:Account;
    try {
      context.setDefaultTimeout(config.timeoutMs);
      const page = context.pages()[0] ?? await context.newPage();
      entry={page,context,telemetry:new PageTelemetry(),headless,minimized};
      await context.route('**/*',route => {
        const req = route.request();
        if (req.isNavigationRequest() || !['GET','HEAD','OPTIONS'].includes(req.method())) {
          try {
            this.check(req.url());
            if (entry.authenticating && secureOrigin(req.url()) !== secureOrigin(config.baseUrl)) {
              return route.abort('blockedbyclient');
            }
          } catch { return route.abort('blockedbyclient'); }
        }
        return route.continue();
      });
      if(minimized)await windowState(page,'minimized');
      let lastBase = '';
      page.on('framenavigated',frame=>{
        if (frame === page.mainFrame()) {
          const base = frame.url().split('#')[0];
          if (lastBase && base !== lastBase) {this.hovered.delete(page);this.drafts.delete(page)}
          lastBase = base;
        }
      });
      await this.recordMenus(context,page);
      await page.goto(config.baseUrl,{waitUntil:'domcontentloaded'});
      this.check(page.url());
    } catch (err) {
      await context.close();
      if (err instanceof Blocked) throw err;
      throw new Blocked('无法进入测试站点，请检查测试地址、授权域和网络');
    }
    // Register before inspecting. A policy rejection, a draft or an identity
    // challenge belongs to this window, not to a disposable retry.
    this.accounts.set(account,entry);
    context.on('close',()=>{
      if (this.accounts.get(account)?.context===context)this.accounts.delete(account);
    });
    return inspect(entry,false);
  }

  private verifyIdentity(role:string,identity:string,pin?:Session){
    assertAccountAllowed(this.automation,identity,'页面');
    const expected=this.role(role).identity;
    if((expected!=='@login'&&identity!==expected)||(pin&&pin.identity!==identity))
      throw new Blocked('当前账号与指定测试身份不一致：'+role);
  }

  private credential(role:string){
    return resolveRoleCredential(role,undefined,
      {environment:this.environment,browser:this.config,automation:this.automation});
  }

  private async protectedPage(page:Page){
    if(this.drafts.has(page)||page.context().pages().length!==1)return true;
    const protectedUI='[data-unsaved=true],[data-dirty=true],.ant-modal,.layui-layer,.ant-drawer-open,'+
      '[role=dialog],[role=alertdialog],.gui-signature,input.gxpPassword';
    return (await Promise.all(page.frames().map(frame=>
      frame.locator(protectedUI).filter({visible:true}).first().isVisible()))).some(Boolean);
  }

  private async loginState(role:string,entry:Account,allowAttempt:boolean,fresh:boolean):Promise<LoginState>{
    const {page}=entry;
    const {baseUrl,identitySelector,timeoutMs}=this.config;
    const origin=secureOrigin(baseUrl);
    const identity=page.locator(identitySelector).filter({visible:true});
    const password=page.locator('input[type=password]:visible');
    await identity.or(password).or(verification(page)).first().waitFor({state:'visible',timeout:timeoutMs}).catch(()=>{});
    if(await needsOwner(page)){entry.authenticating=true;return challenge()}
    if(await identity.count()){
      const actual=await marker(page,identitySelector,'当前登录用户',timeoutMs);
      try{
        this.verifyIdentity(role,actual,entry.pin);
        return {loggedIn:true,autoLoginAttempted:false};
      }catch(error){
        // Only a newly opened, clean test profile may discard a denied site's
        // previous login. Never sign out a reused window or another origin.
        if(!(error instanceof AccountPolicyBlocked)||!fresh||!allowAttempt||
           secureOrigin(page.url())!==origin||await this.protectedPage(page))throw error;
        const cred=this.credential(role);
        if(!cred)throw error;
        if(await needsOwner(page,cred.selectors.captchaSelector))return challenge();
        entry.authenticating=true;
        await page.evaluate(expected=>{
          if(location.origin!==expected)throw new Error('origin');
          localStorage.clear();
          sessionStorage.clear();
        },origin);
        // Cookies are host-scoped, not scoped by port. Do not touch shared
        // parent-domain cookies or a different site's login in this profile.
        await entry.context.clearCookies({domain:new URL(origin).hostname});
        await page.goto(baseUrl,{waitUntil:'domcontentloaded'});
        return this.loginState(role,entry,true,false);
      }
    }
    const login=await password.count()>0;
    if(login){
      entry.authenticating=true;
      if(entry.attempted)return {loggedIn:false,autoLoginAttempted:false,message:'登录尚未确认，请本人核对原窗口，不重复提交'};
      if(allowAttempt){
        if(secureOrigin(page.url())!==origin)throw new Blocked('登录页与登记的测试站点不同，未填写账号');
        if(await this.protectedPage(page))throw new Blocked('有未保存草稿或弹窗，请本人核对原窗口，不自动登录');
        const cred=this.credential(role);
        if(!cred)return {loggedIn:false,autoLoginAttempted:false,
          message:'请本人在终端运行 gxp-test.cmd set-account --role '+role+' 或手动登录专用窗口'};
        return this.tryAutoLogin(role,entry,cred);
      }
    }
    return {loggedIn:false,autoLoginAttempted:false,message:login?
      '需要本人在可见的专用 Chrome 登录，验证码也由本人填写。':'未识别到登录身份，请核对页面加载和身份定位。'};
  }

  /** One local login attempt. A human challenge takes precedence at every transition. */
  private async tryAutoLogin(role:string,entry:Account,cred:ResolvedCredential):Promise<LoginState>{
    const {page}=entry;
    const {identitySelector,timeoutMs,baseUrl}=this.config;
    const origin=secureOrigin(baseUrl);
    const idLoc=page.locator(identitySelector).filter({visible:true});
    const requiresOwner=()=>needsOwner(page,cred.selectors.captchaSelector);
    if(await requiresOwner())return challenge();
    const userInput=page.locator(cred.selectors.usernameSelector).filter({visible:true})
      .and(page.locator('input:not([type=password],[type=hidden],[placeholder*="验证码"],[name*="captcha" i],[id*="captcha" i])'));
    const passInput=page.locator(cred.selectors.passwordSelector).and(page.locator('input[type=password]:visible'));
    const submit=page.locator(cred.selectors.submitSelector).filter({visible:true});
    const counts=await Promise.all([userInput,passInput,submit].map(loc=>loc.count()));
    if(counts.some(count=>count!==1))return {loggedIn:false,autoLoginAttempted:false,
      message:'无法唯一定位账号、密码或登录按钮，请核对 credentials.local.json 中的选择器'};
    const stillLogin=async()=>{
      if(secureOrigin(page.url())!==origin||await idLoc.count()||await this.protectedPage(page))
        throw new Blocked('登录页面已变化，保留原窗口，未继续输入或提交');
      const formSite=await passInput.evaluate(input=>(input as HTMLInputElement).form?.action);
      const buttonSite=await submit.evaluate(button=>button.hasAttribute('formaction')?(button as HTMLButtonElement).formAction:undefined);
      if((formSite&&secureOrigin(formSite)!==origin)||(buttonSite&&secureOrigin(buttonSite)!==origin))
        throw new Blocked('登录表单目标站点不符');
    };
    if(await passInput.evaluate(n=>!!(n as HTMLInputElement).value))
      throw new Blocked('登录框已填写，请本人处理原窗口');
    await stillLogin();
    if(await requiresOwner())return challenge();
    assertAccountAllowed(this.automation,cred.username,'自动登录');
    entry.attempted=true;
    await userInput.fill(cred.username);
    if(await requiresOwner())return challenge(true);
    await stillLogin();
    if(await requiresOwner())return challenge(true);
    await passInput.fill(cred.password);
    if(await requiresOwner())return challenge(true);
    await stillLogin();
    if(await requiresOwner())return challenge(true);
    await submit.click();
    await idLoc.or(verification(page,cred.selectors.captchaSelector)).first()
      .waitFor({state:'visible',timeout:Math.max(timeoutMs,10000)}).catch(()=>{});
    if(await requiresOwner())return challenge(true);
    if(!await idLoc.count())return {loggedIn:false,autoLoginAttempted:true,
      message:'登录未确认，请本人核对账号或在可见窗口检查验证码，不要自动重试。'};
    this.verifyIdentity(role,await marker(page,identitySelector,'当前登录用户',timeoutMs),entry.pin);
    return {loggedIn:true,autoLoginAttempted:true,message:'自动登录成功'};
  }

  private async organization(page:Page, fresh:boolean) {
    const {orgSelector,orgHoverSelector,timeoutMs}=this.config;
    const read = async () => {
      const loc = page.locator(orgSelector).filter({visible:true});
      await loc.first().waitFor({state:'attached',timeout:timeoutMs}).catch(()=>{
        throw new Blocked('未找到默认登录机构');
      });
      const texts = [...new Set((await loc.allInnerTexts()).map(t => t.trim()).filter(Boolean))];
      if (texts.length !== 1 || texts[0] === '@login') {
        throw new Blocked(texts.length > 1 ? '默认登录机构不唯一，请限定页面、行或弹窗范围' : '无法读取默认登录机构');
      }
      return texts[0];
    };
    if (!orgHoverSelector || await page.locator(orgSelector).filter({visible:true}).count()) return read();
    const cached = this.hovered.get(page);
    if (!fresh && cached) return cached;
    const trigger = await one(page.locator(orgHoverSelector).filter({visible:true}),'机构菜单入口',timeoutMs);
    try {
      await trigger.hover();
      const org = await read();
      this.hovered.set(page,org);
      return org;
    } finally {
      // Never select an organization. GXP displays the current one on hover.
      await page.mouse.move(0,0);
      await page.locator(orgSelector).first().waitFor({state:'hidden',timeout:timeoutMs}).catch(()=>{});
    }
  }

  async session(role: string, fresh=false): Promise<Session> {
    const account = this.get(role);
    const {page,pin} = account;
    if((fresh||!pin)&&await needsOwner(page))throw new Blocked(challenge().message);
    const {identitySelector,orgIdSelector,orgSelector,orgHoverSelector,timeoutMs,orgName} = this.config;

    // Fast path: when already pinned and not forcing a fresh org hover check, read identity
    // (and inline org if visible) in a single browser evaluate (~0.5ms instead of 3+ locator roundtrips).
    if (pin && !fresh && !orgIdSelector) {
      const quick = await page.evaluate(({idSel, oSel}) => {
        const isVis = (el: Element) => !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
        const ids = [...document.querySelectorAll(idSel)].filter(isVis);
        const orgs = [...document.querySelectorAll(oSel)].filter(isVis);
        return {
          idCount: ids.length,
          identity: ids.length === 1 ? ((ids[0] as HTMLElement).innerText || '').trim() : '',
          orgCount: orgs.length,
          org: orgs.length === 1 ? ((orgs[0] as HTMLElement).innerText || '').trim() : ''
        };
      }, {idSel: identitySelector, oSel: orgSelector}).catch(() => undefined);

      if (quick && quick.idCount === 1 && quick.identity && quick.identity !== '@login') {
        this.verifyIdentity(role,quick.identity,pin);
        const cachedOrg = quick.orgCount === 1 && quick.org ? quick.org : (orgHoverSelector ? this.hovered.get(page) : undefined);
        if (cachedOrg) {
          this.check(page.url());
          if ((orgName !== '@login' && cachedOrg !== orgName) || (this.org && this.org.orgName !== cachedOrg)) {
            throw new Blocked('登录机构已变化或与测试范围不一致');
          }
          return {...pin};
        }
      }
    }

    const identity=await marker(page,identitySelector,'当前登录用户',timeoutMs);
    this.verifyIdentity(role,identity,pin);
    const [organization,orgId] = await Promise.all([
      this.organization(page,fresh || !pin),
      orgIdSelector ? marker(page,orgIdSelector,'机构编号',timeoutMs) : undefined
    ]);
    this.check(page.url());
    if ((orgName !== '@login' && organization !== orgName)
        || (this.org && (this.org.orgName !== organization || this.org.orgId !== orgId))) {
      throw new Blocked('登录机构已变化或与测试范围不一致');
    }
    this.org ??= orgId ? {orgName:organization,orgId} : {orgName:organization};
    account.authenticating=false;
    account.attempted=false;
    if (!account.pin) {
      account.pin = {identity,...this.org};
      account.telemetry.attach(page,()=>!!account.authenticating);
    }
    return {...account.pin};
  }

  /** Retain no inputs, arbitrary button events, URLs, or generated container IDs. */
  private async recordMenus(context: BrowserContext, page: Page) {
    await context.exposeBinding('__cpmtestMenuSelection',(source, area:unknown, label:unknown) => {
      const entry = this.learning;
      if (!entry || source.page !== page || this.get(entry.role).page !== page || entry.steps.length >= 40) return;
      this.check(source.frame.url());
      if (typeof label !== 'string' || !label || label.length>50 || typeof area !== 'string') return;
      if (area === 'effective' && ['新增','变更'].includes(label)) {
        entry.menus.push({label,kind:'openForm',scope:effectiveScope});
      } else if (['top','left','menu'].includes(area)) {
        entry.menus.push({label,kind:'menuItem',...(area==='menu'?{}:{scope:'.pageContainer_'+area})});
      } else return;
      entry.steps.push({action:'click',component:'menu.' + entry.page + '.' + entry.menus.length});
    });
    await context.addInitScript(() => {
      document.addEventListener('click',ev => {
        if (!ev.isTrusted || !(ev.target instanceof Element) ||
          ev.target.closest('input,textarea,[contenteditable=true],[role=dialog],form,tbody')) return;
        const target = ev.target;
        const item = target.closest('[role=menuitem],.ant-menu-item,.ant-menu-submenu-title,'+
          '.edocMenu-normalItem,.edocMenu-popoverItem,.edocMenu-collMenuHeader');
        const region = target.closest('.pageContainer_top,.pageContainer_left');
        const button = target.closest('button');
        let area = region?.matches('.pageContainer_top') ? 'top' : region ? 'left' : 'menu';
        let element = item || target;
        if (!item) {
          if (region && !target.closest('button,[role=button]')) {
            // Plain text is accepted only for the known GXP document navigation.
            if (!['文件','已生效文件'].includes(target.textContent?.trim() ?? '')) return;
          } else if (button && !region) {
            const list = button.closest('[class*="pageContainer_"]');
            const buttons = list?.querySelectorAll('button') ?? [];
            const labels = Array.from(buttons).filter(b=>b.getClientRects().length &&
              !b.closest('tbody,form,[role=dialog]')).map(b=>b.innerText.replace(/\s/g,''));
            if (!labels.includes('变更') || !labels.includes('新增')) return;
            area = 'effective';
            element = button;
          } else return;
        }
        if (!element.getClientRects().length || getComputedStyle(element).visibility==='hidden') return;
        const raw = (element as HTMLElement).innerText?.trim() ?? '';
        const label = area==='effective' ? raw.replace(/\s/g,'') : raw;
        if (!label || (area==='effective' && !['变更','新增'].includes(label))) return;
        if (/^(保存|暂存|提交|发布|删除|终止|撤销|同意|审批|退回|退出登录|切换机构)$/.test(label.replace(/\s/g,''))) return;
        const binding = (window as unknown as {
          __cpmtestMenuSelection:(area:string,label:string)=>Promise<void>
        }).__cpmtestMenuSelection;
        void binding(area,label).catch(()=>{});
      },true);
    });
  }

  async learn(role:string, page:string, mode:'start'|'stop') {
    await this.session(role);
    if (mode === 'start') {
      if (this.learning) throw new Blocked('请先结束进行中的示教');
      this.learning = {role,page,steps:[],menus:[]};
      return {role,page,learning:true};
    }
    const entry = this.learning;
    if (!entry || entry.role !== role || entry.page !== page) throw new Blocked('没有对应的示教任务');
    this.learning = undefined;
    const components = Object.fromEntries(entry.menus.map((control,i) =>
      ['menu.' + page + '.' + (i+1),control]));
    return {role,page,steps:entry.steps,components,reviewRequired:true};
  }

  async close() {
    await Promise.all([...this.accounts.values()].map(a=>a.context.close()));
    this.accounts.clear();
    this.learning = undefined;
  }
}
