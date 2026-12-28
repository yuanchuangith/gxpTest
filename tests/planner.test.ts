import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, root } from '../src/config.js';
import { planView, prepare } from '../src/engine/planner.js';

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
  it.each(['dedicated','native'] as const)('普通完整计划不暂存主单，草稿专项须显式启用：%s',async executionMode=>{
    const cfg=settings();
    const input={suite:'dms-full',executionMode};
    const ordinary=await prepare(cfg,input);
    const steps=ordinary.cases.flatMap(c=>c.steps);
    expect(steps.filter(s=>'component' in s&&/^(draftList|draftOpen|draftTable|saveNew|saveRevision|saveChange)$/.test(s.component))).toEqual([]);
    expect(steps.filter(s=>s.action==='click'&&s.receipt==='directLaunch')).toHaveLength(4);
    expect(steps.filter(s=>s.action==='click'&&s.component==='saveChangeDetail')).toHaveLength(2);
    expect(steps.filter(s=>s.action==='click'&&s.rejection)).toHaveLength(2);
    expect(steps.some(s=>s.action==='click'&&s.component==='returnedOpen')).toBe(true);
    expect(ordinary.omittedDraftChecks?.map(s=>s.split('：')[0])).toEqual(['T06','T07','T08','T14']);
    expect([...ordinary.gaps,...ordinary.needed].join()).not.toMatch(/draftList|newRecordId|revisionRecordId/);
    const special=await prepare(cfg,{...input,draftTests:true});
    expect(special.omittedDraftChecks).toBeUndefined();
    expect(special.writes).toContain('save:saveNew');
    expect(special.cases.flatMap(c=>c.steps).some(s=>s.action==='open'&&s.component==='draftList')).toBe(true);
  });
  it('草稿专项须单独标定文件草稿表、打开按钮和原主键，不能复用通用菜单',async()=>{
    const cfg=regressionSettings();
    const input={suite:'dms-full',executionMode:'dedicated' as const,draftTests:true};
    cfg.browser.pages.draftList='/qms_mydrafts';
    const gaps=(await prepare(cfg,input)).gaps.join();
    expect(gaps).toMatch(/draftList.*通用我的草稿/);
    for(const k of ['draftTable','draftOpen','recordId']){
      expect(gaps).toContain('browser.components.'+k);
      cfg.browser.components[k]={selector:'#'+k};
    }
    cfg.browser.pages.draftList='/wenjian-wodecaogao';
    const plan=await prepare(cfg,input);
    expect(plan.gaps.join()).not.toMatch(/草稿入口|草稿原单/);
    for(const test of plan.cases){
      const i=test.steps.findIndex(s=>s.action==='open'&&s.component==='draftList');
      if(i<0)continue;
      const value=test.id==='T14'?'{{revisionRecordId}}':'{{newRecordId}}';
      expect(test.steps.slice(i+1,i+4)).toMatchObject([
        {action:'selectRow',component:'draftTable',value},{action:'click',component:'draftOpen'},
        {action:'assertValue',component:'recordId',value}
      ]);
    }
  });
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

  it('隔离环境将可发现项和空收件范围转为警告；显式 QA、退回与预览仍是硬缺口',async()=>{
    const cfg=settings();
    const {gaps,warnings}=planView(await prepare(cfg,{suite:'dms-full'}));
    for(const item of [
      'activeTasks','completedTasks.taskColumns','workflow.revision.returnResult','previewMain.readySelector',
      'qaReviewer','allow_extend_edit','departmentReviewer'
    ])expect(gaps.join('\n')).toContain(item);
    for(const item of ['workflow.change.nodes','workflow.change.approveResult','workflow.new.approveResult',
      'recipientControls.submitChange','recipientControls.submitNew','recipientControls.submitRevision','未声明测试通知']){
      expect(warnings?.filter(g=>g.includes(item))).toHaveLength(1);
      expect(gaps.join('\n')).not.toContain(item);
    }
  });

  it('单独 T01 延后核实本机构可探测字段，不为未知值或非隔离环境降级',async()=>{
    const cfg=settings();
    cfg.browser.pages.wenjianbiangengliucheng='/change';
    const input={suite:'dms-full'};
    const plan=await prepare(cfg,input,undefined,['T01']);
    expect(plan.discover?.sort()).toEqual(['缺少测试参数：fileCodeStrategy','缺少测试参数：fileType','缺少测试参数：pageLevel']);
    expect(plan.gaps).toEqual([]);
    expect(plan.roles).toContain('departmentReviewer');
    Object.assign(cfg,{isolated:false});
    const strict=await prepare(cfg,input,undefined,['T01']);
    expect(strict.discover).toBeUndefined();
    expect(strict.gaps).toEqual(expect.arrayContaining(['未声明测试通知、分发和培训对象',
      '缺少收件范围核对：recipientControls.submitChange','待配置审批节点：change',
      '缺少同意回执：workflow.change.approveResult','缺少测试参数：fileType']));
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
    route.nodes.other.roles=['qaReviewer'];
    delete route.nodes.other.preview;
    expect((await prepare(cfg,input,undefined,['T11'])).gaps).toEqual([expect.stringContaining('allow_extend_edit')]);
    route.nodes.qa.readOnly=['allow_extend_edit'];
    expect((await prepare(cfg,input,undefined,['T11'])).gaps).toEqual([]);
  });
});
