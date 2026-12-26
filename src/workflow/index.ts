import { setTimeout as wait } from 'node:timers/promises';
import { accountKey, allowsSelfReview } from '../config.js';
import { executionAborted } from '../storage/diagnostics.js';
import { Blocked, type UiStep } from '../types.js';
import type { Batch, Driver, WorkflowContext } from '../engine/model.js';

type Task = Awaited<ReturnType<Driver['readTasks']>>[number];
type Flow = Batch['config']['workflow']['change'];

function identify(batch:Batch, cfg:Flow, task:Task) {
  if (!task.id || !task.node || !task.assignee) throw new Blocked('待办标识缺失');
  const maker=batch.sessions.drafter?.identity;
  if(batch.task&&maker&&accountKey(maker)===accountKey(task.assignee)&&!allowsSelfReview(batch.config.automation,task.assignee))
    throw new Blocked('当前账号未获本节点自审授权：'+task.node);
  if(batch.task&&!Object.hasOwn(cfg.nodes,task.node))throw new Blocked('当前待办不在授权审批节点中：'+task.node);
  const node = Object.hasOwn(cfg.nodes,task.node)
    ? cfg.nodes[task.node]
    : {roles:batch.plan.roles,agree:'agree',sendBack:'sendBack',readOnly:[],fields:[]};
  const roles = node.roles.filter(role => batch.plan.roles.includes(role) &&
    batch.sessions[role]?.identity === task.assignee);
  if (roles.length !== 1) throw new Blocked('任务归属与已批准账号不能唯一匹配：'+task.node);
  return {task,node,role:roles[0]};
}

// A click, a vanished row, or an ended instance is not evidence that our
// requested decision succeeded. Keep the previous write pending until proven.
async function receipt(ctx:WorkflowContext, instance:string, cfg:Flow, done:string[]) {
  const {batch,step,driver,save} = ctx;
  const p = batch.pending;
  if (!p?.taskId || p.instanceId!==instance || !p.node || p.returning!==!!step.returnAt ||
      (p.returning && p.role!==step.returnAt)) throw new Blocked('待核审批与本轮操作不一致');
  const matches = (await driver.readTasks('drafter','completedTasks',{taskId:p.taskId,instanceId:instance})).filter(t=>t.id===p.taskId);
  if (!matches.length) return false;
  const expected = p.returning ? cfg.returnResult : cfg.approveResult;
  const row = matches[0];
  if (matches.length!==1 || row.node!==p.node || row.result!==expected ||
      identify(batch,cfg,row).role!==p.role) {
    throw new Blocked('审批回执节点、处理人或结果不符，禁止重放');
  }
  await ctx.verifyTask?.({taskId:p.taskId,instanceId:instance,node:p.node,returning:p.returning},p.role);
  if(executionAborted())return false;
  if(batch.plan.parameters){
    const verified=(batch.reviewedNodes??={})[instance]??=[];
    if(verified.includes(p.node))throw new Blocked('同一节点出现重复审批回执');
    verified.push(p.node);
  }
  // Save the decision and return marker together. Restarting between this
  // checkpoint and the runner advancing stepIndex must not return a second time.
  if (!done.includes(p.taskId)) done.push(p.taskId);
  if(batch.task)(batch.receipts??=[]).push({at:new Date().toISOString(),role:p.role,
    control:p.control!,objectId:instance,detail:p.taskId+' · '+row.node+' · '+row.result});
  if (p.returning) (batch.returned??={})[instance] = p.taskId;
  batch.events.push({
    at:new Date().toISOString(),caseId:batch.plan.cases[batch.caseIndex].id,
    step:batch.stepIndex+1,name:(p.returning?'returnVerified:':'approveVerified:')+p.taskId,
    role:p.role,ms:0,outcome:'ok'
  });
  delete batch.pending;
  save();
  return true;
}

function verifyFinished(ctx:WorkflowContext, instance:string, done:string[]) {
  const {batch,step} = ctx;
  if (step.returnAt) throw new Blocked('未到达预期退回节点，实例已结束');
  if (!done.some(id=>id!==batch.returned?.[instance])) throw new Blocked('未取得本批同意回执');
  if(batch.plan.parameters){
    const nodes=Object.keys(batch.config.workflow[step.flow]!.nodes);
    if(nodes.some(n=>!batch.reviewedNodes?.[instance]?.includes(n)))throw new Blocked('未取得全部自审节点的独立回执');
  }
  if (step.flow==='new') {
    const observed = batch.events.filter(e=>e.caseId===batch.plan.cases[batch.caseIndex].id &&
      e.role==='qaReviewer' && e.outcome==='ok');
    if (!observed.some(e=>e.name==='assertReadOnly:allow_extend_edit') ||
        !observed.some(e=>e.name.startsWith('preview:')) ||
        !observed.some(e=>e.name.startsWith('approveVerified:'))) {
      throw new Blocked('缺少 QA 角色的只读、预览或同意回执证据');
    }
  }
}

export async function advance(ctx:WorkflowContext) {
  const {batch:b,driver,step,ui,interrupted}=ctx;
  const instance=b.vars[step.instance];
  if (!instance || !b.events.some(e=>e.name==='capture:'+step.instance && e.outcome==='ok'))
    throw new Blocked('仅接受本批发起后捕获的实例：'+step.instance);
  const cfg=b.config.workflow[step.flow];
  if(!cfg)throw new Blocked('未标定审批链：'+step.flow);
  if (!cfg.approveResult?.trim() || ((!b.task||step.returnAt)&&!cfg.returnResult?.trim()) || cfg.approveResult===cfg.returnResult)
    throw new Blocked('必须分别定义同意和退回的实际回执结果');
  const done=b.tasks[instance]??=[];
  if (step.returnAt && b.returned?.[instance]) {
    if (b.pending || !done.includes(b.returned[instance])) throw new Blocked('退回断点与回执不符');
    return;
  }
  const monitor=(s:UiStep)=>ui('drafter',s);
  const deadline=Date.now()+cfg.timeoutMs;
  let delay=250;
  const refresh=async()=>{
    const from=Date.now();
    await wait(Math.max(0,Math.min(delay,deadline-Date.now())));
    (b.metrics??={}).waitMs=(b.metrics.waitMs??0)+Date.now()-from;
    delay=Math.min(delay*2,2000);
  };
  while (!interrupted()) {
    if (Date.now()>=deadline) throw new Blocked(b.pending ?
      '未取得精确审批回执，保留待核记录，禁止重复点击' : '未等到待办更新，请核实实际流程后续跑');
    await monitor({action:'open',component:'taskMonitor'});
    await monitor({action:'selectRow',component:'instanceGrid',value:instance});
    await monitor({action:'assertValue',component:'monitorInstance',value:instance});
    const status=await driver.execute('drafter',{action:'capture',component:'processStatus'});
    const completed=status===cfg.completed;
    if (!completed && (!status || !cfg.active.includes(status))) throw new Blocked('实例未处于已配置的运行或完成状态');
    if (b.pending) {
      ctx.phase?.('核对已办 · '+b.pending.node);
      if (step.returnAt && completed) throw new Blocked('退回待核但实例已结束，请核实实际流程');
      if (!await receipt(ctx,instance,cfg,done)) {await refresh();continue}
      if (step.returnAt) return;
      delay=250;
    }
    if (completed) return verifyFinished(ctx,instance,done);
    const tasks=await driver.readTasks('drafter','activeTasks',{instanceId:instance});
    // Check all parallel tasks before opening even one to-do. Re-read the
    // entire instance after each decision, as a sibling task may be cancelled.
    if (new Set(tasks.map(t=>t.id)).size!==tasks.length) throw new Blocked('待办标识重复');
    const active=tasks.map(t=>identify(b,cfg,t));
    if (!active.length || active.some(t=>done.includes(t.task.id))) {await refresh();continue}
    const choices=step.returnAt ? active.filter(t=>t.role===step.returnAt) : active;
    if(b.task?.branchId==='B2.switch'&&choices.length!==1)
      throw new Blocked('受控变更待办不唯一，不能按列表顺序选择审批任务');
    if(b.plan.parameters && (choices.length!==1||b.reviewedNodes?.[instance]?.includes(choices[0].task.node)))
      throw new Blocked('待办不唯一或节点已处理，停止自审');
    if (step.returnAt && choices.length!==1) throw new Blocked('未唯一匹配指定退回角色，不能改为同意其他节点');
    const {task,node,role}=choices[0];
    ctx.phase?.('审批 · '+task.node);
    const onTask=(s:UiStep)=>ui(role,s);
    await onTask({action:'open',component:'todo'});
    await onTask({action:'selectRow',component:'todoGrid',value:task.id});
    const guards=[{component:'taskId',value:task.id},{component:'taskInstance',value:instance},
      {component:'taskNode',value:task.node},{component:'taskAssignee',value:task.assignee}];
    for (const g of guards) await onTask({action:'assertValue',...g});
    if (node.preview) await onTask({action:'preview',component:node.preview});
    for (const id of node.readOnly) await onTask({action:'assertReadOnly',component:id});
    if(b.plan.parameters&&node.opinion){
      const value='{{batch}} '+task.node+' 核对无误，同意';
      await onTask({action:'fill',component:node.opinion,value});
      await onTask({action:'assertValue',component:node.opinion,value});
    }
    for (const field of node.fields) await onTask(field);
    if (interrupted()) return;
    const returning=!!step.returnAt;
    await ui(role,{action:'click',component:returning?node.sendBack:node.agree,guards,
      write:returning?'return':'approve'},{taskId:task.id,instanceId:instance,node:task.node,returning});
    // The runner persisted pending before dispatch. Only receipt() removes it.
    if (!b.pending) throw new Blocked('没有审批写入断点，需人工核对');
    delay=250;
  }
}
