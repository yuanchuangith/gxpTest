import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sampleDB, rms, dms, calibrated, imported } from './pilot-fixtures.js';
import { checkSample,sampleCheck } from '../src/integrations/samples.js';
import { prepare } from '../src/engine/planner.js';
import { buildCases, importCases } from '../src/plans/index.js';
import { routeFor, scenarioSchema } from '../src/plans/scenario.js';

const cleanup:Array<()=>void>=[];
afterEach(()=>{for(const f of cleanup.splice(0))f()});
function db(){
  const fixture=sampleDB();cleanup.push(()=>fixture.db.close());
  return {...fixture,verify:async(spec:object)=>checkSample(fixture.reader,'O',sampleCheck.parse({sourceId:'S',...spec}),{})};
}
describe('样板规划与路由',()=>{
  it.each([dms(),dms(['D1','D2','T1','T2']),dms(['D1']),dms(['T1']),rms])('按参数只生成一个已映射的正常分支 $scenario',async p=>{
    const cfg=calibrated(p),data=imported(p);
    const req={suite:p.scenario.replace('.','-'),parameters:p,host:'codex' as const};
    const plan=await prepare(cfg,req,data);
    expect(plan.gaps).toEqual([]);
    expect(plan).toMatchObject({roles:['drafter'],executionMode:'dedicated',host:'codex'});
    expect(plan.cases[0].steps.filter(s=>s.action==='selectMember')).toHaveLength(p.scenario==='dms.reissue'?3:2);
    expect(plan.cases[0].steps.filter(s=>s.action==='click'&&s.receipt==='detail')).toHaveLength(p.scenario==='dms.reissue'?0:3);
    const antigravity=await prepare(cfg,{...req,host:'antigravity'},data);
    expect(antigravity).toMatchObject({host:'antigravity',executionMode:'dedicated',gaps:[]});
    expect(antigravity.cases).toEqual(plan.cases);
    const native=await prepare(cfg,{...req,host:'antigravity',executionMode:'native'},data);
    expect(native.executionMode).toBe('native');
    expect(native.cases[0].steps.some(s=>s.action==='assertVisible'&&s.component==='pageMarker')).toBe(false);
    await expect(buildCases({...req,imports:[],action:data.rows[0].action})).rejects.toThrow('未匹配');
    const broken=structuredClone(cfg);
    broken.calibrations![p.scenario].revision='changed';
    expect((await prepare(broken,req,data)).gaps).toEqual([]);
    delete broken.calibrations;
    for(const host of ['codex','antigravity'] as const){
      const result=await prepare(broken,{...req,host},data);
      expect(result.executionMode).toBe('dedicated');
      expect(result.gaps.join()).toContain('calibrations');
    }
    const other=await prepare(cfg,{...req,parameters:{...p,approverAccount:'notMe'}},data);
    expect(other.gaps.join()).toContain('其他审批人');
  });
  it('拒绝隐式零份、重复对象、冻结分支及脚本注入',()=>{
    const p=dms(['D1']);
    if(p.scenario!=='dms.reissue')throw Error();
    for(const copies of ['',null,undefined,'0'])expect(()=>scenarioSchema.parse({...p,distributions:[{...p.distributions[0],copies}]})).toThrow();
    for(const key of ['frozen','selector','js','sql'])expect(()=>scenarioSchema.parse({...p,[key]:'x'})).toThrow();
    expect(()=>dms(['D1','T1','T1'])).toThrow('重复');
  });
  it.each(['codex','antigravity'] as const)('%s 保留显式选择的执行方式',host=>{
    expect(routeFor(host,'dms-full')).toBe('dedicated');
    expect(routeFor(host,'dms-full','dedicated')).toBe('dedicated');
    expect(routeFor(host,'dms-reissue','native')).toBe('native');
  });
  it('只接受实际动作分组、输入、独立预期全部匹配的交接',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'gxp-pilots-'));
    cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
    const fields=(values:object)=>({fields:Object.fromEntries(Object.entries(values).map(([k,value])=>[k,{value}]))});
    const base={adjustment_type:'1',is_training:'N'};
    for(const [code,group,env,expected,id] of [
      ['iZGV7gXw','mKTMOjvJO',{...base,object_count:3,template_count:2,copies:[2,1]},
        {distribution_count:6,task_count:6,total_copies:9},'TC-029-3'],
      ['iZGV7gXw','mKTMOjvJO',{...base,object_count:1,business_type:'templateRecord',copies:0},
        {distribution_count:1,task_count:0,total_copies:0},'TC-034-T'],
      ['M7eIkGdT','mBxfuCQfP',{allow_extend_edit:['Y','N',null]},
        {detail_count:3,independent_copies:1,original_count:2,page_count:'positive'},'RMS-E3']
    ] as const){
      const c={id:'same',title:'TC-029',environment:fields(env),steps:[{kind:'call_group',group_key:group}],expect:fields(expected)};
      const cases=[c,{...c,id:'missing',expect:fields({})},{...c,id:'more',expect:fields({...expected,unexpected:true})},
        {...c,id:'retry',steps:[{kind:'call_group',group_key:'other'}]}];
      writeFileSync(join(dir,'review_spec.json'),JSON.stringify({schema_version:1,revision:'r2',action_code:code,requirements:[],
        scenarios:{schema_version:1,cases}}));
      expect((await importCases(dir)).map(r=>r.caseIds)).toEqual([[id],[],[],[]]);
    }
  });
});
describe('独立 SQL 行级核验',()=>{
  it.each([['D1,T1,T2',6,6,9],['D1,D2,T1,T2',8,8,12],['D1',1,0,0],['T1',1,0,0]])('分发 %s 明细、纸质任务和份数',async(codes,count,tasks,copies)=>{
    const f=db(),p=dms(String(codes).split(','));
    if(p.scenario!=='dms.reissue')throw Error();
    const input={template:'reissueInput',parameters:p};
    await f.verify({...input,objectCount:0,inputCount:0});
    for(const o of p.objects)f.addObject(o.code);
    for(const u of p.distributions)f.addUnit(u.department,u.copies,u.next);
    await f.verify({...input,objectCount:p.objects.length,inputCount:p.distributions.length});
    f.settle();
    const final={template:'reissueSettlement',parameters:p};
    expect((await f.verify(final)).extracted).toMatchObject({tasks:String(tasks),distributionRows:String(count),copies:String(copies)});
    if(tasks)f.db.exec("UPDATE gxp_dms_paper_distribution SET distribution_id='wrong' WHERE rowid=1");
    else f.db.exec("UPDATE gxp_dms_distribution_dept SET paper_copies=NULL WHERE validation='1'");
    await expect(f.verify(final)).rejects.toThrow(/任务|份数/);
  });
  it('逐条保存核库，区分三态、原件和组合副本、两个独立页数',async()=>{
    const f=db(),p=rms;
    if(p.scenario!=='rms.record-apply')throw Error();
    const details={template:'recordApplyDetails',parameters:p};
    await f.verify({...details,baseline:true});
    f.addGroup();await f.verify(details);
    const pages={template:'recordApplyPages',parameters:p,batch:'batch',saved:3};
    for(const [i,m] of p.members.entries()){
      await expect(f.verify({...pages,saved:i+1})).rejects.toThrow('打印');
      f.edit(m.code,'batch '+m.code+' 打印验证');
      await f.verify({...pages,saved:i+1});
    }
    for(const [sql,key] of [["page_count=1 WHERE id='R1'",'page_count'],["total_pages=2 WHERE id='R1'",'total_pages'],
      ["file_id='GT1' WHERE id='R1'",'独立副本'],["form_ver_id='new' WHERE id='R2'",'原件版本'],
      ["allow_extend_edit='Y' WHERE id='R3'",'原码'],["remarks='batch D2 打印验证' WHERE id='R1'",'用途']]){
      f.db.exec('BEGIN; UPDATE gxp_rms_print_details SET '+sql);
      await expect(f.verify(pages)).rejects.toThrow(key);
      f.db.exec('ROLLBACK');
    }
  });
  it('发起、已办、完成和申请归属不能互相替代',async()=>{
    const f=db();f.addGroup();f.submit(false);
    const req={template:'workflowReceipt',account:'qaPilot',scenario:rms.scenario,stage:'submitted'};
    expect((await f.verify(req)).extracted.incident).toBe('300');
    const task={...req,stage:'task',incident:'300',taskId:'taskdepartment',node:'department'};
    await expect(f.verify(task)).rejects.toThrow('唯一');
    f.approve('department');await f.verify(task);
    f.db.exec("UPDATE act_hi_taskinst SET ASSIGNEE_='stranger'");
    await expect(f.verify(task)).rejects.toThrow('处理人');
    const end={...req,stage:'completed',incident:'300'};
    await expect(f.verify(end)).rejects.toThrow('状态');
    f.approve('QA');await f.verify(end);
    f.db.exec("UPDATE gxp_rms_view_apply_infos SET user_id='other'");
    await expect(f.verify(end)).rejects.toThrow('视图申请人');
  });
});
