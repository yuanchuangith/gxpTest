import { readFile, stat, readdir, lstat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Blocked, key, type Imported } from '../types.js';

const text = z.string().min(1);
const component = z.object({ value: z.unknown().optional() }).passthrough();
const scenario = z.object({
  id: text, title: text.optional(), requirement_ids: z.array(text).default([]),
  environment: z.object({ fields: z.record(component).optional() }).optional(),
  steps: z.array(z.object({ kind: text, group_key: text.optional() })).min(1),
  expect: z.object({ fields: z.record(component).optional() }).passthrough().optional(),
});
const specSchema = z.object({
  schema_version: z.literal(1), revision: text, action_code: key.optional(),
  requirements: z.array(z.object({ id: text, text })),
  scenarios: z.object({ schema_version: z.literal(1), cases: z.array(scenario) })
});
const action = z.object({ action_code: key.optional(), ref_id: key.optional() });
const evidenceSchema = action.extend({
  plan_id: key.optional(), code: key.optional(), action_context: action.optional(),
  review_spec_revision: z.unknown().optional(),
  action: z.union([action, z.string()]).optional()
});
const targetSchema = z.object({
  action_code: key, ref_id: key, expected_saved: z.record(z.unknown()).optional()
});
const receiptSchema = z.object({
  plan_id: key.optional(), action_code: key.optional(), verified: z.boolean().optional(),
  session_released: z.boolean().optional(), publication_target: targetSchema.optional(),
  publication_targets: z.array(targetSchema).optional()
});
const operationSchema = z.object({ operation: text, action_group_key: text.optional() });
type Scenario = z.infer<typeof scenario>;

// Adjacent files are evidence, not executable code. Never copy operations or call_group arguments.
export async function readJson<T extends z.ZodTypeAny>(file: string, schema: T): Promise<z.output<T> | undefined> {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 32 * 1024 * 1024) throw new Blocked('需要不超过 32 MiB 的普通文件');
    const json = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    return schema.parse(json);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    const reason = error instanceof z.ZodError
      ? '格式不匹配：' + error.issues[0].path.join('.')
      : error instanceof Blocked ? error.message : '无法读取或解析 JSON';
    throw new Blocked(file + '：' + reason);
  }
}

function unique(values: (string | undefined)[]) {
  return [...new Set(values.filter((v): v is string => !!v))];
}

function one(label: string, values: (string | undefined)[]) {
  const valid = unique(values);
  if (valid.length > 1) throw new Blocked(label + ' 冲突：' + valid.join(' / '));
  return valid[0];
}

type Mapping = Pick<Imported, 'classification' | 'reason' | 'caseIds'>;
function classify(code: string, s: Scenario): Mapping {
  const unknown = (reason: string): Mapping => ({ classification: 'unverified', caseIds: [], reason });
  if (!s.expect || !Object.keys(s.expect).length) return unknown('没有明确的离线预期');
  if (s.steps.some(x => x.kind !== 'call_group' || !x.group_key)) return unknown('步骤没有受支持的动作分组');
  // Match actual inputs and assertions rather than trusting a scenario ID or inferring from source code.
  const env = s.environment?.fields;
  const expected = s.expect.fields;
  if(['iZGV7gXw','M7eIkGdT'].includes(code)&&/冻结|在途|重放|重试|回调|跨账号|拦截|异常|禁止自审|frozen|replay|retry/i.test(s.title??''))
    return unknown('非常规场景不得进入默认自审');
  if(s.steps.length===1 && env && expected && Object.keys(s.expect).length===1) {
    const group=s.steps[0].group_key;
    const exact=(fields:typeof env,values:Record<string,unknown>)=>
      isDeepStrictEqual(fields,Object.fromEntries(Object.entries(values).map(([k,value])=>[k,{value}])));
    const mapped=(id:string):Mapping=>({classification:'mapped',reason:'已匹配正常分支输入和独立核数预期',caseIds:[id]});
    if(code==='iZGV7gXw' && group==='mKTMOjvJO') {
      const base={adjustment_type:'1',is_training:'N'};
      for(const n of [3,4])if(exact(env,{...base,object_count:n,template_count:2,copies:[2,1]}) &&
        exact(expected,{distribution_count:n*2,task_count:n*2,total_copies:n*3}))return mapped('TC-029-'+n);
      for(const kind of ['document','templateRecord'])if(exact(env,{...base,object_count:1,business_type:kind,copies:0}) &&
        exact(expected,{distribution_count:1,task_count:0,total_copies:0}))return mapped(kind==='document'?'TC-034-F':'TC-034-T');
    }
    if(code==='M7eIkGdT' && group==='mBxfuCQfP' && exact(env,{allow_extend_edit:['Y','N',null]}) &&
      exact(expected,{detail_count:3,independent_copies:1,original_count:2,page_count:'positive'}))return mapped('RMS-E3');
  }
  const field = expected?.allow_extend_edit;
  const input = env?.allow_extend_edit?.value;
  const type = env?.FormType?.value;
  if (code === 'UnhVyDLx' && env?.IsForm?.value === '1' && field && s.steps.length === 1 &&
      s.steps[0].group_key === '@refreshExtend' && Object.keys(expected!).length === 1 &&
      Object.keys(s.expect).length === 1 && Object.keys(field).length === 1) {
    let id: string | undefined;
    if (s.id === 'tmpl' && type === 'template' && input === 'Y' && field.value === '') id = 'T04';
    if (s.id === 'blank' && type === 'pageRecord' && input === '' && field.value === '') id = 'T03';
    if (s.id === 'record' && type === 'templateRecord' && input === 'Y' && field.value === 'Y') id = 'T04';
    if (s.id === 'savedN' && type === 'pageRecord' && input === 'N' && field.value === 'N') id = 'T08';
    if (id) return { classification: 'mapped', reason: '以真实操作复现输入并对比约定字段', caseIds: [id] };
  }

  if (/非法|布尔|空白字符|缺少?原码|缺列|译名|空格|小写|非原码|伪造|数组不是|未回显|缺属性|原码缺失|旧按钮/.test(s.title ?? '') ||
      ['space','illegal','padded','bool','missing','badCase','notTrim','dirty','valueNull','array','noRawType','noColumn','wrong','boolRO'].includes(s.id)) {
    return { classification:'offline', caseIds:[], reason:'非正常界面输入或特定内部状态，保留给 Write / Debug' };
  }
  const match: Record<string, string[]> = {
    UnhVyDLx: ['T04','T08','T09'], aI0sWVQt: ['T06','T09'], P8SLZAeQ: ['T09'],
    x3QippJQ: ['T02','T08'], cmhMQ2ss: ['T13','T15'], VNki5Sut: ['T13','T15'],
    '1wq5UJlC': ['T14','T15'], illYsfrL: ['T15'], CdeJBste: ['T07','T14'],
    T59xSe8b: ['T14'], AggCsXzX: ['T01','T12']
  };
  if (Object.hasOwn(match, code)) {
    return { classification:'prerequisite', reason:'关联回归项，需核对样本、授权和分支，不能替代原场景', caseIds:match[code] };
  }
  return unknown('没有经确认的页面动作映射');
}

function describeExpect(s: Scenario) {
  const assertions: string[] = [];
  for (const [field, state] of Object.entries(s.expect?.fields ?? {})) {
    for (const [prop, value] of Object.entries(state)) {
      const visible = typeof value === 'boolean' ||
        (field === 'allow_extend_edit' && typeof value === 'string' && ['', 'N', 'Y'].includes(value));
      assertions.push(field + '.' + prop + (visible ? ' = ' + JSON.stringify(value) : ''));
    }
  }
  return assertions.concat(Object.keys(s.expect ?? {}).filter(k => k !== 'fields'));
}

export async function readSpec(source: string) {
  const dir = dirname(source);
  const [spec, proof, receipt, operations] = await Promise.all([
    readJson(source, specSchema), readJson(join(dir,'验收证据.json'), evidenceSchema),
    readJson(join(dir,'人工保存回执.json'), receiptSchema).catch(()=>undefined), readJson(join(dir, 'operations.json'), z.array(operationSchema))
  ]);
  if (!spec) throw new Blocked('找不到 ' + source);
  const isArchive = /^[a-f0-9]{32}$/i.test(basename(dir));
  const planId = one('方案 ID', [proof?.plan_id, receipt?.plan_id, isArchive ? basename(dir) : undefined]);
  const obj = typeof proof?.action === 'object' ? proof.action : proof?.action_context;
  const targets = receipt?.publication_targets ?? (receipt?.publication_target ? [receipt.publication_target] : []);
  const code = one('动作编码', [spec.action_code, proof?.action_code, proof?.code, obj?.action_code,
    receipt?.action_code, isArchive ? basename(dirname(dir)) : undefined, targets.length === 1 ? targets[0].action_code : undefined]);
  if (!code || !key.safeParse(code).success) throw new Blocked('缺少合法动作身份，需指定 action_code 或提供 Write 交接目录：' + source);
  const belonging = targets.filter(t => t.action_code === code);
  const validBelonging = belonging.length === 1 ? belonging : [];
  const primaryRef = one('动作 RefId', [proof?.ref_id, obj?.ref_id]);
  const receiptRef = validBelonging[0]?.ref_id;
  const receiptMatches = validBelonging.length === 1 &&
    (!validBelonging[0].expected_saved || !primaryRef && !receiptRef || validBelonging[0].expected_saved.ref_id === (primaryRef ?? receiptRef)) &&
    (!primaryRef || !receiptRef || receiptRef === primaryRef) &&
    (!validBelonging[0].expected_saved || !receiptRef || validBelonging[0].expected_saved.ref_id === receiptRef);
  const actionRef = primaryRef ?? (receiptMatches ? receiptRef : undefined);
  const req = new Map(spec.requirements.map(item => [item.id, item]));
  if (req.size !== spec.requirements.length) throw new Blocked('需求标识重复：' + source);
  const scopes = unique((operations ?? []).map(o => o.action_group_key));
  const common = {
    source, planId, action:code, actionRef, revision:spec.revision,
    publicationTargets: receiptMatches && receipt?.verified && receipt.session_released ? validBelonging : undefined
  };
  const rows: Imported[] = !spec.scenarios.cases.length ? [{
    ...common, kind:'requirements', id:'requirements', title:'仅需求，无场景', classification:'unverified',
    reason:'没有可执行的 Write 场景', caseIds:[], requirementIds:[...req.keys()], groups:scopes,
    requirements: spec.requirements
  }] : spec.scenarios.cases.map((s): Imported => {
    if (s.requirement_ids.some(id => !req.has(id))) throw new Blocked('场景引用未知需求：' + s.id);
    return {
      ...common, kind:'scenario', id:s.id, title:s.title ?? s.id,
      ...classify(code,s), groups:unique([...s.steps.map(step => step.group_key), ...scopes]),
      requirementIds:s.requirement_ids, requirements:s.requirement_ids.map(id => req.get(id)!),
      assertions:describeExpect(s)
    };
  });
  // Some requirements have no scenario, even in a review that includes cases.
  return { rows, requirements:spec.requirements, reviewRevision:proof?.review_spec_revision };
}

async function collect(dir: string, depth: number): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes:true })) {
    const path = join(dir, entry.name);
    if (depth && entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
      result.push(...await collect(path,depth-1));
    } else if (entry.isFile() && entry.name === 'review_spec.json') result.push(path);
  }
  return result;
}

export async function importCases(path: string): Promise<Imported[]> {
  const root = resolve(path);
  const sources = (await stat(root)).isDirectory() ? (await collect(root,4)).sort() : [root];
  if (!sources.length) throw new Blocked('目录内无 review_spec.json');
  const rows = new Map<string, Imported>();
  for (const source of sources) {
    for (const item of (await readSpec(source)).rows) {
      const identity = JSON.stringify([item.action, item.revision, item.kind, item.id]);
      const old = rows.get(identity);
      if (old && !isDeepStrictEqual({...old,source}, item)) {
        throw new Blocked('同动作同修订场景冲突，请指定单版目录：' + item.action + '/' + item.revision + '/' + item.id);
      }
      rows.set(identity,item);
    }
  }
  return [...rows.values()];
}
