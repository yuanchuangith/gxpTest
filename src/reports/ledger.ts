import { randomUUID } from 'node:crypto';
import { lstat, open, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { marks, parseChecklist, readMarkdown, type ItemStatus, type Ledger } from '../importer/acceptance.js';
import { Blocked } from '../types.js';

export interface LedgerChange {
  itemId:string;
  branchId:string;
  outcome:'PASSED'|'FAILED'|'UNVERIFIED'|'BLOCKED'|'SKIPPED';
  summary:string;
  evidence:string;
  entryId:string;
  itemStatus?:string;
}

const results = {PASSED:'通过', FAILED:'不符合', UNVERIFIED:'证据不足', BLOCKED:'阻塞', SKIPPED:'跳过'} as const;
const begin = '<!-- gxp-test:entries -->';
const end = '<!-- /gxp-test:entries -->';
const columns = [
  '| 记录 ID | 主项 | 分支 | 分支结果 | 主项状态 | 现场结果 | 证据 |',
  '| --- | --- | --- | --- | --- | --- | --- |'
];

function cell(text:string) {
  return text.replace(/[&<>|\\[\]\x60*_~]/g,c=>'&#'+c.charCodeAt(0)+';').replace(/\r\n?|\n/g,'<br>');
}

function render(text:string, changes:LedgerChange[]) {
  const {items,matrix,locations} = parseChecklist(text);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split('\n');
  const start = text.indexOf(begin), stop = text.indexOf(end);
  if ((start<0)!==(stop<0) || start!==text.lastIndexOf(begin) || stop!==text.lastIndexOf(end) || stop<start)
    throw new Blocked('清单分支记录区标记冲突，保留原文件');
  const previous = new Map<string,string>();
  if (start>=0) {
    for (const line of text.slice(start,stop).split(/\r?\n/)) {
      if (!line.startsWith('| ') || columns.includes(line)) continue;
      const id = line.split(' | ',1)[0].slice(2);
      if (previous.has(id)) throw new Blocked('清单中分支记录 ID 重复：'+id);
      previous.set(id,line);
    }
  }

  const pending = new Map<string,ItemStatus>();
  const append:string[] = [];
  for (const c of changes) {
    const item = items.find(i=>i.id===c.itemId);
    if (!item) throw new Blocked('找不到清单主项：'+c.itemId);
    if (!c.entryId.trim() || !c.branchId.trim() || !c.summary.trim() || !Object.hasOwn(results,c.outcome))
      throw new Blocked('回写缺少有效的分支、记录 ID、结果或摘要：'+c.itemId);
    if ((c.outcome==='PASSED'||c.outcome==='FAILED') && !c.evidence.trim())
      throw new Blocked('实测结论必须附带证据：'+c.branchId);
    if (c.itemStatus!==undefined && !Object.hasOwn(marks,c.itemStatus))
      throw new Blocked('未知主项状态：'+c.itemStatus);
    const row = '| '+[c.entryId,c.itemId,c.branchId,results[c.outcome],c.itemStatus??'不变',c.summary,c.evidence].map(cell).join(' | ')+' |';
    const id = cell(c.entryId);
    if (previous.has(id)) {
      if (previous.get(id)!==row) throw new Blocked('分支记录 ID 已被不同结果使用：'+c.entryId);
      continue;
    }
    previous.set(id,row);
    append.push(row);
    if (item.status==='挂起' && (c.outcome!=='SKIPPED' || (c.itemStatus && c.itemStatus!=='挂起')))
      throw new Blocked('不可用回写解除挂起：'+item.id);
    if (c.itemStatus) pending.set(item.id,c.itemStatus as ItemStatus);
    if (item.id==='E7' && Object.keys(matrix).length) {
      if (!Object.hasOwn(matrix,c.branchId)) throw new Blocked('E7 分支与变更表不匹配：'+c.branchId);
      if (c.outcome!=='SKIPPED') {
        matrix[c.branchId] = results[c.outcome];
        pending.set(c.branchId,results[c.outcome]);
      }
    }
  }
  if (!append.length) return text;
  if (Object.values(matrix).some(status=>status!=='通过') && pending.get('E7')==='通过')
    throw new Blocked('E7 八组分支尚未全部通过');

  // Rightmost first: changing the width of one E7 checkbox must not shift its neighbour.
  const edits = [...pending].map(([id,status])=>({...locations.get(id)!,mark:marks[status]}));
  for (const {line,offset,length,mark} of edits.sort((a,b)=>b.offset-a.offset))
    lines[line] = lines[line].slice(0,offset)+mark+lines[line].slice(offset+length);

  const totals = (Object.keys(marks) as ItemStatus[]).map(status=>{
    const count = items.filter(i=>(pending.get(i.id)??i.status)===status).length;
    return status+' '+count;
  }).join('、');
  let updated = lines.join('\n');
  const summary = /(按清单主项统计[^：:\r\n]*[：:]\s*)通过\s*\d+、不符合\s*\d+、阻塞\s*\d+、证据不足\s*\d+、未测\s*\d+、挂起\s*\d+/;
  updated = updated.replace(summary,(_match,prefix:string)=>prefix+totals);
  if (stop<0) {
    if (!updated.endsWith('\n')) updated+=eol;
    updated += ['', '## 自动验收分支记录', '',begin,...columns,end,''].join(eol);
  }
  const insertion = updated.indexOf(end);
  return updated.slice(0,insertion)+append.join(eol)+eol+updated.slice(insertion);
}

export async function writeLedger(ledger:Ledger, changes:LedgerChange[]):Promise<Ledger> {
  if (!changes.length) return ledger;
  const file = ledger.checklist;
  if (!isAbsolute(file) || file!==ledger.target) throw new Blocked('只允许回写导入时的原清单');
  const lockPath = file+'.gxp-test.lock';
  const temp = file+'.'+randomUUID()+'.tmp';
  let lock, staged = false;
  try {
    lock = await open(lockPath,'wx');
    const disk = await readMarkdown(file);
    const updated = render(disk.text,changes);
    const {items,matrix} = parseChecklist(updated);
    const next = {...ledger, checklistText:updated,items,matrix};
    if (disk.text===updated) return next;
    const {mode} = await lstat(file);
    await writeFile(temp,updated,{encoding:'utf8',mode,flag:'wx',flush:true});
    staged = true;
    await rename(temp,file);
    staged = false;
    return next;
  } catch (error) {
    if (error instanceof Blocked) throw error;
    const problem = (error as NodeJS.ErrnoException).code;
    if (!lock && problem==='EEXIST') throw new Blocked('清单正在回写，请核对写入进程与锁文件：'+lockPath);
    throw new Blocked('无法回写原清单：'+file+'（'+(problem??'文件不可用')+'）');
  } finally {
    if (lock) {
      await lock.close();
      await rm(lockPath,{force:true});
    }
    if (staged) await rm(temp,{force:true});
  }
}
