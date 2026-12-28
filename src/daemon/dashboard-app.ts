import { taskDashboard } from './task-dashboard.js';
import { fleetNav, fleetHome, fleetFocus, fleetStyles, fleetScript } from './dashboard-overview.js';
import { healthHome, healthStyles, healthScript } from './dashboard-health.js';

// The app and the single-task page share one detail view, including the
// control surface. Only the app owns a durable link and a task selector.
export function dashboardApp(path:string,version:string,hasFleet=false,hasHealth=false){
  const health=hasFleet&&hasHealth;
  const controller=health?healthScript:'const skillHealth=undefined;';
  const head=`<meta name="theme-color" content="#006f62">
<link rel="manifest" href="${path}/manifest.webmanifest">
<link rel="icon" href="${path}/icon.svg" type="image/svg+xml">
<style>${styles}${hasFleet?fleetStyles:''}${health?healthStyles:''}</style>`;
  const tools=`${hasFleet?fleetNav(health):''}<label id="picker" hidden><span>最近任务</span>
  <select id="recent" aria-label="最近任务"><option value="">自动跟随</option></select></label>
<button id="install" type="button" hidden>
<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="2" fill="none">
<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg>安装应用</button>`;
  const standby=`${hasFleet?fleetHome:''}${health?healthHome:''}<section id="standby" role="status"${hasFleet?' hidden':''}>
<svg aria-hidden="true" viewBox="0 0 160 120" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">
  <circle cx="80" cy="58" r="55" fill="currentColor" opacity=".06" stroke="none"/>
  <path d="M64 102h32M73 89l-3 13m17-13 3 13"/>
  <rect x="24" y="22" width="112" height="67" rx="8" fill="#fff"/>
  <path d="M25 76h110" stroke-width="2" opacity=".25"/>
  <path d="M42 51h18l6-9 9 19 10-27 8 17h23"/>
  <circle cx="116" cy="51" r="4" fill="currentColor"/>
</svg>
<h1>正在连接 GXP Test…</h1>
<p id="ready" hidden>已连接 GXP Test v${version} · 等待新任务</p>
</section>`;
  return taskDashboard(undefined,{head,tools,standby,fleet:hasFleet?fleetFocus:undefined,
    script:script+(hasFleet?controller+fleetScript:'follow();')});
}

const styles=`
header .wrap{gap:22px}header .brand,.connection{flex:none}
#picker,#install{display:flex;align-items:center;gap:9px;font-size:14px}
#picker{color:var(--sub);min-width:0;padding-left:22px;border-left:1px solid var(--line)}
#picker span{white-space:nowrap}
#recent{height:34px;max-width:320px;width:auto;color:var(--ink);text-overflow:ellipsis}
.connection{margin-left:auto}
#install{margin-left:auto;gap:6px;color:var(--teal);font-weight:600;white-space:nowrap}
#install:not([hidden])+.connection{margin-left:0}
#install svg{width:17px;height:17px}
#standby{min-height:calc(100dvh - 66px);display:grid;place-content:center;justify-items:center;text-align:center;padding:24px 16px 12vh;color:var(--teal)}
#standby svg{width:150px;margin-bottom:22px}
#standby.offline{color:var(--warn)}
#standby h1,#standby p{font-size:clamp(17px,3vw,21px);letter-spacing:0;color:var(--ink);font-weight:600;text-wrap:balance;line-height:1.55}
#top.batch{grid-template-columns:minmax(0,1fr)}
#top.batch .paper{display:none}
@media(max-width:980px){
  header .wrap{gap:12px}#picker{padding-left:12px}#updated{display:none}
}
@media(max-width:740px){
  header .wrap{flex-wrap:wrap;gap:10px 14px;padding-block:12px}
  #picker{order:3;flex:1 0 100%;border:0;padding:0}
  #recent{flex:1;max-width:none}
  #standby{min-height:calc(100dvh - 115px)}
  #standby svg{width:122px}
}
@media(max-width:390px){#install:not([hidden])+.connection{display:none}}
`;

const script=String.raw`
const chooser=$('recent'),install=$('install'),standby=$('standby');
const roleName={drafter:'起草人',departmentReviewer:'部门审核',relatedReviewer:'相关部门审核',
  qaReviewer:'QA 审核',approver:'批准人',trainingReviewer:'培训审核',qaConfirm:'QA 确认',effectiveConfirm:'生效确认'};
window.addEventListener('beforeinstallprompt',event=>{
  event.preventDefault();
  install.hidden=false;
  install.onclick=()=>{install.hidden=true;event.prompt()};
});
window.addEventListener('appinstalled',()=>{install.hidden=true;install.onclick=null});

let feed,task='',bound,previous,timer,retry,delay=1000,requestedViewer,onEvicted;
function recent(tasks){
  if(task&&data?.id===task&&!tasks.some(t=>t.id===task))tasks.push(data);
  const entries=[['','自动跟随'],...tasks.map(t=>[t.id,
    [clean(t.title),status[t.status]||t.status,at(t.updated),t.id.slice(0,8)].join(' · ')])];
  for(const [i,[value,label]] of entries.entries()){
    const option=chooser.options[i];
    if(!option)chooser.add(new Option(label,value));
    else{
      if(option.value!==value)option.value=value;
      if(option.text!==label)option.text=label;
    }
  }
  if(chooser.length!==entries.length)chooser.length=entries.length;
  if(chooser.value!==task)chooser.value=task;
  $('picker').hidden=!tasks.length;
}
function waitForTask(title='',offline=false){
  detachViewer();
  data=bound=null;
  clearInterval(timer);
  $('detail').hidden=true;
  $('toast').hidden=true;
  put('updated','');
  document.title='GXP 验收看板';
  standby.hidden=false;
  standby.classList.toggle('offline',offline);
  const heading=standby.querySelector('h1');
  heading.hidden=!title;heading.textContent=title;
  $('ready').hidden=!!title;
}
function updateClock(){
  clearInterval(timer);
  if(!document.hidden&&data&&ticking()){
    clock();
    timer=setInterval(clock,1000);
  }
}
function disconnect(){
  clearTimeout(retry);
  feed?.close();feed=undefined;
}
function follow(){
  disconnect();
  const source=feed=new EventSource(location.pathname+'/events'+(task?'?task='+encodeURIComponent(task):''));
  const current=()=>source===feed;
  const on=(name,receive)=>source.addEventListener(name,e=>{if(current())receive(JSON.parse(e.data))});
  source.onerror=()=>{
    if(!current())return;
    disconnect();
    link('连接中断','warn');
    waitForTask('服务重启中，自动重连…',true);
    retry=setTimeout(follow,delay);
    delay=Math.min(5000,delay*2);
  };
  on('recent',recent);
  on('switch',({id,pinned})=>{
    if(task&&!pinned&&onEvicted)return onEvicted();
    delay=1000;
    link('已连接','live');
    // A pinned plan can receive a new identifier when execution starts.
    task=pinned?id:'';
    waitForTask(id?'正在读取任务…':'');
    bound=id;
  });
  on('snapshot',p=>{
    if(p.id!==bound)return;
    if(previous!==p.id){
      tab='cases';openId=itemFilter='';
      $('search').value=$('filter').value=$('line').value='';
      $('results').scrollTop=0;
      previous=p.id;
    }
    data=p;
    if(requestedViewer?.id===p.id){
      chooseViewer(requestedViewer.account,requestedViewer.open);
      requestedViewer=undefined;
    }
    standby.hidden=true;$('detail').hidden=false;
    render();updateClock();
  });
  on('delta',d=>{
    if(!data||d.seq<=data.seq)return;
    data={...data,...d,lines:data.lines.concat(d.lines||[]),evidence:data.evidence.concat(d.evidence||[])};
    render();
    if(d.status)updateClock();
  });
  watchProgress(source,current);
}
chooser.onchange=()=>{
  requestedViewer=undefined;
  task=chooser.value;
  waitForTask('正在切换任务…');
  follow();
};
document.addEventListener('visibilitychange',updateClock);
window.addEventListener('pagehide',()=>{disconnect();clearInterval(timer)});
window.addEventListener('pageshow',e=>{if(e.persisted&&(!$('fleet')||($('fleet').hidden&&$('health')?.hidden!==false)))follow()});
`;
