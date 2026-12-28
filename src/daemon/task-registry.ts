import { realpathSync } from 'node:fs';
import { checkedError, lanesFor } from '../config.js';
import { Blocked } from '../types.js';
import type { ImportSet } from '../engine/model.js';
import type { Host } from '../plans/scenario.js';
import type { Runtime } from '../acceptance/dedicated.js';
import type { Command } from '../acceptance/native.js';
import type { ChecklistPlan } from '../acceptance/planner.js';
import { projection, taskReport, type TaskState } from '../acceptance/state.js';
import { Tasks } from '../acceptance/tasks.js';
import type { ProgressHub } from './progress.js';

type Waiting = {file:string;command:Command;host:Host};
type Stored = TaskState & {fileWait?:Pick<TaskState,'status'|'phase'>};

/** Only a task controller owns its workers. The registry arbitrates the
 * checklist writer before restore reads the latest copy of that file. */
export class TaskRegistry {
  private readonly idle:Tasks;
  private readonly controllers=new Map<string,Tasks>();
  private readonly starting=new Set<string>();
  private readonly files=new Map<string,string>(); // task -> canonical file
  private readonly waiting=new Map<string,Waiting>();

  constructor(private runtime:Runtime,private progress:ProgressHub){
    this.idle=new Tasks(runtime,progress);
    for(const id of runtime.store.interruptedTasks()){
      const t=runtime.store.get<Stored>('task',id);
      if(t.fileWait){
        // Waiting does not grant permission to run after a restart.
        this.restoreWait(t);
        this.save(t,'执行器已重启，原排队请求未执行');
      }else new Tasks(runtime,progress,id);
    }
  }

  get activeIds(){return [...this.files.keys(),...this.waiting.keys()]}
  get active(){return this.activeIds[0]}
  has(id:string){return this.files.has(id)||this.waiting.has(id)}
  get executing(){return !!this.starting.size||[...this.controllers.values()].some(c=>c.executing)}
  pending(role:string){return [...this.controllers.values()].some(c=>c.pending(role))}
  get queue(){
    return [...this.waiting].map(([id,{file}])=>({id,reason:'等待清单文件',
      blockedBy:[...this.files].find(([,path])=>path===file)?.[0]}));
  }
  monitorScope(runId?:string){
    if(!runId&&this.files.size!==1)return;
    for(const c of this.controllers.values()){
      const scope=c.monitorScope(runId);
      if(scope)return scope;
    }
  }
  liveRun(id:string,account:string){return this.controllers.get(id)?.liveRun(id,account)}
  canShow(id:string,account:string){return !!this.liveRun(id,account)}
  loginTarget(host:Host,role:string,runId?:string,planId?:string){
    const owner=planId?this.runtime.store.get<string>('task-plan',planId):undefined;
    const matches=[...this.controllers].flatMap(([id,controller])=>{
      if(owner&&id!==owner)return [];
      const target=controller.loginTarget(host,role,runId);
      return target?[{...target,id}]:[];
    });
    if(matches.length>1||(!runId&&!owner&&this.files.size>1))throw new Blocked('多个清单活动中，请指定待登录分支的 runId');
    return matches[0];
  }
  allowsPlanLogin(planId:string,role:string){return this.idle.allowsPlanLogin(planId,role)}
  plan(...args:Parameters<Tasks['plan']>){return this.idle.plan(...args)}
  private controller(id:string){return this.controllers.get(id)??this.idle}
  report(id:string,host?:Host){return this.controller(id).report(id,host)}
  failures(id:string,host?:Host){return this.controller(id).failures(id,host)}
  linkedIssues(id:string,host?:Host){return this.controller(id).linkedIssues(id,host)}
  async status(id:string,host?:Host,detail=false,waitFor?:'settled'|'submitted'){
    // A queued task can acquire its own controller during this wait. Dispatch
    // tokens exist only on that live controller, never in the historic view.
    const controller=this.controller(id);
    let view=await controller.status(id,host,detail,waitFor);
    if(waitFor&&controller!==this.controller(id))view=await this.controller(id).status(id,host,detail);
    const queue=this.queue.find(q=>q.id===id);
    if(queue)return {...view,queue};
    const waiting=this.runtime.leases?.queue().filter(q=>q.id.startsWith(id+':'));
    if(!waiting?.length)return view;
    return {...view,waiting,lanes:view.lanes.map(lane=>{
      const wait=waiting.find(q=>q.id===id+':'+lane.branchId);
      return wait?{...lane,waiting:wait.reason,blockedBy:wait.blockedBy}:lane;
    })};
  }

  private save(t:Stored,phase:string){
    t.phase=phase;t.updated=new Date().toISOString();t.seq++;
    this.runtime.store.put('task',t.id,t);
    this.progress.publish(projection(t));
  }
  private restoreWait(t:Stored){
    Object.assign(t,t.fileWait);
    delete t.fileWait;
  }
  private file(t:TaskState){
    const {store}=this.runtime;
    const plan=store.get<ChecklistPlan>('checklist-plan',t.planId);
    const ledger=store.get<ImportSet>('import',plan.importId).ledger;
    if(!ledger)throw new Blocked('缺少清单文件');
    const file=realpathSync.native(ledger.checklist);
    return process.platform==='win32'?file.toLowerCase():file;
  }

  private release(id:string){
    const file=this.files.get(id);
    if(!file)return;
    this.files.delete(id);
    this.collect(id);
    const next=[...this.waiting].find(([,w])=>w.file===file);
    if(next){
      const [nextId,w]=next;
      this.waiting.delete(nextId);
      const t=this.runtime.store.get<Stored>('task',nextId);
      this.restoreWait(t);
      this.runtime.store.put('task',nextId,t);
      // The next reader must see the completed writer's final ledger.
      void this.begin(nextId,w).catch(error=>{
        const current=this.runtime.store.get<Stored>('task',nextId);
        if(!this.has(nextId)&&current.status===t.status){
          current.message=checkedError(error);
          if(current.status==='PLANNED')current.status='BLOCKED';
          this.save(current,'排队后启动失败');
        }
      });
    }
    this.progress.refreshFleet();
  }
  private collect(id:string){
    const c=this.controllers.get(id);
    if(!this.has(id)&&!c?.hasDeferred&&!this.starting.has(id))this.controllers.delete(id);
  }
  private async begin(id:string,w:Waiting):Promise<unknown>{
    this.files.set(id,w.file);
    this.starting.add(id);
    const c=this.controllers.get(id)??new Tasks(this.runtime,this.progress,undefined,t=>this.release(t.id));
    this.controllers.set(id,c);
    try{return await c.handle(w.command,w.host)}
    finally{
      this.starting.delete(id);
      if(!c.active)this.release(id);
      this.collect(id);
    }
  }

  async handle(command:Command,host:Host):Promise<unknown>{
    const {store,config}=this.runtime;
    const id=command.action==='start'?store.get<string>('task-plan',command.planId):command.taskId;
    const t=store.get<Stored>('task',id);
    if(t.host!==host)throw new Blocked('测试任务属于其他宿主');
    if(this.waiting.has(id)){
      if(command.action==='pause'||command.action==='cancel'){
        this.waiting.delete(id);
        this.restoreWait(t);
        const stop=command.action==='cancel';
        if(stop){t.status='STOPPED';t.ended=new Date().toISOString()}
        else if(t.status==='PLANNED')t.status='PAUSED';
        this.save(t,stop?'已取消排队':'已暂停排队');
        if(stop)taskReport(t);
        this.progress.refreshFleet();
      }else if(!['start','next'].includes(command.action))throw new Blocked('清单正在排队，尚未分配执行段');
      return this.status(id,host);
    }
    const c=this.controllers.get(id);
    if(this.starting.has(id)&&!c?.active){
      if(command.action==='start'||command.action==='next')return this.status(id,host);
      throw new Blocked('清单正在核对文件，请稍后操作');
    }
    if(!c?.active&&c?.hasDeferred&&command.action!=='next')
      throw new Blocked('请先用 next 和原 runId 领取未读取的操作组结果');
    if(c?.active||c?.hasDeferred){
      try{return await c.handle(command,host)}finally{this.collect(id)}
    }
    const starts=command.action==='start'&&t.status==='PLANNED'||
      command.action==='resume'&&['PAUSED','BLOCKED'].includes(t.status)||
      command.action==='retry'&&t.status==='FINISHED'||
      command.action==='next'&&this.idle.continuation(t,command);
    if(!starts)return this.idle.handle(command,host);
    if(this.active&&!lanesFor(config).length)throw new Blocked('已有活动任务：'+this.active);
    const file=this.file(t);
    const w={file,command,host};
    if([...this.files.values()].includes(file)){
      t.fileWait={status:t.status,phase:t.phase};
      t.status='RUNNING';
      this.waiting.set(id,w);
      this.save(t,'排队 · 等待清单文件');
      this.progress.refreshFleet();
      return this.status(id,host);
    }
    return this.begin(id,w);
  }
}
