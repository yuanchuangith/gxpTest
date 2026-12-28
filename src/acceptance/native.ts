import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Blocked, flowName, key } from '../types.js';
import { accountKey, assertAccountAllowed, canSelfReview, submitControls, type Settings } from '../config.js';
import type { Branch, Submission } from './contract.js';
import type { LookClient } from '../integrations/index.js';
import { discoverySchema, objectKey } from '../map/learning.js';
import { isDmsTemplate, verificationSchema } from '../integrations/template-record.js';
import type { Context, Current, Pin, TaskState } from './state.js';
import type { Assignment, Source } from './planner.js';

/** Validate before any matrix changes, and again before recording a native or assisted write. */
export function mayFillMatrix(branch:Pick<Branch,'writes'|'submissions'>,
                              step:{effect?:string;operation:string;flow?:Submission['flow'];control?:string}){
  const {operation,effect,flow,control}=step;
  const submitButton=Object.values(submitControls).some(key=>key===control);
  if(!submitButton&&(effect!=='submit'||!flow))return false; // Historical writes without a flow never prefill.
  const grant=branch.submissions?.find(s=>s.operation===operation&&s.effect===effect&&
    (!flow||s.flow===flow)&&submitControls[s.flow]===control);
  if(!branch.writes.includes(operation)||!grant)throw new Blocked('该操作、流程或按钮未授权发起');
  return !!flow&&grant.matrix==='fill';
}

const uuid=z.string().uuid();
const label=z.string().trim().min(1).max(180).regex(/^[^\x00-\x1f]+$/);
const note=z.string().trim().min(1).max(600);
const context=z.object({
  role:key,origin:z.string().url().max(400),identity:label,orgId:key,orgName:label
}).strict();
const task={taskId:uuid};
const step={...task,runId:uuid};
const bound={...step,context};
const receipt={checkpointId:uuid,receiptId:label,result:z.enum(['committed','rejected']),detail:note};
const previous=z.object(receipt).strict().optional();
const continuation={...task,executionMode:z.literal('native').optional()};
// Optional host telemetry is measured by the host. A missing counter is not zero.
const metric=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const usage=z.object({
  modelMs:metric.optional(),modelCalls:metric.optional(),inputTokens:metric.optional(),outputTokens:metric.optional(),
  browserMs:metric.optional(),waitMs:metric.optional(),blockedMs:metric.optional()
}).strict();
const evidence = z.record(z.unknown()).superRefine((value,ctx)=>{
  // Evidence is data only. Neither untrusted paths nor submitted facts become commands.
  const scan=(data:unknown,depth:number):boolean=>{
    if(depth>16)return false;
    if(typeof data==='string')return data.length<=4096&&!/(\b(?:token|password|cookie|authorization|secret)\b|密码|验证码)\s*[:=]/i.test(data);
    if(!data||typeof data!=='object')return true;
    return Object.entries(data).every(([name,child])=>
      !/^(?:__proto__|constructor|prototype|.*(?:password|cookie|credential|secret|token|authorization|captcha).*|sql|script|selector)$/i.test(name)&&scan(child,depth+1));
  };
  if(!scan(value,0))ctx.addIssue({code:'custom',message:'证据包含敏感字段、代码或超出结构限制'});
});

// Browser instructions are a closed vocabulary. No selectors, URLs, scripts,
// authentication fields, or free-form clicks are accepted from a task caller.
const controlKey=key.refine(k=>!/password|passwd|captcha|credential|signature|login|token|secret|cookie|^auth|^audit|^otp$|^mfa$/i.test(k));
const formValue=z.string().max(2048);
const writeReceipt=z.union([
  z.object({mode:z.literal('dom').optional(),component:controlKey,objectComponent:controlKey,expected:label.optional()}).strict(),
  z.object({mode:z.literal('db'),expected:z.enum(['draft','inprocess','completed','approved','copied','rejected'])}).strict()
]);
const optionEntry=z.object({
  entry:z.enum(['new','revision','child','historyChild','historyMain','watermark']),
  page:controlKey,component:controlKey,openForm:controlKey.optional(),
  baselineCodes:z.array(key).min(1).max(80)
}).strict();
const batchStep=z.discriminatedUnion('action',[
  z.object({action:z.literal('open'),page:controlKey}).strict(),
  z.object({action:z.literal('inspectCopy')}).strict(),
  z.object({action:z.literal('discover'),page:controlKey}).strict(),
  z.object({action:z.literal('click'),page:controlKey,role:z.literal('button'),label}).strict(),
  z.object({action:z.literal('fillBatch'),values:z.record(controlKey,formValue)
    .refine(m=>Object.keys(m).length>0&&Object.keys(m).length<=60)}).strict(),
  z.object({action:z.literal('select'),component:controlKey,value:label}).strict(),
  z.object({action:z.literal('selectMember'),component:controlKey,value:label.optional(),
    flow:flowName.optional(),node:label.optional()}).strict(),
  z.object({action:z.literal('readForm'),components:z.array(controlKey).min(1).max(60)}).strict(),
  z.object({action:z.literal('readOptions'),component:controlKey,picture:z.boolean().optional(),
    openForm:z.literal('recordInfoAdd').optional()}).strict(),
  z.object({action:z.literal('wait'),component:controlKey,value:formValue.optional(),optional:z.boolean().optional()}).strict(),
  z.object({action:z.literal('picture')}).strict(),
  z.object({action:z.literal('check'),db:verificationSchema,objectId:label}).strict(),
  z.object({action:z.literal('write'),operation:label,component:controlKey,objectId:objectKey,
    effect:z.enum(['create','save','submit','approve','return','copy']),
    guards:z.array(z.object({component:controlKey,value:label}).strict()).max(24),
    sourceIds:z.array(objectKey).min(1).max(30).refine(ids=>new Set(ids).size===ids.length).optional(),
    recipients:z.array(label).max(100),flow:flowName.optional(),
    node:label.optional(),taskNumber:label.optional(),
    receipt:writeReceipt
  }).strict(),
  z.object({action:z.literal('recover')}).strict(),
  z.object({action:z.literal('collectOptions'),entries:z.array(optionEntry).length(6)
    .refine(rows=>new Set(rows.map(r=>r.entry)).size===6)}).strict(),
  z.object({action:z.literal('runPlan')}).strict(),
  z.object({action:z.literal('finish'),facts:evidence,summary:note}).strict()
]).superRefine((step,ctx)=>{
  if(step.action!=='write')return;
  if(step.receipt.mode==='db'&&step.receipt.expected==='rejected'&&
     (step.flow!=='revision'||step.operation!=='尝试提交'||step.effect!=='submit'||step.component!=='submitRevision'))
    ctx.addIssue({code:'custom',message:'预期升版拦截只允许已登记的修订负向提交'});
  if(step.effect==='copy'){
    if(step.component!=='recordCopy'||!step.sourceIds||step.flow||step.node||step.taskNumber||
       step.guards.length||step.recipients.length||step.receipt.mode!=='db'||step.receipt.expected!=='copied')
      ctx.addIssue({code:'custom',message:'仅可对已选中的申请记录按明细 ID 复制，使用独立核库回执'});
  }else if(!step.guards.length||step.sourceIds||step.receipt.mode==='db'&&step.receipt.expected==='copied')
    ctx.addIssue({code:'custom',message:'写入须提供本单保护条件，不能混用复制凭据'});
});
export type BatchStep=z.infer<typeof batchStep>;

/** One narrowly defined correction is not a retry. The server must have
 * recorded both a fresh, targeted notice and independent non-advancement. */
export function duplicateWrite(c:Current,step:Extract<BatchStep,{action:'write'}>){
  return c.receipts.some(r=>{
    if(r.control!==step.component||r.objectId!==step.objectId||r.taskNumber!==step.taskNumber)return false;
    const correction=c.id==='B6.child'&&step.component==='submitRevision'&&step.flow==='revision'&&
      step.operation==='更新目标正文并复验'&&r.operation==='尝试提交'&&r.result==='rejected'&&
      r.database?.after?.status==='rejected'&&!!r.database.rejected;
    return !correction;
  });
}
export const nativeCommand=z.discriminatedUnion('action',[
  z.object({action:z.literal('start'),planId:uuid}).strict(),
  z.object({action:z.enum(['pause','cancel']),...task}).strict(),
  z.object({action:z.literal('resume'),...continuation}).strict(),
  z.object({action:z.literal('next'),...continuation,runId:uuid.optional()}).strict(),
  z.object({action:z.literal('retry'),...continuation,restored:z.array(key).max(250).optional(),
    actionCodes:z.array(key).min(1).max(250).optional()}).strict(),
  z.object({action:z.literal('metrics'),...task,segment:key,usage}).strict(),
  z.object({action:z.literal('bind'),...bound}).strict(),
  z.object({action:z.literal('discover'),...bound,page:key,actionCode:key.optional()}).strict(),
  z.object({action:z.literal('beforeWrite'),...bound,previous,operation:label,objectId:label,recipients:z.array(label).max(100),
    testKey:label.optional(),expectedPrint:evidence.optional(),
    control:key.optional(),node:label.optional(),taskNumber:label.optional(),assignee:label.optional(),
    effect:z.enum(['create','save','submit','upload','copy','edit','approve','return','device']).optional(),
    flow:flowName.optional(),previewed:z.boolean().optional(),
    a4SourceDetailId:key.optional()}).strict(),
  z.object({action:z.literal('receipt'),...bound,...receipt}).strict(),
  z.object({action:z.literal('device'),...bound,input:evidence}).strict(),
  z.object({action:z.literal('check'),...bound,db:verificationSchema,objectId:label}).strict(),
  z.object({action:z.literal('finish'),...bound,previous,facts:evidence,summary:note,
    discoveries:z.array(discoverySchema).max(80).optional()}).strict(),
  z.object({action:z.literal('blocked'),...step,dispatchId:uuid.optional(),reason:note}).strict(),
]);
export const taskCommand=z.discriminatedUnion('action',[
  ...nativeCommand.options,
  z.object({action:z.literal('handoff'),...step,role:key}).strict(),
  z.object({action:z.literal('batch'),...step,dispatchId:uuid.optional(),role:key,steps:z.array(batchStep).min(1).max(80)}).strict(),
  z.object({action:z.literal('fallback'),...step,reason:note}).strict()
]);
export type Command=z.infer<typeof taskCommand>;

export function sameSession(t:TaskState,c:Context,cfg:Settings,current=t.current) {
  assertAccountAllowed(cfg.automation,c.identity,'当前测试');
  const role=cfg.browser.roles[c.role];
  const pin=current?.lane?current.identities?.[c.role]:t.identities[c.role];
  const pending=current?.pending;
  const first=t.scope??Object.values(t.identities)[0];
  if(!Object.hasOwn(cfg.browser.roles,c.role)||!role||c.identity.startsWith('@')||c.orgId.startsWith('@')||c.orgName.startsWith('@')||
    c.origin!==new URL(cfg.browser.baseUrl).origin || !cfg.browser.allowedOrigins.includes(c.origin)||
    (cfg.browser.orgName!=='@login'&&cfg.browser.orgName!==c.orgName)||
    (cfg.look.orgId!=='@login'&&cfg.look.orgId!==c.orgId)||
    (accountKey(role.identity)!=='@login'&&accountKey(role.identity)!==accountKey(c.identity))||
    (pending&&(pending.role!==c.role||pending.identity!==c.identity))||
    (first&&(first.orgId!==c.orgId||first.orgName!==c.orgName||first.origin!==c.origin))||(pin&&!isDeepStrictEqual(c,pin)))
    throw new Blocked('测试站点、机构或专用账号与本任务不一致');
}

export function taskRoles(job:Assignment,cfg:Settings){
  const roles=new Set([job.branch.role]);
  if(job.branch.writes.some(op=>/审批|办理|受控变更|发起至|退回|办结|同意|生效|培训|QA确认/.test(op))){
    roles.add('drafter');
    for(const flow of Object.values(cfg.workflow))for(const node of Object.values(flow?.nodes??{}))
      for(const role of node.roles)roles.add(role);
  }
  return [...roles].filter(role=>Object.hasOwn(cfg.browser.roles,role));
}

export async function publications(look:LookClient,job:Assignment,data:Source,expected?:Pin[]) {
  await look.verifyScope();
  const actions=[...new Set([...job.branch.actions,...(job.branch.cases??[]).flatMap(c=>c.actions)])];
  const pins=await look.verifyPublication(actions,'current_published');
  for(const code of actions){
    const p=pins.find(pin=>pin.code===code);
    const row=data.rows.find(r=>r.action===code);
    if(!p || (row?.actionRef && row.actionRef!==p.refId))
      throw new Blocked('当前发布动作与交接身份不一致：'+code);
    // Native segments rebind the current release of the same action.
    // Automated steps must keep their compiled design.
    if(job.mode!=='native'&&expected&&!expected.some(pin=>pin.code===code&&pin.refId===p.refId&&pin.designId===p.designId))
      throw new Blocked('当前发布动作已变化，需要重新定位：'+code);
  }
  return pins;
}

export function beginWrite(t:TaskState,current:Current,job:Assignment,cfg:Settings,
                           x:Extract<Command,{action:'beforeWrite'}>,claim?:()=>void){
  if(current.pending||current.device)throw new Blocked('存在待核写入，只能查原回执');
  if(t.draftTests===false&&isDraftControl(x.control))throw new Blocked('未要求草稿专项，不允许暂存主单');
  if(!job.branch.writes.includes(x.operation))throw new Blocked('该业务操作不属于本分支');
  mayFillMatrix(job.branch,x);
  if(x.assignee)assertAccountAllowed(cfg.automation,x.assignee,'待办办理人');
  const approval=x.effect==='approve'||x.effect==='return';
  if(approval){
    const maker=(current.identities??t.identities).drafter?.identity??cfg.browser.roles.drafter?.identity;
    if((x.context.role==='drafter'||maker&&accountKey(maker)===accountKey(x.context.identity))&&
      (!x.flow||!x.node||!canSelfReview(cfg,x.context.role,x.context.identity,x.flow,x.node,x.context.orgId)))
      throw new Blocked('当前账号在此机构与节点没有自审授权');
  }
  if(job.branch.id==='A4.children'&&((x.flow&&x.flow!=='change')||
      (x.effect==='submit'&&!job.branch.submissions?.some(s=>s.operation===x.operation))))
    throw new Blocked('A4 只能办结备样变更；新增必须停在原单');
  if(x.context.role!==job.branch.role && x.context.role!=='drafter'&&!approval)
    throw new Blocked('辅助审批角色不能代替主角色操作单据');
  if(x.taskNumber&&current.receipts.some(r=>r.taskNumber===x.taskNumber&&r.result==='committed'))
    throw new Blocked('同一待办已处理，不能再次操作');
  if(job.branch.itemId==='E4.1'&&((x.effect&&x.effect!=='copy')||/发起|提交|审批/.test(x.operation)))
    throw new Blocked('E4.1 只复制不发起');
  if(current.id.startsWith('E8.pdf')&&job.branch.writes.at(-1)===x.operation){
    if(!x.expectedPrint||typeof x.expectedPrint.capturedAt!=='string'||!(Date.parse(x.expectedPrint.capturedAt)<=Date.now()))
      throw new Blocked('打印前先冻结原单的纸张、范围、标记和水印基线 expectedPrint');
    if(current.receipts.some(r=>r.operation===x.operation))throw new Blocked('本次打印已有回执，不得重新派发');
  }
  if(current.id==='E5.1.word'&&job.branch.writes.at(-1)===x.operation){
    const previous=current.receipts.filter(r=>r.operation===x.operation);
    if(previous.length>=2||previous.some(r=>r.objectId!==x.objectId||r.result!=='committed'))
      throw new Blocked('仅允许在同一已确认的明细上连续编辑两次');
  }
  const checkpoint={id:randomUUID(),operation:x.operation,objectId:x.objectId,role:x.context.role,
    identity:x.context.identity,at:new Date().toISOString(),control:x.control,node:x.node,taskNumber:x.taskNumber,
    effect:x.effect,flow:x.flow,recipients:x.recipients,previewed:x.previewed,testKey:x.testKey,expectedPrint:x.expectedPrint};
  claim?.();
  current.pending=checkpoint;
  return checkpoint;
}

export function isDraftControl(name?:string){
  return !!name&&/^(?:draft(?:List|Table|Open)|(?:wenjian-)?wodecaogao|qms_mydrafts|save(?:Change|New|Revision|RecordApply|Application|Apply|Draft|MainForm)|暂存(?:主单)?|保?存草稿|(?:文件-)?我的草稿)$/i.test(name.trim());
}

export async function verifyCheck(look:LookClient,current:Current,x:Extract<Command,{action:'check'}>){
  const db=x.db;
  if(!('mode' in db)&&isDmsTemplate(db)){
    const branch={dmsA4Draft:'A4.children',dmsB4Lineage:'B4.lineage',dmsB5Reopen:'B5.reopen'}[db.template];
    const id=db.template==='dmsA4Draft'?db.draftId:db.fileCode;
    if(current.id!==branch||id!==x.objectId)throw new Blocked('命名核对与当前分支或对象不一致');
  }
  const dms='template' in db&&isDmsTemplate(db);
  const result=await look.assertDb(db,{orgId:x.context.orgId,...(dms?{loginAccount:x.context.identity}:{objectId:x.objectId})},false,current.runId);
  const check={name:result.name,objectId:x.objectId,passed:result.passed,rows:result.rowCount,
    at:new Date().toISOString()};
  (current.checks??=[]).push(check);
  return dms?{...check,extracted:result.extracted}:check;
}
