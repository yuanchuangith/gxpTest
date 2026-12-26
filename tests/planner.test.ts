import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, root } from '../src/config.js';
import { prepare } from '../src/engine/planner.js';

function settings(){
  const cfg=loadConfig(join(root,'config/environments.example.json'));
  Object.assign(cfg.look,{projectId:'test',appId:'test'});
  cfg.browser.pages={home:'/'};
  cfg.navigation={};
  cfg.browser.components={};
  cfg.recipients=[];
  cfg.recipientControls={};
  for(const route of Object.values(cfg.workflow)){
    route.nodes={};
    route.approveResult='';
    route.returnResult='';
  }
  return cfg;
}

function regressionSettings(){
  const cfg=settings();
  for(const page of ['wenjianbiangengliucheng','newdocument','draftList','taskMonitor','todo'])
    cfg.browser.pages[page]='/'+page;
  const columns={row:'tr',id:'.id',node:'.node',assignee:'.assignee'};
  cfg.browser.components.activeTasks={taskColumns:columns};
  cfg.browser.components.completedTasks={taskColumns:{...columns,result:'.result'}};
  const route=cfg.workflow.change;
  route.approveResult='同意';
  route.returnResult='退回';
  route.nodes.review={roles:['approver'],fields:[],readOnly:[],agree:'approveChange',sendBack:'sendBack'};
  cfg.recipients=['测试组'];
  cfg.recipientControls={approveChange:['group'],submitNew:['group'],submitChange:['group']};
  for(const key of ['newType','pageLevels','pageDefault','pageLevel','fileCodeStrategy','fileType','missingSelectionMessage'])
    cfg.vars[key]='测试';
  return cfg;
}

describe('按已选用例和依赖前检',()=>{
  it('单动作只读 smoke 不要求无关入口、审批或通知配置',async()=>{
    const cfg=settings();
    cfg.navigation.newdocument=[{action:'open',component:'home'}];
    const input={suite:'smoke',action:'UnhVyDLx'};
    const plan=await prepare(cfg,input);
    expect(plan.cases.map(c=>c.id)).toEqual(['S01']);
    expect(plan.gaps).toEqual([]);
    delete cfg.browser.pages.home;
    expect((await prepare(cfg,input)).gaps).toEqual([expect.stringContaining('browser.pages.home')]);
  });

  it('全链路一次指出任务表、回执、收件范围、预览、QA 与退回节点缺口，汇总时去重',async()=>{
    const cfg=settings();
    const {gaps}=await prepare(cfg,{suite:'dms-full'});
    for(const item of [
      'activeTasks','completedTasks.taskColumns','workflow.change.approveResult','workflow.change.returnResult',
      'workflow.new.approveResult','workflow.revision.returnResult','recipientControls.submitChange',
      'recipientControls.submitNew','recipientControls.submitRevision','previewMain.readySelector',
      'qaReviewer','allow_extend_edit','departmentReviewer','未声明测试通知'
    ])expect(gaps.join('\n')).toContain(item);
    expect(gaps.filter(g=>g.includes('recipientControls.submitNew'))).toHaveLength(1);
    expect(gaps.filter(g=>g.includes('workflow.change.approveResult'))).toHaveLength(1);
  });

  it('regression 只需变更审批；缺少已办结果列、混用回执或自定义同意按钮无接收范围时均拦截',async()=>{
    const cfg=regressionSettings();
    const input={suite:'regression'};
    expect((await prepare(cfg,input)).gaps).toEqual([]);
    delete cfg.browser.components.completedTasks.taskColumns!.result;
    cfg.workflow.change.returnResult=cfg.workflow.change.approveResult;
    delete cfg.recipientControls.approveChange;
    delete cfg.recipientControls.submitNew;
    const {gaps}=await prepare(cfg,input);
    expect(gaps).toEqual(expect.arrayContaining([
      expect.stringContaining('completedTasks.taskColumns.result'),expect.stringContaining('回执不能相同'),
      expect.stringContaining('recipientControls.approveChange'),expect.stringContaining('recipientControls.submitNew')
    ]));
    expect(gaps).toHaveLength(4);
  });

  it('只在所选依赖中分析节点字段，不把审批输入插入起草页面',async()=>{
    const cfg=regressionSettings();
    const review=cfg.workflow.change.nodes.review;
    review.fields=[{action:'fill',component:'opinion',value:'{{reviewText}} / {{changeNewInstance}}'}];
    review.preview='reviewFile';
    delete cfg.recipientControls.submitNew;
    const input={suite:'dms-full'};
    const plan=await prepare(cfg,input,undefined,['T02']);
    expect(plan.cases.map(c=>c.id)).toEqual(['T01','T02']);
    expect(plan.gaps).toEqual([
      expect.stringContaining('reviewFile.readySelector'),expect.stringContaining('reviewText')
    ]);
    expect(plan.cases[0].steps.some(s=>'component' in s&&s.component==='opinion')).toBe(false);
    cfg.browser.components.reviewFile={readySelector:'.ready'};
    cfg.vars.reviewText='测试意见';
    expect((await prepare(cfg,input,undefined,['T02'])).gaps).toEqual([]);
  });

  it('新增 QA 角色本人须有预览和只读检查；仅跑新增不要求修订节点',async()=>{
    const cfg=regressionSettings();
    cfg.browser.components.previewMain={readySelector:'.ready'};
    const route=cfg.workflow.new;
    route.approveResult='同意';
    route.returnResult='退回';
    route.nodes.qa={roles:['qaReviewer'],fields:[],readOnly:[],agree:'approveQa',sendBack:'backQa'};
    route.nodes.other={...cfg.workflow.change.nodes.review,preview:'previewMain',readOnly:['allow_extend_edit']};
    cfg.recipientControls.approveQa=['group'];
    const input={suite:'dms-full',action:'RdnrbHhJ'};
    const plan=await prepare(cfg,input,undefined,['T11']);
    expect(plan.gaps).toEqual([
      expect.stringContaining('qaReviewer 缺少正文预览'),expect.stringContaining('allow_extend_edit')
    ]);
    route.nodes.qa.preview='previewMain';
    route.nodes.qa.readOnly=['allow_extend_edit'];
    expect((await prepare(cfg,input,undefined,['T11'])).gaps).toEqual([]);
  });
});
