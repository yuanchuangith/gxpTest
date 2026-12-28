import type { CDPSession, Page } from 'playwright';
import { maskedFields } from '../adapters/dom.js';
import { challengeSelector, challengeText } from './session.js';
import { accountKey } from '../config.js';
import { visibleAccount } from './identity.js';

export type LiveFrame={state:'hidden'|'idle'|'switched'}|{state:'frame';jpeg:string};
type Listener=(frame:LiveFrame)=>void;
export type LiveFeed=((progressId:string,identity:string,emit:Listener)=>()=>void)&{
  thumbnail?:(progressId:string,identity:string)=>Promise<LiveFrame>;
};
type Source=()=>Page|'hidden'|undefined;

const privateInputs=maskedFields+','+challengeSelector+
  ',input[autocomplete=username],input[name*="password" i],input[name*="token" i],input[name*="secret" i],'+
  '[data-sensitive],[data-private],.gui-signature';
const authentication=new RegExp(challengeText.source+'|其他地方登录|已在别处登录|重新登录|登录已失效','i');

// Never transmit a canvas unless the current identity is unambiguous. A redirect,
// detached frame or an authentication prompt invalidates the entire picture.
export async function publicPage(page:Page,selector:string,identity:string){
  const current=await visibleAccount(page,selector);
  if(!current||accountKey(current)!==identity)return false;
  const sensitive=await Promise.all(page.frames().map(frame=>
    frame.locator(privateInputs).or(frame.getByText(authentication)).filter({visible:true}).first().isVisible()));
  return !sensitive.some(Boolean);
}

// A thumbnail is a one-shot read, not a second screencast or a control
// subscription. Discard a capture even when navigation returns to the same URL.
async function thumbnail(source:Source,selector:string,identity:string):Promise<LiveFrame>{
  const page=source();
  if(!page||page==='hidden')return {state:page?'hidden':'idle'};
  let revoked=false,cdp:CDPSession|undefined;
  const revoke=()=>{revoked=true};
  const allowed=async()=>!revoked&&source()===page&&await publicPage(page,selector,identity)&&
    !revoked&&source()===page;
  page.on('framenavigated',revoke);
  page.on('close',revoke);
  try{
    if(!await allowed())return {state:'hidden'};
    cdp=await page.context().newCDPSession(page);
    // CDP clips in document coordinates, not viewport coordinates. A fixed
    // (0,0) clip goes blank as soon as a long business form is scrolled.
    const {cssVisualViewport:v}=await cdp.send('Page.getLayoutMetrics');
    const {data}=await cdp.send('Page.captureScreenshot',{format:'jpeg',quality:55,captureBeyondViewport:false,
      clip:{x:v.pageX,y:v.pageY,width:v.clientWidth,height:v.clientHeight,scale:Math.min(1,560/v.clientWidth)}});
    await cdp.detach();cdp=undefined;
    if(await allowed())return {state:'frame',jpeg:data};
  }catch{
    // A closing page or unavailable frame is not a public image.
  }finally{
    page.off('framenavigated',revoke);
    page.off('close',revoke);
    if(cdp)await cdp.detach().catch(()=>{});
  }
  return {state:'hidden'};
}

class Screen {
  readonly viewers=new Set<Listener>();
  private scheduled?:NodeJS.Timeout;
  private cast?:{page:Page;cdp:CDPSession};
  private state?:LiveFrame['state'];
  private nextFrame=0;
  private queued?:{data:string;safe:Promise<boolean>};
  private unacked:number[]=[];
  private delivery?:NodeJS.Timeout;
  private draining=Promise.resolve();
  constructor(private source:Source,private selector:string,private identity:string,private ready:Promise<void>){}

  private send(message:LiveFrame){
    if(this.state===message.state&&message.state!=='frame')return;
    this.state=message.state;
    for(const emit of this.viewers)emit(message);
  }

  // A detached session may still have a frame on the wire. Revoke it before
  // waiting for CDP, and never put frames into a replay or disk cache.
  private detach(){
    const cast=this.cast;
    this.cast=undefined;
    this.queued=undefined;
    this.unacked=[];
    clearTimeout(this.delivery);
    this.delivery=undefined;
    if(!cast)return this.draining;
    cast.page.off('framenavigated',this.invalidate);
    cast.page.off('close',this.invalidate);
    this.draining=this.draining.then(async()=>{
      await cast.cdp.send('Page.stopScreencast').catch(()=>{});
      await cast.cdp.detach().catch(()=>{});
    });
    return this.draining;
  }
  private invalidate=()=>{
    this.send({state:'hidden'});
    void this.detach();
  };

  private async visible(page:Page){
    if(!this.viewers.size||this.source()!==page)return false;
    const safe=await publicPage(page,this.selector,this.identity).catch(()=>false);
    return safe&&!!this.viewers.size&&this.source()===page;
  }

  async join(emit:Listener){
    this.viewers.add(emit);
    if(this.viewers.size===1){
      await this.ready;
      if(this.viewers.size)await this.follow();
      return;
    }
    const cast=this.cast;
    if(!cast||this.state!=='frame'){
      emit({state:this.state==='hidden'?'hidden':'idle'});
      return;
    }
    // A stationary page sends no new CDP frames. Give a new viewer its own
    // guarded first picture rather than replay a cached frame from another viewer.
    if(!await this.visible(cast.page)||this.cast!==cast)return;
    const first=await cast.cdp.send('Page.captureScreenshot',{format:'jpeg',quality:60}).catch(()=>undefined);
    if(first&&await this.visible(cast.page)&&this.cast===cast&&this.viewers.has(emit))
      emit({state:'frame',jpeg:first.data});
  }

  private async deliver(page:Page,cdp:CDPSession):Promise<void>{
    // Validate the same pixels when queued and when sent. A transient challenge
    // can appear and disappear within the half-second throttle window.
    const frame=this.queued;
    if(!frame||this.cast?.cdp!==cdp)return;
    if(!await frame.safe||!await this.visible(page)){
      if(this.cast?.cdp===cdp)this.invalidate();
      return;
    }
    if(this.cast?.cdp!==cdp)return;
    if(frame!==this.queued)return this.deliver(page,cdp);
    this.queued=undefined;
    this.delivery=undefined;
    this.nextFrame=Date.now()+500;
    this.send({state:'frame',jpeg:frame.data});
    // Use CDP backpressure rather than continuously encoding discarded frames.
    for(const sessionId of this.unacked)void cdp.send('Page.screencastFrameAck',{sessionId}).catch(()=>{});
    this.unacked=[];
  }

  private async attach(page:Page){
    const cdp=await page.context().newCDPSession(page);
    if(!this.viewers.size||this.source()!==page){await cdp.detach().catch(()=>{});return}
    this.cast={page,cdp};
    page.on('framenavigated',this.invalidate);
    page.on('close',this.invalidate);
    cdp.on('Page.screencastFrame',({data,sessionId})=>{
      if(this.cast?.cdp!==cdp)return;
      if(this.source()!==page){this.invalidate();return}
      this.unacked.push(sessionId);
      this.queued={data,safe:this.visible(page)};
      this.delivery??=setTimeout(()=>void this.deliver(page,cdp),Math.max(0,this.nextFrame-Date.now())).unref();
    });
    this.nextFrame=0;
    await cdp.send('Page.startScreencast',{format:'jpeg',quality:60,maxWidth:1120,maxHeight:720});
  }

  // Poll only while subscribed, including when a challenge is stationary or
  // a workflow closes its page and later reopens the same identity.
  private async follow(){
    try{
      const page=this.source();
      if(!page||page==='hidden'||!await this.visible(page)){
        this.send({state:page?'hidden':'idle'});
        await this.detach();
      }else if(this.cast?.page!==page){
        await this.detach();
        if(this.viewers.size)await this.attach(page);
      }
    }catch{
      this.send({state:'hidden'});
      await this.detach();
    }finally{
      if(this.viewers.size)this.scheduled=setTimeout(()=>void this.follow(),500).unref();
    }
  }
  async stop(){
    clearTimeout(this.scheduled);
    if(this.viewers.size)this.send({state:'switched'});
    this.viewers.clear();
    await Promise.all([this.ready,this.detach()]);
  }
}

/** All dashboards share one encoder. Even A → B → C switches wait for A's stop. */
export function liveFeed(resolve:(progressId:string,identity:string)=>ReturnType<Source>,selector:string):LiveFeed{
  let active:{key:string;screen:Screen}|undefined;
  let ready=Promise.resolve();
  const feed:LiveFeed=(id,identity,emit)=>{
    const key=id+':'+identity;
    if(active?.key!==key){
      if(active)ready=active.screen.stop();
      active={key,screen:new Screen(()=>resolve(id,identity),selector,identity,ready)};
    }
    const {screen}=active;
    void screen.join(emit);
    return ()=>{
      if(!screen.viewers.delete(emit)||screen.viewers.size)return;
      if(active?.screen===screen)active=undefined;
      ready=screen.stop();
    };
  };
  feed.thumbnail=(id,identity)=>thumbnail(()=>resolve(id,identity),selector,identity);
  return feed;
}
