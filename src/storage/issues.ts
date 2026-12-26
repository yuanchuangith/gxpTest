import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { unsafeReferer } from '../defect/analyzer.js';
import type { Batch, CaseResult } from '../engine/model.js';
import type { DynamicCaseResult, DynamicRunSummary } from '../engine/dynamic.js';
import { folder } from '../reports/index.js';
import { Blocked } from '../types.js';
import type { Store } from './index.js';

const issueId = z.string().regex(/^ISS-[0-9A-F]{8}$/);
const state = z.enum(['OPEN','IN_PROGRESS','FIXED','VERIFIED']);
const text = z.string().trim().min(1).max(2000);
const link = {runId:z.string().uuid().optional(),caseId:text.max(160).optional()};
const category = z.enum(['business','environment','script']);
export const addIssue = {title:text.max(200),actual:text,expected:text.optional(),category:category.optional(),...link};
export const listIssues = {...link,issueId:issueId.optional(),state:state.optional(),category:category.optional()};
export const updateIssue = {issueId,state:state.optional(),category:category.optional(),note:text};
export const issueCommand = z.discriminatedUnion('kind', [
  z.object({kind:z.literal('add'),...addIssue}).strict(),
  z.object({kind:z.literal('list'),...listIssues}).strict(),
  z.object({kind:z.literal('update'),...updateIssue}).strict()
]);

type State = z.infer<typeof state>;
interface Finding {
  diagnostic?:Batch['diagnostic'];
  title:string;
  actual:string;
  expected?:string;
  runId?:string;
  caseId?:string;
  batch?:string;
  role?:string;
  step?:number;
  outcome?:'FAILED'|'BLOCKED'|'UNVERIFIED';
  category?:z.infer<typeof category>;
  defectCategory?:string;
  actions?:string[];
  screenshot?:string;
  report?:string;
}
export interface Issue extends Finding {
  category:z.infer<typeof category>;
  issueId:string;
  state:State;
  createdAt:string;
  updatedAt:string;
  history:{at:string; state:State; note:string; category?:Issue['category']}[];
}

function classify(data:Finding):Issue['category'] {
  if (data.category) return data.category;
  if (data.defectCategory === 'UNSAFE_REFERER' || unsafeReferer.test(data.title+' '+data.actual)) return 'environment';
  if (data.caseId === 'QUICK' || data.defectCategory === 'UI_SELECTOR_OR_RENDER') return 'script';
  if (data.outcome === 'BLOCKED' || data.outcome === 'UNVERIFIED' ||
      data.defectCategory === 'PERMISSION_OR_CONFIG_GAP' || data.defectCategory === 'UNPUBLISHED_DRAFT') return 'environment';
  return 'business';
}

// Older documents stored the analyzer's diagnostic code in category. Keep it on reclassification.
type StoredIssue = Omit<Issue,'category'> & {category?:string};
function readIssue({category:stored,...issue}:StoredIssue):Issue {
  const parsed = category.safeParse(stored);
  if (parsed.success) return {...issue,category:parsed.data};
  if (stored) issue.defectCategory = stored;
  return {...issue,category:classify(issue)};
}

function clean(value:string) {
  return value.replace(/https?:\/\/[^\s?#]+[?#]\S*/gi, url=>url.split(/[?#]/)[0])
    .replace(/((?:password|authorization|token|cookie|secret|密码|验证码)["']?\s*[:=])[^\r\n]*/gi,'$1 [已隐藏]');
}

export class IssueLog {
  constructor(private store:Store) {}

  private create(data:Finding) {
    const now = new Date().toISOString();
    let id:string;
    do { id='ISS-'+randomUUID().slice(0,8).toUpperCase(); } while (this.store.find('issue',id));
    const issue:Issue = {
      ...data, category:classify(data),title:clean(data.title),actual:clean(data.actual),
      expected:data.expected && clean(data.expected),
      issueId:id,state:'OPEN',createdAt:now,updatedAt:now,history:[]
    };
    this.store.put('issue',id,issue);
    return issue;
  }

  list(input:Extract<z.infer<typeof issueCommand>,{kind:'list'}>){
    return this.store.issues<StoredIssue>(input).map(readIssue).filter(issue =>
      input.category ? issue.category === input.category : !!input.issueId || issue.category !== 'script'
    );
  }
  handle(input:z.infer<typeof issueCommand>) {
    if(input.kind==='list')return this.list(input);
    if(input.kind==='update'){
      const issue=readIssue(this.store.get<StoredIssue>('issue',input.issueId));
      issue.updatedAt=new Date().toISOString();
      issue.state=input.state ?? issue.state;
      if (input.category) issue.category=input.category;
      issue.history.push({at:issue.updatedAt,state:issue.state,category:issue.category,note:clean(input.note)});
      this.store.put('issue',issue.issueId,issue);
      return issue;
    }
    const {kind,...finding}=input;
    if(!input.runId) return this.create(finding);
    const dynamic=this.store.find<DynamicRunSummary>('drun',input.runId);
    const run=dynamic ?? this.store.get<Batch>('run',input.runId);
    const cases='plan' in run ? run.plan.cases : run.results;
    if(input.caseId && !cases.some(c=>c.id===input.caseId)) throw new Blocked('本批次没有该用例');
    const dir='plan' in run ? folder(run) : run.reportDir;
    return this.create({...finding,batch:run.batch,report:path.join(dir,'index.html')});
  }

  private capture(result:CaseResult|DynamicCaseResult, runId:string, batch:string, dir:string, role?:string, actions?:string[]) {
    const outcome=result.status;
    if(result.issueId || outcome==='PASSED' || outcome==='SKIPPED') return;
    result.issueId=this.create({
      title:result.title,actual:result.message || outcome,outcome,caseId:result.id,runId,batch,
      role,actions,step:'step' in result ? result.step : result.failedStep,
      diagnostic:'diagnostic' in result?result.diagnostic:undefined,
      defectCategory:'defect' in result ? result.defect?.category : undefined,
      report:path.join(dir,'index.html'),
      screenshot:result.screenshot && path.join(dir,result.screenshot)
    }).issueId;
  }

  recordBatch(run:Batch) {
    const dir=folder(run);
    for(const result of run.results) {
      const test=run.plan.cases.find(c=>c.id===result.id);
      const role = result.status==='UNVERIFIED' ? run.pending?.role ?? test?.role : test?.role;
      this.capture(result,run.id,run.batch,dir,role,test?.actions);
    }
    if(run.status==='BLOCKED' && !run.issueId &&
       !run.results.some(r=>r.status==='BLOCKED'||r.status==='UNVERIFIED')){
      run.issueId=this.create({
        title:run.plan.suite+' 批次阻塞',actual:run.message || '执行器未进入用例',
        outcome:'BLOCKED',runId:run.id,batch:run.batch,report:path.join(dir,'index.html'),diagnostic:run.diagnostic
      }).issueId;
    }
  }

  recordDynamic(run:DynamicRunSummary) {
    for(const result of run.results) {
      this.capture(result,run.runId,run.batch,run.reportDir,result.role,result.actions);
    }
  }

  attachDiagnostic(issueId:string,diagnostic:NonNullable<Finding['diagnostic']>){
    const issue=readIssue(this.store.get<StoredIssue>('issue',issueId));
    if(issue.diagnostic?.path===diagnostic.path)return;
    issue.diagnostic=diagnostic;
    this.store.put('issue',issueId,issue);
  }

  recordAcceptance(data:Pick<Finding,'title'|'actual'|'expected'|'runId'|'caseId'|'role'|'actions'|'outcome'|'report'|'category'>) {
    return this.create(data).issueId;
  }
}
