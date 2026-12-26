import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import { z } from 'zod';
import { accountKey } from '../config.js';
import { Blocked } from '../types.js';
import { waitForOperator } from '../storage/diagnostics.js';
import { publicPage } from './live.js';
import { controlInput, dispatchInput } from './input.js';

const stamp={viewer:z.string().uuid(),revision:z.number().int().nonnegative()};
export const commandSchema=z.discriminatedUnion('action',[
  z.object({...stamp,action:z.literal('stop')}).strict(),
  z.object({...stamp,action:z.literal('claim')}).strict(),
  z.object({...stamp,action:z.literal('resume')}).strict(),
  z.object({...stamp,action:z.literal('input'),input:controlInput}).strict()
]);
type Command=z.infer<typeof commandSchema>;
type Target={runId:string;page:Page};
type Phase='stopping'|'waiting'|'human'|'returning';
type Reason='user'|'requested';
type Notice={account:string;phase:Phase;reason:Reason};
export type ControlState={viewer:string;revision:number;phase:Phase|'ai';mine:boolean;reason:Reason};
type Viewer={
  id:string;account:string;progressId:string;revision:number;send:(state:ControlState)=>void;
  target?:Target;
};
type Hold=Target & Notice & {
  progressId:string;owner?:Viewer;
  done:Promise<boolean>;finish:(ok:boolean)=>void;
  close:()=>void;input?:Promise<void>;cancelled?:boolean;
};

const unavailable=()=>new Blocked('当前标签不可接管，请核对任务、账号和实时画面');
const interrupted=()=>new Blocked('人工接管已中断，保留原断点，请核对当前页面和回执');
export class InputRejected extends Blocked {}

/** One input owner per real test account. A view is a short-lived capability:
 * it is bound to the streaming connection, the actual Page and the attempt.
 * Neither its id nor the user's input goes to progress history or SQLite. */
export class TabControl {
  private readonly holds=new Map<string,Hold>();
  private readonly viewers=new Map<string,Viewer>();
  private readonly busy=new Map<string,number>();
  private readonly listeners=new Map<string,Set<()=>void>>();
  private readonly inside=new AsyncLocalStorage<{runId:string;account:string;active:boolean}>();
  private revision=0;
  onChange?:(progressId:string)=>void;

  constructor(private readonly resolve:(progressId:string,account:string)=>Target|undefined,
              private readonly progressOf:(runId:string)=>string|undefined,
              private readonly identitySelector:string){}

  has(runId:string,identity?:string){
    return [...this.holds.values()].some(h=>h.runId===runId&&(!identity||h.account===accountKey(identity)));
  }

  onHold(runId:string,notify:()=>void){
    const events=this.listeners.get(runId)??new Set<()=>void>();
    events.add(notify);
    this.listeners.set(runId,events);
    return ()=>{
      events.delete(notify);
      if(!events.size)this.listeners.delete(runId);
    };
  }

  summary(progressId:string):{handoffs?:Notice[];notice?:string}{
    const handoffs=[...this.holds.values()].filter(h=>h.progressId===progressId)
      .map(({account,phase,reason})=>({account,phase,reason}));
    if(!handoffs.length)return {};
    return {handoffs,notice:handoffs.some(h=>h.reason==='user')
      ?'用户已打断当前标签的 AI 操作，请等本人在实时画面交还控制。'
      :'需要本人操作，请在实时画面接管，完成后交还 AI。'};
  }

  canView(progressId:string,account:string){
    return ![...this.holds.values()].some(h=>h.owner&&(h.progressId!==progressId||h.account!==account));
  }

  private same(progressId:string,account:string,target:Target){
    const now=this.resolve(progressId,account);
    return !!now&&now.runId===target.runId&&now.page===target.page&&!target.page.isClosed();
  }

  private send(v:Viewer){
    if(!v.target)return;
    const h=this.holds.get(v.account);
    v.revision=++this.revision;
    v.send({viewer:v.id,revision:v.revision,phase:h?.phase??'ai',mine:h?.owner===v,reason:h?.reason??'user'});
  }

  private changed(h:Hold){
    for(const v of this.viewers.values()){
      if(v.progressId===h.progressId&&v.account===h.account)this.send(v);
    }
    this.onChange?.(h.progressId);
  }

  subscribe(progressId:string,account:string,send:Viewer['send']){
    const v:Viewer={id:randomUUID(),progressId,account,revision:0,send};
    this.viewers.set(v.id,v);
    return {
      frame:(visible:boolean)=>{
        const target=visible?this.resolve(progressId,account):undefined;
        if(v.target?.page===target?.page&&v.target?.runId===target?.runId)return;
        v.target=target;
        this.send(v);
      },
      close:()=>{
        if(!this.viewers.delete(v.id))return;
        const h=this.holds.get(account);
        if(h?.owner!==v)return;
        // Losing a viewer is never consent to resume. A newly connected
        // viewer must explicitly claim this page, with a new id and epoch.
        h.owner=undefined;
        if(h.phase==='human'||h.phase==='returning')h.phase='waiting';
        this.changed(h);
      }
    };
  }

  private hold(progressId:string,account:string,target:Target,owner?:Viewer){
    if(this.holds.has(account)||!this.same(progressId,account,target))throw unavailable();
    let resolve!:(ok:boolean)=>void;
    const promise=new Promise<boolean>(ready=>{resolve=ready});
    const h:Hold={...target,progressId,account,owner,reason:owner?'user':'requested',
      phase:'stopping',done:promise,finish:resolve,close:()=>this.end(h,false)};
    this.holds.set(account,h);
    h.page.once('close',h.close);
    if(this.busy.has(account))this.changed(h);
    else this.stopped(h);
    for(const notify of this.listeners.get(h.runId)??[])notify();
    return h;
  }

  private stopped(h:Hold){
    if(h.phase!=='stopping'||h.cancelled)return;
    if(!this.same(h.progressId,h.account,h)){this.end(h,false);return}
    h.phase=h.owner?'human':'waiting';
    this.changed(h);
  }

  private end(h:Hold,ok:boolean){
    if(this.holds.get(h.account)!==h)return;
    if(h.input){
      h.cancelled=true;
      void h.input.then(()=>this.end(h,false),()=>this.end(h,false));
      return;
    }
    this.holds.delete(h.account);
    h.page.off('close',h.close);
    h.finish(ok);
    this.changed(h);
  }

  cancel(runId:string){
    for(const h of this.holds.values())if(h.runId===runId)this.end(h,false);
  }
  async drain(runId:string){
    const pending=[...this.holds.values()].filter(h=>h.runId===runId);
    if(pending.length)await waitForOperator(Promise.all(pending.map(h=>h.done)));
  }

  private async park(h:Hold){
    if(!await waitForOperator(h.done))throw interrupted();
  }

  /** Prompt without keeping the MCP call open. Only the dashboard owner
   * can claim a prompt and yield the tab back to the agent. */
  async offer(runId:string,identity:string){
    const account=accountKey(identity);
    const progressId=this.progressOf(runId);
    const target=progressId&&this.resolve(progressId,account);
    if(!progressId||!target||target.runId!==runId||
       !await publicPage(target.page,this.identitySelector,account).catch(()=>false))throw unavailable();
    this.hold(progressId,account,target);
  }

  async request(runId:string,identity:string){
    const account=accountKey(identity);
    if(this.inside.getStore()?.active)throw new Blocked('请在浏览器操作结束后发起人工接管');
    await this.offer(runId,account);
    const h=this.holds.get(account);
    if(h)await this.park(h);
  }

  /** Finish the action already dispatched (including a signature or receipt)
   * before enabling input. Nested driver calls belong to that same action. */
  async run<T>(runId:string,identity:string,work:()=>Promise<T>):Promise<T>{
    const account=accountKey(identity);
    const parent=this.inside.getStore();
    if(parent?.active&&parent.runId===runId&&parent.account===account)return work();
    while(this.holds.has(account))await this.park(this.holds.get(account)!);
    const ctx={runId,account,active:true};
    this.busy.set(account,(this.busy.get(account)??0)+1);
    try{return await this.inside.run(ctx,work)}
    finally{
      ctx.active=false;
      const remaining=this.busy.get(account)!-1;
      if(remaining)this.busy.set(account,remaining);
      else this.busy.delete(account);
      const h=this.holds.get(account);
      if(h){
        if(!remaining)this.stopped(h);
        await this.park(h);
      }
    }
  }

  async command(progressId:string,account:string,cmd:Command){
    const viewer=this.viewers.get(cmd.viewer);
    const target=viewer?.target;
    if(!viewer||!target||viewer.progressId!==progressId||viewer.account!==account)throw unavailable();
    const current=()=>this.viewers.get(viewer.id)===viewer&&viewer.revision===cmd.revision&&
      viewer.target===target&&this.same(progressId,account,target);
    if(!current())throw unavailable();
    if(cmd.action==='stop'){
      // Fence the next automation dispatch immediately. Actual input is
      // separately checked against the current live page on every command.
      this.hold(progressId,account,target,viewer);
      return;
    }
    const h=this.holds.get(account);
    if(!h||h.cancelled||h.input||h.page!==target.page||h.runId!==target.runId)throw unavailable();
    const safe=async()=>await publicPage(h.page,this.identitySelector,account).catch(()=>false)&&current()&&!h.cancelled;
    if(cmd.action==='claim'){
      // Two dashboards may claim the same prompt together. Re-check ownership
      // *after* asynchronous page inspection, then commit in one event turn.
      if(!await safe()||h.phase!=='waiting'||h.owner||this.holds.get(account)!==h||!current())throw unavailable();
      h.owner=viewer;h.phase='human';this.changed(h);return;
    }
    if(h.phase!=='human'||h.owner!==viewer)throw unavailable();
    if(cmd.action==='resume'){
      h.phase='returning';this.changed(h);
      const safePage=await publicPage(h.page,this.identitySelector,account).catch(()=>false);
      if(h.owner!==viewer||this.holds.get(account)!==h)throw unavailable();
      if(!safePage||!this.same(progressId,account,h)||!viewer.target){
        h.phase='human';this.changed(h);throw unavailable();
      }
      this.end(h,true);
      return;
    }
    const apply=async()=>{
      if(!await safe())throw unavailable();
      try{await dispatchInput(h.page,cmd.input,()=>current()&&!h.cancelled)}
      catch{
        if(!current()||h.cancelled)throw unavailable();
        throw new InputRejected('当前目标不支持这项操作');
      }
    };
    h.input=apply();
    try{await h.input}finally{h.input=undefined}
  }
}
