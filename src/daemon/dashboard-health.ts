export { healthScript } from './dashboard-health-client.js';

export const healthHome=`
<main id="health" class="wrap" hidden>
  <div class="heading">
    <div><h1>技能健康</h1>
      <p class="meta" id="health-meta">
        <span id="health-summary" role="status">正在读取本机故障记录…</span>
        <button class="link" id="health-warning-toggle" aria-expanded="false" aria-controls="health-warnings" hidden></button>
      </p>
    </div>
    <button class="link" id="health-refresh">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2"><path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6"/></svg>刷新
    </button>
  </div>
  <div class="alert" id="health-alert" role="alert" hidden></div>
  <section class="panel" id="health-warnings" aria-label="慢操作预警" hidden>
    <p class="meta">预警不计入故障。操作恢复只表示等待结束，业务结果仍以回执为准。</p>
    <div id="health-warning-list"></div>
  </section>
  <section class="panel" id="health-filters" aria-label="筛选故障">
    <div id="health-states" role="group" aria-label="处理状态"></div>
    <div id="health-query">
      <select id="health-category" aria-label="问题分类"></select>
      <label class="search">
        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="8" r="6"/><path d="M12 12L18 18"/></svg>
        <input id="health-search" type="search" aria-label="搜索故障" placeholder="搜索故障、控件或用例">
      </label>
      <button id="health-more" class="link" aria-expanded="false" aria-controls="health-fields">更多筛选</button>
      <div id="health-fields">
        <select id="health-versions" aria-label="技能版本"></select>
        <select id="health-accounts" aria-label="账号"></select>
        <select id="health-lanes" aria-label="泳道"></select>
        <select id="health-pages" aria-label="页面"></select>
        <select id="health-action" aria-label="动作"></select>
        <select id="health-time" aria-label="最近发生时间">
          <option value="">全部时间</option><option value="1">近 24 小时</option>
          <option value="7">近 7 天</option><option value="30">近 30 天</option><option value="90">近 90 天</option>
        </select>
      </div>
      <button class="link" id="health-reset">重置筛选</button>
    </div>
  </section>
  <section id="health-empty" class="panel empty" hidden></section>
  <div id="health-body" hidden>
    <section class="panel" id="health-index">
      <div class="split"><h2 id="health-count">故障记录</h2><small id="health-hits"></small></div>
      <div id="health-list"></div>
    </section>
    <section class="panel" id="health-detail" aria-label="故障详情">
      <button class="link" id="health-back">← 返回故障列表</button>
      <div id="health-info"></div>
    </section>
  </div>
  <dialog id="health-dialog" aria-labelledby="health-title">
    <div class="split"><h2 id="health-title"></h2><button class="link" aria-label="关闭" autofocus>关闭</button></div>
    <div id="health-content"></div>
  </dialog>
</main>`;

export const healthStyles=`
#health-recurring{display:inline-block;color:#a32d2d;background:#ffebe8;border-radius:12px;font-size:12px;padding:1px 6px;margin-left:5px}
#health .heading{margin:24px 0 18px}
#health-meta{display:flex;align-items:center;flex-wrap:wrap;gap:5px 16px;overflow-wrap:anywhere;text-wrap:balance}
#health-warning-toggle{color:var(--warn);display:inline-flex;align-items:center;gap:8px}
#health-warning-toggle:after{content:"";width:7px;height:7px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:translateY(-2px) rotate(45deg)}
#health-warning-toggle[aria-expanded=true]:after{transform:translateY(2px) rotate(225deg)}
#health-warnings{margin-bottom:16px;overflow:hidden}
#health-warnings>p{padding:12px 18px}
#health-warning-list{max-height:48dvh;overflow:auto}
.health-warning{display:grid;align-items:center;grid-template-columns:minmax(0,.9fr) minmax(0,1.2fr) minmax(200px,1fr) auto;gap:16px;padding:12px 18px;border-top:1px solid var(--line);overflow-wrap:anywhere}
.health-warning>div{display:grid;gap:3px}
.health-warning .health-meta{color:var(--warn)}
.health-warning .health-meta[data-recovered=true]{color:var(--ink)}
#health-refresh{display:flex;align-items:center;gap:4px;flex:none}
#health-refresh svg{width:18px;height:18px}
#health-filters{margin-bottom:16px}
#health-states,#health-query,#health-fields,.health-buttons,.health-meta{display:flex;align-items:center;flex-wrap:wrap}
#health-states{padding:0 18px;gap:26px;border-bottom:1px solid var(--line)}
#health-states button{padding:13px 0 11px;border-bottom:3px solid transparent;color:var(--sub);white-space:nowrap}
#health-states b{margin-left:6px;font-size:13px}
#health-states button[data-state=RECURRED]:not(:disabled){color:var(--bad)}
#health-states button[aria-pressed=true]{border-color:var(--teal);color:var(--teal);font-weight:650}
#health-states button:hover{color:var(--teal)}
#health-states button:disabled{opacity:.7}
#health-query{gap:10px;padding:14px 18px}
#health-query select{max-width:100%;text-overflow:ellipsis}
#health-category{font-weight:600;color:var(--teal)}
#health-query .search{flex:1 0 185px}
#health-fields{gap:8px;flex:3 1 638px;display:grid;grid-template-columns:repeat(6,minmax(0,1fr))}
#health-fields select:has(option:checked:not([value=""])){background:#ecf7f4;color:var(--teal);border-color:#83c2b7}
#health-more,#health-back{display:none}
#health-body{display:grid;grid-template-columns:minmax(325px,.8fr) minmax(0,1.2fr);gap:16px;align-items:start}
#health-index{position:sticky;top:16px;overflow:hidden}
#health-index>.split{padding:13px 18px}
#health-list{overflow:auto;max-height:calc(100dvh - 105px);scrollbar-width:thin;scrollbar-color:#b3cfca transparent}
.health-item{display:grid;grid-template-columns:minmax(0,1fr);gap:5px;width:100%;padding:14px 18px;border-top:1px solid var(--line);overflow-wrap:anywhere}
.health-item[aria-current=true]{background:#eef9f6;box-shadow:inset 3px 0 var(--teal)}
.health-item:hover{background:#f3faf8}
.health-item:focus-visible{outline-offset:-3px}
.health-item strong,.health-item .tag{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.health-item .tag{flex:1;min-width:0;-webkit-line-clamp:1}
.health-meta{gap:3px 14px;font-size:13px;color:var(--sub)}
#health .pill[data-state=RECURRED]{color:#a12e2e;background:#ffe7e2}
#health .pill[data-state=OPEN],#health .pill[data-state=REPAIR]{color:var(--warn);background:#fff2dc}
#health .pill[data-state=FIXED]{color:#465e98;background:#edf1fe}
#health .pill[data-state=VERIFIED]{color:var(--teal);background:var(--tint)}
#health-detail{padding:19px 22px;overflow-wrap:anywhere}
#health-info h2{font-size:19px;margin:11px 0}
#health .alert{font-size:14px;padding:10px 13px;margin:10px 0 14px}
#health .health-facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 17px;margin:14px 0;font-size:14px;overflow-wrap:anywhere}
.health-facts dt{color:var(--sub)}
.health-facts dd{white-space:pre-line}
.health-buttons{gap:8px;margin-top:16px}
.health-buttons button{padding:7px 14px;border:1px solid #b9d2ce;color:var(--teal);border-radius:8px;font-size:14px;font-weight:600}
.health-buttons button:hover{background:#ecf7f4}
.health-buttons button:first-child{color:white;background:var(--teal);border-color:var(--teal)}
.health-buttons button:first-child:hover{background:#005b50}
.health-buttons button:disabled{opacity:.65}
#health-info h3{margin:18px 0 13px;padding-top:16px;border-top:1px solid var(--line)}
#health-info .event>div{min-width:0}
#health-info .event .caption{justify-content:start;gap:5px 11px}
#health-info .event .caption .link{margin-left:auto}
#health-info .event small{display:block;margin-top:3px}
#health-info .health-verification{margin-top:4px;color:var(--sub)}
#health-dialog{color:var(--ink);width:min(610px,95vw);max-width:95vw;max-height:90dvh;padding:0;border:1px solid var(--line);border-radius:16px;box-shadow:0 18px 65px #0c35364a}
#health-dialog::backdrop{background:#0e282e66}
#health-dialog>.split{position:sticky;top:0;padding:15px 22px;background:white;border-bottom:1px solid var(--line)}
#health-content{padding:18px 22px;overflow-wrap:anywhere}
#health-content p+p{margin-top:9px}
#health-content textarea{width:100%;box-sizing:border-box;resize:vertical;border:1px solid #bbcfcf;color:var(--ink);border-radius:9px;padding:12px;font:inherit;line-height:1.65}
#health-content textarea[readonly]{background:#f2f6f6;font-size:14px;field-sizing:content;max-height:max(12rem,36dvh)}
#health-content label{display:block;min-width:0;font-weight:600;margin-bottom:13px}
#health-content label>*{display:block;width:100%;margin-top:5px;font-weight:400}
#health-content label input{padding-left:9px}
.health-note-fields{display:grid;grid-template-columns:1fr 1fr 1.25fr;gap:0 12px}
#health-content img{display:block;max-width:100%;border:1px solid var(--line);margin:14px auto 0}
#health-dialog:has(img){width:min(940px,95vw)}
#health-content ul{padding-left:19px;font-size:14px}
#health-content li{margin-bottom:6px}
#health-content .health-feedback{font-size:14px;color:var(--warn);margin-top:8px}
@media(max-width:1110px){
  #health-fields{order:1;flex-basis:100%}
  #health-body{gap:12px;grid-template-columns:minmax(300px,.85fr) minmax(0,1.15fr)}
}
@media(max-width:800px){
  .health-warning{grid-template-columns:minmax(0,1fr) auto;gap:7px;padding:12px 13px}
  .health-warning>div{grid-column:1/-1}
  .health-warning>div:first-child{grid-column:1}
  .health-warning button{grid-column:2;grid-row:1}
  #health-warnings>p{padding:12px 13px}
  #health-body{display:block}
  #health-index{position:static}
  #health-list{max-height:none}
  #health-back{display:block;padding-bottom:13px}
  #health:not(.inspect) #health-detail,#health.inspect #health-index,#health.inspect #health-filters{display:none}
  #health:not(.inspect) .health-item[aria-current=true]{background:white;box-shadow:none}
  #health-more{display:inline}
  #health-more[aria-expanded=false]+#health-fields{display:none}
  #health-fields{grid-template-columns:repeat(3,minmax(0,1fr))}
  #health-states{gap:0 18px}
  #health-states button{font-size:14px}
}
@media(max-width:620px){
  #health .heading{display:grid;grid-template-columns:1fr auto;align-items:center;margin:16px 0 13px}
  #health .heading>div{display:contents}
  #health-meta{grid-column:1/-1;grid-row:2;margin:0}
  #health-refresh{grid-column:2;grid-row:1}
  #health-states{display:grid;grid-template-columns:repeat(3,1fr);gap:0 7px;padding:6px 11px}
  #health-states button{padding:7px 0;text-align:center;border-width:2px;font-size:13px}
  #health-states b{font-size:12px;margin-left:4px}
  #health-query{gap:10px;padding:11px 13px}
  #health-query .search{flex-basis:100%;order:-1}
  #health-more{margin-left:auto}
  #health-fields{grid-template-columns:repeat(2,minmax(0,1fr))}
  #health-filters{margin-bottom:12px}
  #health-index>.split,.health-item,#health-detail,#health-content,#health-dialog>.split{padding:13px}
  #health-info h2{font-size:17px}
  .health-note-fields{grid-template-columns:repeat(2,minmax(0,1fr))}
  .health-note-fields label:last-child{grid-column:1/-1}
  .health-buttons button{padding:7px 9px;font-size:13px}
}
@media(max-width:460px){
  #fleet-nav{justify-content:space-between;gap:6px;font-size:14px}
  #fleet-nav b{margin-left:3px;padding-inline:4px;min-width:unset}
}
@media(max-width:365px){
  #fleet-nav{font-size:13px}
  #fleet-nav b{display:inline-block;vertical-align:top;width:7px;height:7px;padding:0;font-size:0;background:#d6932d}
  #fleet-nav #health-recurring{background:#bf4343}
  #health-query{gap:6px}
  #health-query button,#health-query select{font-size:13px}
  #health-states{gap:0 4px;padding-inline:5px}
}
`;
