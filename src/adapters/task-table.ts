import type { Locator } from 'playwright';
import { Blocked, type BrowserOptions } from '../types.js';

type Columns=NonNullable<BrowserOptions['components'][string]['taskColumns']>;
export type TableBinding={headings:string[];columns:Columns};
const decision=/^(审批结果|处理结果|办理结果|操作结果|结果|结论|result|decision|task_?result)$/i;

/** Bind to actual header order. A previous ordinal is safe only under the same headers. */
export async function taskColumns(grid:Locator,completed:boolean,previous?:TableBinding,identify=false):Promise<TableBinding>{
  const headings=await grid.locator('thead th,[role=columnheader]').evaluateAll(nodes=>nodes.map(n=>
    [n.getAttribute('data-field')??n.getAttribute('data-column-key')??n.getAttribute('data-index')??'',
     (n.textContent??'').trim()].join('|').replace(/\s/g,'').slice(0,100)));
  if(identify&&completed!==headings.some(h=>h.split('|').some(v=>decision.test(v))))
    throw new Blocked('任务表类型不匹配');
  if(previous&&headings.length&&headings.length===previous.headings.length&&headings.every((h,i)=>h===previous.headings[i]))
    return previous;
  const column=(name:string,match:RegExp)=>{
    const indices=headings.flatMap((h,i)=>h.split('|').some(part=>match.test(part))?[i+1]:[]);
    if(indices.length!==1)throw new Blocked('任务表无法唯一确定'+name+'列');
    return ':scope > :is(td,[role=cell],[role=gridcell]):nth-child('+indices[0]+')';
  };
  const columns:Columns={
    row:'tbody > tr:not(.ant-table-placeholder,.ant-table-measure-row),[role=row]:has([role=gridcell],[role=cell])',
    id:column('任务编号',/^(任务(ID|编号|号|标识)|待办编号|task_?(id|no|number)|id)$/i),
    node:column('节点',/^(节点(名称)?|活动(名称)?|流程节点|task_?node|node(_?name)?|activity(_?name)?)$/i),
    assignee:column('处理人',/^(办理人|处理人|审批人|办理账号|处理账号|执行人|assignee|handler|task_?assignee)$/i)
  };
  if(completed)columns.result=column('办理结果',decision);
  if(new Set(Object.values(columns)).size!==Object.keys(columns).length)
    throw new Blocked('任务表关键列重叠');
  return {headings,columns};
}
