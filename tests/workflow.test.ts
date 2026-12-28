import { describe,expect,it } from 'vitest';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig, root } from '../src/config.js';
import { runBatch } from '../src/engine/runner.js';
import type { Batch, Driver, Look } from '../src/engine/model.js';
import { Blocked, type UiStep, type FlowStep } from '../src/types.js';

type Row = Awaited<ReturnType<Driver['readTasks']>>[number];
const dept = {id:'101',node:'review',assignee:'testReviewer'};
const qa = {id:'102',node:'qa',assignee:'testQA'};

// Unit-level fault injection at the browser boundary. The runner, checkpoint,
// receipt and dispatch logic under test are shared with a live run.
function fixture(flow:FlowStep['flow']='change',returnAt?:string) {
  const cfg = loadConfig(path.join(root,'config/environments.example.json'));
  const instance={change:'changeNewInstance',new:'newInstance',revision:'revisionInstance'}[flow];
  cfg.workflow[flow]={
    active:['running'],completed:'completed',approveResult:'agreed',returnResult:'returned',timeoutMs:150,
    nodes:{
      review:{roles:['departmentReviewer'],agree:'agree',sendBack:'return',readOnly:[],fields:[]},
      qa:{roles:['qaReviewer'],agree:'agree',sendBack:'return',preview:'file',readOnly:['allow_extend_edit'],fields:[]}
    }
  };
  cfg.recipients=['testOnly'];
  cfg.recipientControls={agree:['distribution'],return:['distribution']};
  const b:Batch={
    id:'batch',batch:'batch',config:cfg,createdAt:'',updatedAt:'',status:'RUNNING',
    caseIndex:0,stepIndex:0,tasks:{},results:[],publication:[],vars:{[instance]:'300'},
    events:[{name:'capture:'+instance,role:'drafter',outcome:'ok',step:1,caseId:'workflow',ms:1,at:''}],
    sessions:{drafter:{identity:'originator',orgName:'test'},qaReviewer:{identity:qa.assignee,orgName:'test'},
      departmentReviewer:{identity:dept.assignee,orgName:'test'}},
    plan:{id:'test',suite:'dms-full',createdAt:'',actions:[],writes:[],needed:[],gaps:[],targets:[],
      roles:['drafter','departmentReviewer','qaReviewer'],cases:[{
        id:'workflow',title:'workflow',role:'drafter',actions:[],steps:[{action:'workflow',flow,instance,returnAt}]
      }]}
  };
  const calls:UiStep[]=[];
  const env={
    active:[dept] as Row[],receipts:[] as Row[],status:'running',recipient:'testOnly',
    crash:false,userMismatch:false,interruptAfterReceipt:false
  };
  const writes=()=>calls.filter(s=>s.write);
  const driver:Driver={
    session:async role=>env.userMismatch&&role==='departmentReviewer'
      ? {...b.sessions[role],identity:'another'} :b.sessions[role],
    readTasks:async(_,table)=>table==='activeTasks'?env.active:env.receipts,
    async execute(_,step) {
      calls.push(step);
      if (step.component==='processStatus')return env.status;
      if (step.component==='distribution')return env.recipient;
      if (!step.write||step.write==='submit') return;
      const pending=b.pending!;
      const target=env.active.find(t=>t.id===pending.taskId)!;
      expect(pending.instanceId).toBe('300');
      expect(pending.node).toBe(target.node);
      expect(step.guards).toEqual(expect.arrayContaining([
        {component:'taskId',value:target.id},{component:'taskInstance',value:'300'},
        {component:'taskNode',value:target.node},{component:'taskAssignee',value:target.assignee}
      ]));
      env.receipts.push({...target,result:pending.returning?'returned':'agreed'});
      env.active=env.active.filter(t=>t.id!==target.id);
      if(!env.active.length&&!pending.returning)env.status='completed';
      if(env.crash)throw new Blocked('测试：点击后中断');
    },
    executeBatch:async()=>{throw new Error('unexpected fill')},
    screenshot:async()=>{}
  };
  const look:Look={verifyScope:async()=>{},verifyPublication:async()=>[],check:async()=>{}};
  const save=()=>{
    if(env.interruptAfterReceipt&&b.status==='RUNNING'&&b.returned?.['300'])b.status='PAUSING';
  };
  const run=async()=>{
    b.status='RUNNING';
    await runBatch(b,driver,look,save,tmpdir());
  };
  return {b,env,writes,run,calls,look};
}

it('固定套件的审批栏只从已核实的当前会话解析，不从普通变量取账号',async()=>{
  const {b,calls,run,writes}=fixture();
  b.config.automation={allowSelfReview:true,accountId:'originator'};
  b.config.workflow.change.nodes.review.roles=['drafter'];
  b.vars.loginAccount='wrongUser';
  b.plan.cases[0].steps=[{action:'selectMember',component:'reviewer',flow:'change',node:'review'}];
  await run();
  expect(calls).toMatchObject([{component:'reviewer',value:'originator'}]);
  expect(writes()).toEqual([]);
});

describe('T17 断点与审批回执',()=>{
  it('已点同意、未收到响应：凭完整回执继续，同一任务不再点击',async()=>{
    const {b,env,writes,run}=fixture();
    env.crash=true;
    await run();
    expect(b.status).toBe('BLOCKED');
    expect(b.pending).toMatchObject({taskId:dept.id,instanceId:'300',returning:false});
    expect(b.tasks['300']).toEqual([]);
    env.crash=false;
    await run();
    expect(b.pending).toBeUndefined();
    expect(b.results[0].status).toBe('PASSED');
    expect(b.tasks['300']).toEqual([dept.id]);
    expect(writes()).toHaveLength(1);
  });
  it.each([
    {reason:'没有回执',records:[]},
    {reason:'处理人不符',records:[{...dept,result:'agreed',assignee:'other'}]},
    {reason:'节点不符',records:[{...dept,result:'agreed',node:'qa'}]},
    {reason:'操作相反',records:[{...dept,result:'returned'}]},
    {reason:'重复回执',records:[{...dept,result:'agreed'},{...dept,result:'agreed'}]}
  ])('$reason：即便实例已完成也不成功、不重放',async({records})=>{
    const {b,env,writes,run}=fixture();
    env.crash=true;
    await run();
    env.receipts=records;
    env.crash=false;
    await run();
    expect(env.status).toBe('completed');
    expect(b.status).toBe('BLOCKED');
    expect(b.pending?.taskId).toBe(dept.id);
    expect(b.tasks['300']).toEqual([]);
    expect(writes()).toHaveLength(1);
  });
  it('退回回执与步骤推进之间暂停，恢复后不再派发退回或同意',async()=>{
    const {b,env,run,writes}=fixture('revision','departmentReviewer');
    env.interruptAfterReceipt=true;
    await run();
    expect(b.status).toBe('PAUSED');
    expect(b.returned?.['300']).toBe(dept.id);
    env.interruptAfterReceipt=false;
    env.active=[qa];
    await run();
    expect(b.results[0].status).toBe('PASSED');
    expect(writes().map(s=>s.write)).toEqual(['return']);
  });
  it('并行节点串行决策；每个节点重新核实并保留 QA 验证',async()=>{
    const {b,env,run,writes}=fixture('new');
    env.active=[dept,qa];
    await run();
    expect(b.results[0].status).toBe('PASSED');
    expect(b.tasks['300']).toEqual([dept.id,qa.id]);
    expect(writes().map(w=>w.write)).toEqual(['approve','approve']);
  });
});

describe('T18 身份及实例隔离',()=>{
  it('B2 两个待办均有授权也不能按列表顺序选取',async()=>{
    const {b,env,writes,run}=fixture();
    b.task={id:'task',branchId:'B2.switch'};
    env.active=[dept,qa];
    await run();
    expect(b.message).toContain('受控变更待办不唯一');
    expect(writes()).toHaveLength(0);
  });
  it.each([
    {reason:'未授权并行处理人',tasks:[dept,{...qa,assignee:'outsider'}]},
    {reason:'重复任务号',tasks:[dept,dept]},
  ])('$reason：未完成全组核对前不触发任何审批',async({tasks})=>{
    const {b,env,writes,run}=fixture();
    env.active=tasks;
    await run();
    expect(b.status).toBe('BLOCKED');
    expect(writes()).toHaveLength(0);
  });
  it('未知并行节点回退按已授权处理人匹配',async()=>{
    const {b,env,writes,run}=fixture();
    env.active=[dept,{...qa,node:'unregistered'}];
    await run();
    expect(b.results[0].status).toBe('PASSED');
    expect(writes().map(w=>w.write)).toEqual(['approve','approve']);
  });
  it('退回阶段若只见后续节点，不能改为同意',async()=>{
    const {b,env,writes,run}=fixture('revision','departmentReviewer');
    env.active=[qa];
    await run();
    expect(b.status).toBe('BLOCKED');
    expect(writes()).toHaveLength(0);
  });
  it.each(['wrong-session','unbound-instance'])('%s 时阻断本批写入',async reason=>{
    const {b,env,writes,run}=fixture();
    if(reason==='wrong-session')env.userMismatch=true;
    if(reason==='unbound-instance')b.events=[];
    await run();
    expect(b.status).toBe('BLOCKED');
    expect(writes()).toHaveLength(0);
  });
});

describe('授权审批矩阵和阶段待办',()=>{
  it('真实待办的组织与节点授权不符时，在打开待办和写入前阻塞',async()=>{
    const {b,env,calls,run,writes}=fixture();
    env.active=[{...dept,assignee:'originator'}];
    b.config.workflow.change.nodes.review.roles=['drafter'];
    b.sessions.drafter.orgId='actual';
    b.config.automation={allowSelfReview:true,accountId:'originator',selfReviewGrants:[
      {identity:'originator',orgId:'other',flow:'change',node:'review',role:'drafter'}
    ]};
    await run();
    expect(b.message).toContain('自审授权');
    expect(calls.some(s=>s.component==='todo')).toBe(false);
    expect(writes()).toEqual([]);
  });
  it('自审写入后收紧授权，恢复时不接受旧授权的回执，也不再次审批',async()=>{
    const {b,env,run,writes}=fixture();
    env.active=[{...dept,assignee:'originator'}];
    b.config.workflow.change.nodes.review.roles=['drafter'];
    b.sessions.drafter.orgId='actual';
    b.config.automation={allowSelfReview:true,selfReviewGrants:[
      {identity:'originator',orgId:'actual',flow:'change',node:'review',role:'drafter'}
    ]};
    env.crash=true;
    await run();
    expect(writes()).toHaveLength(1);
    expect(b.pending?.taskId).toBe(dept.id);
    env.crash=false;
    b.config.automation.allowSelfReview=false;
    await run();
    expect(b.message).toContain('自审授权');
    expect(writes()).toHaveLength(1);
    expect(b.pending?.taskId).toBe(dept.id);
  });
  it('提交前发现发布版变化，不打开审批人选择器',async()=>{
    const {b,look,calls,run}=fixture();
    b.task={id:'test',branchId:'B2.switch'};
    Object.assign(b.config.workflow.change.nodes.review,{roles:['drafter'],member:'member'});
    b.plan.cases[0].steps.unshift({action:'click',component:'submitChange',write:'submit',
      guards:[{component:'changeTitle',value:'batch-测试'}]});
    let callsToLook=0;
    look.verifyPublication=async()=>{
      if(++callsToLook>1)throw new Blocked('发布版已变化');
      return [];
    };
    await run();
    expect(b.message).toContain('发布版已变化');
    expect(calls).toEqual([]);
  });
  it.each([false,true])('T01 提交前选当前人，保留显式指定的其他账号：%s',async explicit=>{
    const {b,calls,env,run,writes}=fixture();
    b.task={id:'test',branchId:'B2.switch'};
    b.config.automation={allowSelfReview:true,accountId:'originator'};
    Object.assign(b.config.workflow.change.nodes.review,{roles:['drafter','departmentReviewer'],member:'member',opinion:'opinion'});
    if(!explicit)env.active=[{...dept,assignee:'originator'}];
    const expected=env.active[0].assignee;
    b.plan.cases[0].steps.unshift({action:'click',component:'submitChange',write:'submit',
      guards:[{component:'changeTitle',value:'batch-测试'}]});
    if(explicit)b.plan.cases[0].steps.unshift({action:'selectMember',flow:'change',component:'member',node:'review',value:expected});
    await run();
    expect(b.results[0].status).toBe('PASSED');
    expect(calls.filter(s=>s.action==='selectMember')).toMatchObject([{component:'member',node:'review',value:expected}]);
    expect(writes()[0].guards).toContainEqual({component:'member',value:expected});
    expect(calls.filter(s=>s.component==='opinion').map(s=>[s.action,s.value])).toEqual([['fill','同意'],['assertValue','同意']]);
    expect(writes()[1].guards).toContainEqual({component:'opinion',value:'同意'});
  });
  it('QA 待办核对四项标识后停留，不预览、不写意见、不审批',async()=>{
    const {b,calls,env,run,writes}=fixture('new');
    b.task={id:'test',branchId:'seed'};
    env.active=[qa];
    Object.assign(b.plan.cases[0].steps[0],{stopAt:'qaReviewer',saveAs:'newQaTaskId'});
    await run();
    expect(b.results[0].status).toBe('PASSED');
    expect(b.vars.newQaTaskId).toBe(qa.id);
    expect(calls.filter(s=>s.action==='assertValue').map(s=>s.component)).toEqual(
      ['monitorInstance','taskId','taskInstance','taskNode','taskAssignee']);
    expect(calls.some(s=>s.action==='preview')).toBe(false);
    expect(writes()).toEqual([]);
  });
  it.each([false,true])('上游待办有绑定才允许退回；任务已变化：%s',async changed=>{
    const {b,calls,env,run,writes}=fixture('new','qaReviewer');
    b.task={id:'test',branchId:'seed'};
    b.events=[];
    b.vars.newQaTaskId=qa.id;
    b.seedInputs={...b.vars};
    b.config.workflow.new.nodes.qa.opinion='opinion';
    env.active=[{...qa,id:changed?'other':qa.id}];
    Object.assign(b.plan.cases[0].steps[0],{taskFrom:'newQaTaskId'});
    await run();
    expect(writes().map(s=>s.write)).toEqual(changed?[]:['return']);
    if(changed)expect(b.message).toContain('待办已变化');
    else{
      expect(b.results[0].status).toBe('PASSED');
      expect(calls.filter(s=>s.component==='opinion').map(s=>s.value)).toEqual(['退回修改','退回修改']);
      expect(b.returned?.['300']).toBe(qa.id);
    }
  });
});
