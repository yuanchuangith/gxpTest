import type { Progress } from './progress.js';
import { snapshot, summaryScript, summaryStyles, viewer, viewerScript, viewerStyles } from './live-panel.js';

export function dashboard(saved?:Progress){
  const state=snapshot(saved);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>GXP 验收进度</title>
<style>
:root{--ink:#162f37;--thin:#e1e9e8;--muted:#566e74;--teal:#007568;--pale:#e4f4f0}
*{box-sizing:border-box}body{margin:0;background:#f3f6f6;color:var(--ink);font:15px/1.55 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main,.bar{max-width:1140px;margin:auto;padding:0 38px}header{background:#fff;border-bottom:1px solid var(--thin)}
.bar,header strong,.flex,.tabs,.stat,.entry,.label{display:flex;align-items:center;gap:12px}
.bar{height:68px;justify-content:space-between}.brand{width:30px;height:30px;color:white;background:var(--teal);border-radius:9px;padding:5px}
strong{font-weight:650}.bar strong{font-size:17px}small,.meta,.label,.time{font-size:14px;color:var(--muted)}
header small{display:flex;align-items:center;gap:8px}.dot{width:8px;height:8px;border-radius:50%;background:#98a7aa}
.live{background:#0e9780;box-shadow:0 0 0 4px #dbf5ef}main{padding-bottom:55px}
.flex{justify-content:space-between}.head{margin:39px 0 24px}h1,h2,p{margin:0}h1{font-size:30px;letter-spacing:-.8px;line-height:1.3}
h2{font-size:19px;font-weight:650}.meta{margin-top:6px}.clock{text-align:right}.clock b{display:block;font:600 24px/1.3 Consolas,monospace}
.summary,.panel{border:1px solid var(--thin);background:#fff;border-radius:15px;box-shadow:0 3px 6px #17483d03}
.summary{padding:25px 28px 19px}.state{background:var(--pale);color:var(--teal);padding:4px 10px;border-radius:7px;white-space:nowrap;font-size:14px;font-weight:650}
.track{height:9px;border-radius:6px;background:#e7efee;margin:17px 0 21px;overflow:hidden}
#fill{background:#078371;height:100%;border-radius:6px;transition:width .2s}.counts{display:grid;grid-template-columns:repeat(6,1fr)}
.stat{padding:0 19px;justify-content:space-between;border-right:1px solid var(--thin);color:var(--muted);font-size:14px}.stat:first-child{padding-left:0}.stat:last-child{padding-right:0;border:0}
.stat b{font-size:22px;color:var(--ink)}b.good,.good{color:var(--teal)}b.bad,.bad{color:#b13731}b.warn,.warn{color:#986009}
.grid{display:grid;grid-template-columns:minmax(0,1fr) 315px;gap:22px;align-items:start;margin-top:22px}
aside{padding:22px 23px}aside .focus{padding:17px 0;border-bottom:1px solid var(--thin);margin-bottom:15px}
aside .focus strong{font-size:17px;display:block;margin:3px 0}.code{font:600 14px/1.5 Consolas,monospace;color:var(--teal)}
aside small{display:block;margin:10px 0 2px}.tabs{padding:0 22px;gap:25px;overflow:auto;border-bottom:1px solid var(--thin)}
button{font:inherit;cursor:pointer;border:none;border-bottom:3px solid transparent;background:none;white-space:nowrap;padding:18px 0 14px;color:var(--muted)}
button[aria-selected=true]{border-bottom-color:var(--teal);font-weight:650;color:var(--teal)}button:hover{color:var(--ink)}
#rows{padding:5px 23px 12px;max-height:530px;overflow:auto}.entry{padding:14px 0;border-bottom:1px solid #edf1f1}
.entry:last-child{border:0}.entry span:nth-child(2){flex:1;overflow-wrap:anywhere}.time{font-family:Consolas,monospace}
.entry b{font-size:14px;font-weight:550}.empty{color:var(--muted);text-align:center;margin:54px 0}.note{margin:18px 1px;color:var(--muted);font-size:13px}
@media(max-width:840px){main,.bar{padding:0 18px}.grid{grid-template-columns:minmax(0,1fr)}.panel{min-width:0}aside{grid-row:1}.stat{padding:0 10px}.tabs{gap:18px}.head{margin:26px 0 18px}}
@media(max-width:620px){.summary{padding:17px}.counts{grid-template-columns:repeat(3,1fr);row-gap:11px}.stat:nth-child(3){border:0;padding-right:0}.stat:nth-child(4){padding-left:0}
.stat b{font-size:18px}.bar{height:58px}.bar strong{font-size:15px}.head{align-items:start}h1{font-size:23px}.clock b{font-size:17px}.label{align-items:start;flex-direction:column;gap:4px}
h2{font-size:16px}.entry{gap:8px;font-size:14px}.entry small,.time{font-size:12px}.tabs{padding:0 15px}#rows{padding:4px 15px}.grid{gap:15px;margin-top:15px}aside{padding:15px 17px}}
${summaryStyles}
.parallel{margin-top:18px}
${saved?'':viewerStyles}
</style></head><body>
<header><div class="bar"><strong><svg class="brand" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h9M3 12h6M3 18h4M11 15l3 3 7-9"/></svg> GXP 验收进度</strong><small><i id="dot" class="dot"></i><span id="link">正在连接</span></small></div></header>
<main>
<div class="flex head"><div><h1 id="title">验收进度</h1><p class="meta" id="mode"></p></div><div class="clock"><small id="timelabel">已运行</small><b id="clock">00:00:00</b></div></div>
<section class="summary"><div class="flex"><div class="label"><span id="status" class="state">等待中</span><h2 id="phase"></h2></div><strong id="fraction"></strong></div>
<div class="track"><div id="fill" style="width:0"></div></div><div id="counts" class="counts"></div><div id="parallel" class="parallel" hidden></div></section>
${saved?'':viewer}
<div class="grid"><section class="panel"><nav class="tabs" role="tablist" aria-label="验收信息"></nav><div id="rows" role="tabpanel"></div></section>
<aside class="panel"><h2 id="caseLabel">当前用例</h2><div class="focus"><div class="code" id="case"></div><strong id="caseTitle"></strong><p id="object" class="meta"></p></div>
<small>最近更新</small><p id="updated"></p><small id="id-label"></small><div id="id" class="time"></div></aside></div>
<p id="note" class="note"></p></main>
<script>
${summaryScript}
${saved?'':viewerScript}
let data=${state},tab=0;
const $=id=>document.getElementById(id),text=(id,t)=>{$(id).textContent=t};
const el=(tag,t,cls='')=>{const n=document.createElement(tag);n.className=cls;n.textContent=t;return n};
const times=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const ms=t=>t==null?'':t<1000?t+' ms':(t/1000).toFixed(1)+' s';
const labels={PASSED:'通过',FAILED:'失败',BLOCKED:'阻塞',UNVERIFIED:'未验证',SKIPPED:'跳过',PENDING:'待执行'};
const status={PLANNED:'待启动',NEEDS_BATCH:'等待操作组',NEEDS_NATIVE:'等待原生观察',AWAITING_CONFIRMATION:'待核准',RUNNING:'执行中',PAUSING:'暂停中',PAUSED:'已暂停',STOPPING:'停止中',STOPPED:'已停止',FINISHED:'已结束',BLOCKED:'已阻塞',OBSERVING:'原生观察'};
const fields={objectRows:'对象',inputRows:'输入行',distributionRows:'落账',tasks:'任务',copies:'份数',detailRows:'明细',savedRows:'已保存'};
const checks={reissueInput:'补发输入行',reissueSettlement:'补发落账和任务',recordApplyDetails:'三态明细与正文',recordApplyPages:'页数和打印配置',workflowReceipt:'流程回执'};
const metrics={lookMs:'Look 核验',browserMs:'浏览器操作',elapsedMs:'批次总耗时',manualMs:'等待本人确认',waitMs:'页面与流程等待',formMs:'表单准备'};
function tick(){
  if(!data)return;
  if(data.planId)return text('clock',times(data.started));
  const running=['AWAITING_CONFIRMATION','RUNNING','OBSERVING','PAUSING','STOPPING'].includes(data.status);
  const seconds=Math.max(0,Math.floor(((running?Date.now():Date.parse(data.updated))-Date.parse(data.started))/1000));
  text('clock',[Math.floor(seconds/3600),Math.floor(seconds%3600/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':'));
}
function rows(){
  const box=$('rows');box.replaceChildren();
  const add=(a,b,c,d='',color='')=>{
    const r=el('div','','entry');r.append(el('span',a,'time'),el('span',b),el('small',c),el('b',d,color));box.append(r);
  };
  if(tab===0)for(const r of [...data.lines].reverse())add(times(r.at),r.name,ms(r.ms),r.ok?'完成':'待核',r.ok?'good':'warn');
  if(tab===1)for(const c of data.cases){
    add(c.id,c.title,c.total?c.step+' / '+c.total:'',labels[c.status]);
    if(c.lane)box.lastChild.firstChild.prepend(el('span',c.lane,'lane'));
  }
  if(tab===2)for(const r of [...data.evidence].reverse())add(times(r.at),checks[r.check]||r.check,Object.entries(r.values).map(([k,v])=>(fields[k]||k)+' '+v).join(' · '),r.passed?'通过':'待核',r.passed?'good':'warn');
  if(tab===3)for(const r of data.issues){
    const row=data.cases.find(c=>c.id===r.caseId);
    add(r.caseId,r.index||row?.title||labels[r.status]||r.status,r.picture?'报告内有截图':'',labels[r.status]||r.status,'warn');
    const d=r.diagnostic||row?.diagnostic;
    if(!d)continue;
    const detail=el('div','','diagnosis');
    detail.append(el('b',(d.kind==='hang'?'卡死诊断':'错误诊断')+' · '+times(d.at)),el('p',d.summary),el('code',d.path));
    box.append(detail);
  }
  if(tab===4){
    for(const [k,v] of parallelValues(data,ms))add('',parallelLabels[k],v);
    for(const [k,v] of Object.entries(data.metrics))if(!parallelLabels[k])add('',metrics[k]||k.replace(/^phase:/,''),ms(v));
  }
  if(!box.children.length)box.append(el('p',['等待首个操作回执','暂无用例','尚无核库结果','暂无异常','尚无计时数据'][tab],'empty'));
}
['执行记录','用例明细','核库结果','异常证据','性能统计'].forEach((name,i)=>{
  const b=el('button',name);b.setAttribute('role','tab');b.setAttribute('aria-selected',String(!i));
  b.setAttribute('aria-label',name);
  const fit=()=>{b.textContent=innerWidth<620?['记录','用例','核库','异常','性能'][i]:name};
  fit();window.addEventListener('resize',fit);
  b.onclick=()=>{tab=i;document.querySelectorAll('.tabs button').forEach(n=>n.setAttribute('aria-selected',String(n===b)));if(data)rows()};
  document.querySelector('nav').append(b);
});
function draw(){
  ${saved?'':'updateViewer(data);'}
  const p=data,active=p.cases.find(c=>c.id===p.current)||p.cases.at(p.planId?0:-1);
  const native=p.mode==='native'||p.status==='NEEDS_NATIVE';
  text('title',p.title);text('phase',p.phase);text('status',status[p.status]||p.status);
  text('mode',[({codex:'Codex',antigravity:'Antigravity',cli:'CLI'}[p.host]||p.host),
    native?'原生浏览器 · 观察记录':'专用 Playwright',p.routeReason].filter(Boolean).join(' · '));
  parallelSummary(p,ms);
  text('case',[active?.lane,active?.id].filter(Boolean).join(' · '));text('caseTitle',active?.title||'');text('object',p.object);text('updated',times(p.updated));text('id',p.id.slice(0,8));
  text('id-label',p.planId?'计划标识':native?'观察标识':'批次标识');
  text('caseLabel',p.planId?'首个用例':p.status==='FINISHED'?'最后用例':'当前用例');
  text('timelabel',p.planId?'计划生成于':p.status==='AWAITING_CONFIRMATION'?'等待核准':native?'观察时长':'已运行');
  const single=!native&&p.cases.length===1,done=single?Math.min(active.step,active.total):p.cases.length-(p.counts.PENDING||0),total=single?active.total:p.cases.length;
  if(!$('fill').dataset.started){$('fill').style.transition='none';$('fill').dataset.started='1'}else $('fill').style.transition='';
  text('fraction',done+' / '+total+(single?' 步':' 项'));$('fill').style.width=(100*done/Math.max(1,total))+'%';
  $('counts').replaceChildren(...Object.entries(labels).map(([s,t])=>{
    const n=el('div','','stat');n.append(el('span',t),el('b',p.counts[s]||0,!p.counts[s]?'':s==='PASSED'?'good':s==='FAILED'?'bad':['BLOCKED','UNVERIFIED'].includes(s)?'warn':''));return n;
  }));
  text('note',native?'原生观察记录仅显示最近上报的业务节点，不代替自动执行回执。':'');
  tick();rows();
}
function connection(label,live){text('link',label);$('dot').className='dot'+(live?' live':'')}
if(data){draw();connection('本地报告',false)}
else{
  const stream=new EventSource(location.pathname+'/events');
  stream.onopen=()=>connection('已连接',true);
  stream.onerror=()=>{
    if(['FINISHED','STOPPED'].includes(data?.status)){stream.close();connection('任务已结束',false);return}
    connection(stream.readyState===EventSource.CLOSED?'已断开':'连接中断 · 正在重连',false);
  };
  stream.addEventListener('snapshot',e=>{data=JSON.parse(e.data);draw()});
  ${saved?'':'watchProgress(stream);'}
  stream.addEventListener('delta',e=>{
    const d=JSON.parse(e.data);
    if(!data||d.seq<=data.seq)return;
    d.lines=data.lines.concat(d.lines);d.evidence=data.evidence.concat(d.evidence);
    data=Object.assign(data,d);draw();
  });
  setInterval(tick,1000);
}
</script></body></html>`;
}
