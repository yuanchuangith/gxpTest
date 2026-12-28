import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { accountKey, canSelfReview, hasSelfReviewGrants } from '../config.js';
import { executionAborted } from '../storage/diagnostics.js';
import { reportHealth } from '../storage/health-events.js';
import { Blocked, type UiStep } from '../types.js';
import { assign, type Batch, type Driver, type Look, type WorkflowContext } from '../engine/model.js';
import { dynamicApproval, dynamicReviewer, fixedOpinion } from './calibration.js';
import { checkLane, workflowEvidence, type WorkflowEvidence, type ObservedTask } from './evidence.js';

type Task = Awaited<ReturnType<Driver['readTasks']>>[number]&Partial<Pick<ObservedTask,'taskKey'|'qa'>>;
type Flow = Batch['config']['workflow']['change'];

function identify(batch:Batch, cfg:Flow, flow:WorkflowContext['step']['flow'],task:Task) {
  if (!task.id || !task.node || !task.assignee) throw new Blocked('待办标识缺失');
  checkLane(batch,task.assignee);
  const origin=batch.sessions.drafter;
  const maker=origin?.identity;
  const self=maker&&accountKey(maker)===accountKey(task.assignee);
  const automatic=!!task.taskKey&&!Object.keys(cfg.nodes).length;
  const name=task.taskKey&&Object.hasOwn(cfg.nodes,task.taskKey)?task.taskKey:task.node;
  if(!automatic&&(batch.task||task.taskKey||hasSelfReviewGrants(batch.config.automation))&&!Object.hasOwn(cfg.nodes,name))
    throw new Blocked('当前待办不在授权审批节点中：'+task.node);
  const reviewer=task.qa?'qaReviewer':dynamicReviewer(batch.config);
  if(automatic&&self)throw new Blocked('未标定的流程节点没有自审授权：'+task.node);
  const node:Flow['nodes'][string] = Object.hasOwn(cfg.nodes,name)
    ? cfg.nodes[name]
    : {roles:automatic?(reviewer?[reviewer]:[]):batch.plan.roles,agree:'agree',sendBack:'sendBack',readOnly:[],fields:[]};
  if(node.matrix&&task.taskKey!==name)throw new Blocked('审批矩阵必须按实际任务定义核对，不能按名称匹配：'+task.node);
  const roles = node.roles.filter(role => batch.plan.roles.includes(role) &&
    batch.sessions[role]?.identity === task.assignee);
  if (roles.length !== 1) throw new Blocked('任务归属与已批准账号不能唯一匹配：'+task.node);
  const actor=batch.sessions[roles[0]];
  if(task.taskKey&&(actor.orgName!==origin.orgName||actor.orgId&&actor.orgId!==batch.config.look.orgId))
    throw new Blocked('待办处理人与起草机构不符');
  if(self&&!canSelfReview(batch.config,roles[0],task.assignee,flow,name,actor.orgId))
    throw new Blocked('当前账号未获本节点自审授权：'+task.node);
  return {task,node,role:roles[0]};
}

// A click, a vanished row, or an ended instance is not evidence that our
// requested decision succeeded. Keep the previous write pending until proven.
async function receipt(ctx:WorkflowContext, instance:string, cfg:Flow, done:string[],evidence?:WorkflowEvidence) {
  const {batch,step,driver,save} = ctx;
  const p = batch.pending;
  if (!p?.taskId || p.instanceId!==instance || !p.node || p.returning!==!!step.returnAt ||
      (p.returning && p.role!==step.returnAt)) throw new Blocked('待核审批与本轮操作不一致');
  let row:Task|undefined;
  if(evidence){
    row=await evidence.receipt(p.taskId);
    if(row&&row.taskKey!==p.taskKey)throw new Blocked('审批任务定义已变化，禁止重放');
  }else{
    const matches=(await driver.readTasks('drafter','completedTasks',{taskId:p.taskId,instanceId:instance})).filter(t=>t.id===p.taskId);
    if(matches.length>1)throw new Blocked('审批回执不唯一，禁止重放');
    row=matches[0];
    if(row&&row.result!==(p.returning?cfg.returnResult:cfg.approveResult))throw new Blocked('审批回执结果不符，禁止重放');
  }
  if(!row)return false;
  if (row.node!==p.node || identify(batch,cfg,step.flow,row).role!==p.role) {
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
  reportHealth(batch.config.environment,{kind:'reconciled',runId:batch.id,checkpointId:p.taskId,
    receiptId:p.taskId,result:'committed'});
  return true;
}

function verifyFinished(ctx:WorkflowContext, instance:string, done:string[]) {
  const {batch,step} = ctx;
  if (step.stopAt) throw new Blocked('未到达预期待办，实例已结束：'+step.stopAt);
  if (step.returnAt) throw new Blocked('未到达预期退回节点，实例已结束');
  if (!done.some(id=>id!==batch.returned?.[instance])) throw new Blocked('未取得本批同意回执');
  if(batch.plan.parameters){
    const nodes=Object.keys(batch.config.workflow[step.flow]!.nodes);
    if(nodes.some(n=>!batch.reviewedNodes?.[instance]?.includes(n)))throw new Blocked('未取得全部自审节点的独立回执');
  }
  if (step.qaChecks?.length) {
    const observed = batch.events.filter(e=>e.caseId===batch.plan.cases[batch.caseIndex].id &&
      e.role==='qaReviewer' && e.outcome==='ok');
    if (step.qaChecks.includes('allow_extend_edit')&&!observed.some(e=>e.name==='assertReadOnly:allow_extend_edit') ||
        step.qaChecks.includes('preview')&&!observed.some(e=>e.name.startsWith('preview:')) ||
        !observed.some(e=>e.name.startsWith('approveVerified:'))) {
      throw new Blocked('缺少 QA 角色的只读、预览或同意回执证据');
    }
  }
}

export async function advance(ctx:WorkflowContext,look:Look) {
  const {batch:b,driver,step,ui,interrupted}=ctx;
  const instance=b.vars[step.instance];
  if(step.stopAt&&step.returnAt||step.saveAs&&!step.stopAt)throw new Blocked('审批停留、退回及待办导出配置冲突');
  const verifiedSeed=b.task&&b.seedInputs?.[step.instance]===instance;
  if (!instance || !verifiedSeed&&!b.events.some(e=>e.name==='capture:'+step.instance && e.outcome==='ok'))
    throw new Blocked('仅接受本批发起后捕获的实例：'+step.instance);
  const expectedTask=step.taskFrom&&b.seedInputs?.[step.taskFrom];
  if(step.taskFrom&&(!verifiedSeed||!expectedTask||b.vars[step.taskFrom]!==expectedTask))
    throw new Blocked('缺少已核实的上游待办：'+step.taskFrom);
  const cfg=b.config.workflow[step.flow];
  if(!cfg)throw new Blocked('未标定审批链：'+step.flow);
  const dynamic=b.pending?!!b.pending.taskKey:dynamicApproval(b.config,step);
  const evidence=dynamic?workflowEvidence(b,step,look):undefined;
  const autoQa=dynamic&&!Object.keys(cfg.nodes).length&&step.stopAt==='qaReviewer';
  if(step.stopAt&&!autoQa&&!Object.values(cfg.nodes).some(n=>n.roles.includes(step.stopAt!)))
    throw new Blocked('未配置停留节点：'+step.stopAt);
  if (!dynamic&&(!cfg.approveResult?.trim() || ((!b.task||step.returnAt)&&!cfg.returnResult?.trim())) ||
      cfg.approveResult&&cfg.approveResult===cfg.returnResult)
    throw new Blocked('必须分别定义同意和退回的实际回执结果');
  if(step.qaChecks?.length&&!Object.values(cfg.nodes).some(n=>n.roles.includes('qaReviewer')&&
      (!step.qaChecks!.includes('preview')||n.preview)&&(!step.qaChecks!.includes('allow_extend_edit')||n.readOnly.includes('allow_extend_edit'))))
    throw new Blocked('本用例要求 QA 预览或只读核验，须先标定对应审批节点');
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
    const current=await evidence?.current();
    let completed=current?.completed;
    if(!current){
      await monitor({action:'open',component:'taskMonitor',flow:step.flow});
      await monitor({action:'selectRow',component:'instanceGrid',value:instance});
      await monitor({action:'assertValue',component:'monitorInstance',value:instance});
      const status=await driver.execute('drafter',{action:'capture',component:'processStatus'});
      completed=status===cfg.completed;
      if (!completed && (!status || !cfg.active.includes(status))) throw new Blocked('实例未处于已配置的运行或完成状态');
    }
    if (b.pending) {
      ctx.phase?.('核对已办 · '+b.pending.node);
      if (step.returnAt && completed) throw new Blocked('退回待核但实例已结束，请核实实际流程');
      if (!await receipt(ctx,instance,cfg,done,evidence)) {await refresh();continue}
      if (step.returnAt) return;
      delay=250;
    }
    if (completed) return verifyFinished(ctx,instance,done);
    const tasks=current?.tasks??await driver.readTasks('drafter','activeTasks',{instanceId:instance});
    // Check all parallel tasks before opening even one to-do. Re-read the
    // entire instance after each decision, as a sibling task may be cancelled.
    if (new Set(tasks.map(t=>t.id)).size!==tasks.length) throw new Blocked('待办标识重复');
    const active=tasks.map(t=>identify(b,cfg,step.flow,t));
    if (!active.length || active.some(t=>done.includes(t.task.id))) {await refresh();continue}
    if((step.stopAt||expectedTask)&&active.length!==1)throw new Blocked('阶段待办不唯一，无法确认停留或续办目标');
    if(expectedTask&&!done.includes(expectedTask)&&active[0].task.id!==expectedTask)
      throw new Blocked('上游已核实的待办已变化，禁止审批其他任务');
    if(expectedTask&&!done.includes(expectedTask)&&dynamic&&
        (active[0].role!=='qaReviewer'||!Object.keys(cfg.nodes).length&&!active[0].task.qa))
      throw new Blocked('上游任务不是已核实的 QA 审核节点');
    const choices=step.returnAt ? active.filter(t=>t.role===step.returnAt) : active;
    if(b.task?.branchId==='B2.switch'&&choices.length!==1)
      throw new Blocked('受控变更待办不唯一，不能按列表顺序选择审批任务');
    if(b.plan.parameters && (choices.length!==1||b.reviewedNodes?.[instance]?.includes(choices[0].task.node)))
      throw new Blocked('待办不唯一或节点已处理，停止自审');
    if (step.returnAt && choices.length!==1) throw new Blocked('未唯一匹配指定退回角色，不能改为同意其他节点');
    const {task,node,role}=choices[0];
    ctx.phase?.('审批 · '+task.node);
    const onTask=(s:UiStep)=>ui(role,s);
    await onTask({action:'open',component:'todo',flow:step.flow});
    const stop=step.stopAt===role&&(!autoQa||!!task.qa);
    const opened=evidence&&await driver.flowTask?.(role,{...task,instance,recordId:evidence.recordId,button:node.agree,stop});
    const guards=opened?.guards??[{component:'taskId',value:task.id},{component:'taskInstance',value:instance},
      {component:'taskNode',value:task.node},{component:'taskAssignee',value:task.assignee}];
    if(!opened){
      await onTask({action:'selectRow',component:'todoGrid',value:task.id});
      for (const g of guards) await onTask({action:'assertValue',...g});
    }
    if(stop){
      if(evidence&&!isDeepStrictEqual(await evidence.current(),current))throw new Blocked('停留节点的待办已变化');
      if(step.saveAs)assign(b.vars,step.saveAs,task.id);
      ctx.phase?.('已核实待办 · '+task.node);
      ctx.save();
      return;
    }
    if (node.preview) await onTask({action:'preview',component:node.preview,guards:[...guards]});
    for (const id of node.readOnly) await onTask({action:'assertReadOnly',component:id,guards:[...guards]});
    const returning=!!step.returnAt;
    const fields=[...node.fields];
    const opinion=node.opinion??opened?.opinion;
    if(opinion&&!fields.some(s=>s.component===opinion&&(s.action==='fill'||s.action==='select'))){
      fields.unshift({action:'fill',component:opinion,
        value:b.plan.parameters?'{{batch}} '+task.node+' 核对无误，同意':fixedOpinion(returning)});
    }
    for(const field of fields){
      const current={...field,guards:[...guards,...field.guards??[]]};
      if(field.component===opinion&&(field.action==='fill'||field.action==='select')){
        const value=field.value?.trim()?field.value:fixedOpinion(returning);
        await onTask({...current,value});
        await onTask({action:'assertValue',component:field.component,value,guards:[...guards]});
        guards.push({component:field.component,value});
      }else await onTask(current);
    }
    if (interrupted()) return;
    if(evidence&&!isDeepStrictEqual(await evidence.current(),current))
      throw new Blocked('打开待办后任务或归属发生变化，未派发同意');
    await ui(role,{action:'click',component:returning?node.sendBack:node.agree,guards,
      write:returning?'return':'approve'},{taskId:task.id,instanceId:instance,node:task.node,returning,
      ...(task.taskKey?{taskKey:task.taskKey}:{})});
    // The runner persisted pending before dispatch. Only receipt() removes it.
    if (!b.pending) throw new Blocked('没有审批写入断点，需人工核对');
    delay=250;
  }
}
