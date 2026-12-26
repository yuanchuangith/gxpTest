import type { Page, Response } from 'playwright';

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

function redact(text: string): string {
  return text
    .replace(/(cookie|password|authorization|token|secret)\s*[:=]\s*["']?[^"',\s}]+/gi, '$1:[REDACTED]')
    .slice(0, 1200);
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

export class PageTelemetry {
  private readonly requests: (NetworkRecord & {requestTime?:number;requestAction?:string})[] = [];
  private readonly errors: ConsoleRecord[] = [];
  private readonly startedAt = new WeakMap<object, number>();
  private readonly maxRequests = 80;
  private readonly maxErrors = 40;

  attach(page: Page, authenticating:()=>boolean=()=>false) {
    page.on('request', req => {
      if (!authenticating()&&['xhr', 'fetch'].includes(req.resourceType())) {
        this.startedAt.set(req, Date.now());
      }
    });

    page.on('response', async (res: Response) => {
      const req = res.request();
      // Ignore calls started before the initial pin or during a re-login,
      // even if the identity is visible by the time their response arrives.
      const requestTime = this.startedAt.get(req);
      if(requestTime===undefined||authenticating())return;
      const durationMs = Math.max(0, Date.now() - requestTime);
      const status = res.status();
      const url = res.url().split('?')[0];
      let responseSnippet: string | undefined;
      let responseJson: unknown;
      let errorMessage: string | undefined;

      try {
        const contentType = res.headers()['content-type'] ?? '';
        if (contentType.includes('json') || contentType.includes('text')) {
          const text = await res.text();
          responseSnippet = redact(text);
          if (contentType.includes('json')) {
            try {
              const parsed = JSON.parse(text) as Record<string, unknown>;
              responseJson = parsed;
              const code = parsed.code ?? parsed.status ?? parsed.Code;
              const success = parsed.success ?? parsed.isSuccess ?? parsed.ok;
              const msg = parsed.message ?? parsed.msg ?? parsed.Message ?? parsed.error ?? parsed.ExceptionMessage;
              if (status >= 400 || success === false || (typeof code === 'number' && code >= 400)) {
                errorMessage = typeof msg === 'string' ? redact(msg) : `HTTP ${status}`;
              }
            } catch { /* ignore invalid JSON */ }
          } else if (status >= 400) {
            errorMessage = responseSnippet.slice(0, 300);
          }
        }
      } catch { /* response body may be unavailable on redirect/abort */ }

      const reqBody = req.postData() ?? '';
      const requestAction = extractActionCode(req.url()) ?? extractActionCode(reqBody);
      const actionCode = requestAction ?? extractActionCode(responseSnippet ?? '');
      const ok = status >= 200 && status < 400 && !errorMessage;

      this.requests.push({
        requestTime,requestAction,
        at: new Date().toISOString(),
        ts: Date.now(),
        method: req.method(),
        url,
        status,
        ok,
        durationMs,
        actionCode,
        errorMessage,
        responseSnippet,
        responseJson
      });
      if (this.requests.length > this.maxRequests) this.requests.shift();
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
