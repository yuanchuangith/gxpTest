import type { Page, Request, Response } from 'playwright';

export interface NetworkRecord {
  at: string;
  ts: number;
  method: string;
  url: string;
  status: number;
  ok: boolean;
  durationMs: number;
  actionCode?: string;
  errorMessage?: string;
  responseSnippet?: string;
  responseJson?: unknown;
}

export interface ConsoleRecord {
  at: string;
  ts: number;
  kind: 'console.error' | 'pageerror';
  text: string;
}

export interface TelemetrySnapshot {
  failedRequests: NetworkRecord[];
  recentRequests: NetworkRecord[];
  consoleErrors: ConsoleRecord[];
  suspectActionCodes: string[];
}

const privateText=/(?:pass(?:word|wd|phrase)|\bpwd\b|authorization|api[-_]?key|token|session(?:id|key)|cookie|csrf|secret|bearer\s|credentials?|request\s*body|postData|密码|口令|密钥|验证码|凭据|\beyJ[\w-]+\.[\w-]+)/i;
const authPath=/(?:^|\/)(?:auth(?:entication)?|login|signin|oauth2?|captcha|verifycode|mfa|otp|token|refreshToken|users\/(?:current|getcurrentuserinfo))(?:\/|$)/i;

export function redact(text:string):string{
  const safe=text.replace(/(?:https?:\/\/[^/\s?#]+)/gi,'').replace(/[?#][^\s]*/g,'')
    .replace(/[\u0000-\u001f]+/g,' ').trim();
  if(privateText.test(safe)||/%[0-9a-f]{2}/i.test(safe))return '（敏感内容已隐藏）';
  return safe.slice(0,300);
}

/** No request bodies, URL credentials, fragments or query parameters in
 * diagnostic data. An action identifier is the only hint read from a payload. */
export function requestInfo(req:Request){
  if(!['xhr','fetch'].includes(req.resourceType()))return;
  let url:URL;
  try{url=new URL(req.url())}catch{return}
  if(!/^https?:$/.test(url.protocol)||authPath.test(url.pathname))return;
  const pathname=redact(url.pathname);
  const content=req.headers()['content-type']??'';
  const body=/multipart|octet-stream/i.test(content)?undefined:req.postData()??undefined;
  return {method:req.method(),url:url.origin+(pathname.startsWith('/')?pathname:'/hidden'),
    pathname,actionCode:extractActionCode(req.url(),body)};
}

type Evidence={json?:unknown;error?:string;actionCode?:string};
const responses=new WeakMap<Response,Promise<Evidence>>();

// The fail-fast watcher and the diagnostics buffer inspect the same response.
// Parse it once. An unreadable body is not a successful business receipt.
export function inspectResponse(res:Response):Promise<Evidence>{
  const known=responses.get(res);
  if(known)return known;
  const pending=readResponse(res);
  responses.set(res,pending);
  return pending;
}

async function readResponse(res:Response):Promise<Evidence>{
  const status=res.status();
  const evidence:Evidence=status>=400?{error:'HTTP '+status}:{};
  try{
    const type=res.headers()['content-type']??'';
    if(!/json|text/i.test(type))return evidence;
    const text=await res.text();
    evidence.actionCode=extractActionCode(text);
    if(!/json/i.test(type)&&!/^\s*\{/.test(text)){
      if(evidence.error&&/Unsafe\s+referer\s+of\s+requests/i.test(text))evidence.error='Unsafe referer of requests';
      return evidence;
    }
    const parsed=JSON.parse(text,(key,value)=>privateText.test(key)?undefined:value);
    evidence.json=parsed;
    if(!parsed||typeof parsed!=='object')return evidence;
    const code=parsed.code??parsed.status??parsed.Code;
    const success=parsed.success??parsed.isSuccess??parsed.ok??parsed.Success;
    const message=parsed.message??parsed.msg??parsed.Message??parsed.error??parsed.ExceptionMessage;
    if(evidence.error||success===false||parsed.error===true||Number(code)>=400||/^(failed|error|failure)$/i.test(code)){
      evidence.error=typeof message==='string'&&message.trim()?redact(message):evidence.error??'业务接口明确返回失败';
    }
  }catch{/* Redirected, malformed and interrupted replies provide no receipt. */}
  return evidence;
}

const ACTION_PATTERNS = [
  /\baction(?:Code|_code|Id)?["'=:/\s]+([A-Za-z0-9]{6,16})\b/i,
  /\/api\/[^?#]*?(?:Action|Execute|Run)\/([A-Za-z0-9]{6,16})\b/i,
  /\bdesignCode["'=:\s]+([A-Za-z0-9]{6,16})\b/i
];

export function extractActionCode(url: string, body?: string): string | undefined {
  for (const pattern of ACTION_PATTERNS) {
    const m1 = pattern.exec(url);
    if (m1?.[1]) return m1[1];
    if (body) {
      const m2 = pattern.exec(body);
      if (m2?.[1]) return m2[1];
    }
  }
  return undefined;
}

export function extractJsonPath(data: unknown, dotPath: string): string | undefined {
  if (data == null || typeof data !== 'object') return undefined;
  let cur: unknown = data;
  for (const part of dotPath.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else {
      cur = (cur as Record<string, unknown>)[part];
    }
  }
  if (cur == null) return undefined;
  return typeof cur === 'object' ? JSON.stringify(cur) : String(cur);
}

type Timing=NonNullable<ReturnType<typeof requestInfo>>&{
  start:number;durationMs?:number;status:number|'failed'|'pending';
};

export class PageTelemetry {
  private readonly requests: (NetworkRecord & {requestTime?:number;requestAction?:string})[] = [];
  private readonly errors: ConsoleRecord[] = [];
  private readonly started=new WeakMap<Request,Timing>();
  private readonly timeline:Timing[]=[];
  private readonly maxRequests = 80;
  private readonly maxErrors = 40;

  attach(page: Page, authenticating:()=>boolean=()=>false) {
    page.on('request', req => {
      if(authenticating())return;
      const info=requestInfo(req);
      if(!info)return;
      const timing:Timing={...info,start:Date.now(),status:'pending'};
      this.started.set(req,timing);
      this.timeline.push(timing);
      if(this.timeline.length>this.maxRequests)this.timeline.shift();
    });

    page.on('requestfailed',req=>{
      const item=this.started.get(req);
      if(!item)return;
      item.status='failed';
      item.durationMs=Date.now()-item.start;
      // A disconnect does not establish whether the server committed.
      this.started.delete(req);
    });

    page.on('response',async res=>{
      const req=res.request(),item=this.started.get(req);
      if(!item)return;
      if(authenticating()){
        const index=this.timeline.indexOf(item);
        if(index>=0)this.timeline.splice(index,1);
        this.started.delete(req);
        return;
      }
      const status=res.status();
      // A failing endpoint may never finish its response body. Its status
      // must be visible to a watchdog as soon as the headers arrive.
      if(status>=400){
        item.status=status;
        item.durationMs=Date.now()-item.start;
      }
      const evidence=await inspectResponse(res);
      if(!this.started.delete(req))return;
      const now=Date.now();
      item.durationMs=Math.max(0,now-item.start);
      item.status=evidence.error&&status<400?'failed':status;
      if(authenticating())return;
      const ok=status>=200&&status<400&&!evidence.error;
      this.requests.push({
        requestTime:item.start,requestAction:item.actionCode,at:new Date(now).toISOString(),ts:now,
        method:item.method,url:item.url,status,ok,durationMs:item.durationMs,
        actionCode:item.actionCode??evidence.actionCode,errorMessage:evidence.error,
        responseJson:evidence.json
      });
      if(this.requests.length>this.maxRequests)this.requests.shift();
    });

    page.on('console', msg => {
      if (authenticating()||msg.type() !== 'error') return;
      this.errors.push({
        at: new Date().toISOString(),
        ts: Date.now(),
        kind: 'console.error',
        text: redact(msg.text())
      });
      if (this.errors.length > this.maxErrors) this.errors.shift();
    });

    page.on('pageerror', err => {
      if(authenticating())return;
      this.errors.push({
        at: new Date().toISOString(),
        ts: Date.now(),
        kind: 'pageerror',
        text: redact(err.stack || err.message || String(err))
      });
      if (this.errors.length > this.maxErrors) this.errors.shift();
    });
  }

  diagnostics(){
    const now=Date.now();
    const pending=this.timeline.filter(r=>r.status==='pending');
    const completed=this.timeline.filter(r=>r.status!=='pending');
    const requests=[...completed,...pending].slice(-10).map(({method,pathname,status,durationMs,start,actionCode})=>
      ({method,pathname,status,durationMs:durationMs??Math.max(0,now-start),actionCode}));
    return {requests,consoleErrors:this.errors.slice(-10).map(e=>({...e}))};
  }

  // Diagnostics can infer a suspect from a response body. Execution evidence
  // must instead identify the outgoing request and when it actually began.
  requestFacts(sinceTs:number,origins:string[]){
    return this.requests.filter(r=>r.requestTime!==undefined&&r.requestTime>=sinceTs&&
      origins.includes(new URL(r.url).origin)).map(({at,method,status,ok,durationMs,requestAction})=>
        ({at,method,status,ok,durationMs,actionCode:requestAction}));
  }

  latestMatching(urlPattern: string, sinceTs = 0): NetworkRecord | undefined {
    const matcher = new RegExp(urlPattern, 'i');
    for (let i = this.requests.length - 1; i >= 0; i--) {
      const rec = this.requests[i];
      if (rec.ts >= sinceTs && matcher.test(rec.url)) return rec;
    }
    return undefined;
  }

  snapshot(sinceTs = 0): TelemetrySnapshot {
    const recentRequests = this.requests
      .filter(r => r.ts >= sinceTs)
      .slice(-15)
      .map(({ responseJson: _drop, responseSnippet, requestTime, requestAction, ...rest }) =>
        rest.ok ? rest : { ...rest, responseSnippet }
      );
    const failedRequests = recentRequests.filter(r => !r.ok);
    const consoleErrors = this.errors.filter(e => e.ts >= sinceTs).slice(-10);
    const codes = new Set<string>();
    for (const r of failedRequests) if (r.actionCode) codes.add(r.actionCode);
    for (const r of recentRequests.slice(-5)) if (r.actionCode) codes.add(r.actionCode);
    return {
      failedRequests,
      recentRequests,
      consoleErrors,
      suspectActionCodes: [...codes]
    };
  }
}
