import type { BrowserContext, Page, Request } from 'playwright';
import { Blocked, type BrowserOptions, type UiStep } from '../types.js';
import { one } from '../adapters/dom.js';
import { resolveRoleCredential, resolveLaneCredential, type ResolvedCredential } from '../credentials.js';
import { AccountPolicyBlocked, accountKey, assertAccountAllowed, isAccountAllowed, type AccountPolicy, type Settings } from '../config.js';
import { ChromiumPool } from './pool.js';
import { PageTelemetry } from './telemetry.js';
import { LoginRequired } from './login.js';

interface Session { identity:string; orgName:string; orgId?:string }
interface Account {
  page:Page; context:BrowserContext; telemetry:PageTelemetry; headless:boolean; pin?:Session;
  role:string; autoLogin:boolean; authenticating?:boolean; attempted?:boolean; route?:string;
  owner:Sessions; binding:string; menuRoutes:Map<string,string>;
}
type LoginState={loggedIn:boolean;autoLoginAttempted:boolean;captchaRequired?:boolean;message?:string};
type LoginResult=LoginState&{role:string;readyForLogin:boolean;reused:boolean;headless:boolean;background:boolean};
type NavControl = { kind:'menuItem'|'openForm'; label:string; scope?:string };
class SessionHub {
  readonly drafts=new WeakSet<Page>();
  readonly accounts=new Map<string,Account>();
  readonly opening=new Map<string,Promise<LoginResult>>();
  readonly hovered=new WeakMap<Page,string>();
  readonly process:ChromiumPool;
  org?:{orgName:string;orgId?:string};
  learning?:{role:string;page:string;target:Page;steps:UiStep[];menus:NavControl[]};

  constructor(readonly browser:BrowserOptions,readonly automation?:AccountPolicy){
    this.process=new ChromiumPool(browser);
  }
}
export const challengeSelector=[
  '[autocomplete~=one-time-code]', '[data-sitekey]', 'iframe[src*="captcha" i]', 'iframe[title*="captcha" i]',
  'img[src*="verify" i]', 'img[src*="captcha" i]', '.g-recaptcha', '.h-captcha',
  ...['captcha','otp','mfa','2fa','smsCode','sms_code','verifyCode','verificationCode','验证码','动态口令','动态码']
    .flatMap(term=>['id','name','placeholder','aria-label'].map(attr=>'input['+attr+'*="'+term+'" i]'))
].join(',');
export const challengeText=/验证码|动态口令|一次性密[码钥]|双因素认证|多因素认证|二次验证|滑动验证|身份验证器|\b(?:OTP|MFA|2FA|captcha|one[- ]time (code|password)|verification code)\b/i;
const displacedText=/(?:其他地方|其它地方|其他设备|其它设备|别处|异地)(?:已|重新)?登录|会话(?:已)?(?:失效|过期)|登录(?:状态|信息)?(?:已)?(?:失效|过期)/;
const notices='[role=alert],[role=dialog],[role=alertdialog],.ant-modal,.layui-layer,.ant-message-notice,.ant-notification-notice';
const challenge=(attempted=false)=>({loggedIn:false,autoLoginAttempted:attempted,captchaRequired:true,
  message:'检测到验证码、OTP 或多因素验证，已停止。请本人在专用窗口完成验证。'});
function verification(frame:Page|import('playwright').Frame,custom?:string){
  const fields=frame.locator(challengeSelector).or(frame.getByText(challengeText));
  return (custom?fields.or(frame.locator(custom)):fields).filter({visible:true}).first();
}
async function needsOwner(page:Page,custom?:string){
  return (await Promise.all(page.frames().map(frame=>verification(frame,custom).isVisible()))).some(Boolean);
}

const effectiveScope = '[class*="pageContainer_"]:visible:has(button:text-is("变更")):has(button:text-is("新增"))';

const analyticsHosts=new Set(['www.google-analytics.com','www.googletagmanager.com','hm.baidu.com','www.clarity.ms']);
function decorative(req:Request,origins:Set<string>){
  if(req.method()!=='GET'||req.isNavigationRequest())return false;
  const type=req.resourceType();
  if(!['font','image','script','ping'].includes(type))return false;
  const url=new URL(req.url());
  if(!/^https?:$/.test(url.protocol))return false;
  if(type==='image'){
    // Never infer decoration from an extension, an image size, or a business URL.
    return /^\/(?:assets|static)\/(?:images?\/)?(?:decorative-background|login-background|background-4k)(?:[.-][\da-f]{6,})?\.(?:jpg|jpeg|webp|png)$/i.test(url.pathname)
      &&!url.search;
  }
  if(origins.has(url.origin))return false;
  return type==='font'||analyticsHosts.has(url.hostname);
}

function reduceMotion(){
  const apply=()=>{
    const style=document.createElement('style');
    style.textContent='*,*::before,*::after{animation-duration:0.001ms!important;transition-duration:0.001ms!important}';
    document.documentElement.appendChild(style);
  };
  if(document.documentElement)return apply();
  const observer=new MutationObserver(()=>{
    if(!document.documentElement)return;
    observer.disconnect();
    apply();
  });
  observer.observe(document,{childList:true});
}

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
  private readonly hub:SessionHub;
  private readonly initializing=new Set<BrowserContext>();
  private readonly starting=new Set<Promise<LoginResult>>();
  private recent?:{page:Page;url:string;role:string;at:number};
  private revoked=false;
  private readonly origins: Set<string>;
  get drafts(){return this.hub.drafts}
  private get accounts(){return this.hub.accounts}
  private get opening(){return this.hub.opening}
  private get hovered(){return this.hub.hovered}

  constructor(readonly config: BrowserOptions, private readonly autoLogin = true, private readonly environment?:string,
    private readonly automation?:AccountPolicy, private readonly pendingWrite?:(role:string)=>boolean,
    hub?:SessionHub,readonly runId?:string) {
    this.hub=hub??new SessionHub(config,automation);
    this.origins = new Set(config.allowedOrigins.map(secureOrigin));
    this.check(config.baseUrl);
  }

  forLane(config:Settings,pendingWrite?:(role:string)=>boolean,runId=this.runId){
    this.active();
    if((this.environment&&config.environment!==this.environment)||config.browser.baseUrl!==this.config.baseUrl||
        config.browser.allowedOrigins.some(url=>!this.origins.has(secureOrigin(url))))
      throw new Blocked('并行泳道不能切换测试环境或扩大站点范围');
    return new Sessions({...config.browser,profileDir:this.config.profileDir},this.autoLogin,this.environment,
      config.automation,pendingWrite,this.hub,runId);
  }

  private active(){
    if(this.revoked)throw new Blocked('当前泳道已中止，禁止继续操作或重新登录');
  }

  async prewarm(){this.active();await this.hub.process.prewarm()}
  hasOpenSessions(){return [...this.accounts.values()].some(a=>a.context.pages().some(p=>!p.isClosed()))}

  check = (url: string) => {
    this.active();
    if (!this.origins.has(secureOrigin(url))) throw new Blocked('已阻止未登记的站点');
  };

  private role(role: string) {
    const item = this.config.roles[role];
    if (!Object.hasOwn(this.config.roles,role) || !/^[\w-][\w.-]*$/.test(item.account) || item.account.endsWith('.')) {
      throw new Blocked('未配置测试账号或账号目录不合法：' + role);
    }
    return item;
  }

  sessionKey(role:string) {
    const binding=this.role(role);
    const id=accountKey(binding.identity);
    const key=id==='@login'?binding.account:id;
    // A display ID is not necessarily a valid single Windows directory name.
    if(!key||/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(key)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(key))
      throw new Blocked('测试身份不能作为独立会话目录：'+role);
    return key;
  }

  private pending(role:string){
    const pending=this.pendingWrite;
    if(!pending)return false;
    const key=this.sessionKey(role);
    return Object.keys(this.config.roles).some(name=>pending(name)&&this.sessionKey(name)===key);
  }

  private async switchRole(role:string,account:Account){
    account.owner.active();
    if(account.role===role&&account.owner===this)return;
    if(accountKey(this.role(role).identity)!==account.binding)
      throw new Blocked('不能将动态登录目录与已绑定的测试身份混用');
    // After a restart the root may already have opened the signed-in page
    // for the original checkpoint. Only its exact role may inspect the receipt.
    const recovering=this.runId&&this.pendingWrite?.(role)&&account.role===role&&
      (account.owner.runId===this.runId||account.owner.config===this.hub.browser&&account.binding!=='@login');
    if(!recovering&&(this.pending(role)||account.owner.pending(account.role))||this.hub.learning?.target===account.page||
       await this.protectedPage(account.page,'expired'))
      throw new Blocked('同一账号有待核写入、草稿、弹窗或示教，已保留原角色现场，不能切换');
    this.hovered.delete(account.page);
    await account.page.mouse.move(0,0);
    this.active();
    account.owner=this;
    account.role=role;
  }

  get(role: string) {
    this.active();
    const account = this.accounts.get(this.sessionKey(role));
    if (!account || account.page.isClosed()) throw new Blocked('请先登录测试账号：' + role);
    account.owner.active();
    this.check(account.page.url());
    return account;
  }

  ready(role:string) {
    const entry=this.accounts.get(this.sessionKey(role));
    return {open:!!entry&&!entry.page.isClosed(),pinned:!!entry?.pin&&!entry.page.isClosed()};
  }

  /** The progress viewer must never create or sign in to a browser. */
  livePage(identity:string):Page|'hidden'|undefined {
    const id=accountKey(identity);
    if(!id||id==='@login'||!isAccountAllowed(this.automation,id))return;
    const entry=this.accounts.get(id);
    if(!entry||entry.page.isClosed())return;
    if(entry.binding!==id||!entry.headless||entry.authenticating||entry.owner.revoked||
        !entry.pin||accountKey(entry.pin.identity)!==id)return 'hidden';
    try{this.check(entry.page.url())}catch{return 'hidden'}
    return entry.page;
  }

  async login(role:string,background?:boolean,{manual=false}={}):Promise<LoginResult>{
    this.active();
    this.recent=undefined;
    const account=this.sessionKey(role);
    const identity=accountKey(this.role(role).identity);
    if(identity!=='@login'){
      assertAccountAllowed(this.automation,identity,'当前角色');
      assertAccountAllowed(this.hub.automation,identity,'原配置角色');
    }
    // Serialize first launch and re-authentication per identity, not globally.
    // A simultaneous caller must not retry an unsuccessful sign-in.
    const prior=this.opening.get(account);
    const open=()=>this.open(role,account,background!==false,this.autoLogin&&!manual);
    const work=prior?prior.then(first=>first.loggedIn?open():{...first,role}):open();
    this.opening.set(account,work);
    this.starting.add(work);
    try{return await work}
    finally{
      this.starting.delete(work);
      if(this.opening.get(account)===work)this.opening.delete(account);
    }
  }

  private async open(role:string,account:string,headless:boolean,allowAttempt:boolean):Promise<LoginResult>{
    this.active();
    const opened=this.accounts.get(account);
    if(!this.pendingWrite?.(role)&&this.pending(role))
      throw new Blocked('同一账号的其他角色有待核写入，请先核对原回执');
    const inspect=async(entry:Account,reused:boolean)=>{
      try{
        this.check(entry.page.url());
        await this.switchRole(role,entry);
        entry.autoLogin=allowAttempt;
        const state=await this.loginState(role,entry,allowAttempt,!reused);
        this.check(entry.page.url());
        if(state.loggedIn){
          if(entry.pin&&entry.authenticating){
            const target=entry.route;
            this.hovered.delete(entry.page);
            await this.session(role,true);
            // Resume only an already verified navigation. Never replay a form
            // post, an approval, a click sequence or an arbitrary URL.
            if(target&&entry.page.url()!==target){
              if(this.pending(role)||await this.protectedPage(entry.page))
                throw new Blocked('重登后有待核写入、草稿或弹窗，未恢复导航');
              await entry.page.goto(target,{waitUntil:'domcontentloaded'});
              await this.session(role,true);
            }
          }
          if(entry.headless&&entry.binding!=='@login'&&(!reused||entry.authenticating||state.autoLoginAttempted))
            await this.hub.process.save(account,entry.context);
          this.active();
          entry.authenticating=false;
          entry.attempted=false;
        }else if(entry.headless&&entry.authenticating){
          const challengeOnly=state.captchaRequired&&!entry.pin?'challenge':undefined;
          if(state.captchaRequired&&entry.pin&&await entry.page.locator(this.config.identitySelector).filter({visible:true}).count())
            throw new Blocked('已登录业务页触发身份验证，已保留当前页面，请本人核对');
          if(this.pending(role)||await this.protectedPage(entry.page,challengeOnly))
            throw new Blocked('检测到身份验证且有待核写入、草稿或弹窗，已保留现场，请本人先核对原回执');
          await entry.context.close();
          const reason=state.captchaRequired?'检测到验证码、OTP 或多因素验证':state.message?.replace(/。$/,'')??'登录未完成';
          state.message=reason+'。后台登录页已关闭，请本人显式调用 open_test_browser({role:'+
            JSON.stringify(role)+',headless:false,autoLogin:false}) 在可见窗口处理。';
        }
        return {role,readyForLogin:!entry.headless,reused,headless:entry.headless,
          background:state.loggedIn&&entry.headless,...state};
      }catch(error){
        if(error instanceof Blocked)throw error;
        // Playwright errors can include the exact text passed to fill().
        throw new Blocked('专用窗口登录未完成，请本人核对页面与登录状态，不重复提交');
      }
    };
    if(opened&&!opened.page.isClosed())return inspect(opened,true);
    if(opened?.context.pages().some(p=>!p.isClosed()))throw new Blocked('原账号还有其他页签，请先核对未保存内容');
    if(opened)await opened.context.close();
    const {config} = this;
    // Creating a fresh Chrome profile and loading its first document share
    // the startup budget. A short form-control timeout applies only afterwards.
    const startupMs=Math.max(config.timeoutMs,15000);
    const deadline=Date.now()+startupMs;
    const binding=accountKey(this.role(role).identity);
    const context=await this.hub.process.context(account,headless,binding!=='@login');
    this.initializing.add(context);
    let entry:Account;
    try {
      this.active();
      context.setDefaultTimeout(config.timeoutMs);
      if(headless)await context.addInitScript(reduceMotion);
      const page = context.pages()[0] ?? await context.newPage();
      entry={owner:this,binding,menuRoutes:new Map(),page,context,telemetry:new PageTelemetry(),headless,role,autoLogin:allowAttempt};
      await context.route('**/*',route => {
        const req = route.request();
        if(entry.owner.revoked)return route.abort('blockedbyclient');
        if(headless&&decorative(req,entry.owner.origins))return route.abort('blockedbyclient');
        if (req.isNavigationRequest() || !['GET','HEAD','OPTIONS'].includes(req.method())) {
          try {
            entry.owner.check(req.url());
            if (entry.authenticating && secureOrigin(req.url()) !== secureOrigin(config.baseUrl)) {
              return route.abort('blockedbyclient');
            }
          } catch { return route.abort('blockedbyclient'); }
        }
        return route.continue();
      });
      page.on('framenavigated',frame=>{
        if (frame === page.mainFrame()) {
          // A forced login redirect does not prove the business draft was saved.
          this.hovered.delete(page);
          entry.owner.recent=undefined;
        }
      });
      await this.recordMenus(context,page);
      await page.goto(config.baseUrl,{waitUntil:'domcontentloaded',timeout:Math.max(config.timeoutMs,deadline-Date.now())});
      this.check(page.url());
    } catch (err) {
      await context.close();
      if (err instanceof Blocked) throw err;
      throw new Blocked('无法进入测试站点，请检查测试地址、授权域和网络');
    }finally{this.initializing.delete(context)}
    // Register before inspecting. A role conflict or draft must retain its page.
    this.accounts.set(account,entry);
    context.on('close',()=>{
      if (this.accounts.get(account)?.context===context)this.accounts.delete(account);
    });
    return inspect(entry,false);
  }

  private verifyIdentity(role:string,identity:string,pin?:Session){
    assertAccountAllowed(this.automation,identity,'页面');
    const expected=accountKey(this.role(role).identity);
    if((expected!=='@login'&&accountKey(identity)!==expected)||(pin&&accountKey(pin.identity)!==accountKey(identity)))
      throw new Blocked('当前账号与指定测试身份不一致：'+role);
  }

  private credential(role:string){
    const root={environment:this.environment,browser:this.hub.browser,automation:this.hub.automation};
    const target=this.role(role).identity;
    if(this.config!==root.browser&&accountKey(root.browser.roles[role]?.identity??'')!==accountKey(target))
      return resolveLaneCredential(role,target,root);
    return resolveRoleCredential(role,undefined,root);
  }

  private async protectedPage(page:Page,ignore?:'expired'|'challenge'){
    if(this.drafts.has(page)||page.context().pages().length!==1)return true;
    return (await Promise.all(page.frames().map(frame=>{
      const unsaved=frame.locator('[data-unsaved=true],[data-dirty=true],.ant-drawer-open,.gui-signature,input.gxpPassword');
      let dialogs=frame.locator('.ant-modal,.layui-layer,[role=dialog],[role=alertdialog]');
      if(ignore==='expired'&&frame===page.mainFrame()){
        // A bare expiry notice is not an unsaved business form.
        dialogs=dialogs.filter({hasNotText:displacedText})
          .or(dialogs.filter({has:frame.locator('form,input,textarea,select,[contenteditable=true]')}));
      }else if(ignore==='challenge'){
        // A one-time code in a fresh sign-in dialog is not a business draft.
        dialogs=dialogs.filter({hasNotText:challengeText,hasNot:frame.locator(challengeSelector)});
      }
      return unsaved.or(dialogs).filter({visible:true}).first().isVisible();
    }))).some(Boolean);
  }

  private async loginState(role:string,entry:Account,allowAttempt:boolean,fresh:boolean,redirected=false):Promise<LoginState>{
    const {page}=entry;
    const {baseUrl,identitySelector,timeoutMs}=this.config;
    const origin=secureOrigin(baseUrl);
    const identity=page.locator(identitySelector).filter({visible:true});
    const password=page.locator('input[type=password]:visible');
    const notice=page.getByText(displacedText).filter({visible:true}).first();
    await identity.or(password).or(verification(page)).or(notice).first().waitFor({state:'visible',timeout:timeoutMs}).catch(()=>{});
    if(await needsOwner(page)){entry.authenticating=true;return challenge()}
    if(await notice.isVisible()&&(await identity.count()||!await password.count())){
      entry.authenticating=true;
      if(this.pending(role)||await this.protectedPage(page,'expired'))
        throw new Blocked('账号在其他地方登录或会话失效，有待核写入或草稿，已保留原单，不重登');
      if(!allowAttempt||redirected||entry.attempted||secureOrigin(page.url())!==origin)
        throw new Blocked('会话失效，请本人核对登录状态，不重复提交');
      if(await identity.count())this.verifyIdentity(role,await marker(page,identitySelector,'当前登录用户',timeoutMs),entry.pin);
      // GXP may leave a stale identity behind its sign-out dialog. Open only
      // the configured home page; no logout clicks or global cookie cleanup.
      await page.goto(baseUrl,{waitUntil:'domcontentloaded'});
      return this.loginState(role,entry,true,false,true);
    }
    if(await identity.count()){
      const actual=await marker(page,identitySelector,'当前登录用户',timeoutMs);
      try{
        this.verifyIdentity(role,actual,entry.pin);
        return {loggedIn:true,autoLoginAttempted:false};
      }catch(error){
        entry.authenticating=true;
        // Only a newly opened, clean test profile may discard a denied site's
        // previous login. Never sign out a reused window or another origin.
        if(!(error instanceof AccountPolicyBlocked)||!fresh||!allowAttempt||this.pending(role)||
           secureOrigin(page.url())!==origin||await this.protectedPage(page))throw error;
        const cred=this.credential(role);
        if(!cred)throw error;
        if(await needsOwner(page,cred.selectors.captchaSelector))return challenge();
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
      if(this.pending(role))throw new Blocked('有待核写入，已保留现场，请先核对原回执，不自动重登');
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

  private async organization(page:Page) {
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
    if(cached){
      const hidden=await page.locator(orgSelector).allTextContents();
      if(!hidden.length||hidden.length===1&&hidden[0].trim()===cached)return cached;
    }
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

  private rememberRoute(entry:Account) {
    const href=entry.page.url();
    if(entry.route===href)return;
    if(href===this.config.baseUrl){entry.route=undefined;return}
    const url=new URL(href),base=new URL(this.config.baseUrl);
    const sameSite=url.origin===base.origin&&!url.search&&!url.username&&!url.password;
    const menuRoute=url.pathname===base.pathname&&/^#\/?[\w/.-]+$/.test(url.hash);
    const known=Object.values(this.config.pages).some(route=>new URL(route,base).href===href);
    entry.route=sameSite&&href!==base.href&&(known||menuRoute)?href:undefined;
  }

  async session(role:string,fresh=false,maskedEvidence=false){
    this.recent=undefined;
    const value=await this.inspect(role,fresh,maskedEvidence);
    const {page}=this.get(role);
    if(!maskedEvidence)this.recent={role,page,url:page.url(),at:performance.now()};
    return value;
  }

  // The runner's explicit binding can cover exactly one immediate dispatch.
  // It never replaces the check at the actual click/upload/signature boundary.
  async stepSession(role:string){
    const recent=this.recent;
    this.recent=undefined;
    const entry=this.get(role);
    if(recent&&recent.role===role&&entry.role===role&&entry.owner===this&&entry.pin&&!entry.authenticating&&
       recent.page===entry.page&&recent.url===entry.page.url()&&performance.now()-recent.at<40)return {...entry.pin};
    return this.inspect(role);
  }

  beforeAction(role:string){
    this.recent=undefined;
    return this.inspect(role);
  }

  private async inspect(role: string, fresh=false, maskedEvidence=false): Promise<Session> {
    const account = this.get(role);
    const {page,pin} = account;
    // Capturing a redacted failure image may verify an existing pin, but must
    // not switch roles, start login or clear the live viewer's privacy pause.
    if(maskedEvidence&&(!pin||account.role!==role))throw new Blocked('仅允许当前已核实身份留存脱敏证据');
    await this.switchRole(role,account);
    const {identitySelector,orgIdSelector,orgSelector,orgHoverSelector,timeoutMs,orgName} = this.config;

    // Fast path: when already pinned and not forcing a fresh org hover check, read identity
    // (and inline org if visible) in a single browser evaluate (~0.5ms instead of 3+ locator roundtrips).
    if (pin && !fresh && (!account.authenticating||maskedEvidence)) {
      const quick = await page.evaluate(({idSel, oSel, orgIdSelector, notices, expired, challengeSelector}) => {
        const isVis = (el: Element) => !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
        const ids = [...document.querySelectorAll(idSel)].filter(isVis);
        const allOrgs = [...document.querySelectorAll(oSel)];
        const orgs = allOrgs.filter(isVis);
        const orgIds=orgIdSelector?[...document.querySelectorAll(orgIdSelector)].filter(isVis):[];
        return {
          interrupted:[...document.querySelectorAll(notices)].some(el=>isVis(el)&&new RegExp(expired).test(el.textContent??''))||
            [...document.querySelectorAll(challengeSelector)].some(isVis),
          orgId:orgIds.length===1?(orgIds[0] as HTMLElement).innerText.trim():undefined,
          idCount: ids.length,
          identity: ids.length === 1 ? ((ids[0] as HTMLElement).innerText || '').trim() : '',
          orgCount: orgs.length,
          hiddenOrg: !orgs.length&&allOrgs.length===1?allOrgs[0].textContent?.trim():undefined,
          org: orgs.length === 1 ? ((orgs[0] as HTMLElement).innerText || '').trim() : ''
        };
      }, {idSel: identitySelector, oSel: orgSelector,orgIdSelector,notices,expired:displacedText.source,challengeSelector}).catch(() => undefined);

      if (quick && (!quick.interrupted||maskedEvidence) && quick.orgId===pin.orgId && quick.idCount === 1 && quick.identity && quick.identity !== '@login') {
        this.verifyIdentity(role,quick.identity,pin);
        const cached=this.hovered.get(page);
        const cachedOrg = quick.orgCount === 1 && quick.org ? quick.org :
          (!quick.orgCount&&orgHoverSelector&&cached ? quick.hiddenOrg||cached : undefined);
        if (cachedOrg) {
          this.check(page.url());
          if ((orgName !== '@login' && cachedOrg !== orgName) || (this.hub.org && this.hub.org.orgName !== cachedOrg)) {
            throw new Blocked('登录机构已变化或与测试范围不一致');
          }
          if(!maskedEvidence)this.rememberRoute(account);
          return {...pin};
        }
      }
    }

    if(!maskedEvidence){
      const challengeVisible=await needsOwner(page);
      const identityVisible=await page.locator(identitySelector).filter({visible:true}).count();
      if(challengeVisible){
        account.authenticating=true;
        if(identityVisible||!pin)throw new Blocked(challenge().message);
      }
      if(pin&&!this.opening.has(this.sessionKey(role))&&(challengeVisible||
          await page.getByText(displacedText).filter({visible:true}).first().isVisible()||
          (!identityVisible&&await page.locator('input[type=password]:visible').count()))){
        const state=await this.login(role,undefined,{manual:!account.autoLogin});
        if(!state.loggedIn)throw new LoginRequired(state.message??'请本人核对登录状态');
        return {...pin};
      }
    }
    const identity=await marker(page,identitySelector,'当前登录用户',timeoutMs);
    this.verifyIdentity(role,identity,pin);
    const [organization,orgId] = await Promise.all([
      this.organization(page),
      orgIdSelector ? marker(page,orgIdSelector,'机构编号',timeoutMs) : undefined
    ]);
    this.check(page.url());
    if ((orgName !== '@login' && organization !== orgName)
        || (this.hub.org && (this.hub.org.orgName !== organization || this.hub.org.orgId !== orgId))) {
      throw new Blocked('登录机构已变化或与测试范围不一致');
    }
    if(maskedEvidence&&pin)return {...pin};
    this.hub.org ??= orgId ? {orgName:organization,orgId} : {orgName:organization};
    account.authenticating=false;
    account.attempted=false;
    if (!account.pin) {
      account.pin = {identity,...this.hub.org};
      account.telemetry.attach(page,()=>!!account.authenticating);
    }
    this.rememberRoute(account);
    return {...account.pin};
  }

  /** Retain no inputs, arbitrary button events, URLs, or generated container IDs. */
  private async recordMenus(context: BrowserContext, page: Page) {
    await context.exposeBinding('__cpmtestMenuSelection',(source, area:unknown, label:unknown) => {
      const entry = this.hub.learning;
      if (!entry || source.page !== page || entry.target!==page || entry.steps.length >= 40) return;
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
      if (this.hub.learning) throw new Blocked('请先结束进行中的示教');
      this.hub.learning = {role,page,target:this.get(role).page,steps:[],menus:[]};
      return {role,page,learning:true};
    }
    const entry = this.hub.learning;
    if (!entry || entry.role !== role || entry.page !== page) throw new Blocked('没有对应的示教任务');
    this.hub.learning = undefined;
    const components = Object.fromEntries(entry.menus.map((control,i) =>
      ['menu.' + page + '.' + (i+1),control]));
    return {role,page,steps:entry.steps,components,reviewRequired:true};
  }

  /** Revoke before the first await. Late automation cannot claim the next
   * lease or dispatch a request, even if the renderer has stopped responding. */
  async abortLane(){
    if(this.revoked)return;
    this.revoked=true;
    for(const [id,work] of this.opening)if(this.starting.has(work))this.opening.delete(id);
    const close=[...this.initializing].map(context=>context.close());
    for(const entry of this.accounts.values()){
      if(entry.owner!==this||!entry.headless||this.pending(entry.role)||this.hub.learning?.target===entry.page)continue;
      close.push((async()=>{
        if(!await this.protectedPage(entry.page))await entry.context.close();
      })());
    }
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      await Promise.race([Promise.allSettled(close),new Promise<void>(resolve=>{timer=setTimeout(resolve,350)})]);
    }finally{clearTimeout(timer)}
  }

  async close() {
    if(this.hub.browser!==this.config)return this.abortLane();
    await Promise.allSettled(this.opening.values());
    const results=await Promise.allSettled([...this.accounts.values()].map(async a=>{
      try{
        // Retain refreshed cookies only for the last verified account. Never
        // persist a challenge, an unbound page or a quarantined renderer.
        if(a.headless&&a.binding!=='@login'&&!a.authenticating&&!a.owner.revoked&&!a.page.isClosed()){
          const current=await a.page.locator(this.config.identitySelector).filter({visible:true})
            .allInnerTexts().catch(()=>[]);
          if(current.length===1&&accountKey(current[0])===a.binding)
            await this.hub.process.save(a.binding,a.context);
        }
      }finally{await a.context.close()}
    }));
    await this.hub.process.close();
    this.accounts.clear();
    this.hub.learning = undefined;
    this.hub.org=undefined;
    if(results.some(r=>r.status==='rejected'))throw new Blocked('未能完整保存或关闭专用测试会话，请核对目录和浏览器');
  }
}
