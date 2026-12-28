import path from 'node:path';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { checkedError } from '../config.js';
import { Blocked } from '../types.js';
import type { Verdict } from '../engine/model.js';
import type { Ledger } from '../importer/acceptance.js';
import { writeLedger } from '../reports/ledger.js';
import type { Store } from '../storage/index.js';
import type { IssueLog } from '../storage/issues.js';
import { conclusion, currentAttempt, taskDir, type TaskState, type Current, type Row, type Attempt } from './state.js';
import type { Assignment, Source } from './planner.js';
import { breakdown } from './causes.js';

export type Outcome = {status:Verdict;message:string;file?:string;issueId?:string;reused?:string;pending?:string;
  byItem?:Record<string,Verdict>};
const cmp=(x:unknown)=>JSON.parse(JSON.stringify(x));
export function attemptDir(t:TaskState,runId:string){
  return path.join(taskDir(t),runId);
}

export function verifyPictures(facts:unknown,dir:string){
  function visit(value:unknown){
    if(!value||typeof value!=='object')return;
    for(const [key,v] of Object.entries(value)){
      if(key!=='picture'){visit(v);continue}
      if(v===''||v===null||v===undefined)continue;
      if(typeof v!=='string'||!/^[-\w.\u4e00-\u9fff ]+\.(?:png|jpe?g)$/i.test(v))
        throw new Blocked('picture 须指定本分支目录下的 PNG 或 JPEG 文件名');
      const file=path.join(dir,v);
      const stat=lstatSync(file,{throwIfNoEntry:false});
      if(!stat?.isFile()||stat.size<24)throw new Blocked('分支截图未就绪：'+v);
      const bytes=Buffer.alloc(8);
      const fd=openSync(file,'r');
      try{readSync(fd,bytes)}finally{closeSync(fd)}
      if(!bytes.equals(Buffer.from('89504e470d0a1a0a','hex'))&&bytes.readUInt16BE()!==0xffd8)
        throw new Blocked('截图格式无法验证：'+v);
    }
  }
  visit(facts);
}

/** A checkbox is not a cache entry: reuse only server-evaluated, intact local evidence. */
function basis(t:TaskState,job:Assignment,c:Current,data:Source) {
  const b=job.branch;
  const owners=job.itemIds??[b.itemId];
  return cmp({branch:b,assertions:job.assertions,aliasAssertions:job.aliasAssertions,pins:c.pins,session:c.context,mode:job.mode,
    source:data.ledger.checklist,environment:t.environment,host:t.host,
    items:owners.map(id=>data.ledger.items.find(i=>i.id===id)!.text.replace(/\[[^\]]*\]/,'[]')),
    rules:b.rules.map(id=>data.ledger.rules[id]),requirements:data.ledger.requirements.filter(r=>b.actions.includes(r.action))});
}

export function reusable(store:Store,t:TaskState,job:Assignment,c:Current,data:Source) {
  if(!c.pins?.length||!c.context||job.branch.hold||job.branch.requires?.length||job.branch.original||
    ['E5.1','E8'].includes(job.branch.itemId)||(job.plan?.roles.length??0)>1||
    ['B4.lineage','B5.reopen','B7.released'].includes(job.branch.id)||
    t.rows.find(r=>r.id===job.branch.id)!.attempts.length!==1)return;
  const saved=store.find<{basis:unknown;file:string;id:string;record:unknown}>('accepted',job.branch.id);
  if(!saved || !isDeepStrictEqual(saved.basis,basis(t,job,c,data))||!existsSync(saved.file))return;
  try{
    const receipt=JSON.parse(readFileSync(saved.file,'utf8'));
    if(!isDeepStrictEqual(receipt,saved.record)||receipt.receipts?.some((r:{role:string})=>r.role!==c.context!.role))return;
    verifyPictures(receipt.facts,path.dirname(saved.file));
    if(receipt.rejections?.some((r:{picture?:string})=>!r.picture||!existsSync(path.join(path.dirname(saved.file),r.picture))))return;
    if(receipt.choices?.some((r:{picture:string})=>!existsSync(path.join(path.dirname(saved.file),r.picture))))return;
    if(receipt.results?.some((r:{screenshot?:string})=>r.screenshot&&!existsSync(path.join(path.dirname(saved.file),r.screenshot))))return;
    return {status:'PASSED' as const,message:'版本、账号、规则和原始证据一致，复用已验结果',file:saved.file,reused:saved.id};
  }catch{return}
}

export function saveEvidence(t:TaskState,c:Current,job:Assignment,outcome:Outcome,facts?:Record<string,unknown>) {
  const dir=attemptDir(t,c.runId);
  mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'evidence.json');
  writeFileSync(file,JSON.stringify({
    taskId:t.id,branch:job.branch.id,runId:c.runId,at:new Date().toISOString(),
    role:job.branch.role,original:job.branch.original,expect:job.branch.expect,
    actions:job.branch.actions,rules:job.branch.rules,assertions:job.assertions,omittedDraftChecks:job.branch.omittedDraftChecks,
    itemIds:job.itemIds,aliasAssertions:job.aliasAssertions,byItem:outcome.byItem,
    published:c.pins,receipts:c.receipts,pending:c.pending,checks:c.checks,device:c.deviceResults,
    publicationRefreshed:currentAttempt(t,c)?.publicationRefreshed,
    warnings:currentAttempt(t,c)?.warnings,
    pendingDatabase:c.pending&&c.proof?.mode==='db'?c.proof:undefined,
    procedure:job.branch.procedure,observedAs:c.context,diagnostic:currentAttempt(t,c)?.diagnostic,
    facts,outcome:outcome.status,summary:outcome.message
  },null,2));
  return file;
}

export function record(store:Store,issues:IssueLog,t:TaskState,job:Assignment,c:Current,data:Source,outcome:Outcome){
  const row=t.rows.find(r=>r.id===c.id)!;
  const attempt=currentAttempt(t,c)!;
  const result=outcome.file??saveEvidence(t,c,job,outcome);
  if(!outcome.reused&&c.context&&c.pins){
    const verified=outcome.status==='PASSED'&&!outcome.pending;
    if(verified){
      store.put('accepted',row.id,{basis:basis(t,job,c,data),id:attempt.id,file:result,
        record:JSON.parse(readFileSync(result,'utf8'))});
    }else store.put('accepted',row.id,null);
  }
  const omitted=job.branch.omittedDraftChecks;
  const message=checkedError(outcome.message+(omitted?.length?'；未要求草稿专项，未执行：'+omitted.join('、'):''));
  const at=new Date().toISOString();
  row.status=outcome.status;
  row.byItem=outcome.byItem;
  row.reason=message;
  if(row.mode!=='report'&&row.status!=='PASSED'&&row.status!=='SKIPPED'){
    attempt.category=classify(row.status,message);
    attempt.reproduce={role:job.branch.role,steps:job.branch.procedure,expected:job.branch.expect,
      original:job.branch.original};
    if(!outcome.issueId&&row.itemId!=='C6.3'&&attempt.category!=='prerequisite'){
      const existing=row.issueId??store.issues<{issueId:string;state:string;actual:string}>({caseId:row.id})
        .find(i=>i.state!=='VERIFIED'&&i.actual===message)?.issueId;
      if(existing){
        // A previously blocked read can now prove a business failure. Keep
        // the original evidence, but include it in business issue searches.
        issues.handle({kind:'update',issueId:existing,state:'OPEN',
          category:attempt.category==='business'?'business':undefined,note:message+'；本次证据：'+result});
        outcome.issueId=existing;
      }else{
        outcome.issueId=issues.recordAcceptance({title:row.title,actual:message,expected:job.branch.expect,runId:c.runId,
          category:attempt.category==='unverified'?'environment':attempt.category,
          role:job.branch.role,actions:job.branch.actions,caseId:row.id,outcome:row.status,report:result});
      }
    }
  }
  if(outcome.issueId)row.issueId=outcome.issueId;
  if(outcome.issueId&&attempt.diagnostic)issues.attachDiagnostic(outcome.issueId,attempt.diagnostic);
  Object.assign(attempt,{outcome:outcome.status,ended:at,summary:message,evidence:result,issueId:outcome.issueId,
    reused:outcome.reused,pending:outcome.pending,byItem:outcome.byItem});
  if(row.status==='PASSED'&&row.issueId&&!outcome.reused){
    issues.handle({kind:'update',issueId:row.issueId,state:'VERIFIED',note:'同一测试分支复测通过，证据：'+result});
  }
  t.lines.push({at,caseId:row.id,name:message,ms:Date.parse(at)-Date.parse(attempt.started),ok:row.status==='PASSED'});
  updateItems(t,row,outcome,attempt.id,at,message,result);
}

// An unmet prerequisite is a real checklist result, but it is not a
// browser run. Link to its source instead of creating an empty attempt,
// another issue, and another diagnostic with the same text.
export function recordBlocked(t:TaskState,row:Row){
  const at=new Date().toISOString(),message=row.reason!;
  const source=t.rows.find(r=>r.id===row.blockedBy?.branchId);
  const prior=source?.attempts.at(-1);
  t.lines.push({at,caseId:row.id,name:message,ok:false});
  updateItems(t,row,{status:'BLOCKED',message},prior?.id??t.id,at,message,prior?.evidence??'');
}

function updateItems(t:TaskState,row:Row,outcome:Outcome,entry:string,at:string,message:string,result:string){
  for(const owner of row.itemIds??[row.itemId]){
    const item=t.items.find(i=>i.id===owner)!;
    const group=t.rows.filter(r=>(r.itemIds??[r.itemId]).includes(owner))
      .map(r=>({...r,status:r.byItem?.[owner]??r.status}));
    const next=conclusion(group);
    // A temporary block cannot erase a historical business result.
    const historical=item.status==='通过'||item.status==='不符合';
    const status=historical && next!=='通过'&&next!=='不符合'?undefined:next;
    if(status)item.status=status;
    if(!outcome.reused){
      const verdict=row.byItem?.[owner]??outcome.status;
      const text=verdict!==row.status?'原分支通过，其他主项的附加断言另计':message;
      t.pendingChanges.push({itemId:owner,branchId:row.id,entryId:entry+':'+owner+':'+row.id,
        outcome:verdict,itemStatus:status,summary:at.slice(0,10)+' · '+text+(outcome.issueId?' · '+outcome.issueId:''),evidence:result});
    }
  }
}

export async function flushChanges(store:Store,t:TaskState,ledger:Ledger) {
  if(!t.pendingChanges.length)return ledger;
  try{
    const next=await writeLedger(ledger,t.pendingChanges);
    store.put('task-ledger',t.id,next);
    t.pendingChanges=[];
    delete t.writeError;
    return next;
  }catch(e){
    t.writeError=checkedError(e);
    return ledger;
  }
}

function classify(status:Verdict,message:string):NonNullable<Attempt['category']>{
  if(status==='FAILED')return 'business';
  if(/缺少样本|前置|备样|缺改前|无合格|缺少测试参数/.test(message))return 'prerequisite';
  if(/组件|控件|定位|标定|脚本|执行映射/.test(message))return 'script';
  return status==='UNVERIFIED'?'unverified':'environment';
}

export function summaryResult(id:string,rows:Row[],conflict?:string):Outcome {
  const data=rows.filter(r=>r.mode!=='report'&&r.status!=='SKIPPED');
  const missing=data.filter(r=>!r.attempts.at(-1)?.evidence||r.status==='PENDING');
  const unverified=data.filter(r=>r.status==='UNVERIFIED'||r.status==='BLOCKED');
  const failed=data.filter(r=>r.status==='FAILED');
  const verdict=(ok:boolean,message:string):Outcome=>({status:ok&&data.length?'PASSED':'UNVERIFIED',message});
  switch(id){
    case 'F1':return verdict(!missing.length&&!unverified.length,'逐项核验：'+data.length+' 个适用分支，缺证 '+missing.length+'，待核 '+unverified.length);
    case 'F2':{
      const counts=breakdown(data).causes.map(({label,count})=>label+' '+count);
      return verdict(!missing.length&&!failed.length&&!unverified.length,(counts.join('，')||'无异常分支')+'；无改前基线不推定归因');
    }
    case 'F3':{
      const blocked=unverified.filter(r=>r.status==='BLOCKED').length;
      return verdict(!failed.length&&!unverified.length&&!missing.length,
        '业务不符合待复测：'+failed.length+' 个分支；阻塞：'+blocked+'；未验证：'+(unverified.length-blocked));
    }
    default:return verdict(!missing.length&&!conflict,'已汇总 '+data.length+' 个适用分支；不符合 '+failed.length+'，阻塞或未验证 '+unverified.length+
      (conflict?'；清单有冲突，待合并':''));
  }
}
