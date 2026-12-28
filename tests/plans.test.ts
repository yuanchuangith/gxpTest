import { describe, expect, test, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importCases, buildCases, neededVars } from '../src/plans/index.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const path of dirs.splice(0)) await rm(path, {recursive:true, force:true});
});
async function archive() {
  const dir = await mkdtemp(join(tmpdir(),'cpmtest-import-'));
  dirs.push(dir);
  return dir;
}
const sample = {
  schema_version:1,revision:'r1',action_code:'UnhVyDLx',requirements:[{id:'rules',text:'普通模板退出适用范围'}],
  scenarios:{schema_version:1,cases:[{
    id:'tmpl', title:'模板清值',requirement_ids:['rules'],
    steps:[{kind:'call_group',group_key:'@refreshExtend',args:['SECRET_NOT_FOR_REPORT']}],
    environment:{fields:{IsForm:{value:'1'},FormType:{value:'template'},allow_extend_edit:{value:'Y'}}},
    expect:{fields:{allow_extend_edit:{value:''}}}
  }]}
};
const save = (dir:string, object:unknown) => writeFile(join(dir,'review_spec.json'),JSON.stringify(object));

describe('Write → 候选页面回归', () => {
  test('根据实际输入与预期映射，不执行归档内动作，引用原始规则', async () => {
    const dir = await archive();
    await save(dir,sample);
    const rows = await importCases(dir);
    expect(rows).toMatchObject([{classification:'mapped',caseIds:['T04'],assertions:['allow_extend_edit.value = ""']}]);
    const cases = await buildCases({suite:'regression', action:'UnhVyDLx', imports:rows});
    expect(cases.find(c=>c.id==='T04')).toMatchObject({sources:['UnhVyDLx/r1/tmpl'],requirementIds:['UnhVyDLx/r1/rules']});
    expect(JSON.stringify({rows,cases})).not.toContain('SECRET_NOT_FOR_REPORT');
    const incremental=await buildCases({suite:'dms-full',imports:rows});
    expect(incremental.map(c=>c.id)).toEqual(['T01','T02','T03','T04']);
    expect(incremental[0].steps.some(s=>s.action==='workflow'&&s.flow==='change')).toBe(true);
    await expect(buildCases({suite:'smoke',imports:rows})).rejects.toThrow('无可执行映射');
    const altered = structuredClone(sample);
    altered.scenarios.cases[0].expect.fields.allow_extend_edit.value='N';
    await save(dir,altered);
    const unbound=await importCases(dir);
    expect(unbound[0].classification).not.toBe('mapped');
    await expect(buildCases({suite:'dms-full',imports:unbound})).rejects.toThrow('无可执行映射');
    expect((await buildCases({suite:'regression',action:'UnhVyDLx',imports:unbound})).at(-1)?.id).toBe('T08');
  });
  test('缺少场景时保留需求；忽略无关文件；多版保留，冲突阻断', async () => {
    const dir=await archive();
    await save(dir, sample);
    const next = join(dir,'next');
    await mkdir(next);
    await save(next,{...sample,revision:'r2',scenarios:{schema_version:1,cases:[]}});
    await writeFile(join(next,'other.json'),'{');
    expect((await importCases(dir)).map(x=>x.kind).sort()).toEqual(['requirements','scenario']);
    await writeFile(join(dir,'验收证据.json'),JSON.stringify({action_code:'another'}));
    await expect(importCases(dir)).rejects.toThrow('动作编码 冲突');
  });
  test('同动作同修订同场景只收集一次，保存回执不能跨动作',async()=>{
    const dir=await archive();
    await save(dir,sample);
    const next=join(dir,'next');
    await mkdir(next);
    await save(next,sample);
    expect(await importCases(dir)).toHaveLength(1);
    await writeFile(join(dir,'人工保存回执.json'),JSON.stringify({
      verified:true,session_released:true,publication_targets:[{action_code:'UnhVyDLx',ref_id:'a',expected_saved:{ref_id:'b'}}]
    }));
    expect((await importCases(dir))[0].publicationTargets).toBeUndefined();
  });
  test.runIf(process.env.CPMTEST_ARCHIVE)('实读 2026-12-24 项目归档，区分场景和纯需求',async()=>{
    const rows=await importCases(process.env.CPMTEST_ARCHIVE!);
    expect(rows.filter(r=>r.kind==='scenario')).toHaveLength(317);
    expect(rows.filter(r=>r.kind==='requirements')).toHaveLength(15);
    expect(rows.filter(r=>r.classification==='mapped').map(r=>r.id).sort()).toEqual(['blank','record','savedN','tmpl']);
  });
});

describe('DMS 业务路径', () => {
  test('预览先于新增发起；退回只发生一次；每个写入绑定动态目标', async () => {
    const cases = await buildCases({suite:'dms-full',imports:[]});
    expect(cases).toHaveLength(16);
    const steps = cases.flatMap(c=>c.steps);
    expect(steps.filter(s=>s.action==='workflow')).toEqual([
      {action:'workflow',flow:'change',instance:'changeNewInstance'},
      {action:'workflow',flow:'new',instance:'newInstance',qaChecks:['preview','allow_extend_edit']},
      {action:'workflow',flow:'change',instance:'changeRevisionInstance'},
      {action:'workflow',flow:'revision',instance:'revisionInstance',returnAt:'departmentReviewer'},
      {action:'workflow',flow:'revision',instance:'revisionInstance'}
    ]);
    expect(steps.findIndex(s=>s.action==='preview')).toBeLessThan(steps.findLastIndex(s=>'component' in s && s.component==='submitNew'));
    for (const step of steps) if ('write' in step && step.write) {
      expect(step.guards?.some(g => g.value.includes('{{'))).toBe(true);
    }
    expect(neededVars(cases).sort()).toEqual(['newType','revisionType','pageLevels','pageDefault','pageLevel','fileCodeStrategy',
      'childYFile','childNFile','mainFile','mainRevisionFile','childRevisionFile','fileType',
      'missingSelectionMessage','missingUpgradeMessage'].sort());
  });
  test('未选编号的空白页不检查联动字段；新增和修订按本批文件编号单选，不额外确认', async()=>{
    const smoke=await buildCases({suite:'smoke',imports:[]});
    const cases=await buildCases({suite:'dms-full',imports:[]});
    for(const [i,component,id] of [[0,'DocChangeDetailId','T02'],[1,'ChangeDetailsId','T12']] as const) {
      expect(smoke[i].steps).toEqual([
        {action:'open',component:i===0?'newdocument':'documentreversion'},
        {action:'assertVisible',component}
      ]);
      const steps=cases.find(c=>c.id===id)!.steps;
      const picker=steps.findIndex(s=>s.action==='select' && s.component===component);
      expect(steps[picker]).toEqual({action:'select',component,value:'{{newFileCode}}'});
      expect(steps[picker+1]).toEqual({action:'assertValue',component:'fileCode',value:'{{newFileCode}}'});
    }
    const change=cases[0].steps.flatMap(s=>'component' in s?[s.component]:[]);
    expect(change.indexOf('changeStrategy')).toBeLessThan(change.indexOf('changeIsForm'));
    expect(change.indexOf('changeFileCode')).toBeLessThan(change.indexOf('addChangeChild'));
    expect(change.filter(k=>k==='changeChildCode')).toHaveLength(2);
    expect(cases.flatMap(c=>c.steps).filter(s=>s.action==='db').map(s=>s.check))
      .toEqual(expect.arrayContaining(['changeNewCompleted','newDraft','changeRevisionCompleted','revisionDraft']));
  });
  test('只读冒烟没有业务写入，动作筛选保留所有前置，未知动作不跑全量', async () => {
    const smoke=await buildCases({suite:'smoke',imports:[],action:'VNki5Sut'});
    expect(smoke.map(t=>t.id)).toEqual(['S02']);
    expect(smoke[0].steps.every(s=>s.action==='open'||s.action==='assertVisible')).toBe(true);
    const impacted=await buildCases({suite:'dms-full',imports:[],action:'UnhVyDLx'});
    expect(impacted[0].id).toBe('T01');
    expect(impacted.at(-1)?.id).toBe('T11');
    await expect(buildCases({suite:'dms-full',imports:[],action:'unknown'})).rejects.toThrow('没有该动作');
  });
});
