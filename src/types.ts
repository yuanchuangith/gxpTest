import { z } from 'zod';

export class Blocked extends Error { override name = 'Blocked'; }
export class AssertionFailure extends Error { override name = 'AssertionFailure'; }
export const key = z.string().min(1).max(160).regex(/^[\w.:-]+$/).refine(
  s => !['__proto__','constructor','prototype','.','..'].includes(s), '标识不合法');
export const guardSchema = z.object({component:key,value:z.string().min(1)}).strict();
export type Guard = z.infer<typeof guardSchema>;
export const flowName=z.enum(['change','new','revision','reissue','recordApply']);
export const uiSchema = z.object({
  action: z.enum(['open','click','fill','select','clear','upload','selectRow','preview',
    'capture','assertValue','assertText','assertVisible','assertHidden','assertEmpty',
    'assertOptions','assertChoices','assertMessage','assertReadOnly','assertRequired','wait',
    'selectMember','selectDepartment','pickRecord','editRow','assertRow']),
  component:key, value:z.string().optional(), saveAs:key.optional(), guards:z.array(guardSchema).optional(),
  flow:flowName.optional(), node:z.string().trim().min(1).max(80).optional(),
  handoff:z.literal(true).optional(),
  choices:z.array(z.object({value:z.string(),label:z.string(),disabled:z.boolean().optional()}).strict()).min(1).optional(),
  version:z.string().optional(), receipt:z.enum(['objects','distribution','combination','detail','submitted',
    'changeLaunch','directLaunch','recordLaunch','savedRow']).optional(),
  rejection:z.object({
    component:key, contains:z.array(z.string().min(1)).min(1), check:key
  }).strict().optional(),
  ordinal:z.number().int().min(1).max(4).optional(),
 recordName:z.string().min(1).optional(),
  write:z.enum(['save','submit','approve','return','upload','create']).optional()
}).strict();
export type UiStep = z.infer<typeof uiSchema>;
export const flowSchema = z.object({
  action:z.literal('workflow'),flow:flowName,instance:key,
  qaChecks:z.array(z.enum(['preview','allow_extend_edit'])).min(1).optional(),
  returnAt:key.optional(),stopAt:key.optional(),saveAs:key.optional(),taskFrom:key.optional()
}).strict();
export type FlowStep = z.infer<typeof flowSchema>;
export const stepSchema = z.discriminatedUnion('action',[uiSchema,flowSchema,
  z.object({action:z.literal('db'),check:key}).strict()]);
export type Step = z.infer<typeof stepSchema>;
export const caseSchema = z.object({
  id:key,title:z.string().min(1),role:key,steps:z.array(stepSchema).min(1),
  actions:z.array(key),dependsOn:z.array(key).optional(),sources:z.array(z.string()).optional(),
  requirementIds:z.array(z.string()).optional(),serial:z.boolean().optional(),dualSign:z.boolean().optional()
}).strict();
export type TestCase = z.infer<typeof caseSchema>;
export interface Imported {
  id:string; action:string; title:string; source:string; revision:string;
  classification:'mapped'|'prerequisite'|'offline'|'unverified'; reason:string;
  caseIds:string[]; requirementIds:string[]; publicationTargets?:unknown[];
  kind?:'scenario'|'requirements'; planId?:string; actionRef?:string; groups?:string[];
  requirements?:Array<{id:string;text:string}>; assertions?:string[];
}
export const roleSchema = z.object({
  account:key, identity:z.string().min(1), displayName:z.string().trim().min(1).optional()
}).strict();
export const componentSchema = z.object({
  selector:z.string().optional(), scope:z.string().optional(), frame:z.string().optional(),
  readySelector:z.string().min(1).optional(), valueSelector:z.string().min(1).optional(),
  closePreviewSelector:z.string().min(1).optional(),
  auditActivity:z.string().trim().min(1).optional(),
  picker:z.object({
    dialog:z.string().min(1), search:z.string().min(1).optional(), result:z.string().min(1).optional(),
    position:z.string().min(1).optional(), confirm:z.string().min(1).optional()
  }).strict().optional(),
  taskColumns:z.object({ row:z.string().min(1), id:z.string().min(1),
    node:z.string().min(1), assignee:z.string().min(1), result:z.string().min(1).optional() }).strict().optional(),
  label:z.string().optional(), options:z.record(z.string()).optional(), kind:z.string().optional()
}).strict();
export const browserSchema = z.object({
  baseUrl:z.string().url(), allowedOrigins:z.array(z.string().url()).min(1),
  profileDir:z.string().min(1), fixtureDir:z.string().min(1),
  roles:z.record(key,roleSchema), orgName:z.string().min(1),
  identitySelector:z.string().min(1), orgSelector:z.string().min(1),
  orgIdSelector:z.string().min(1).optional(), orgHoverSelector:z.string().min(1).optional(),
  pageSelector:z.string().optional(), components:z.record(key,componentSchema),
  pages:z.record(key,z.string().min(1)),timeoutMs:z.number().int().positive().max(120000),
  headless:z.boolean().optional(), channel:z.string().optional()
}).strict();
export type BrowserOptions = z.infer<typeof browserSchema>;
export const lookSchema = z.object({
  root:z.string().min(1),projectId:z.string().min(1),appId:z.string().min(1),
  orgId:z.string().min(1), timeoutMs:z.number().int().positive().max(120000),
  checks:z.record(key,z.unknown())
}).strict();
export type LookOptions = z.infer<typeof lookSchema>;
