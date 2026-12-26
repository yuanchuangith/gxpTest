import { it,expect,vi } from 'vitest';
import { tmpdir } from 'node:os';
import { runBatch } from '../src/engine/runner.js';
import { prepare } from '../src/engine/planner.js';
import type { Batch,Driver,Look } from '../src/engine/model.js';
import { Blocked, type UiStep } from '../src/types.js';
import { calibrated, imported, rms } from './pilot-fixtures.js';

async function fixture(){
  const config=calibrated(rms),at=new Date().toISOString();
  const plan=await prepare(config,{suite:'rms-record-apply',host:'codex',parameters:rms},imported(rms));
  const steps=plan.cases[0].steps;
  const b:Batch={id:'offline',plan,config,batch:'offline',createdAt:at,updatedAt:at,status:'RUNNING',
    caseIndex:0,stepIndex:0,results:[],events:[],vars:{batch:'offline',sourceId:'S'},tasks:{},publication:[],
    sessions:{drafter:{identity:'qaPilot',orgName:'测试机构',orgId:'O'}}};
  const executed:UiStep[]=[];
  const driver:Driver={session:async()=>b.sessions.drafter,
    async execute(_role,s){
      executed.push(s);
      if(s.component==='receiver')return 'qaPilot';
      if(s.component==='processStatus')return '运行中';
      if(s.action==='preview')throw new Blocked('预览被拦截');
    },
    readTasks:async()=>[{id:'QA2',node:'QA',assignee:'qaPilot'}],
    executeBatch:vi.fn(),screenshot:vi.fn()};
  const look:Look={check:vi.fn(),verifyScope:vi.fn(),verifyPublication:vi.fn().mockResolvedValue([]),
    assertDb:vi.fn().mockRejectedValue(new Blocked('回执连接中断'))};
  const run=async()=>{b.status='RUNNING';await runBatch(b,driver,look,()=>{},tmpdir())};
  return {b,driver,look,executed,run,steps};
}
it('保存已派发但核库断线，保留待核写入且不重放',async()=>{
  const {b,executed,run,steps}=await fixture();
  b.stepIndex=steps.findIndex(s=>s.action==='click'&&s.component==='saveRecord');
  await run();
  expect(b.status).toBe('BLOCKED');
  expect(b.pending?.label).toBe('click:saveRecord');
  expect(b.results[0].status).toBe('UNVERIFIED');
  await run();
  expect(b.message).toContain('禁止原地重放');
  expect(executed.filter(s=>s.write)).toHaveLength(1);
});
it('审批前必须见到本人唯一待办并完成正文预览',async()=>{
  const {b,executed,run,steps}=await fixture();
  b.stepIndex=steps.findIndex(s=>s.action==='workflow');b.vars.applyInstance='300';
  b.events.push({at:b.createdAt,caseId:'RMS-E3',step:b.stepIndex,name:'capture:applyInstance',role:'drafter',ms:1,outcome:'ok'});
  await run();
  expect(b.message).toBe('预览被拦截');
  expect(executed.filter(s=>s.write)).toHaveLength(0);
});
it('页面发布版在准备和发起之间切换时刷新发布信息而非阻断',async()=>{
  const {b,look,executed,run,steps}=await fixture();
  b.stepIndex=steps.findIndex(s=>s.action==='click'&&s.write==='submit');
  look.verifyPublication=vi.fn().mockResolvedValue([{designId:'changed'}]);
  await run();
  expect(b.publication).toEqual([{designId:'changed'}]);
  expect(executed.filter(s=>s.write)).toHaveLength(1);
});
it('多人同节点任务不可代选第一条',async()=>{
  const {b,driver,run,steps,executed}=await fixture();
  b.stepIndex=steps.findIndex(s=>s.action==='workflow');b.vars.applyInstance='300';
  b.events.push({at:b.createdAt,caseId:'RMS-E3',step:b.stepIndex,name:'capture:applyInstance',role:'drafter',ms:1,outcome:'ok'});
  driver.readTasks=async()=>['QA1','QA2'].map(id=>({id,node:'QA',assignee:'qaPilot'}));
  await run();
  expect(b.message).toContain('待办不唯一');
  expect(executed.filter(s=>s.write)).toHaveLength(0);
});
