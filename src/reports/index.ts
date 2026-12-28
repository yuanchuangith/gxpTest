import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import type { Batch,CaseResult } from '../engine/model.js';
import { home } from '../config.js';
export const folder=(b:Batch)=>path.join(home,'reports',b.config.environment,b.id);
export function brief(b:Batch){
  const results=b.plan.cases.map((c,i):Omit<CaseResult,'status'>&{status:CaseResult['status']|'PENDING'}=>b.results.find(r=>r.id===c.id)??{
    id:c.id,title:c.title,step:i===b.caseIndex?b.stepIndex:0,durationMs:0,status:'PENDING',message:'尚未执行'});
  const totals=Object.fromEntries(['PASSED','FAILED','BLOCKED','UNVERIFIED','SKIPPED','PENDING']
    .map(k=>[k,results.filter(r=>r.status===k).length]));
  const seed=b.seedParameters??b.smoke?.seed;
  const parameterEvidence=[...b.plan.parameterEvidence??[],...seed?.parameterEvidence??[]];
  const warnings=[...new Set([...b.plan.warnings??[],...seed?.warnings??[]])];
  return {runId:b.id,status:b.status,batch:b.batch,environment:b.config.environment,issueId:b.issueId,
    draftTests:b.plan.draftTests,omittedDraftChecks:b.plan.omittedDraftChecks,
    ...(parameterEvidence.length?{parameterEvidence}:{}),...(warnings.length?{warnings}:{}),
    host:b.host,executionMode:b.executionMode,scenario:b.scenario,phase:b.phase,eventSeq:b.eventSeq,metrics:b.metrics,evidence:b.evidence,
    current:b.plan.cases[b.caseIndex]?.id,step:b.stepIndex+1,total:results.length,
    updated:b.updatedAt,totals,passed:b.status==='FINISHED'&&totals.PASSED===results.length,
    message:b.message,pending:b.pending?.label,smoke:b.smoke,results,lane:b.lane,diagnostic:b.diagnostic};
}
function esc(s:string|number){
  return String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('"','&quot;').replaceAll("'",'&#39;');
}
export function report(b:Batch) {
  const data=brief(b),dir=folder(b);
  mkdirSync(dir,{recursive:true});
  const seed=b.smoke?.seed;
  const preconditions=seed?`<details open><summary>前置数据 · ${seed.status==='READY'?'已核实':seed.status==='BLOCKED'?'阻塞':'核对中'}</summary>
    <div>复用：${esc(seed.reused.join('、')||'无')} · 新建：${esc(seed.created.join('、')||'无')} · 签名 ${seed.auditCount} 次</div>
    <div>查库 ${seed.timings.probeMs} ms · 造数 ${seed.timings.seedMs} ms · 复核 ${seed.timings.verifyMs} ms</div>
    ${(seed.batches??[]).map(r=>'<div>'+esc(r.caseId+' · '+r.batch+(r.recordId?' · '+r.recordId:''))+'</div>').join('')}
    ${seed.blocked?'<p>'+esc(seed.blocked.nodeId+'：'+seed.blocked.reason)+
      (seed.blocked.screenshot?' <a href="'+esc(path.relative(dir,seed.blocked.screenshot).split(path.sep).join('/'))+'">查看阻塞截图</a>':'')+'</p>':''}
    </details>`:'';
  const details=data.results.map(r=>{
    const c=b.plan.cases.find(c=>c.id===r.id)!;
    return {...r,actions:c.actions,sources:c.sources,requirements:c.requirementIds,
      lastStep:c.steps[Math.max(0,r.step-1)]?.action};
  });
  const records=Object.fromEntries(Object.entries(b.vars).filter(([k])=>
    !Object.hasOwn(b.config.vars,k)&&/(?:id|instance|code|version)$/i.test(k)));
  const json=path.join(dir,'report.json'),html=path.join(dir,'index.html');
  const choices=b.choices?.map(row=>{
    const end=row.picture.replace(/\.png$/i,'')+'-end.png';
    return {...row,endPicture:existsSync(path.join(dir,end))?end:undefined};
  });
  writeFileSync(json,JSON.stringify({...data,results:details,records,planId:b.plan.id,
    published:b.publication,events:b.events,processedTasks:b.tasks,task:b.task,rejections:b.rejections,choices,
    receipts:b.receipts,switchStates:b.switchStates},null,2));
  const diagnostic=(ref:Batch['diagnostic'])=>ref?'<p>'+esc(ref.summary)+' · '+
    (ref.path?'<a href="'+esc(path.relative(dir,ref.path).split(path.sep).join('/'))+'">查看诊断</a>':'诊断目录不可用')+'</p>':'';
  const rows=details.map(r=>`<article><header><b class="${r.status}">${r.status}</b>
    <span>${esc(r.id)}　${esc(r.title)}</span><small>${r.durationMs} ms</small></header>
    <p>${r.issueId?'问题 '+esc(r.issueId)+' · ':''}${esc(r.message??'')} ${r.screenshot?'<a href="'+esc(r.screenshot)+'">查看截图</a>':''}</p>
    ${diagnostic(r.diagnostic)}
    <details><summary>执行记录 · ${esc(r.actions.join(' / '))}</summary>
    ${b.events.filter(e=>e.caseId===r.id).map(e=>'<div>'+esc(e.role+' · '+e.name+' · '+e.outcome+' · '+e.ms+' ms')+'</div>').join('')}
    </details></article>`).join('');
  writeFileSync(html,`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';img-src 'self'">
  <title>${esc(b.batch)} · CpmTest</title>
  <style>body{font:16px/1.6 system-ui,sans-serif;max-width:940px;margin:44px auto;padding:0 24px;color:#142b42}
  h1{font-size:30px;margin:10px 0}small,details,p{color:#4b6076}article{border-top:1px solid #d6dfe7;padding:20px 0}
  header{display:flex;align-items:baseline;gap:16px;flex-wrap:wrap}span{font-weight:600;flex:1;min-width:230px}
  b{font:700 14px monospace;width:90px;color:#566679}.PASSED{color:#047653}.FAILED{color:#bb2c36}
  .BLOCKED,.UNVERIFIED{color:#995203}a{color:#1559a6}p:empty{display:none}summary{cursor:pointer}
  section{padding:16px 0;font-weight:600}details{font-size:14px;overflow-wrap:anywhere}</style>
  <body><small>CPMTEST　/　${esc(data.environment)}　/　${esc(data.batch)}</small>
  <h1>${esc(b.plan.suite)} · ${data.passed?'本次范围通过':esc(data.status)}</h1>
  ${data.omittedDraftChecks?.length?'<details open><summary>未要求草稿专项，以下断言未执行</summary>'+
    data.omittedDraftChecks.map(item=>'<div>'+esc(item)+'</div>').join('')+'</details>':''}
  <p>${b.issueId?'问题 '+esc(b.issueId)+' · ':''}${esc(b.message??'')}　<a href="report.json">查看明细 JSON</a></p>
  <section>通过 ${data.totals.PASSED}　失败 ${data.totals.FAILED}　阻塞 ${data.totals.BLOCKED}　未验证 ${data.totals.UNVERIFIED}　跳过 ${data.totals.SKIPPED}　待执行 ${data.totals.PENDING}</section>
  ${b.lane?'<p>泳道 '+esc(b.lane)+'</p>':''}
  ${data.diagnostic&&!details.some(r=>r.diagnostic?.path===data.diagnostic?.path)?diagnostic(data.diagnostic):''}
  ${preconditions}
  ${data.parameterEvidence?.length?`<details open><summary>本机构测试参数</summary>
    ${data.parameterEvidence.map(p=>'<div>'+esc(p.name+'：'+p.label+'（原码 '+p.code+
      (p.value===p.code?'':'，ID '+p.value)+'） · '+p.reason)+'</div>').join('')}</details>`:''}
  ${data.warnings?.length?`<details open><summary>执行提示</summary>
    ${data.warnings.map(w=>'<div>'+esc(w)+'</div>').join('')}</details>`:''}
  <details><summary>性能统计</summary>${Object.entries(b.metrics??{}).map(([name,ms])=>'<div>'+esc(name)+' · '+ms+' ms</div>').join('')}</details>
  <details><summary>核库结果</summary>${(b.evidence??[]).map(e=>'<div>'+esc(e.check)+' · '+(e.passed?'通过':'待核')+' · '+esc(JSON.stringify(e.values))+'</div>').join('')}</details>
  ${(choices??[]).map(r=>'<p>'+esc(r.caseId+' · '+r.component+' · '+r.values.map(v=>v.value+' '+v.label+(v.disabled?'（禁用）':'')).join('，'))+
    ' <a href="'+esc(r.picture)+'">查看选项截图</a>'+
    (r.endPicture?' · <a href="'+esc(r.endPicture)+'">查看尾项截图</a>':'')+'</p>').join('')}
  ${(b.rejections??[]).map(r=>'<p>'+esc(r.caseId+' · '+r.check+' · '+r.message)+' '+
    (r.picture?'<a href="'+esc(r.picture)+'">查看拦截截图</a>':'未取到截图')+'</p>').join('')}
  ${rows}</body></html>`);
  return {html,json,...data};
}
