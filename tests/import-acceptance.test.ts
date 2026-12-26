import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { importAcceptance } from '../src/importer/acceptance.js';

const dirs:string[] = [];
afterEach(async()=>{
  for (const dir of dirs.splice(0)) await rm(dir,{recursive:true,force:true});
});

const first='a'.repeat(32), second='b'.repeat(32), old='c'.repeat(32);
const published='d'.repeat(32);
async function archive() {
  const root=await mkdtemp(join(tmpdir(),'cpmtest-pinned-'));
  dirs.push(root);
  const source=join(root,'进度.json'), checklist=join(root,'文件-测试全程清单.md');
  const progress={
    version_order:['qa_field_sync.actions','actions'],
    qa_field_sync:{actions:{Select:{plan_id:first}}},
    actions:[
      {code:'Select',plan_id:old,ref_id:'A'},
      {code:'Save',plan_id:second,ref_id:'B',published_design_id:published}
    ]
  };
  await mkdir(join(root,'验收'));
  await writeFile(join(root,'验收','文件-人工测试用例.md'),
    '| D-01 | 操作 | 应拦截 |\n| H-03 | 导入 | 应拦截 |\n| H-03 导入 | 补充 | 核实回执 |');
  const intro='已核实 '+String.fromCharCode(96)+'Select' +String.fromCharCode(96)+' 的当前发布版为 '+
    String.fromCharCode(96)+published+String.fromCharCode(96);
  await writeFile(checklist,intro+'\n- [~] **A4 子行（D-01）。** 证据\n- [挂起] **D4 导入（H-03，含 H-04、H-05）。**');
  await writeFile(source,JSON.stringify(progress));
  for(const [code,plan_id,ref_id] of [['Select',first,'A'],['Save',second,'B']]) {
    const dir=join(root,'动作',code,plan_id);
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'验收证据.json'),JSON.stringify({plan_id,ref_id,action_code:code}));
    await writeFile(join(dir,'review_spec.json'),JSON.stringify({
      schema_version:1,revision:'v1',requirements:[{id:'req',text:'文本'},{id:'extra',text:'未引用'}],
      scenarios:{schema_version:1,cases:code==='Select'?[{
        id:'one',requirement_ids:['req'],steps:[{kind:'call_group',group_key:'Foo',args:['NOT_EXECUTABLE']}]
      }]:[]}
    }));
  }
  return {root,source,checklist,progress,intro};
}

describe('按明确的版本优先级导入验收资料',()=>{
  it('保留所有需求、人工条目、交接分类；无回执的基线不冒充发布证据',async()=>{
    const {source,checklist,intro}=await archive();
    const {rows,ledger}=await importAcceptance(source,checklist);
    expect(rows.map(r=>r.planId)).toEqual([first,second]);
    expect(rows.map(r=>r.kind)).toEqual(['scenario','requirements']);
    expect(rows.some(r=>r.publicationTargets)).toBe(false);
    expect(ledger.requirements).toHaveLength(4);
    expect(ledger.requirements[1]).toMatchObject({id:'extra',action:'Select'});
    expect(ledger.items.map(i=>i.references)).toEqual([['D-01'],['H-03','H-04','H-05']]);
    expect(ledger.rules['H-03']).toContain('核实回执');
    expect(ledger.baselines).toEqual({Select:{designId:published,refId:'A'},Save:{designId:published,refId:'B'}});
    expect(JSON.stringify({rows,ledger})).not.toContain('NOT_EXECUTABLE');
    expect(JSON.parse(JSON.stringify(ledger))).toEqual(ledger);
    await writeFile(checklist,intro+'\n'+ledger.checklistText);
    expect((await importAcceptance(source,checklist)).ledger.baselines).not.toHaveProperty('Select');
  });
  it('拒绝缺失或不可信版本，不能从清单读取任意路径或回落旧版',async()=>{
    const {source,checklist,progress}=await archive();
    progress.actions[0].plan_id=first;
    for(const bad of ['../../outside','']) {
      progress.qa_field_sync.actions.Select.plan_id=bad;
      await writeFile(source,JSON.stringify(progress));
      await expect(importAcceptance(source,checklist)).rejects.toThrow('指定版本');
    }
    progress.qa_field_sync.actions.Select.plan_id=old;
    await writeFile(source,JSON.stringify(progress));
    const skipped=await importAcceptance(source,checklist);
    expect([...new Set(skipped.rows.map(r=>r.action))]).toEqual(['Save']);
    progress.actions[0].code='../Select';
    await writeFile(source,JSON.stringify(progress));
    await expect(importAcceptance(source,checklist)).rejects.toThrow('格式不匹配');
  });
  it('阻止目录跳转；单个动作冲突不阻塞其他动作导入',async()=>{
    const {root,source,checklist,progress}=await archive();
    const file=join(root,'动作','Select',first,'验收证据.json');
    await writeFile(file,JSON.stringify({ref_id:'B'}));
    const refMismatch=await importAcceptance(source,checklist);
    expect([...new Set(refMismatch.rows.map(r=>r.action))]).toEqual(['Save']);
    await writeFile(file,JSON.stringify({ref_id:'A',review_spec_revision:'v2'}));
    const revMismatch=await importAcceptance(source,checklist);
    expect([...new Set(revMismatch.rows.map(r=>r.action))]).toEqual(['Save']);
    progress.qa_field_sync.actions.Select.plan_id=old;
    await writeFile(source,JSON.stringify(progress));
    await symlink(dirname(file),join(root,'动作','Select',old),'junction');
    await expect(importAcceptance(source,checklist)).rejects.toThrow('普通目录');
  });
});

it.runIf(process.env.CPMTEST_PROGRESS)('只读核对 2026-12-26 指定版本归档与原始清单',async()=>{
  const file=process.env.CPMTEST_PROGRESS!;
  const {rows,ledger}=await importAcceptance(file,join(dirname(dirname(file)),'记录类型及限制编辑功能-测试全程清单.md'));
  expect(new Set(rows.map(r=>r.action)).size).toBe(21);
  expect(rows.filter(r=>r.kind==='scenario')).toHaveLength(160);
  expect(rows.filter(r=>r.kind==='requirements')).toHaveLength(10);
  expect(ledger.requirements).toHaveLength(59);
  expect(ledger.requirements.filter(q=>!rows.some(r=>q.action===r.action&&r.requirementIds.includes(q.id)))).toHaveLength(11);
  expect(ledger.items).toHaveLength(56);
  expect(ledger.items.find(i=>i.id==='E7')?.references).toEqual(['R-08']);
  expect(ledger.items.some(i=>i.id==='B23')).toBe(true);
  expect(Object.keys(ledger.matrix)).toHaveLength(8);
  expect(Object.keys(ledger.rules)).toHaveLength(43);
  expect(Object.keys(ledger.baselines!).sort()).toEqual(['T59xSe8b','t1XGYIgM']);
});
