export { fleetScript } from './dashboard-overview-client.js';

export const fleetNav=(hasHealth:boolean)=>`
<nav id="fleet-nav" aria-label="控制台">
  <button data-show="monitor" aria-pressed="true">实例监控</button>
  <button data-show="queue" aria-pressed="false">任务队列<b id="fleet-wait" hidden></b></button>
  <button data-show="detail" aria-pressed="false">任务详情</button>
  ${hasHealth?'<button data-show="health" aria-pressed="false">技能健康<b id="health-recurring" hidden></b></button>':''}
</nav>`;

export const fleetHome=`
<main class="wrap" id="fleet">
  <div class="heading">
    <div><h1 id="fleet-title">浏览器实例</h1><p class="meta" id="fleet-meta">正在读取本机状态…</p></div>
    <label class="search">
      <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="8" r="6"/><path d="M12 12L18 18"/></svg>
      <input id="fleet-search" type="search" aria-label="搜索实例或任务" placeholder="搜索账号、分支或任务">
    </label>
  </div>
  <div id="fleet-alert" class="alert" hidden></div>
  <div id="fleet-tools" hidden>
    <div id="fleet-filter" role="group" aria-label="实例状态"></div>
    <div id="fleet-layout" role="group" aria-label="实例布局">
      <button data-layout="grid" aria-label="网格视图" title="网格视图" aria-pressed="true">
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/></svg>
      </button>
      <button data-layout="list" aria-label="列表视图" title="列表视图" aria-pressed="false">
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1"/></svg>
      </button>
    </div>
  </div>
  <div id="fleet-cards" data-layout="grid"></div>
  <div id="fleet-queue" hidden></div>
  <section id="fleet-empty" class="panel" hidden>
    <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="15" rx="2"/><path d="M8 21h8M12 18v3M5 11h3l2-4 3 7 2-4h4"/></svg>
    <h2></h2><p class="meta"></p><button class="link"></button>
  </section>
  <div id="fleet-pages" hidden>
    <button aria-label="上一页">上一页</button><span></span><button aria-label="下一页">下一页</button>
  </div>
</main>`;

export const fleetFocus=`
<aside id="fleet-rail" hidden>
  <div><h2>其他实例</h2><button class="link">全部实例 →</button></div>
  <div id="fleet-others"></div>
</aside>`;

export const fleetStyles=`
#fleet-nav,#fleet-tools,#fleet-filter,#fleet-layout,#fleet-pages,.device-head,.device-state,.device-foot,.queue-heading,#fleet-rail>div:first-child{display:flex;align-items:center}
#fleet-nav{align-self:stretch;gap:24px;white-space:nowrap}
#fleet-nav button{font-weight:550;color:var(--sub);padding:2px 0 0;border-bottom:3px solid transparent;align-self:stretch}
#fleet-nav button[aria-pressed=true]{color:var(--teal);border-color:var(--teal);font-weight:700}
#fleet-nav button:hover{color:var(--teal)}
#fleet-wait{font-size:12px;background:#fff1da;color:#865104;border-radius:12px;min-width:20px;display:inline-block;text-align:center;padding:1px 6px;margin-left:6px}
#fleet-nav+#picker{flex:0 1 310px;padding-left:16px}
#fleet-nav+#picker select{min-width:0;max-width:100%;flex:1}
#fleet .heading{align-items:center;margin:25px 0 19px}
#fleet .heading .search{flex:0 1 310px}
#fleet svg,.device svg,.queue-job svg{width:18px;height:18px;flex:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;fill:none}
#fleet .heading input{width:100%;padding-left:36px}
#fleet-alert .link{white-space:nowrap;color:inherit;align-self:center;font-weight:650}
#fleet-tools{justify-content:space-between;gap:8px;margin:0 0 14px}
#fleet-filter{gap:5px;flex-wrap:wrap}
#fleet-filter button{font-size:14px;padding:7px 12px;white-space:nowrap;border-radius:8px;color:var(--sub)}
#fleet-filter b{margin-left:7px;font-size:13px}
#fleet-filter [aria-pressed=true]{background:#dcefe9;color:#006255;font-weight:650}
#fleet-filter button:hover,#fleet-layout button:hover,.queue-job:hover{background:#eaf4f1;color:var(--teal)}
#fleet-layout{background:white;color:var(--sub);border:1px solid var(--line);padding:3px;gap:2px;border-radius:9px;flex:none}
#fleet-layout button{display:grid;place-items:center;height:30px;width:36px;border-radius:6px}
#fleet-layout [aria-pressed=true]{color:var(--teal);background:var(--tint)}
#fleet-cards,#fleet-others{display:grid;gap:16px}
#fleet-cards{grid-template-columns:repeat(2,minmax(0,1fr))}
#fleet-cards.dense{grid-template-columns:repeat(3,minmax(0,1fr))}
.device{display:flex;flex-direction:column;min-width:0;width:100%;overflow:hidden;border-radius:15px;background:white;border:1px solid var(--line);box-shadow:0 2px 6px #173b3705}
.device:not(:disabled):hover,.device:not(:disabled):focus-visible{border-color:#65aaa0;box-shadow:0 4px 13px #0847390c;color:var(--ink)}
.device-head,.device-foot{gap:9px;min-width:0;width:100%}
.device-head{padding:12px 16px;min-height:49px}
.device-head svg:first-child{color:var(--teal)}
.device-head svg:last-child,.device-head small{color:var(--sub)}
.device-head strong,.device-head small,.device-caption,.device-title,.device-login,.queue-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.device-head strong,.device-login,.device-time{font:600 15px/1.35 Consolas,monospace}
.device-head small,.device-time,.device-foot,.device-state,.queue-job small{font-size:13px}
.device-state{margin-left:auto;font-weight:600;gap:7px;white-space:nowrap;color:var(--sub)}
.device-state:before{content:"";height:7px;width:7px;border-radius:50%;background:#9cacae;flex:none}
.device-state[data-tone=live]{color:var(--teal)}.device-state[data-tone=live]:before{background:#0a9c80}
.device-state[data-tone=wait]{color:var(--warn)}.device-state[data-tone=wait]:before{background:#d78b20}
.device-state[data-tone=other]{color:#4c6094}.device-state[data-tone=other]:before{background:#7084b5}
.device-shot{position:relative;display:grid;place-items:center;background:#e8efef;min-height:151px;height:clamp(155px,17.2vw,224px);overflow:hidden;margin:0 12px;border-radius:10px;width:calc(100% - 24px)}
.device-shot img{width:100%;height:100%;position:absolute;inset:0;object-fit:contain;background:#e2ebeb;pointer-events:none}
.device-mask{width:100%;height:100%;display:grid;place-content:center;justify-items:center;gap:7px;background:radial-gradient(circle,#285f591f 1px,transparent 1.1px) center/14px 14px;color:#486561;text-align:center;padding:10px}
.device-mask svg,#fleet .device-mask svg{width:27px;height:27px;stroke-width:1.6}
.device-mask strong{font-size:14px}
.device-mask small{font-size:13px;max-width:360px}
.device-caption{position:absolute;bottom:9px;left:10px;max-width:calc(100% - 20px);display:flex;align-items:center;gap:8px;background:#092c30e0;color:white;font-size:13px;border-radius:7px;padding:5px 10px}
.device-caption b{white-space:nowrap;color:#a0f7da}
.device-meta{display:grid;width:100%;padding:11px 16px 13px;gap:6px}
.device-title{font-size:15px;font-weight:630;display:block}
.device-foot{font-size:13px;color:var(--sub)}
.device-foot>span:first-child{min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.device-track{background:#e6efed;border-radius:5px;overflow:hidden;flex:1;min-width:40px;height:5px}
.device-track i{display:block;background:#0d947e;height:100%;border-radius:5px}
.device-time{margin-left:auto;white-space:nowrap;font-weight:500}
#fleet-cards[data-layout=list]{grid-template-columns:minmax(0,1fr);gap:8px}
#fleet-cards[data-layout=list] .device{display:grid;grid-template-columns:minmax(240px,1fr) minmax(0,2fr);align-items:center}
#fleet-cards[data-layout=list] .device-head{border-right:1px solid var(--line)}
#fleet-cards[data-layout=list] .device-meta{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:18px;align-items:center}
#fleet-pages{gap:14px;justify-content:center;padding:20px 0;color:var(--sub);font-size:14px}
#fleet-pages button{background:white;border:1px solid var(--line);border-radius:8px;padding:6px 12px;color:var(--teal)}
#fleet-pages button:disabled{opacity:.5}
#fleet-empty{padding:55px 18px;min-height:280px;display:grid;place-content:center;justify-items:center;gap:7px;text-align:center}
#fleet #fleet-empty svg{width:47px;height:47px;color:var(--teal);stroke-width:1.35;margin-bottom:7px}
#fleet-empty .link{margin-top:9px}
#fleet-queue{display:grid;gap:20px}
.queue-heading{justify-content:space-between;padding:14px 18px}
.queue-heading span{color:var(--sub);font-size:14px}
.queue-job{display:grid;width:100%;align-items:center;grid-template-columns:minmax(0,1.15fr) minmax(0,1.35fr) minmax(0,.65fr) 17px;gap:20px;padding:15px 18px;border-top:1px solid var(--line)}
.queue-job:last-child{border-radius:0 0 14px 14px}
.queue-job>span{min-width:0;display:grid;gap:4px;justify-items:start;overflow-wrap:anywhere}
.queue-title{max-width:100%}
.queue-job .device-state{margin:0}
.queue-job .queue-blocked{font-size:14px;color:var(--warn)}
.queue-job .device-login{font-size:14px;color:var(--teal)}
.queue-job>svg{color:var(--sub)}
#focus-view:has(#fleet-rail:not([hidden])){display:grid;grid-template-columns:minmax(0,1fr) 240px;gap:16px;align-items:start;margin-bottom:20px}
#focus-view #viewer{margin-top:0}
#focus-view:has(#fleet-rail:not([hidden])) #viewer{margin-bottom:0}
#fleet-rail{display:block;min-width:0}
#fleet-rail>div:first-child{justify-content:space-between;margin-bottom:9px}
#fleet-rail h2{font-size:15px}
#fleet-others{gap:10px;max-height:610px;overflow:auto;padding:3px}
#fleet-others .device{border-radius:12px}
#fleet-others .device-head{padding:9px;min-height:38px;gap:6px}
#fleet-others .device-head strong{font-size:14px}
#fleet-others .device-head small,#fleet-others .device-head svg,#fleet-others .device-foot,#fleet-others .device-mask small,#fleet-others .device-caption{display:none}
#fleet-others .device-shot{margin:0 7px;width:calc(100% - 14px);height:111px;min-height:0}
#fleet-others .device-mask{gap:4px}
#fleet-others .device-meta{padding:6px 10px}
#fleet-others .device-title{font-size:13px}
@media(max-width:1100px){
  #fleet-nav{gap:16px}#fleet-nav+#picker span{display:none}
  #fleet-nav~.connection #updated{display:none}
  #fleet-cards.dense{grid-template-columns:repeat(2,minmax(0,1fr))}
  #fleet-cards[data-layout=list] .device-meta{grid-template-columns:1fr;gap:4px}
}
@media(max-width:930px){
  header .wrap:has(#fleet-nav){flex-wrap:wrap;gap:10px 16px;padding-block:10px 0;min-height:0}
  #fleet-nav{order:3;flex-basis:100%;min-height:43px;gap:26px}
  #fleet-nav+#picker{order:4;flex:1 0 100%;padding:0 0 10px;border:0}
  #fleet-nav+#picker span{display:block}
  #focus-view:has(#fleet-rail:not([hidden])){grid-template-columns:minmax(0,1fr)}
  #fleet-others{grid-auto-columns:208px;grid-auto-flow:column;overflow:auto}
  .device-head{gap:6px;padding-inline:12px}
}
@media(max-width:740px){
  #fleet .heading{flex-wrap:wrap;gap:13px;margin:19px 0 12px}
  #fleet .heading .search{flex-basis:100%}
  #fleet-cards,#fleet-cards.dense,#fleet-cards[data-layout=list] .device{grid-template-columns:minmax(0,1fr)}
  #fleet-cards[data-layout=list] .device-head{border:0;padding-bottom:0;min-height:32px}
  #fleet-cards[data-layout=list] .device-meta{padding-inline:12px}
  .device-shot{height:clamp(160px,46vw,245px)}
  #fleet-tools{gap:3px}
  #fleet-filter{gap:1px}
  #fleet-filter button{font-size:13px;padding:7px}
  #fleet-filter b{margin-left:4px}
  #fleet-layout button{width:32px}
  .queue-job{grid-template-columns:minmax(0,1fr) auto 17px;gap:7px 10px;padding:13px}
  .queue-job>span:nth-child(2){grid-column:1 / 3;grid-row:2}
  .queue-job>span:nth-child(3){justify-items:end}
  .queue-job>svg{grid-column:3;grid-row:1 / 3}
  .queue-heading{padding:12px 13px}
}
@media(max-width:410px){
  #fleet-tools{flex-wrap:wrap}
  #fleet-filter button{padding-inline:5px}
  #fleet-filter b{margin-left:3px}
  #fleet-nav{gap:15px;font-size:14px}
  #fleet-nav~#install:not([hidden])+.connection{display:none}
  .device-meta{padding-inline:12px}
}
@media(prefers-reduced-motion:no-preference){
  .device{transition:box-shadow .15s,border-color .15s}
}
`;
