import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Browser, BrowserContext } from 'playwright';
import { accountKey, assertAccountAllowed, type AccountPolicy } from '../config.js';
import { Blocked, type BrowserOptions } from '../types.js';

type Waiter={
  accounts:string[]; owner:string; start:()=>void;
};

/** Overlapping requests keep FIFO order. Unrelated accounts never wait on a busy lane. */
export class AccountLeasePool {
  private readonly held=new Map<string,string>();
  private readonly waiting:Waiter[]=[];

  constructor(private readonly policy?:AccountPolicy){}

  snapshot(){
    return {held:[...this.held].map(([account,owner])=>({account,owner})),
      waiting:this.waiting.map(({owner,accounts})=>({owner,accounts:[...accounts]}))};
  }

  async acquire(accounts:readonly string[],owner:string,signal?:AbortSignal):Promise<()=>void>{
    const ids=[...new Set(accounts.map(accountKey))].sort();
    if(!owner.trim()||!ids.length)throw new Blocked('租约必须指定任务和测试账号');
    for(const id of ids){
      if(!id||id==='yuan'||id==='@login')throw new Blocked('租约必须使用明确且允许的测试账号');
      assertAccountAllowed(this.policy,id,'租约');
    }
    return new Promise((resolve,reject)=>{
      const cancel=()=>{
        const at=this.waiting.indexOf(request);
        if(at!==-1)this.waiting.splice(at,1);
        reject(new Blocked('已取消等待账号租约'));
        this.dispatch();
      };
      const request:Waiter={accounts:ids,owner,start:()=>{
        signal?.removeEventListener('abort',cancel);
        for(const id of ids)this.held.set(id,owner);
        let released=false;
        resolve(()=>{
          if(released)return;
          released=true;
          for(const id of ids)this.held.delete(id);
          this.dispatch();
        });
      }};
      if(signal?.aborted)return cancel();
      signal?.addEventListener('abort',cancel,{once:true});
      this.waiting.push(request);
      this.dispatch();
    });
  }

  private dispatch(){
    const busy=new Set(this.held.keys());
    for(let i=0;i<this.waiting.length;){
      const request=this.waiting[i];
      const blocked=request.accounts.some(id=>busy.has(id));
      for(const id of request.accounts)busy.add(id);
      if(blocked){i++;continue}
      this.waiting.splice(i,1);
      request.start();
    }
  }
}

type StorageState=Awaited<ReturnType<BrowserContext['storageState']>>;

/** One process per daemon. Each identity keeps its own context and site-bound storage. */
export class ChromiumPool {
  private launch?:Promise<Browser>;
  constructor(private readonly config:BrowserOptions){}

  private async browser(){
    if(!this.launch){
      const launch=import('playwright').then(({chromium})=>chromium.launch({
        headless:true,channel:this.config.channel??'chrome',timeout:Math.max(15000,this.config.timeoutMs),
        args:['--no-first-run','--no-default-browser-check']
      }));
      this.launch=launch;
      const reset=()=>{if(this.launch===launch)this.launch=undefined};
      launch.then(browser=>browser.once('disconnected',reset),reset);
    }
    return this.launch;
  }

  async prewarm(){await this.browser()}

  private async profile(){
    const root=this.config.profileDir;
    await mkdir(root,{recursive:true,mode:0o700});
    if((await lstat(root)).isSymbolicLink())throw new Blocked('不允许测试目录链接到其他目录');
    return realpath(root);
  }

  private async stateFile(identity:string){
    const parent=await this.profile();
    const path=join(parent,identity+'-state.json');
    if(dirname(path)!==parent)throw new Blocked('登录状态目录无效');
    const info=await lstat(path).catch((e:NodeJS.ErrnoException)=>{
      if(e.code!=='ENOENT')throw e;
    });
    if(info&&(!info.isFile()||info.nlink!==1))throw new Blocked('不允许使用链接或非普通文件存储登录状态');
    return {path,exists:!!info};
  }

  private async restore(identity:string){
    const {path,exists}=await this.stateFile(identity);
    if(!exists)return;
    try{
      const state=JSON.parse(await readFile(path,'utf8')) as StorageState&{origin:string;identity:string};
      // Cookies are scoped by host, not port. Never transfer a login between two sites on the same host.
      if(state.origin!==new URL(this.config.baseUrl).origin||state.identity!==identity||
        !Array.isArray(state.cookies)||!Array.isArray(state.origins))throw new Error();
      return {cookies:state.cookies,origins:state.origins};
    }catch{throw new Blocked('本机登录状态文件已损坏或不属于当前站点及测试账号，请本人核对后处理')}
  }

  async save(identity:string,context:BrowserContext){
    const {path}=await this.stateFile(identity);
    const tmp=path+'.'+randomUUID()+'.tmp';
    try{
      const {origin}=new URL(this.config.baseUrl);
      const {cookies,origins}=await context.storageState();
      await writeFile(tmp,JSON.stringify({identity,origin,cookies,origins}),{flag:'wx',mode:0o600});
      await rename(tmp,path);
    }catch{
      await rm(tmp,{force:true}).catch(()=>{});
      throw new Blocked('无法原子保存本机测试登录状态，请检查专用目录权限');
    }
  }

  async context(account:string,headless:boolean,saveLogin:boolean){
    const options={serviceWorkers:'block' as const,viewport:{width:1440,height:940},acceptDownloads:false};
    if(headless){
      const [browser,storageState]=await Promise.all([this.browser(),saveLogin?this.restore(account):undefined]);
      return browser.newContext({...options,storageState});
    }
    // A visible window is always an explicit request; preserve its existing user data directory.
    const parent=await this.profile();
    const dir=resolve(parent,account);
    if(dirname(dir)!==parent)throw new Blocked('专用测试目录无效');
    await mkdir(dir,{recursive:true,mode:0o700});
    if((await lstat(dir)).isSymbolicLink()||dirname(await realpath(dir))!==parent)
      throw new Blocked('不允许测试目录链接到其他目录');
    const {chromium}=await import('playwright');
    return chromium.launchPersistentContext(dir,{...options,headless:false,
      channel:this.config.channel??'chrome',args:['--no-first-run','--no-default-browser-check'],
      timeout:Math.max(this.config.timeoutMs,15000)});
  }

  async close(){
    const launch=this.launch;
    this.launch=undefined;
    const browser=await launch?.catch(()=>undefined);
    await browser?.close();
  }
}
