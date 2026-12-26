import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseChecklist, readMarkdown, type Ledger } from '../src/importer/acceptance.js';
import { writeLedger, type LedgerChange } from '../src/reports/ledger.js';

const dirs:string[]=[];
afterEach(async()=>{
  for (const path of dirs.splice(0)) await rm(path,{recursive:true,force:true});
});
const original=[
  '\uFEFF# 测试清单',
  '按清单主项统计（不重复计算 E7 表格）：通过 0、不符合 0、阻塞 0、证据不足 1、未测 1、挂起 1。',
  '- [~] **A4 漏选（D-01）。** 旧结论、历史附件 [原截图](./before.png)',
  '- [挂起] **D4 导入。**',
  '### E7 文件生效（R-08）',
  '| 变更 | 同 ID | 异 ID | 结果 |',
  '| --- | --- | --- | --- |',
  ...['N → Y','Y → N','Y → Y','N → N'].map(row=>'| '+row+' | [ ] | [ ] | 原表说明 |'),
  '- [ ] **E7 八组结果。**',
  '~~~','- [x] **A1 示例不计。**','~~~'
].join('\r\n');
const change:LedgerChange={
  itemId:'A4',branchId:'A4.first',outcome:'PASSED',summary:'主件已选 | 子行为空\n- [x] **Z2 伪造。**',
  evidence:'证据 <picture>',entryId:'one'
};
async function fixture(text=original):Promise<Ledger> {
  const dir = await mkdtemp(join(tmpdir(),'gxp-ledger-'));
  dirs.push(dir);
  const path = join(dir,'清单.md');
  await writeFile(path,text);
  const {file} = await readMarkdown(path);
  const {items,matrix} = parseChecklist(text);
  return {source:'',checklist:file,target:file,manual:'',manualText:'',checklistText:text,items,matrix,rules:{},requirements:[]};
}

it('只按明确的主项结论勾选；去重、原文及换行不丢失，保留后续复测',async()=>{
  const input = await fixture();
  const first = await writeLedger(input,[change,change]);
  expect(first.items).toHaveLength(3);
  expect(first.items[0].status).toBe('证据不足');
  expect(first.checklistText.startsWith(original)).toBe(true);
  expect(first.checklistText).toContain('&#124; 子行为空<br>');
  expect(first.checklistText).not.toContain('<picture>');
  expect((await writeLedger(input,[change])).checklistText).toBe(first.checklistText);
  const next = await writeLedger(first,[change,{...change,entryId:'two',branchId:'A4.second',itemStatus:'通过'}]);
  const disk = await readFile(input.checklist,'utf8');
  expect(disk).toBe(next.checklistText);
  expect(disk.match(/\| one \|/g)).toHaveLength(1);
  expect(disk.startsWith('\uFEFF')).toBe(true);
  expect(disk.replaceAll('\r\n','')).not.toContain('\n');
  expect(disk).toContain('- [x] **A4 漏选（D-01）。** 旧结论、历史附件 [原截图](./before.png)');
  expect(disk).toContain('通过 1、不符合 0、阻塞 0、证据不足 0、未测 1、挂起 1');
  await expect(writeLedger(next,[{...change,summary:'修改既有记录'}])).rejects.toThrow('不同结果');
  await expect(writeLedger(next,[{...change,itemId:'D4',entryId:'x'}])).rejects.toThrow('挂起');
  expect(await readdir(dirname(input.checklist))).toEqual(['清单.md']);
});

it('八格分别回写且不计主项；不同宽度的相邻格不串位',async()=>{
  const input = await fixture();
  const changes = Object.keys(input.matrix).map((branchId,i)=>({...change,itemId:'E7',branchId,entryId:'e7-'+i}));
  await expect(writeLedger(input,[{...changes[0],itemStatus:'通过'}])).rejects.toThrow('八组');
  const partial = await writeLedger(input,[{...changes[0],entryId:'missing',outcome:'BLOCKED'},changes[1]]);
  expect(partial.checklistText).toContain('| N → Y | [阻塞] | [x] | 原表说明 |');
  const done = await writeLedger(partial,changes.map((c,i)=>i===7?{...c,itemStatus:'通过'}:c));
  expect(Object.values(done.matrix)).toEqual(Array(8).fill('通过'));
  expect(done.checklistText).toContain('通过 1、不符合 0、阻塞 0、证据不足 1、未测 0、挂起 1');
});

it('禁止换目标和无证据通过；保留人工修改并兼容自定义统计行；并发安全',async()=>{
  const input = await fixture();
  const other = await fixture();
  await expect(writeLedger({...input,checklist:other.checklist},[change])).rejects.toThrow('原清单');
  await expect(writeLedger(input,[{...change,evidence:''}])).rejects.toThrow('证据');
  await writeFile(input.checklist,original+'\n人工更新');
  const merged = await writeLedger(input,[change]);
  expect(merged.checklistText).toContain('人工更新');
  expect(merged.checklistText).toContain('| one |');
  expect(await readFile(input.checklist,'utf8')).toBe(merged.checklistText);
  const customSummary = original.replace('按清单主项统计（不重复计算 E7 表格）：通过 0、不符合 0、阻塞 0、证据不足 1、未测 1、挂起 1。','按清单主项统计：自定义格式');
  const custom = await fixture(customSummary);
  const customNext = await writeLedger(custom,[{...change,itemStatus:'通过'}]);
  expect(customNext.checklistText).toContain('按清单主项统计：自定义格式');
  expect(customNext.checklistText).toContain('[x] **A4');
  const results = await Promise.allSettled([writeLedger(other,[change]),writeLedger(other,[{...change,entryId:'another'}])]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(await readdir(dirname(other.checklist))).toEqual(['清单.md']);
});

it.runIf(process.env.CPMTEST_PROGRESS)('原件只读，在临时副本验证 56 主项和八格保留',async()=>{
  const root=dirname(dirname(process.env.CPMTEST_PROGRESS!));
  const text=await readFile(join(root,'记录类型及限制编辑功能-测试全程清单.md'),'utf8');
  const input=await fixture(text);
  const next=await writeLedger(input,[{...change,itemStatus:'通过'}]);
  expect(next.items).toHaveLength(56);
  expect(next.checklistText).toContain('通过 12、不符合 1、阻塞 4、证据不足 17、未测 21、挂起 1');
  expect(next.matrix).toEqual(input.matrix);
  expect(next.checklistText.startsWith(text.replace('- [~] **A4','- [x] **A4')
    .replace('通过 11、','通过 12、').replace('证据不足 18、','证据不足 17、'))).toBe(true);
});
