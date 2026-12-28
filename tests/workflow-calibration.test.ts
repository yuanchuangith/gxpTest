import path from 'node:path';
import { describe,expect,it,vi } from 'vitest';
import { approvalMember,loadConfig,root } from '../src/config.js';
import type { BrowserDriver } from '../src/browser/index.js';
import { approvalMatrix,calibrateWorkflow,canDiscoverResult,discoverLevels,discoverWorkflow,requiredCalibration,reviewCandidates } from '../src/workflow/calibration.js';

function fixture(){
  const cfg=loadConfig(path.join(root,'config/environments.example.json'));
  cfg.workflow.change.nodes.review={roles:['drafter'],fields:[],readOnly:[],agree:'agree',sendBack:'return',member:'approver'};
  cfg.automation={allowSelfReview:true,accountId:'test1',allowedAccounts:['test1','test2']};
  return cfg;
}

it('只按标定的唯一原码补齐测试值；冲突、未标定和多义结果均仍为缺口',()=>{
  const cfg=fixture();
  cfg.browser.components.changeStrategy.options={a:'手动',b:'自动'};
  cfg.browser.components.changeFileType.options={controlled:'受控'};
  cfg.browser.components.changeApprovalResult={options:{ok:'同意',no:'退回',other:'同意'}};
  cfg.browser.components.revisionApprovalResult={options:{approve:'同意',reject:'退回'}};
  cfg.extraFields.saveNew=[{action:'select',component:'changeChildLevel',value:'B'}];
  Object.assign(cfg.vars,{pageLevels:'A,B',pageDefault:'A'});
  calibrateWorkflow(cfg);
  expect(cfg.vars).toMatchObject({fileType:'controlled',fileCodeStrategy:'',pageLevel:''});
  expect(cfg.workflow.change).toMatchObject({approveResult:'',returnResult:'no'});
  expect(cfg.workflow.revision).toMatchObject({approveResult:'approve',returnResult:'reject'});
  expect(approvalMatrix(cfg,'drafter','test2','change',[])).toEqual([]);
  expect(approvalMatrix(cfg,'drafter','test1','change',[])).toMatchObject([{value:'test1',node:'review',component:'approver'}]);
});

it('显式授权模式只在确切节点选自己，否则使用唯一合法复核人，不改写原选人',()=>{
  const cfg=fixture();
  cfg.browser.roles.drafter.identity='test1';
  cfg.browser.roles.departmentReviewer.identity='test2';
  cfg.workflow.change.nodes.review.roles.push('departmentReviewer');
  cfg.automation!.selfReviewGrants=[{identity:'test1',orgId:'O',role:'drafter',flow:'change',node:'review'}];
  const pick=(org:string)=>approvalMatrix(cfg,'drafter','test1','change',[],org);
  expect(pick('O')).toMatchObject([{value:'test1'}]);
  expect(pick('Elsewhere')).toMatchObject([{value:'test2'}]);
  const other=pick('Elsewhere');
  expect(approvalMatrix(cfg,'drafter','test1','change',other,'O')).toEqual([]);
  expect(approvalMember(cfg,'drafter','test1',other[0],'O')).toBe('test2');
  expect(()=>approvalMember(cfg,'drafter','test1',pick('O')[0],'Elsewhere')).toThrow('自审授权');
  cfg.workflow.change.nodes.review.roles=['drafter'];
  expect(()=>pick('Elsewhere')).toThrow('自审授权');
});

it('按当前机构和实际记录类型读取默认等级，不用页记录替子件选级，不覆盖已有原码',async()=>{
  const cfg=fixture();
  Object.assign(cfg.look,{projectId:'P',appId:'APP',orgId:'O'});
  const gaps=['缺少测试参数：pageLevel','缺少测试参数：inspectionRecordLevel'];
  const look={recordLevels:vi.fn(async(type:string)=>({
    optional_record_levels:'A,B,C',default_record_levels:type==='pageRecord'?'A':'C'
  }))};
  expect(requiredCalibration(cfg,gaps)).toEqual([]);
  const blocked=[...gaps,'缺少测试参数：mainFile'];
  expect(requiredCalibration(cfg,blocked)).toEqual(['缺少测试参数：mainFile']);
  await discoverLevels(cfg,[...gaps,...gaps],look);
  expect(look.recordLevels.mock.calls).toEqual([['pageRecord','O'],['inspectionRecord','O']]);
  expect(cfg.vars).toMatchObject({pageLevel:'A',inspectionRecordLevel:'C'});
  cfg.vars.pageLevel='B';
  await discoverLevels(cfg,gaps,look);
  expect(cfg.vars.pageLevel).toBe('B');
  expect(look.recordLevels).toHaveBeenCalledTimes(2);
  look.recordLevels.mockResolvedValueOnce({optional_record_levels:'C,C',default_record_levels:'C'});
  await expect(discoverLevels(cfg,['缺少测试参数：documentRecordLevel'],look)).rejects.toThrow('未唯一匹配');
  expect(cfg.vars.documentRecordLevel).toBe('');
});

describe('已核实参考实例的只读发现',()=>{
  function reference(){
    const cfg=fixture();
    cfg.look.orgId='org';
    cfg.workflow.change.reference={recordId:'doc-1',instanceId:'inst-1'};
    const session={identity:'test1',orgId:'org',orgName:'隔离'};
    const data={truncated:false,rows:[
      {task_id:'T1',node:'review',assignee:'test1',ended:1},
      {task_id:'T2',node:'other',assignee:'test2',ended:1}
    ]};
    const look={verifyScope:vi.fn(),getOrgId:()=>session.orgId,readRaw:vi.fn(async()=>data)};
    const rows=[{id:'T1',node:'review',assignee:'test1',result:'同意'},{id:'T2',node:'other',assignee:'test2',result:'退回'}];
    const browser={
      session:vi.fn(async()=>session),assertClean:vi.fn(),forTask:()=>browser,openMenu:vi.fn(),execute:vi.fn(),
      taskBinding:vi.fn(async()=>({columns:{}})),readTasks:vi.fn(async()=>rows)
    };
    const read=()=>discoverWorkflow(cfg,'change',look,browser as unknown as BrowserDriver,session);
    const preview=()=>reviewCandidates(cfg,'change',look,browser as unknown as BrowserDriver,session);
    return {cfg,look,browser,rows,read,preview};
  }
  it('精确核对原单、实例、机构、账号和任务，仅采用已授权节点的可见结果',async()=>{
    const {cfg,look,browser,read}=reference();
    expect(canDiscoverResult(cfg,'缺少同意回执：workflow.change.approveResult')).toBe(true);
    expect(canDiscoverResult(cfg,'待配置审批节点：change')).toBe(false);
    await read();
    expect(look.verifyScope).toHaveBeenCalledOnce();
    expect(look.readRaw).toHaveBeenCalledWith('readonly_sql',expect.objectContaining({
      params:{recordId:'doc-1',instanceId:'inst-1',account:'test1',orgId:'org'}
    }));
    expect(browser.execute.mock.calls.every(([,step])=>!step.write)).toBe(true);
    expect(cfg.workflow.change).toMatchObject({approveResult:'同意',returnResult:''});
    expect(Object.keys(cfg.workflow.change.nodes)).toEqual(['review']);
  });
  it('已办与同意不能等同；任务归属不符时不补回执',async()=>{
    const {cfg,rows,read}=reference();
    rows[0].result='已办';
    await read();
    expect(cfg.workflow.change.approveResult).toBe('');
    rows[0].result='同意';
    rows[0].assignee='other';
    await expect(read()).rejects.toThrow('与 Look 不一致');
    expect(cfg.workflow.change.approveResult).toBe('');
  });
  it('参考任务表缺行，或同名节点的账号未获授权，均不得学习同意结果',async()=>{
    const {cfg,rows,read}=reference();
    cfg.workflow.change.nodes.review.roles=['qaReviewer'];
    await read();
    expect(cfg.workflow.change.approveResult).toBe('');
    cfg.workflow.change.nodes.review.roles=['drafter'];
    rows.pop();
    await expect(read()).rejects.toThrow('不完整');
    expect(cfg.workflow.change.approveResult).toBe('');
  });
  it('无已配置节点时可只读提取候选；不回填节点或自审授权，原任务不一致就停止',async()=>{
    const {cfg,rows,browser,preview}=reference();
    cfg.workflow.change.nodes={};
    cfg.automation!.selfReviewGrants=[];
    const before=structuredClone(cfg);
    expect(await preview()).toEqual([
      {flow:'change',node:'review',orgId:'org',identity:'test1',taskId:'T1',result:'同意',self:true,granted:false},
      {flow:'change',node:'other',orgId:'org',identity:'test2',taskId:'T2',result:'退回',self:false,granted:false}
    ]);
    expect(cfg).toEqual(before);
    expect(browser.execute.mock.calls.every(([,s])=>!s.write)).toBe(true);
    rows[0].id='wrong';
    await expect(preview()).rejects.toThrow('与 Look 不一致');
  });
  it('候选仅来自已办结实例；原有按已办任务校准回执不受影响',async()=>{
    const {cfg,look,browser,preview,read}=reference();
    look.readRaw.mockResolvedValueOnce({truncated:false,rows:[]});
    await expect(preview()).rejects.toThrow('已办结');
    expect(look.readRaw).toHaveBeenCalledWith('readonly_sql',expect.objectContaining({
      sql:expect.stringContaining("p.PROC_INST_ID_=m.incident AND p.STATE_='COMPLETED'")
    }));
    look.readRaw.mockResolvedValueOnce({truncated:false,rows:[{task_id:'T1',node:'review',assignee:'test1',ended:0}]});
    await expect(preview()).rejects.toThrow('已办结');
    expect(browser.execute).not.toHaveBeenCalled();
    await read();
    expect(look.readRaw).toHaveBeenLastCalledWith('readonly_sql',expect.objectContaining({
      sql:expect.not.stringContaining("p.STATE_='COMPLETED'")
    }));
    expect(cfg.workflow.change.approveResult).toBe('同意');
  });
  it('已办记录本身不能授予自审，只有同账号同机构且五项吻合才可校准同意回执',async()=>{
    const {cfg,read,preview}=reference();
    cfg.automation!.selfReviewGrants=[{identity:'test1',orgId:'elsewhere',flow:'change',node:'review',role:'drafter'}];
    await read();
    expect(cfg.workflow.change.approveResult).toBe('');
    cfg.automation!.selfReviewGrants[0].orgId='org';
    expect((await preview())[0]).toMatchObject({role:'drafter',granted:true,self:true});
    expect(cfg.workflow.change.approveResult).toBe('');
    await read();
    expect(cfg.workflow.change.approveResult).toBe('同意');
  });
});
