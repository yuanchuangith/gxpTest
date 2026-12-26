import { z } from 'zod';
import { Blocked } from '../types.js';

export const suites = ['smoke', 'regression', 'dms-full', 'dms-reissue', 'rms-record-apply', 'acceptance'] as const;
export const hosts = ['codex', 'antigravity', 'cli'] as const;
export type Host = typeof hosts[number];
export function isPluginHost(host?:Host):host is 'codex'|'antigravity' {
  return host==='codex'||host==='antigravity';
}
export const execution = z.enum(['dedicated', 'native']);
export const checklistExecution = z.enum(['dedicated','assisted','native']);
export type PlanMode = z.infer<typeof checklistExecution>;
export type Execution = z.infer<typeof execution>;

const text = z.string().trim().min(1).max(150).regex(/^[^\x00-\x1f{}]+$/);
const document = z.object({
  kind: z.enum(['document','templateRecord']), code:text, version:text
}).strict();
const distribution = z.object({
  department:text.refine(s=>s.includes('/') && s.split('/').every(p=>!!p.trim()), '请提供完整部门路径'),
  copies:z.number().int().min(0).max(999), next:z.boolean()
}).strict();
const member = z.object({
  code:text, version:text, extend:z.enum(['Y','N']).nullable(),
  pages:z.number().int().positive(), totalPages:z.number().int().positive(),
  copies:z.number().int().min(1).max(999).default(1)
}).strict();

export const scenarioSchema = z.discriminatedUnion('scenario', [
  z.object({
    scenario:z.literal('dms.reissue'), objects:z.array(document).min(1).max(4),
    distributions:z.array(distribution).min(1).max(2), training:z.literal(false).default(false),
    approverAccount:text.default('@login')
  }).strict(),
  z.object({
    scenario:z.literal('rms.record-apply'), group:text, members:z.array(member).length(3),
    approverAccount:text.default('@login')
  }).strict()
]).superRefine((p,ctx)=>{
  const invalid = (message:string) => ctx.addIssue({code:'custom',message});
  if (p.scenario==='dms.reissue') {
    const {objects,distributions}=p;
    if (new Set(objects.map(o=>o.code)).size!==objects.length ||
        new Set(distributions.map(d=>d.department)).size!==distributions.length)
      invalid('同一张补发单不得重复对象或分发单位');
    if (objects.length===1) {
      if (distributions.length!==1 || distributions[0].copies!==0) invalid('TC-034 每张单一个对象，一个单位，显式 0 份');
    } else if (objects.length<3 || objects.filter(o=>o.kind==='templateRecord').length!==2 ||
               distributions.map(d=>d.copies).join(',')!=='2,1') {
      invalid('TC-029 需一或两个无附录普通文件、两个模板及甲 2 份乙 1 份');
    }
  } else if (new Set(p.members.map(r=>r.code)).size!==3 || new Set(p.members.map(r=>r.extend)).size!==3) {
    invalid('组合必须恰好包含三个不同的编号以及 Y、N、NULL 各一行');
  }
});

export type Scenario = z.infer<typeof scenarioSchema>;
export function sampleSuite(suite:string) {
  return suite==='dms-reissue'||suite==='rms-record-apply';
}
export function sampleCase(p:Scenario) {
  if(p.scenario==='rms.record-apply') return 'RMS-E3';
  if(p.objects.length===1) return p.objects[0].kind==='document'?'TC-034-F':'TC-034-T';
  return p.objects.length===3?'TC-029-3':'TC-029-4';
}
export function sampleParams(suite:string, params?:Scenario) {
  if(!params || params.scenario.replace('.','-')!==suite) throw new Blocked('请选择与套件一致的业务参数 parameters');
  return params;
}

export function routeFor(host:Host, suite:string, requested?:Execution):Execution {
  return requested ?? (isPluginHost(host) && !sampleSuite(suite)?'native':'dedicated');
}
