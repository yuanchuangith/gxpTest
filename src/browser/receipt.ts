import type { Frame, JSHandle, Locator, Page, Request, Response } from 'playwright';
import { Blocked, type UiStep } from '../types.js';
import { inspectResponse, redact, requestInfo } from './telemetry.js';
import { fieldErrors, launchForm } from './validation.js';

type OriginCheck=(url:string)=>void;
type Effect=NonNullable<UiStep['write']>;
const operations:Record<Effect,RegExp>={
  save:/save|update|persist|draft/i,create:/create|insert|add/i,submit:/submit|launch|initiate/i,
  approve:/approve|agree|completeTask/i,return:/reject|return|sendBack/i,upload:/upload/i
};

// Runs in the page. Re-reading matching text alone would count a previous
// request's toast. Track visible elements and text changes, not a time cutoff.
function observeMessages(validation:string){
  const fail='.ant-message-error,.ant-notification-notice-error'+(validation?','+validation:'');
  const success='.ant-message-success,.ant-notification-notice-success';
  const messages=fail+','+success;
  const labels:Record<string,Effect>={
    保存:'save',暂存:'save',新增:'create',创建:'create',发起:'submit',提交:'submit',
    审批:'approve',同意:'approve',退回:'return',上传:'upload'
  };
  let onError!:(text?:string)=>void;
  const error=new Promise<string|undefined>(resolve=>{onError=resolve});
  let onSuccess:((effect?:Effect)=>void)|undefined;
  let previous=new Map<Element,string>();
  function inspect(initial=false){
    const visible=new Map<Element,string>();
    for(const box of document.querySelectorAll<HTMLElement>(messages)){
      if(!box.getClientRects().length||getComputedStyle(box).visibility==='hidden'||box.closest('[aria-hidden=true]'))continue;
      const text=box.innerText.trim();
      if(!text)continue;
      visible.set(box,text);
      if(initial||previous.get(box)===text)continue;
      if(box.matches(fail))onError(text);
      else{
        const verb=/^(保存|暂存|新增|创建|发起|提交|审批|同意|退回|上传)成功[!！。]?$/.exec(text)?.[1];
        if(verb)onSuccess?.(labels[verb]);
      }
    }
    previous=visible;
  }
  inspect(true);
  const observer=new MutationObserver(()=>inspect());
  observer.observe(document,{childList:true,subtree:true,characterData:true,attributes:true,
    attributeFilter:['class','hidden','style','aria-hidden']});
  return {
    error,
    nextSuccess(){
      onSuccess?.();
      return new Promise<Effect|undefined>(resolve=>{onSuccess=resolve});
    },
    close(){observer.disconnect();onError();onSuccess?.()}
  };
}

type WriteRequest={round:number;actionCode?:string;matched:boolean;bound:boolean};
type Json=Record<string,unknown>;
const asObject=(v:unknown):Json=>v&&typeof v==='object'&&!Array.isArray(v)?v as Json:{};
const hasId=(v:unknown)=>typeof v==='string'&&!!v.trim()||typeof v==='number'&&Number.isFinite(v);

function businessResult(body:unknown){
  const result=asObject(body),data=asObject(result.data);
  const objects=[result,data];
  // "signature accepted" is an intermediate result, not a form receipt.
  const pending=objects.some(o=>Object.entries(o).some(([key,value])=>
    (/nextSign|need.*Sign|require.*Sign|pending|nextAudit|secondSign|moreSign/i.test(key)&&
      !!value&&value!=='false')||(/^(?:status|state)$/i.test(key)&&/pending|await|sign/i.test(String(value)))));
  const committed=objects.some(o=>o.committed===true||o.businessCommitted===true||
    o.status==='committed'||hasId(o.receiptId)||hasId(asObject(o.receipt).id));
  return {pending,committed};
}

/** Observe a single write. Only race read-only waits: a click or an approval
 * must never be left running after the caller receives a failure. */
export class ReceiptWatch {
  private readonly requests=new WeakMap<Request,WriteRequest>();
  private readonly observers=new Set<JSHandle<ReturnType<typeof observeMessages>>>();
  private baseline?:JSHandle;
  private closed=false;
  private round=0;
  private failed?:Blocked;
  private rejectWait!:(error:Blocked)=>void;
  private readonly failure=new Promise<Blocked>(resolve=>{this.rejectWait=resolve});
  private accepted=false;
  private successToast=false;
  private intermediate=false;
  private confirming=false;
  private committed?:()=>void;
  private receipt?:Promise<void>;

  constructor(private page:Page,private origin:OriginCheck,private step?:UiStep){
    page.on('request',this.request);
    page.on('response',this.response);
    page.on('framenavigated',this.observe);
  }

  readonly observe=async(frame:Frame)=>{
    try{
      this.origin(frame.url());
      const owner=launchForm(this.step);
      const form=owner?owner+' ':'';
      const validation=this.step?.write==='submit'&&!this.step.rejection?form+':is('+fieldErrors+')':'';
      const observer=await frame.evaluateHandle(observeMessages,validation);
      if(this.closed){await observer.evaluate(o=>o.close());await observer.dispose();return}
      this.observers.add(observer);
      void observer.evaluate(o=>o.error).then(message=>{
        if(message)this.fail('页面出现新的错误提示：'+redact(message));
      }).catch(()=>this.observers.delete(observer));
      if(this.round)this.arm(observer);
    }catch{/* Detached frames and other origins cannot furnish receipt evidence. */}
  };

  private arm(observer:JSHandle<ReturnType<typeof observeMessages>>){
    const round=this.round;
    void observer.evaluate(o=>o.nextSuccess()).then(effect=>{
      if(!effect||round!==this.round||effect!==this.step?.write)return;
      this.successToast=true;
      if(this.accepted)this.committed?.();
    }).catch(()=>this.observers.delete(observer));
  }

  /** An already visible readySelector (for example the previous row of a
   * grid) is not this click's receipt. Keep the snapshot inside the page. */
  async watchExisting(marker:Locator){
    const before=await marker.first().evaluateHandle(el=>({el,text:el.textContent}));
    this.baseline=before;
    return ()=>marker.evaluateAll((nodes,prior)=>nodes.length===1&&
      (nodes[0]!==prior.el||nodes[0].textContent!==prior.text),before);
  }

  beginWrite(){this.beginRound(false)}
  beginSignature(){this.beginRound(true)}

  /** Only requests started by this click may end its wait. The business
   * button and each signature confirmation start separate rounds. */
  private beginRound(confirming:boolean){
    if(this.failed)throw this.failed;
    this.confirming=confirming;
    this.round++;
    this.accepted=this.successToast=this.intermediate=false;
    this.receipt=new Promise<void>(resolve=>{this.committed=resolve});
    for(const observer of this.observers)this.arm(observer);
  }

  private request=(request:Request)=>{
    if(!['POST','PUT','PATCH','DELETE'].includes(request.method()))return;
    const info=requestInfo(request);
    if(!info)return;
    try{this.origin(request.url())}catch{return}
    const {pathname,actionCode}=info;
    if(/\/(?:query|list|search|get|fetch|load|lookup|log|telemetry|heartbeat|ping|track|analytics|poll)/i.test(pathname))return;
    const operation=this.step?.write;
    const explicit=operation?operations[operation].test(pathname):Object.values(operations).some(re=>re.test(pathname));
    const payload=actionCode&&operation?request.postData():undefined;
    const bound=!!payload&&this.step?.guards?.some(g=>g.value.length>=3&&payload.includes(JSON.stringify(g.value)));
    const generic=/\/(?:write|commit)(?:\/|$)/i.test(pathname);
    if(!explicit&&!generic&&!actionCode&&!/\/(?:execute|action|signature|audit)(?:\/|$)/i.test(pathname))return;
    const signatureOnly=/\/(?:signature|sign|audit)(?:\/|$)/i.test(pathname);
    this.requests.set(request,{round:this.round,actionCode,bound:!!bound,matched:!signatureOnly&&(explicit||generic||!!bound)});
  };

  private response=async(response:Response)=>{
    const request=this.requests.get(response.request());
    if(!request)return;
    const hint=request.actionCode?'，动作 '+request.actionCode:'';
    const status=response.status();
    if(status>=400){this.fail('写接口 HTTP '+status+hint);return}
    if(status<200||status>=300)return;
    const evidence=await inspectResponse(response);
    if(evidence.error){this.fail('写接口返回失败'+hint+'：'+evidence.error);return}
    if(!request.matched||status!==200||request.round!==this.round||!this.round)return;
    const {pending,committed}=businessResult(evidence.json);
    if(pending){
      this.intermediate=true;
      this.accepted=false;
      return;
    }
    // Before a signature, even a different save can complete on the same page.
    if(!this.confirming&&!request.bound)return;
    if(this.intermediate&&!committed)return;
    this.intermediate=false;
    this.accepted=true;
    if(committed||this.successToast)this.committed?.();
  };

  private fail(reason:string){
    if(this.failed||this.closed)return;
    this.failed=new Blocked(reason+'，请核对原回执，禁止重放');
    this.rejectWait(this.failed);
  }

  async wait<T>(work:Promise<T>):Promise<T>{
    const result=await Promise.race([work,this.failure.then(error=>{throw error})]);
    if(this.failed)throw this.failed;
    return result;
  }

  nextDialog(probe:Promise<boolean>):Promise<boolean>{
    return this.wait(this.receipt?Promise.race([probe,this.receipt.then(()=>false)]):probe);
  }

  get awaitingCompletion(){return this.intermediate}

  async close(){
    this.closed=true;
    this.page.off('request',this.request);
    this.page.off('response',this.response);
    this.page.off('framenavigated',this.observe);
    await this.baseline?.dispose();
    await Promise.allSettled([...this.observers].map(async handle=>{
      await handle.evaluate(o=>o.close());
      await handle.dispose();
    }));
    this.observers.clear();
  }
}

export async function watchReceipt(page:Page,origin:OriginCheck,step?:UiStep):Promise<ReceiptWatch>{
  const watch=new ReceiptWatch(page,origin,step);
  await Promise.all(page.frames().map(watch.observe));
  return watch;
}
