import type { Progress } from './progress.js';
import { snapshot, summaryScript, summaryStyles, viewer, viewerScript, viewerStyles } from './live-panel.js';

const css = `
:root{--ink:#162f37;--sub:#526b70;--line:#dfe8e7;--light:#eff5f4;--teal:#006f62;--tint:#e4f4ef;--bad:#b23537;--warn:#8b5609}
*{box-sizing:border-box}body{margin:0;background:#f3f6f6;color:var(--ink);font:15px/1.55 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
body,button,input,select{font-family:system-ui,"Microsoft YaHei",sans-serif}h1,h2,h3,p,dl,dd{margin:0}
button,input,select{font:inherit;color:inherit}button{border:none;background:none;padding:0;cursor:pointer}button:hover,a:hover{color:var(--teal)}
a{color:var(--teal);text-decoration:none}button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible{outline:3px solid #ffb949;outline-offset:2px}
button:disabled{cursor:default;color:inherit}button{text-align:left}strong,b,h2,h3{font-weight:650}
header{background:white;border-bottom:1px solid var(--line)}.wrap{max-width:1290px;padding:0 38px;margin:auto}
header .wrap,.brand,.connection,.heading,.split,.row,.caption,.head,.numbers,.alert,.actions,.facts{display:flex;align-items:center;gap:12px}
header .wrap,.split,.heading,.caption{justify-content:space-between}header .wrap{min-height:63px}.brand{font-size:17px;font-weight:700}
.brand svg{background:var(--teal);padding:5px;width:29px;height:29px;border-radius:8px;color:white}
.muted,.meta,.connection,small,time{color:var(--sub);font-size:13px}.meta{font-size:14px}
.connection{gap:8px}.lamp,.dot{display:inline-block;width:8px;height:8px;flex:none;border-radius:50%;background:var(--color,#a8b9b9)}
.lamp.live{background:#0b947b;box-shadow:0 0 0 4px #e1f5ee}.lamp.warn{background:#d49325}
main.wrap{padding-bottom:56px}.heading{margin:28px 0 22px}.heading div{min-width:0}h1{font-size:28px;letter-spacing:-.6px;line-height:1.35;overflow-wrap:anywhere}
.heading p{margin-top:6px}.clock{text-align:right;white-space:nowrap}.clock b{display:block;font:600 23px/1.25 Consolas,monospace}
h2{font-size:17px}h3{font-size:15px}.panel{background:white;border-radius:15px;border:1px solid var(--line);box-shadow:0 3px 6px #17483d03;min-width:0}
.grid{display:grid;grid-template-columns:minmax(0,2.15fr) minmax(348px,1fr);gap:20px;align-items:start}
#top{align-items:stretch;margin-bottom:20px}.summary,.paper,.side,.now{padding:20px 23px}
#priorities{display:flex;align-items:stretch;margin:0 0 20px;padding:14px 0}
.priority-title{display:flex;flex-direction:column;justify-content:center;gap:5px;padding:0 22px}
.priority-counts{display:flex;gap:14px;font-size:14px;color:var(--sub);white-space:nowrap}
.priority-counts b{margin-left:5px;color:var(--warn)}
.priority-counts button:hover,.priority-counts [aria-pressed=true]{color:var(--teal);text-decoration:underline;text-underline-offset:4px}
.priority{flex:1;min-width:0;border-left:1px solid var(--line);padding:2px 18px;display:flex;flex-direction:column;gap:4px}
.priority:hover{background:#f7faf9}.priority .tag{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.priority .caption{width:100%;flex-wrap:nowrap;gap:8px}.priority .tag{color:var(--teal);font-size:13px}
.priority .impact{flex:none;color:var(--warn);font-size:13px;font-weight:600}
.priority .impact:after{content:' →';color:var(--teal)}
.priority .summary-text{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;width:100%;font-size:14px}
@media(max-width:970px){
  #priorities{flex-direction:column;padding:10px 15px;margin-bottom:12px}
  .priority-title{flex-flow:row wrap;align-items:center;justify-content:space-between;padding:0 0 7px;gap:4px 12px}
  .priority{flex:auto;border-left:none;border-top:1px solid var(--line);gap:2px;padding:7px 0}
  .priority:last-child{padding-bottom:0}
}
.summary,.paper{display:flex;flex-direction:column;justify-content:space-between;gap:14px}
.caption{line-height:1.4;flex-wrap:wrap}.caption b{font-size:21px}.caption span{color:var(--sub);font-size:14px}.caption b{color:var(--ink)}
.track{display:flex;background:#e7efee;gap:3px;height:10px;overflow:hidden;border-radius:7px}.track i{background:var(--color);min-width:3px;transition:flex .2s}
#counts{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px}
.count{display:flex;flex-direction:column;align-items:flex-start;gap:3px;white-space:nowrap;border-radius:8px;padding:4px 7px;margin:0 -7px}
.count span,.legend span{display:flex;align-items:center;gap:7px;color:var(--sub);font-size:14px}
.count b{font-size:23px;line-height:1.2}.count:hover,.legend:hover,.count[aria-pressed=true],.legend[aria-pressed=true]{background:var(--light)}
.numbers{gap:21px}.donut{width:96px;height:96px;border-radius:100%;display:grid;place-items:center;flex-shrink:0;background:var(--light)}
.hole{width:76px;height:76px;border-radius:100%;background:white;display:grid;place-content:center;text-align:center;line-height:1.15}
.hole b{font-size:23px;margin-bottom:3px}.hole small{font-size:12px}
#legend{flex:1;display:grid;grid-template-columns:1fr 1fr;gap:2px 16px}.legend{border-radius:5px;display:flex;justify-content:space-between;gap:5px;align-items:center;padding:3px 2px}
.legend span{font-size:13px}.legend b{font-size:14px}.alert{background:#fff6e6;border:1px solid #f1d9a6;color:#824e05;align-items:start;border-radius:12px;margin:0 0 17px;padding:13px 17px;flex-wrap:wrap;gap:5px 14px;overflow-wrap:anywhere}
.alert b{flex:none}.alert p{flex:1 1 300px}.alert.bad{color:#9a3029;background:#fff1ed;border-color:#f4d3c9}
.tabs{display:flex;align-items:center;gap:28px;padding:0 23px;border-bottom:1px solid var(--line);overflow:auto}
.tabs button{flex:none;color:var(--sub);font-weight:500;padding:16px 0 13px;border-bottom:3px solid transparent}
.tabs button[aria-selected=true]{border-color:var(--teal);color:var(--teal);font-weight:680}
.tabs b{font-size:12px;margin-left:6px;background:#eef3f3;padding:1px 6px;border-radius:10px;line-height:1}
.tabs .attention{color:var(--bad);background:#ffece8}.tabs button:hover{color:var(--ink)}
.filters{display:flex;gap:8px;align-items:center;padding:15px 22px;border-bottom:1px solid #edf1f1;flex-wrap:wrap}
.causes{display:flex;gap:5px 9px;padding:11px 18px 0;flex-wrap:wrap}
.causes button{font-size:14px;color:var(--sub);border-radius:6px;padding:5px 8px}
.causes button:hover{background:var(--light)}.causes [aria-pressed=true]{background:var(--tint);color:var(--teal);font-weight:650}
.causes b{margin-left:6px;font-variant-numeric:tabular-nums}
.run-details{border-top:1px solid #ffffff30;margin-top:14px;padding-top:10px;color:#d0f1e9;font-size:14px;line-height:1.75}
.detail .root{margin-top:8px}.note .reason{font-weight:600;color:var(--warn)}
.search{display:flex;gap:7px;align-items:center;min-width:135px;flex:1 1 145px;position:relative}
.search svg{position:absolute;left:11px;width:17px;height:17px;color:var(--sub)}input,select{border:1px solid #d8e2e1;border-radius:8px;padding:7px 9px;font-size:14px;background:#fff;min-width:0;height:37px}
select{cursor:pointer}input{padding-left:35px;width:100%}input::placeholder{color:#687e81}
.link{color:var(--teal);font-size:14px;font-weight:600;cursor:pointer}.link:hover{text-decoration:underline}
#results{max-height:680px;overflow:auto;scrollbar-width:thin;scrollbar-color:#c2d4d1 transparent}
#results:focus{outline:none}.entry{padding:0 22px;border-bottom:1px solid #edf1f1}.entry:last-child{border-bottom:none}
.branch{display:flex;width:100%;align-items:center;justify-content:space-between;padding:16px 0;gap:12px}
.branch .main,.row .main{flex:1;min-width:0;overflow-wrap:anywhere}.branch b{display:block;font-weight:600}
.entry:hover{background:#f7faf9}.entry.current{box-shadow:inset 3px 0 var(--teal);background:#f1f9f7}
.tag{display:inline-block;font:600 13px/1.5 Consolas,monospace;color:var(--teal);overflow-wrap:anywhere}
.note{display:flex;align-items:center;gap:6px 11px;flex-wrap:wrap;margin-top:3px;color:var(--sub);font-size:13px}
.pill{border-radius:7px;padding:3px 9px;background:var(--bg,#edf2f2);color:var(--fg,#50686e);font-size:13px;font-weight:600;white-space:nowrap}
.arrow{width:8px;height:8px;border:solid #829698;border-width:0 1.6px 1.6px 0;transform:rotate(-45deg);margin:0 3px}
[aria-expanded=true] .arrow{transform:rotate(45deg)}.detail{padding:0 0 16px;font-size:14px;color:var(--sub);overflow-wrap:anywhere}
.detail p+p{margin-top:6px}.detail .step{color:var(--teal)}.detail .actions{margin-top:9px}.detail button+button{margin-left:9px}
.empty{text-align:center;color:var(--sub);padding:48px 18px;line-height:2}.empty b{display:block;color:var(--ink);font-size:16px}
aside{display:flex;flex-direction:column;gap:16px;min-width:0}.now{background:#123f3d;color:#fff;border-color:#123f3d;overflow-wrap:anywhere}
.now .caption{margin-bottom:16px}.now small,.now .tag,.now .meta{color:#b8dfd7}.now h2{font-size:19px;margin:4px 0 5px}.now .link{color:#aff3df}
.now .pill{background:#f4fffc21;color:#ecfffa}.now p{font-size:14px}.now .next{padding-top:13px;margin-top:16px;border-top:1px solid #ffffff30}
.now .next small{display:block;margin-bottom:2px}.now button{margin-top:13px}.now .next button{margin:0 0 4px}.now .track{height:5px;background:#ffffff2a;margin-top:12px}
.side h2{margin:0 0 13px}.timeline{display:flex;flex-direction:column;gap:15px}
.event{display:grid;grid-template-columns:11px auto;gap:11px;position:relative}.event .dot{margin-top:7px;z-index:1}
.event:not(:last-child):before{content:"";position:absolute;top:19px;left:3.5px;bottom:-16px;width:1px;background:#dfe8e7}
.event p{font-size:14px;overflow-wrap:anywhere}.event .caption{margin-bottom:3px}.event button{font-size:13px}
.event time{white-space:nowrap}.row{align-items:flex-start;justify-content:space-between;border-bottom:1px solid var(--line);padding:15px 22px;overflow-wrap:anywhere}
.row:last-child{border-bottom:none}.actions{gap:8px 14px;flex-wrap:wrap}.facts{gap:6px 14px;flex-wrap:wrap;font-size:14px;color:var(--sub)}
.evidence{display:block;color:var(--sub);font:13px/1.6 Consolas,monospace;margin:7px 0;overflow-wrap:anywhere}.group{background:#f6f9f9;color:var(--sub);font-size:14px;padding:10px 22px}
.runtime{padding:16px 22px}.runtime .track{margin-top:8px;height:6px}.runtime+.runtime{padding-top:4px}
.usage{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:13px 18px;padding:14px 22px}
.usage dt{font-size:13px;color:var(--sub)}.usage dd{font-weight:650;font-size:17px;overflow-wrap:anywhere}.usage dd.muted{font-size:14px;font-weight:400}
.outcomes{display:flex;gap:5px 15px;flex-wrap:wrap;margin-top:6px;font-size:13px}.outcomes span{display:inline-flex;align-items:center;gap:6px}
.scope{display:grid;grid-template-columns:auto 1fr;gap:9px 12px;font-size:14px}.scope dt{color:var(--sub)}.scope dd{text-align:right;overflow-wrap:anywhere}
#toast{position:fixed;bottom:17px;left:50%;transform:translateX(-50%);background:#173d39;color:#fff;box-shadow:0 4px 10px #173d391f;border-radius:12px;padding:10px 18px;z-index:2}
[hidden]{display:none!important}
@media(max-width:1080px){.wrap{padding:0 22px}.grid{gap:15px;grid-template-columns:minmax(0,1fr) 332px}.numbers{gap:12px}
.summary,.paper,.side,.now{padding:17px}.tabs{gap:20px}.donut{width:86px;height:86px}.hole{width:67px;height:67px}.count span{font-size:13px}
#legend{gap:2px 9px}.filters,.entry,.tabs{padding-inline:16px}}
@media(max-width:890px){.grid{grid-template-columns:1fr}.paper{gap:12px}.numbers{gap:26px}#legend{grid-template-columns:repeat(3,1fr);gap:4px 20px}
aside{display:contents}.now{grid-row:1}.donut{width:74px;height:74px}.hole{width:58px;height:58px}.hole b{font-size:18px}
#top{margin-bottom:15px}.heading{margin:23px 0 18px}.heading h1{font-size:24px}#results{max-height:none}}
@media(max-width:560px){.wrap{padding:0 13px}header .wrap{min-height:54px}.brand{font-size:16px;gap:8px}.brand svg{width:26px;height:26px}
.heading{align-items:flex-start;gap:7px;margin:17px 2px}.heading h1{font-size:21px}.heading p{font-size:13px}.clock b{font-size:17px}
#updated{display:none}.summary,.paper,.now,.side{padding:15px}.grid{gap:12px}#top{margin-bottom:12px}
#counts{grid-template-columns:repeat(3,minmax(0,1fr));gap:5px 12px}.count{flex-direction:row;align-items:center;justify-content:space-between;gap:5px}
.count b{font-size:17px}.count span{gap:4px;font-size:13px}.count .dot{width:6px;height:6px}
#legend{grid-template-columns:repeat(2,minmax(0,1fr));gap:0 9px}.legend span{font-size:12px;gap:5px}.numbers{gap:16px}
.tabs{padding-inline:14px;gap:17px}.tabs button{font-size:14px}.tabs b{display:none}.filters{padding:12px;gap:7px}.search{flex:1 1 100%}
.filters select{flex:1 1 auto;font-size:13px;max-width:47%}.branch{padding:12px 0;gap:8px}.entry{padding-inline:13px}.row,.group,.runtime{padding-inline:14px}
.branch b{font-size:14px}.pill{font-size:12px;padding:3px 6px}.note{font-size:12px;gap:4px 7px}.now .caption{margin-bottom:9px}.now .next{margin-top:11px;padding-top:11px}
.side h2,.now h2,h2{font-size:16px}.detail{font-size:14px}.connection{font-size:12px}.alert{font-size:14px}.branch .tag{font-size:12px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important;scroll-behavior:auto!important}}
`;

type AppShell={head:string;tools:string;standby:string;script:string;fleet?:string};

/** Live pages use the same projection as the saved report. Never embed profile,
 * session or unfiltered diagnostic fields in a local snapshot. */
export function taskDashboard(saved?:Progress,app?:AppShell):string {
  const initial=snapshot(saved);
  return String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>GXP 验收看板</title><style>${css}${summaryStyles}${saved?'':viewerStyles}</style>${app?.head??''}</head>
<body><header><div class="wrap"><div class="brand">
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h9M3 12h6M3 18h4M11 15l3 3 7-9"/></svg>${app?.fleet?'GXP 测试控制台':'GXP 验收看板'}</div>
${app?.tools??''}
<div class="connection"><span id="updated"></span><i id="lamp" class="lamp"></i><span role="status" id="connection">正在连接</span></div></div></header>
${app?.standby??''}
<main class="wrap" id="detail"${app?' hidden':''}><div class="heading"><div><h1 id="title">清单验收</h1><p class="meta" id="meta"></p></div>
<div class="clock"><small id="timer">已用时间</small><b id="clock">00:00:00</b></div></div>
<div id="alerts" aria-live="polite"></div>
${app?.fleet?`<div id="focus-view">${viewer}${app.fleet}</div>`:app?viewer:''}
<div class="grid" id="top">
<section class="panel summary"><div class="caption"><h2 id="unit">本次分支</h2><span id="fraction"></span></div><div id="track" class="track"></div><div id="counts"></div><div id="parallel" class="parallel" hidden></div></section>
<section class="panel paper"><div class="caption"><h2>清单主项</h2><span id="baseline">含历史结论</span></div><div class="numbers">
<div class="donut" id="ring"><div class="hole"><b id="itemCount">—</b><small>主项</small></div></div><div id="legend"></div></div></section></div>
<section class="panel" id="priorities" aria-label="阻塞排查顺序" hidden></section>
${saved||app?'':viewer}
<div class="grid">
<section class="panel"><nav class="tabs" role="tablist" aria-label="验收内容"></nav>
<div id="causes" class="causes" role="group" aria-label="异常分类" hidden></div>
<div class="filters" id="filters">
<label class="search"><svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="8" r="6"/><path d="M12 12L18 18"/></svg>
<input id="search" type="search" placeholder="搜索编号、名称、原因" aria-label="搜索"></label>
<select id="line" aria-label="业务线"></select><select id="filter" aria-label="状态"></select><button id="reset" class="link" hidden>清除</button></div>
<div id="results" tabindex="-1" role="tabpanel"><div class="empty">正在读取任务进度…</div></div>
</section>
<aside><section class="panel now" id="current"></section>
<section class="panel side"><h2>最近动态</h2><div class="timeline" id="timeline"></div></section>
<section class="panel side"><h2>任务范围</h2><dl class="scope" id="scope"></dl></section></aside></div>
</main><div id="toast" role="status" hidden></div>
<script>
'use strict';
${summaryScript}
${saved?'':viewerScript}
let data=${initial}, tab='cases', openId='', itemFilter='', causeFilter='', upstreamFilter='', layerFilter='', toast;
const local=!!data;
const $=id=>document.getElementById(id),uid=id=>document.querySelector('[data-key="'+CSS.escape(id)+'"]');
function clean(value){
  return String(value??'').replace(/(?:\b(?:token|password|authorization|secret|cookie|identity|account)\b|密码|验证码|账号)\s*[:=：].*$/gim,'[已隐藏]')
    .replace(/[A-Za-z]:[\\/]Users[\\/][^\\/]+[\\/]/gi,'%USERPROFILE%\\');
}
function element(tag,value,cls=''){
  const el=document.createElement(tag);el.className=cls;el.textContent=clean(value);return el;
}
function put(id,value){$(id).textContent=clean(value)}
function button(label,cls,click){const el=element('button',label,cls);el.onclick=click;return el}
function message(value){
  put('toast',value);$('toast').hidden=false;clearTimeout(toast);toast=setTimeout(()=>$('toast').hidden=true,2400);
}
const stats=['PASSED','FAILED','BLOCKED','UNVERIFIED','SKIPPED','PENDING'];
const ledger=['通过','不符合','阻塞','证据不足','挂起','未测'];
const labels={PASSED:'通过',FAILED:'失败',BLOCKED:'阻塞',UNVERIFIED:'未验证',SKIPPED:'跳过',PENDING:'待执行'};
const colors=['#0b8b77','#d95350','#d18a23','#637bb7','#9eabb5','#dce5e5'];
const foreground=['#006c5d','#ac3536','#875105','#465e98','#576973','#50686e'];
const backgrounds=['#e1f4ed','#fff0ee','#fff2dc','#edf1fe','#ecf0f3','#edf2f2'];
const status={PLANNED:'待启动',RUNNING:'执行中',NEEDS_NATIVE:'原生操作中',NEEDS_BATCH:'等待操作组',PAUSING:'暂停中',PAUSED:'已暂停',STOPPING:'停止中',STOPPED:'已停止',FINISHED:'已结束',BLOCKED:'已阻塞',AWAITING_CONFIRMATION:'待核准',OBSERVING:'原生观察',FAILED:'失败'};
const mode={native:'原生操作',dedicated:'专用执行器',assisted:'本机 Playwright 批处理',report:'汇总'};
const lineNames={A:'样本与生效',B:'文件与修订',C:'QA 与退回',D:'历史文件',E:'记录与打印',F:'结果验收'};
const tabs={cases:'分支',items:'主项',log:'执行记录',issues:'异常',files:'证据',time:'耗时'};
const metricNames={lookMs:'Look 核验',browserMs:'浏览器操作',elapsedMs:'总耗时',manualMs:'等待确认',waitMs:'页面及流程等待',formMs:'表单准备',nativeMs:'原生操作',dedicatedMs:'专用执行器',deviceMs:'本机设备',planningMs:'生成计划',blockedMs:'阻塞等待'};
const modelUsage={modelMs:'模型耗时',modelCalls:'模型调用',inputTokens:'输入 Token',outputTokens:'输出 Token'};
const metricUnits={detailRows:'申请明细',savedRows:'已保存',objectRows:'对象',inputRows:'输入行',distributionRows:'落账',tasks:'任务',copies:'份数',rows:'命中行数'};
const owners=r=>[...new Set(r.itemIds?.length?r.itemIds:[r.itemId||r.id])];
const verdict=(r,id)=>r.byItem?.[id]??r.status;
const problem=s=>['FAILED','BLOCKED','UNVERIFIED'].includes(s);
let issuesByCase=new Map();
const diagnosis=r=>r.diagnostic||issuesByCase.get(r.id)?.diagnostic;
const exceptional=r=>problem(r.status)||owners(r).some(id=>problem(verdict(r,id)))||(!data.checklist&&!!diagnosis(r));
const causes=()=>data.checklist?.breakdown?.causes||[];
const roots=new Map(),downstream=new Map();
const rootOf=id=>roots.get(id);
const layers={rootBlockers:'根因阻塞',cascaded:'级联受阻'};
const milestones={notDispatched:'未派发',dispatched:'已派发，未记录业务步骤',executed:'已执行'};
const liveLane=r=>data.lanes?.find(l=>l.branchId===r.id);
const laneLabel=r=>liveLane(r)?.id||r.lane;
const hasBaseline=()=>data.status!=='FINISHED'&&data.checklist?.items.length>0&&data.checklist.items.every(i=>ledger.includes(i.baseline));
const historical=r=>hasBaseline()?r.baseline:r.status;
const at=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const duration=ms=>!Number.isFinite(ms)?'—':ms<1000?ms+' ms':ms<60000?(ms/1000).toFixed(1)+' 秒':Math.floor(ms/60000)+' 分 '+Math.floor(ms/1000%60)+' 秒';
const ticking=()=>!local&&['RUNNING','NEEDS_NATIVE','NEEDS_BATCH','PAUSING','STOPPING','OBSERVING'].includes(data.status);
function clock(){
  if(!data)return;
  const active=ticking();
  const seconds=Math.max(0,Math.floor(((active?Date.now():Date.parse(data.updated))-Date.parse(data.started))/1000))||0;
  put('clock',[Math.floor(seconds/3600),Math.floor(seconds/60%60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':'));
  put('timer',active?'已运行':'累计时长');
}
function pill(state,active=false) {
  const c=active?0:Math.max(0,stats.indexOf(state),ledger.indexOf(state));
  const el=element('span',active?'进行中':labels[state]||state,'pill');
  el.style.setProperty('--fg',foreground[c]);el.style.setProperty('--bg',backgrounds[c]);return el;
}
function dot(color){const d=element('i','','dot');d.style.setProperty('--color',color);return d}
function empty(title,hint){
  const box=element('div','','empty');box.append(element('b',title),element('span',hint||'','meta'));return box;
}
function priorities(){
  const analysis=data.checklist?.breakdown,box=$('priorities');
  box.replaceChildren();
  box.hidden=!analysis?.rootBlockers?.count&&!analysis?.cascaded?.count;
  if(box.hidden)return;
  const title=element('div','','priority-title'),numbers=element('div','','priority-counts');
  title.append(element('h2',analysis.topBlockers?.length?'优先排查':'阻塞情况'),numbers);
  for(const [key,label] of Object.entries(layers)){
    const group=analysis[key];
    if(!group?.count)continue;
    const selected=layerFilter===key;
    const b=button(label,'',()=>switchTab('issues','',true,selected?'':key));
    b.setAttribute('aria-pressed',String(selected));b.append(element('b',group.count));numbers.append(b);
  }
  box.append(title);
  for(const root of analysis.topBlockers||[]){
    const b=button('','priority',()=>go(root.id)),line=element('span','','caption');
    const impact=root.affected?'影响 '+root.affected+' 个下游分支':'独立阻塞';
    line.append(element('span',root.id,'tag'),element('span',impact,'impact'));
    const reason=root.label+' · '+root.reason;
    b.append(line,element('span',reason,'summary-text'));b.title=clean(reason);box.append(b);
  }
}
function summary(){
  parallelSummary(data,duration);
  priorities();
  const ledgerData=data.checklist, n=data.cases.length, done=n-(data.counts.PENDING||0);
  put('unit',ledgerData?'本次分支':'本次用例');
  $('top').classList.toggle('batch',!ledgerData);
  if(data.status==='PLANNED')$('fraction').replaceChildren('计划 ',element('b',n),ledgerData?' 个分支':' 个用例');
  else $('fraction').replaceChildren('已处理 ',element('b',done),' / '+n);
  $('track').replaceChildren();$('counts').replaceChildren();$('legend').replaceChildren();
  let offset=0;const slices=[];put('itemCount',ledgerData?.items.length);
  const baseline=hasBaseline();
  put('baseline',baseline?'导入基线':data.status==='FINISHED'?'当前结论':'含历史结论');
  for (const [i,state] of stats.entries()) {
    const n=data.counts[state]||0, item=ledger[i];
    const count=baseline?ledgerData.items.filter(r=>r.baseline===item).length:ledgerData?.totals[item]||0;
    if (n) {
      const segment=element('i');segment.style.flex=n;segment.style.setProperty('--color',colors[i]);segment.title=labels[state]+' '+n;$('track').append(segment);
    }
    if(count) {
      const end=offset+100*count/ledgerData.items.length;
      slices.push(colors[i]+' '+offset+'% '+end+'%');offset=end;
    }
    for(const [target,key,number,name] of [['cases',state,n,labels[state]],['items',item,count,item]]){
      if(target==='items'&&!ledgerData)continue;
      const selected=tab===target&&$('filter').value===key;
      const b=button('',target==='items'?'legend':'count',()=>switchTab(target,selected?'':key,true));
      b.setAttribute('aria-pressed',String(selected));
      const line=element('span');line.append(dot(colors[i]),name);
      b.append(line,element('b',number));$(target==='items'?'legend':'counts').append(b);
    }
  }
  $('ring').style.background=slices.length?'conic-gradient('+slices.join(',')+')':'';
}
function alertBox(title,label,warn){
  const box=element('div','','alert'+(warn?' bad':''));box.append(element('b',title),element('p',label));$('alerts').append(box);
}
function next(r){
  if(data.checklist?.pending && (!r || r.id===data.current))return '核对原操作回执，确认结果前不要重提。';
  if(r?.blockedBy)return downstream.has(r.id)?'先处理 '+downstream.get(r.id)+'，前置核实后再执行此分支。':'核对原任务的前置记录，确认阻塞来源。';
  if(r?.cause==='workflow')return '核对流程节点、审批结果和业务参数，补齐后重新规划。';
  if(r?.cause==='identity')return '核对专用账号、测试角色和当前处理人，不更改待办归属。';
  if(r?.cause==='sample')return '核对样本的机构、状态和业务键，按本次授权补齐前置。';
  if(r?.cause==='navigation')return '核对菜单路径、目标页面和按钮位置，确认入口恢复后再试。';
  if(r?.status==='FAILED')return '查看现场证据和问题记录，修复后复测此分支。';
  if(r?.status==='UNVERIFIED')return '核对原单与实际回执，补齐缺失证据。';
  if(r?.status==='BLOCKED')return '按阻塞原因补齐前置条件，再继续此分支。';
  if(r?.status==='SKIPPED')return '保留当前跳过状态，按清单前置决定后续处理。';
  if(data.status==='FINISHED')return data.cases.some(exceptional)?'查看待处理的异常及对应证据。':'查看已保存的执行证据。';
  if(data.status==='PAUSED'||data.status==='STOPPED')return '从任务记录核对断点和最后一条回执。';
  if(data.status==='PLANNED')return '已授权的清单直接启动，缺少前置的分支单独列出。';
  if(data.object)return data.object;
  return data.phase;
}
function sidebar(){
  const alerts=$('alerts');alerts.replaceChildren();
  const {pending,warning,summary}=data.checklist||{},unit=data.checklist?'分支':'用例';
  if(warning)alertBox('回写冲突',warning+'。先核对清单的外部更改，再处理待写入记录。',true);
  if(pending)alertBox('等待回执',pending+'。核对结果前不要重复执行。');
  const current=data.cases.find(r=>r.id===data.current);
  const priority=data.checklist?.breakdown?.topBlockers?.[0];
  const focus=current||data.cases.find(r=>r.status==='FAILED')||data.cases.find(r=>r.id===priority?.id)||data.cases.find(exceptional);
  const box=$('current');box.replaceChildren();
  const cap=element('div','','caption');
  cap.append(element('small',current?'当前'+unit:focus?'待处理'+unit:'任务状态'),element('span',status[data.status]||data.status,'pill'));
  box.append(cap);
  if(focus) {
    box.append(element('div',[laneLabel(focus),focus.id,mode[focus.mode]].filter(Boolean).join('  ·  '),'tag'),element('h2',focus.title));
    if(focus.total>0 && current) {
      const bar=element('div','','track'),seg=element('i');seg.style.width=Math.min(100,100*focus.step/focus.total)+'%';seg.style.background='#8fe0c9';bar.append(seg);
      box.append(element('small','步骤 '+focus.step+' / '+focus.total),bar);
    }
    if(focus.reason)box.append(element('p',focus.reason));
    if(focus.routeReason&&focus.routeReason!==focus.reason)box.append(element('p','执行依据：'+focus.routeReason));
  } else box.append(element('h2',data.phase));
  const hint=element('div','','next');
  hint.append(element('small',current?'当前操作':'下一步'),element('p',current&&liveLane(current)?.step||next(focus)));box.append(hint);
  if(focus)box.append(button('定位'+unit+' →','link',()=>go(focus.id)));
  for(const lane of data.lanes||[]){
    if(lane.branchId===current?.id)continue;
    const other=element('div','','next');
    other.append(button([lane.id,lane.branchId].filter(Boolean).join(' · ')+' →','link tag',()=>go(lane.branchId)),element('p',lane.step));
    box.append(other);
  }
  const line=$('timeline');line.replaceChildren();
  for(const e of data.lines.slice(-5).reverse()){
    const event=element('div','','event'),body=element('div'),head=element('div','','caption');
    head.append(button(e.caseId,'link tag',()=>go(e.caseId)),element('time',at(e.at)));
    body.append(head,element('p',e.name));event.append(dot(e.ok?colors[0]:colors[2]),body);line.append(event);
  }
  if(!line.childElementCount)line.append(element('p',unit+'产生结果后显示。','meta'));
  const scope=$('scope');scope.replaceChildren();
  const details=summary?[['发布动作',summary.actions.length],['交接要求',summary.requirements],['交接场景',summary.scenarios],['验收规则',summary.rules]]:
    [['执行方式',mode[data.mode]||data.mode],['用例总数',data.cases.length]];
  const activity=data.checklist?.breakdown?.activity;
  if(activity)details.push(['已执行',activity.executed],['仅派发',activity.dispatched],['未派发',activity.notDispatched],
    ['复用证据',activity.reused],['汇总',activity.report]);
  const p=data.checklist?.preparation;
  if(p){
    const lines=element('div','','run-details');
    if(p.current)lines.append(element('p','备样 '+p.current.stage+' · '+p.current.index+' / '+p.current.total));
    lines.append(element('p','复用 '+p.reused+' 个前置 · 已核实新样本 '+p.created+' 份'),
      element('p','审批回执 · 同意 '+p.agreed+' · 退回 '+p.returned));
    if(p.maxCreates!=null)lines.append(element('p',p.reservedCreates==null?'造数上限 '+p.maxCreates+' 份':
      '已占用额度 '+p.reservedCreates+' / '+p.maxCreates+' 份（含未完成阶段）'));
    if(p.pending)lines.append(element('p','待核节点：'+p.pending));
    box.append(lines);
  }
  for(const [label,val] of [...details,['任务编号',data.id]]){
    scope.append(element('dt',label),element('dd',val));
  }
}

function options(field,entries){
  const previous=field.value;
  field.replaceChildren(...entries.map(([key,label])=>new Option(label,key)));
  field.value=entries.some(([k])=>k===previous)?previous:'';
}
function refreshTabs(){
  tabs.cases=data.checklist?'分支':'用例';
  for(const [key,label] of Object.entries(tabs)){
    const b=$('tab-'+key);
    b.hidden=key==='items'&&!data.checklist||key==='log'&&!!data.checklist;
    if(b.hidden)continue;
    b.setAttribute('aria-selected',String(tab===key));
    b.textContent=label;
    const count=key==='issues'?data.cases.filter(exceptional).length:key==='cases'?data.cases.length:key==='items'?data.checklist.items.length:0;
    if(count)b.append(element('b',count,key==='issues'?'attention':''));
  }
  $('results').setAttribute('aria-labelledby','tab-'+tab);
  $('filters').hidden=tab==='time'||tab==='log';
  $('filter').hidden=tab==='files';
  const byBaseline=tab==='items'&&hasBaseline();
  options($('filter'),[['',byBaseline?'全部基线':'全部状态'],...(tab==='items'?ledger:stats.filter(s=>tab!=='issues'||problem(s))).map(s=>[s,byBaseline?'导入 · '+s:labels[s]||s])]);
  $('line').hidden=!data.checklist;
  const lines=new Set(data.checklist?.items.map(i=>i.id[0]));
  options($('line'),[['','全部业务线'],...Object.entries(lineNames).filter(([key])=>lines.has(key)).map(([key,title])=>[key,key+' · '+title])]);
}
function renderCauses(){
  const box=$('causes'),groups=causes();
  box.hidden=tab!=='issues'||!groups.length;
  box.replaceChildren();
  if(box.hidden){causeFilter='';upstreamFilter='';return}
  if(!groups.some(g=>g.kind===causeFilter))causeFilter='';
  if(!rootOf(upstreamFilter)?.affected)upstreamFilter='';
  for(const {kind,label,count} of [{kind:'',label:'全部'},...groups]){
    const b=button(label,'',()=>{
      causeFilter=kind;upstreamFilter='';openId='';renderList();$('results').scrollTop=0;
    });
    b.setAttribute('aria-pressed',String(kind===causeFilter));
    if(count)b.append(element('b',count));
    box.append(b);
  }
}
function switchTab(key,filter='',jump=false,layer=''){
  causeFilter='';upstreamFilter='';layerFilter=layer;
  tab=key;openId='';itemFilter='';$('search').value='';$('line').value='';
  refreshTabs();$('filter').value=filter;summary();renderList();$('results').scrollTop=0;
  if(jump)document.querySelector('.tabs').scrollIntoView({block:'nearest'});
}
function go(id){
  switchTab('cases');openId=id;renderList();
  const row=uid(id);
  if(row){row.scrollIntoView({block:'center'});row.querySelector('button')?.focus({preventScroll:true})}
}
function listItem(id){
  switchTab('cases');itemFilter=id;renderList();
  document.querySelector('.tabs').scrollIntoView({block:'nearest'});
}
async function copyPath(path){
  try {await navigator.clipboard.writeText(path);message('已复制证据位置')}
  catch {
    const scratch=element('textarea');scratch.value=path;scratch.style.position='fixed';scratch.style.top='-500px';
    document.body.append(scratch);scratch.select();const copied=document.execCommand('copy');scratch.remove();
    message(copied?'已复制证据位置':'无法复制，请在本地报告中查看');
  }
}
function pathInfo(box,raw){
  const path=String(raw||'');
  if(!/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(path)||/[<>"|?*\x00-\x1f]/.test(path)||path.split(/[\\/]/).some(s=>s==='..'||s==='.'))return;
  const actions=element('div','','actions');
  box.append(element('span',path,'evidence'));
  actions.append(button('复制位置','link',()=>copyPath(path)));
  const parts=path.split(/[\\/]/);
  const tail=parts.slice(parts.lastIndexOf(data.id)+1);
  if(local&&location.protocol==='file:'&&parts.includes(data.id)&&tail.length>0&&
    tail.every(s=>/^[\w.-]+$/.test(s)) && /^(?:evidence\.json|report\.json|index\.html|[\w.-]+\.png)$/.test(tail.at(-1))){
    const a=element('a','打开本地证据','link');a.href='./'+tail.join('/');a.target='_blank';a.rel='noopener';actions.append(a);
  }
  box.append(actions);
}
function caseRow(r,item=false){
  const active=!item&&(data.current===r.id||!!liveLane(r));
  const ids=owners(r);
  const focus=ids.filter(key=>itemFilter?key===itemFilter:key.startsWith($('line').value));
  const state=focus.length===1?verdict(r,focus[0]):r.status;
  const expanded=!item&&(tab==='issues'||tab==='files'?openId!==r.id:openId===r.id);
  const entry=element('article','','entry'+(active?' current':''));entry.dataset.key=r.id;
  const b=button('','branch',()=>{
    if(item){listItem(r.id);return}
    openId=openId===r.id?'':r.id;renderList();uid(r.id)?.querySelector('button')?.focus({preventScroll:true});
  });
  if(!item)b.setAttribute('aria-expanded',String(expanded));
  const main=element('div','','main'),note=element('div','','note');
  note.append(element('span',r.id,'tag'));
  if(item) {
    const rows=data.cases.filter(row=>owners(row).includes(r.id));
    if(r.baseline)note.append(element('span','导入 '+r.baseline));
    note.append(element('span',rows.length+' 个分支 · 本次通过 '+rows.filter(row=>verdict(row,r.id)==='PASSED').length));
  } else {
    if(laneLabel(r))note.append(element('span',laneLabel(r),'lane'));
    note.append(element('span',mode[r.mode]||r.mode||''));
    if(r.reused)note.append(element('span','复用证据'));
    else if(problem(r.status)&&milestones[r.activity])note.append(element('span',milestones[r.activity]));
    const group=causes().find(g=>g.kind===r.cause);
    if(group)note.append(element('span',group.label,'reason'));
    const root=rootOf(r.id);
    if(root)note.append(element('span',root.affected?'影响 '+root.affected+' 个下游分支':'独立阻塞','reason'));
    if(r.attempts>1)note.append(element('span','第 '+r.attempts+' 次'));
    if(active&&r.total)note.append(element('span','步骤 '+r.step+' / '+r.total));
    const issue=issuesByCase.get(r.id);
    if(issue?.index)note.append(element('span',issue.index));
  }
  main.append(element('b',r.title),note);
  if(!item&&data.checklist&&(ids.length>1||ids[0]!==r.itemId)){
    const outcomes=element('div','','outcomes');
    for(const id of ids){
      const result=verdict(r,id),line=element('span');
      line.append(dot(colors[stats.indexOf(result)]),clean(id+' '+(labels[result]||result)));
      outcomes.append(line);
    }
    main.append(outcomes);
  }
  const badge=pill(state,active&&state==='PENDING'&&['RUNNING','NEEDS_NATIVE','NEEDS_BATCH'].includes(data.status));
  if(item&&r.baseline)badge.textContent='当前 '+clean(r.status);
  b.append(main,badge,element('i','','arrow'));
  entry.append(b);
  if(expanded){
    const detail=element('div','','detail');
    const d=diagnosis(r);
    const repeated=d&&clean(r.reason).trim()===clean(d.summary).trim();
    if(r.reason&&!repeated)detail.append(element('p',r.reason));
    if(r.routeReason&&r.routeReason!==r.reason)detail.append(element('p','执行依据：'+r.routeReason));
    const source=downstream.get(r.id);
    if(source)detail.append(button('查看根因 '+source+' →','link root',()=>go(source)));
    const root=rootOf(r.id);
    if(root?.affected)detail.append(button('查看受阻分支 ('+root.affected+') →','link root',()=>{
      switchTab('issues');causeFilter='dependency';upstreamFilter=r.id;renderList();
    }));
    if(d){
      const card=element('div','','diagnosis');
      card.append(element('b',(d.kind==='hang'?'卡死诊断':'错误诊断')+' · '+at(d.at)));
      if(d.summary)card.append(element('p',d.summary));
      pathInfo(card,d.path);
      detail.append(card);
    }
    const recipe=data.checklist?.recipes?.[r.id];
    if(recipe){
      if(recipe.role!=='report')detail.append(element('p','执行角色：'+recipe.role));
      if(recipe.expect)detail.append(element('p','预期：'+recipe.expect,'step'));
      for(const [index,s] of recipe.procedure.entries())detail.append(element('p',(index+1)+'. '+s));
      const shown=[r.reason,d?.summary].filter(Boolean).join('；');
      const extra=recipe.calibration.filter(name=>!shown.includes(name));
      if(extra.length)detail.append(element('p','专用执行前置：'+extra.join('；')));
    }
    if(problem(state)||active)detail.append(element('p',next({...r,status:state}),'step'));
    if(r.evidence)pathInfo(detail,r.evidence);
    if(!detail.childElementCount)detail.append(element('p',r.status==='PENDING'?'此分支尚未执行。':'暂无额外证据。'));
    entry.append(detail);
  }
  return entry;
}
function perf(box){
  const parallel=element('dl','','usage');
  for(const [key,value] of parallelValues(data,duration)){
    const cell=element('div');cell.append(element('dt',parallelLabels[key]),element('dd',value));parallel.append(cell);
  }
  if(parallel.childElementCount)box.append(parallel);
  const usage=element('dl','','usage');
  for(const [key,label] of Object.entries(modelUsage)){
    const cell=element('div'),v=data.metrics[key],known=Number.isFinite(v);
    const value=!known?'未采集':key==='modelMs'?duration(v):v.toLocaleString('zh-CN')+(key==='modelCalls'?' 次':'');
    cell.append(element('dt',label),element('dd',value,known?'':'muted'));usage.append(cell);
  }
  box.append(usage);
  const counters={batchCalls:'操作组',batchSteps:'执行步骤',mappingHits:'映射复用',fallbackCount:'转原生',auditCount:'留痕槽'};
  const counts=element('dl','','usage');
  for(const [key,label] of Object.entries(counters)){
    if(!Number.isFinite(data.metrics[key]))continue;
    const cell=element('div');
    cell.append(element('dt',label),element('dd',data.metrics[key].toLocaleString('zh-CN')));counts.append(cell);
  }
  if(counts.childElementCount)box.append(counts);
  const metrics=Object.entries(data.metrics).filter(([k,v])=>Number.isFinite(v)&&(metricNames[k]||k.startsWith('phase:')));
  const max=Math.max(1,...metrics.map(([,v])=>v));
  for(const [key,v] of metrics.sort((a,b)=>b[1]-a[1])){
    const entry=element('div','','runtime'),title=element('div','','caption'),track=element('div','','track'),fill=element('i');
    title.append(element('span',metricNames[key]||key.slice(6)),element('b',duration(v)));
    fill.style.width=100*v/max+'%';fill.style.background=colors[0];track.append(fill);entry.append(title,track);box.append(entry);
  }
  const events=data.lines.filter(l=>Number.isFinite(l.ms)).sort((a,b)=>b.ms-a.ms);
  if(events.length)box.append(element('h3','分支耗时 · 从长到短','group'));
  for(const line of events){
    const entry=element('div','','row'),info=element('div','','main');
    info.append(button(line.caseId,'tag link',()=>go(line.caseId)),element('p',line.name));
    entry.append(info,element('span',duration(line.ms),'pill'));box.append(entry);
  }
  if(!events.length&&!metrics.length)box.append(empty('还没有分支耗时记录','分支结束后会按用时排序。'));
}
function renderList(){
  if(!data)return;
  renderCauses();
  const box=$('results'),content=document.createDocumentFragment();
  const q=$('search').value.trim().toLowerCase(),line=$('line').value,state=$('filter').value;
  const layer=layerFilter&&new Set(data.checklist.breakdown[layerFilter].branches);
  $('reset').hidden=!(q||line||state||itemFilter||causeFilter||upstreamFilter||layer);
  put('reset',upstreamFilter?'清除 '+upstreamFilter:itemFilter?'清除 '+itemFilter:layer?'清除'+layers[layerFilter]:'清除');
  if(tab==='time'){perf(content);box.replaceChildren(content);return}
  if(tab==='log'){
    for(const e of [...data.lines].reverse()){
      const entry=element('div','','row'),details=element('div');
      details.append(element('b',e.name),element('p',[at(e.at),e.caseId,Number.isFinite(e.ms)?duration(e.ms):''].filter(Boolean).join(' · '),'meta'));
      entry.append(details,pill(e.ok?'完成':'待核'));content.append(entry);
    }
    if(!content.childElementCount)content.append(empty('等待首个操作回执'));
    box.replaceChildren(content);return;
  }
  const items=tab==='items';
  const rows=items?data.checklist.items:tab==='issues'?[...data.cases].sort((a,b)=>
    (rootOf(b.id)?.affected||0)-(rootOf(a.id)?.affected||0)||
    (diagnosis(b)?.at||'').localeCompare(diagnosis(a)?.at||'')):data.cases;
  const find=value=>clean(value).toLowerCase().includes(q);
  for(const r of rows){
    const members=owners(r).filter(id=>(!line||id.startsWith(line))&&(!itemFilter||id===itemFilter));
    if(!members.length||tab==='files'&&!r.evidence)continue;
    const results=items?[historical(r)]:(itemFilter||line)?members.map(id=>verdict(r,id)):[r.status];
    if(tab==='issues'&&!(line?results.some(problem):exceptional(r))||state&&!results.includes(state))continue;
    if(layer&&!layer.has(r.id)||causeFilter&&r.cause!==causeFilter||upstreamFilter&&downstream.get(r.id)!==upstreamFilter)continue;
    const issue=issuesByCase.get(r.id);
    if(q && ![r.id,r.title,r.reason,r.routeReason,r.evidence,laneLabel(r),diagnosis(r)?.summary,diagnosis(r)?.path,issue?.index,mode[r.mode],...members].some(find))continue;
    content.append(caseRow(r,items));
  }
  if(tab==='files'&&!line){
    const checks=data.evidence.filter(e=>find(e.check));
    if(checks.length)content.append(element('h3','核验记录','group'));
    for(const e of checks.slice().reverse()){
      const entry=element('div','','row'),info=element('div','','main'),facts=element('div','','facts');
      for(const [key,v] of Object.entries(e.values))if(Number.isFinite(v))facts.append(element('span',(metricUnits[key]||key)+' '+v));
      info.append(element('b',e.check),facts,element('time',at(e.at)));entry.append(info,pill(e.passed?'PASSED':'FAILED'));content.append(entry);
    }
  }
  if(!content.childElementCount) {
    const filtered=q||state||line||itemFilter||causeFilter||upstreamFilter||layer;
    content.append(filtered?empty('没有匹配结果','试试其他编号、关键词或状态。'):
      tab==='issues'?empty('暂无异常','失败、阻塞和未验证的分支会列在这里。'):
      tab==='files'?empty('暂无证据','核验记录与分支报告生成后会显示在这里。'):empty('暂无记录'));
  }
  box.replaceChildren(content);
}
function render(){
  if(!data)return;
  issuesByCase=new Map(data.issues.map(i=>[i.caseId,i]));
  roots.clear();downstream.clear();
  for(const root of data.checklist?.breakdown?.blockers||[]){
    roots.set(root.id,root);
    for(const id of root.branches)downstream.set(id,root.id);
  }
  if(tab!=='issues'||!data.checklist?.breakdown?.[layerFilter]?.count)layerFilter='';
  ${saved?'':'updateViewer(data);'}
  put('title',data.title||'清单验收');document.title=clean(data.title||'清单验收')+' · GXP 验收';
  put('updated','更新于 '+at(data.updated));
  put('meta',[({codex:'Codex',antigravity:'Antigravity',cli:'CLI'})[data.host],data.phase,data.routeReason].filter(Boolean).join('  ·  '));
  clock();refreshTabs();summary();sidebar();renderList();
}
for(const [key,label] of Object.entries(tabs)){
  const b=button(label,'',()=>switchTab(key));b.id='tab-'+key;b.setAttribute('role','tab');b.setAttribute('aria-controls','results');
  document.querySelector('.tabs').append(b);
}
$('search').oninput=renderList;$('line').onchange=renderList;
$('filter').onchange=()=>{summary();renderList()};$('reset').onclick=()=>switchTab(tab);
function link(title,style){put('connection',title);$('lamp').className='lamp '+style}
${app?.script??`function listen(){
  const stream=new EventSource(location.pathname+'/events');
  stream.onopen=()=>link('实时连接','live');
  stream.onerror=()=>{
    if(['FINISHED','STOPPED'].includes(data?.status)){stream.close();link('任务已结束','');return}
    link(stream.readyState===EventSource.CLOSED?'已断开':'连接中断，正在重连','warn');
  };
  stream.addEventListener('snapshot',event=>{data=JSON.parse(event.data);render()});
  ${saved?'':'watchProgress(stream);'}
  stream.addEventListener('delta',event=>{
    const delta=JSON.parse(event.data);
    if(!data || delta.seq<=data.seq)return;
    if(delta.seq!==data.seq+1){stream.close();link('同步进度','warn');listen();return}
    data={...data,...delta,lines:data.lines.concat(delta.lines||[]),evidence:data.evidence.concat(delta.evidence||[])};
    render();
  });
}
if(local){link('本地快照','');render()}
else if(location.hostname==='127.0.0.1'){listen();setInterval(clock,1000)}
else link('仅支持本机连接','warn');`}
</script></body></html>`;
}
