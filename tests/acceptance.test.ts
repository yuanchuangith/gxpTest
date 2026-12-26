import { expect, it } from 'vitest';
import { summarizeAcceptance } from '../src/reports/acceptance.js';
import type { Issue } from '../src/storage/issues.js';

it('按编号合并主台账和分线，排除分支误报、重复与无关问题',()=>{
  const report = summarizeAcceptance([
    {file:'主.md',text:`### TC-001 入口
- [ ] P0
- **通过**：显示正确
### TC-002 预览
- [x] P0
### TC-003 检查
- [ ] P0
| 日期 | TC-001、003 | **TC-001 分支通过** | 其余待测 |
| TC-004 | 需专测窗口 |
| TC-005 | 跳过 |
| TC-006 | 通过 |
| TC-007 | 已通过 |
| TC-007 | 受阻 |
`},
    {file:'分.md',text:`| TC-001 默认值 | 一组 | 通过 |
| TC-002 | 受阻 |
| TC-003 小数 | 值取整 | **不符合**：应该拒绝 |
| TC-006 | 通过 |`}
  ],[
    {issueId:'ISS-00000001',caseId:'TC-003',category:'business'},
    {issueId:'ISS-00000002',caseId:'TC-003',category:'script'},
    {issueId:'ISS-00000003',caseId:'TC-099',category:'business'}
  ] as Issue[]);
  expect(report.total).toBe(7);
  expect(report.totals).toEqual({'通过':1,'失败':1,'跳过':1,'需专测窗口':1,'受阻':1,'未验证':1,'待核对':1});
  expect(report.blockers).toEqual(['TC-002','TC-004','TC-007']);
  expect(report.businessIssues.map(i=>i.issueId)).toEqual(['ISS-00000001']);
});

it('分开同一行中的受阻、分支通过和待补测，未验全的用例不算通过',()=>{
  const report=summarizeAcceptance([{file:'主.md',text:
    '| A 线 | TC-019、022、066 | ① **TC-019 受阻** ② **TC-022（A4）通过** ③ **TC-066 运行态仍待独立补测** |'
  }],[]);
  expect(report.blockers).toEqual(['TC-019']);
  expect(report.retest).toEqual(['TC-066']);
  expect(report.partial).toEqual(['TC-022']);
  expect(report.totals['通过']).toBe(0);
});
