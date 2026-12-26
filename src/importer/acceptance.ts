import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { Blocked, key, type Imported } from '../types.js';
import { readJson, readSpec } from './index.js';

export const marks = {
  通过:'x', 不符合:'!', 阻塞:'阻塞', 证据不足:'~', 未测:' ', 挂起:'挂起'
} as const;
export type ItemStatus = keyof typeof marks;
const statuses = new Map(Object.entries(marks).map(([status,mark]) => [String(mark),status as ItemStatus]));

export interface Ledger {
  source:string;
  checklist:string;
  manual:string;
  checklistText:string;
  manualText:string;
  target:string;
  items:Array<{id:string; title:string; status:string; text:string; references:string[]}>;
  matrix:Record<string,string>;
  requirements:Array<{action:string; revision:string; id:string; text:string}>;
  rules:Record<string,string>;
  baselines?:Record<string,{designId:string;refId:string}>;
}

const hexId = z.string().regex(/^[0-9a-f]{32}$/i);
const code = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/)
  .refine(v => key.safeParse(v).success && !/^(?:CON|AUX|NUL|PRN|LPT\d|COM\d)$/i.test(v));
const selected = z.object({
  plan_id:hexId, code:code.optional(), action_code:code.optional(), ref_id:key.optional(),
  revision:z.string().optional(), review_spec_revision:z.string().optional()
});
const layers = ['equivalent_simplification.actions','qa_field_sync.actions','simplification','actions'] as const;
const overrides = z.object({actions:z.record(z.unknown())});
const progressSchema = z.object({
  version_order:z.array(z.enum(layers)).min(1),
  actions:z.array(z.object({code, ref_id:key.optional(), published_design_id:hexId.nullish()}).passthrough()).min(1),
  equivalent_simplification:overrides.optional(),
  qa_field_sync:overrides.optional(),
  simplification:z.record(z.unknown()).optional()
});

async function localFile(path:string, extension:RegExp) {
  if (/^[\\/]{2}/.test(path) || !extension.test(basename(path))) throw new Blocked('请指定本机文件：'+path);
  const file = resolve(path);
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > 32*1024*1024) throw new Blocked('需要不超过 32 MiB 的普通文件：'+file);
  return realpath(file);
}

export async function readMarkdown(path:string) {
  const file = await localFile(path,/\.md$/i);
  // Keep the original BOM and line endings for exact conflict detection and writeback.
  const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await readFile(file));
  return {file,text};
}

function parseManual(text:string) {
  const rules:Record<string,string> = {};
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*\|\s*(([A-Z]-\d{2,})(?:\s+[^|]*)?)\s*\|(.+\|.+)\|\s*$/.exec(line);
    if (!match) continue;
    const [,label,id,rule] = match;
    if (seen.has(label.trim())) throw new Blocked('人工用例编号重复：'+label.trim());
    seen.add(label.trim());
    // A later row such as “H-03 导入” qualifies the original rule, not a new test.
    const qualifier = label.slice(id.length).trim();
    const row = (qualifier ? qualifier+'：' : '')+rule.trim();
    rules[id] = rules[id] ? rules[id]+'\n'+row : row;
  }
  if (!seen.size) throw new Blocked('人工用例表中没有编号及操作、预期列');
  return rules;
}

const references = (text:string) => [...new Set(text.match(/\b[A-Z]-\d{2,}\b/g) ?? [])];

export function parseChecklist(text:string) {
  const items:Ledger['items'] = [];
  const matrix:Ledger['matrix'] = {};
  const locations = new Map<string,{line:number;offset:number;length:number}>();
  function remember(id:string, line:number, offset:number, mark:string) {
    const status = statuses.get(mark.toLowerCase());
    if (!status) throw new Blocked('清单状态无法识别：'+id+' ['+mark+']');
    if (locations.has(id)) throw new Blocked('清单编号重复：'+id);
    locations.set(id,{line,offset,length:mark.length});
    return status;
  }
  const lines = text.split('\n');
  let section = '', heading = '', fence = '';
  for (const [line,raw] of lines.entries()) {
    const content = raw.replace(/\r$/,'');
    const delimiter = /^\s*(\x60{3,}|~{3,})/.exec(content)?.[1];
    if (delimiter) {
      if (!fence || delimiter === fence) fence = fence ? '' : delimiter;
      continue;
    }
    if (fence) continue;
    if (/^#+\s/.test(content)) {
      heading = content;
      section = /^#+\s+([A-Z]\d+(?:\.\d+)*)\s/.exec(heading)?.[1] ?? '';
      continue;
    }
    const row = section === 'E7' && /^\s*\|\s*([YN])\s*→\s*([YN])\s*\|/.exec(content);
    if (row) {
      const cells = [...content.matchAll(/\[([^\]]*)\]/g)];
      if (cells.length !== 2) throw new Blocked('E7 变更行需要两个独立状态格');
      for (const [i,cell] of cells.entries()) {
        const id = 'E7.'+row[1]+row[2]+(i===0 ? '.same' : '.other');
        matrix[id] = remember(id,line,cell.index+1,cell[1]);
      }
      continue;
    }
    const task = /^\s*[-*]\s+\[([^\]]*)\]\s+(?:\*\*)?(?:相邻回归\s+)?([A-Z]\d+(?:\.\d+)*)(?:[\s：:]+|$)(.*)$/.exec(content);
    if (!task) continue;
    const [,mark,id,description] = task;
    const title = description.split('**',1)[0].trim().replace(/。$/,'');
    const status = remember(id,line,content.indexOf('[')+1,mark);
    items.push({id,title,status,text:content,references:references(title+(section===id ? ' '+heading : ''))});
  }
  if (!items.length) throw new Blocked('清单中没有可识别的带编号主项');
  if (Object.keys(matrix).length && (Object.keys(matrix).length!==8 || !locations.has('E7')))
    throw new Blocked('E7 主项或八组分支不完整');
  return {items,matrix,locations};
}

function manualBaseline(top:string, action:string, published?:string|null) {
  const mentions = [...top.matchAll(/已核实\s*\x60([A-Za-z0-9_-]+)\x60\s*的当前发布版为\s*\x60([0-9a-f]{32})\x60/gi)]
    .filter(m => m[1]===action);
  if (mentions.length>1 || (published && mentions.length && published!==mentions[0][2])) return;
  return published ?? mentions[0]?.[2];
}

export async function importAcceptance(source:string, checklist:string, manual?:string):Promise<{rows:Imported[]; ledger:Ledger}> {
  const manifest = await localFile(source,/\.json$/i);
  const root = dirname(manifest);
  const progress = await readJson(manifest,progressSchema);
  if (!progress) throw new Blocked('缺少版本清单：'+manifest);
  const order = progress.version_order;
  if (new Set(order).size !== order.length) throw new Blocked('版本优先级 version_order 重复');
  const files = await readMarkdown(checklist);
  const name = basename(files.file).replace(/-测试全程清单\.md$/,'-人工测试用例.md');
  const guide = await readMarkdown(manual ?? join(root,'验收',name!==basename(files.file) ? name : '记录类型及限制编辑功能-人工测试用例.md'));
  if (files.file===guide.file) throw new Blocked('清单与人工用例不能是同一文件');
  const {items,matrix} = parseChecklist(files.text);
  const rules = parseManual(guide.text);
  const top = files.text.split(/^\s*[-*]\s+\[/m,1)[0];
  const requirements:Ledger['requirements'] = [];
  const rows:Imported[] = [];
  const baselines:NonNullable<Ledger['baselines']> = {};
  const sources = {
    'equivalent_simplification.actions':progress.equivalent_simplification?.actions,
    'qa_field_sync.actions':progress.qa_field_sync?.actions,
    simplification:progress.simplification,
    actions:Object.fromEntries(progress.actions.map(a=>[a.code,a]))
  };
  if (Object.keys(sources.actions).length !== progress.actions.length) throw new Blocked('进度清单动作编码重复');
  for (const layer of order) if (!sources[layer]) throw new Blocked('进度缺少指定版本层：'+layer);
  let firstError: unknown;
  for (const original of progress.actions) {
    const action = original.code;
    const layer = order.find(k=>Object.hasOwn(sources[k]!,action));
    if (!layer) throw new Blocked('未指定动作版本：'+action);
    const pin = selected.safeParse(sources[layer]![action]);
    if (!pin.success) throw new Blocked('指定版本缺少有效方案 ID 或动作标识：'+action+' / '+layer);
    const target = pin.data;
    if ((target.code && target.code!==action) || (target.action_code && target.action_code!==action) ||
        (target.ref_id && original.ref_id && target.ref_id!==original.ref_id))
      throw new Blocked('进度的动作身份冲突：'+action);

    // Resolve only the selected archive. Never follow paths supplied by actions or fall back to older versions.
    let dir = root;
    let missingDir = false;
    for (const segment of ['动作',action,target.plan_id]) {
      dir = join(dir,segment);
      const stat = await lstat(dir).catch(()=>undefined);
      if (stat && !stat.isDirectory()) throw new Blocked('指定版本目录不存在或不是普通目录：'+dir);
      if (!stat) {
        firstError ??= new Blocked('指定版本目录不存在或不是普通目录：'+dir);
        missingDir = true;
        break;
      }
    }
    if (missingDir) continue;
    try {
      const spec = await readSpec(join(dir,'review_spec.json'));
      const {revision,actionRef,publicationTargets} = spec.rows[0];
      const declaredRef = target.ref_id ?? original.ref_id;
      if (declaredRef && actionRef && actionRef!==declaredRef) throw new Blocked('指定版本与交接 RefId 不一致：'+action);
      if ([target.revision,target.review_spec_revision,spec.reviewRevision].some(r=>r!==undefined && r!==revision))
        throw new Blocked('指定版本与交接修订号不一致：'+action);
      if (new Set(spec.rows.map(r=>r.id)).size!==spec.rows.length) throw new Blocked('指定版本场景编号重复：'+action);
      for (const row of spec.rows) {
        row.actionRef ??= declaredRef;
        rows.push(row);
      }
      requirements.push(...spec.requirements.map(r=>({action,revision,...r})));
      if (!publicationTargets?.length && declaredRef && actionRef===declaredRef) {
        const designId = manualBaseline(top,action,original.published_design_id);
        if (designId) baselines[action]={designId,refId:declaredRef};
      }
    } catch (err) {
      firstError ??= err;
      continue;
    }
  }
  if (!rows.length && firstError) throw firstError;
  return {rows, ledger:{
    source:manifest, checklist:files.file, target:files.file, manual:guide.file, checklistText:files.text,
    manualText:guide.text, items,matrix,requirements,rules,baselines
  }};
}
