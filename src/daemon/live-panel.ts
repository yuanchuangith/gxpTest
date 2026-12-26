import type { Progress } from './progress.js';

/** Saved views retain lane labels and diagnostics, but never subscription data. */
export function snapshot(saved?:Progress){
  return JSON.stringify(saved??null,(key,value)=>{
    if(/^(?:identity|accounts?|views|viewer|handoffs?|control|password|token|cookie|authorization|secret|credentials)$/i.test(key))return undefined;
    if(typeof value!=='string')return value;
    return value.replace(/(?:\b(?:token|password|authorization|secret|cookie|identity|account)\b|密码|验证码|账号)\s*[:=：].*$/gim,'[已隐藏]');
  }).replaceAll('<','\\u003c');
}

export const summaryStyles=`
.parallel{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px 15px;border-top:1px solid #e1e9e8;padding-top:12px}
.parallel[hidden]{display:none}
.parallel span{display:flex;align-items:baseline;gap:3px 8px;flex-wrap:wrap;color:#526b70;font-size:13px}
.parallel b{color:var(--ink);font-size:15px;font-weight:650}
.parallel span:last-child b{color:var(--teal)}
.lane{font:600 13px/1.45 Consolas,monospace;color:var(--teal);background:#e1f4ed;border-radius:4px;padding:1px 6px;overflow-wrap:anywhere}
.diagnosis{border-left:3px solid #e6a446;padding:9px 12px;background:#fff8ea;margin:10px 0;overflow-wrap:anywhere;font-size:14px}
.diagnosis b{color:#824e05}
.diagnosis code{display:block;margin-top:6px;white-space:normal;color:#526b70}
@media(max-width:700px){.parallel{grid-template-columns:repeat(2,minmax(0,1fr))}}
`;
export const summaryScript=`
const parallelLabels={activeLanes:'活跃泳道',parallelMs:'墙钟耗时',sumBranchMs:'分支累计',speedup:'并发加速比'};
function parallelValues(data,duration){
  const {activeLanes,parallelMs,sumBranchMs,speedup}=data.metrics;
  const lanes=data.lanes?.filter(l=>l.id).length;
  if(!lanes&&![activeLanes,parallelMs,sumBranchMs,speedup].some(Number.isFinite))return [];
  const ratio=parallelMs>0&&Number.isFinite(sumBranchMs)?sumBranchMs/parallelMs:speedup;
  const format=t=>Number.isFinite(t)?duration(t):'—';
  return Object.entries({activeLanes:activeLanes??lanes??0,parallelMs:format(parallelMs),sumBranchMs:format(sumBranchMs),
    speedup:parallelMs!==0&&Number.isFinite(ratio)?ratio.toFixed(2)+'×':'—'});
}
function parallelSummary(data,duration){
  const group=document.getElementById('parallel');
  const values=parallelValues(data,duration);
  group.hidden=!values.length;
  group.replaceChildren(...values.map(([key,value])=>{
    const cell=document.createElement('span'),amount=document.createElement('b');
    amount.textContent=value;
    cell.append(parallelLabels[key],amount);
    if(key==='speedup')cell.title='分支累计耗时 ÷ 墙钟耗时';
    return cell;
  }));
}
`;

/** Shared by the two local progress pages, never embedded in files. */
export const viewerStyles=`
#viewer{margin:20px 0;overflow:hidden}
#viewer [hidden],#viewer[hidden]{display:none!important}
#viewer .viewer-bar,#viewer h2,#views,#viewer-toggle{display:flex;align-items:center;gap:10px}
#viewer .viewer-bar{padding:12px 20px;gap:16px;flex-wrap:wrap}
#viewer h2{font-size:16px;margin-right:auto;white-space:nowrap}
#viewer h2 svg{color:var(--teal);width:21px;height:21px}
#viewer button{border:0;border-radius:7px;padding:8px 14px;line-height:1.45;font-size:14px;font-weight:600;white-space:nowrap}
#viewer button:focus-visible{outline:3px solid #ffb949;outline-offset:2px}
#viewer-toggle{background:var(--teal);color:white}
#viewer-toggle:hover{background:#00594f}
#viewer-toggle[aria-expanded=true]{background:#eff5f4;color:#23534f}
#viewer-toggle[aria-expanded=true]:hover{background:#dcece9}
#viewer-toggle svg{width:14px;height:14px}
#viewer-toggle[aria-expanded=false] .stop,#viewer-toggle[aria-expanded=true] .play{display:none}
#views{background:#eff5f4;padding:3px;border-radius:9px;gap:2px;max-width:100%;flex-wrap:wrap}
#views button{font:600 14px/1.45 Consolas,monospace;color:#526b70;padding:5px 14px;max-width:100%;overflow:hidden;text-overflow:ellipsis}
#views button[aria-pressed=true]{background:white;color:var(--teal);box-shadow:0 1px 3px #092e2821}
#views button:hover{color:var(--teal)}
#watching{display:flex;align-items:baseline;gap:4px 12px;flex-wrap:wrap;background:#eff5f4;color:#27534f;padding:9px 20px;overflow-wrap:anywhere;font-size:14px}
#watching b{font:600 15px/1.45 Consolas,monospace;color:var(--teal)}
#monitor{position:relative;display:grid;place-items:center;background:#102629;color:#c7e2dd;min-height:164px;overflow:hidden}
#monitor img{display:block;max-width:100%;max-height:70vh;pointer-events:none;user-select:none}
#monitor p{font-size:15px;padding:25px;text-align:center}
#viewer :disabled{cursor:default;opacity:.62}
#viewer .icon{width:18px;height:18px;flex:none}
#handoffs>div,#handoffs strong,#control-dock,#control-action,#control-label,#typing{display:flex;align-items:center;gap:9px}
#handoffs>div{flex-wrap:wrap;gap:6px 15px;padding:10px 20px;background:#fff7e8;color:#774708;border-top:1px solid #f3e3c4;font-size:14px}
#handoffs strong{font-size:15px}#handoffs span{flex:1;overflow-wrap:anywhere}#handoffs button{background:#824e08;color:white}
#monitor[data-human]{padding-bottom:77px}
#monitor[data-human] img{touch-action:pinch-zoom;pointer-events:auto;cursor:default}
#control-dock{position:absolute;bottom:16px;left:50%;transform:translateX(-50%);z-index:1;width:max-content;max-width:calc(100% - 20px);
  border-radius:34px;color:white;background:#12292df5;box-shadow:0 3px 16px #071e2473,0 0 0 1px #ecfffc42;
  padding:5px;font:600 14px/1.4 system-ui,"Microsoft YaHei",sans-serif}
#control-label{padding:0 9px;white-space:nowrap}
#control-label::before{content:"";width:8px;height:8px;border-radius:50%;background:#83efce;box-shadow:0 0 0 4px #7efbdc17;flex:none}
#control-dock[data-phase=waiting] #control-label::before{background:#ffd078}
#viewer #control-action,#viewer #typing{border-radius:24px;justify-content:center;padding:10px 17px;min-height:40px}
#viewer #control-action{background:#91f0d7;color:#103b37}
#viewer #control-action:hover{background:#b5ffe7}
#viewer #control-dock[data-phase=ai] #control-action{color:#fff;background:transparent;padding:8px 17px 8px 10px;font-size:15px}
#viewer #control-dock[data-phase=ai] #control-action:hover{background:#ffffff16}
#control-action .halt{display:none;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:#ff6268}
#control-action .halt::after{content:"";background:#fff;width:10px;height:10px;border-radius:2px}
#control-dock[data-phase=ai] .halt{display:flex}
#viewer #typing{padding:10px;background:#ffffff12;color:white}
#viewer #typing:hover,#monitor:focus-within #typing[aria-pressed=true]{color:#91f0d7;background:#ffffff24}
#type-target{position:absolute;top:0;left:0;resize:none;width:1px;height:1px;pointer-events:none;opacity:0;border:0;padding:0;font-size:16px}
#control-note{margin-left:auto;font-weight:600;overflow-wrap:anywhere}
#control-note[data-warning]{color:#904d00}
#control-dock[data-phase=stopping],#control-dock[data-phase=returning],#control-dock[data-phase=other]{padding:14px 12px}
#control-dock[data-phase=other] #control-label::before{background:#dae9e9}
#control-dock[data-phase=stopping] #control-label::before,#control-dock[data-phase=returning] #control-label::before{
  width:12px;height:12px;border:2px solid #ffffff4a;border-top-color:#bfffee;background:none;animation:handover 1s linear infinite}
@keyframes handover{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){#control-dock #control-label::before{animation:none!important}}
@media(max-width:920px){
  #views{order:3;width:100%}
  #views button{flex:1;text-align:center}
}
@media(max-width:680px){
  #viewer{margin:13px 0}
  #viewer .viewer-bar{padding:10px 13px;flex-wrap:wrap;gap:10px}
  #viewer h2{font-size:15px;gap:7px}
  #viewer button{padding:8px 10px;font-size:13px}
  #views button{flex:1 0 40%}
  #watching{padding:8px 13px}
  #monitor{min-height:115px}
  #monitor p{font-size:14px}
  #watching #control-note{width:100%;margin-left:0;font-size:13px}
  #handoffs>div{padding:10px 13px;gap:5px 10px}
  #handoffs strong{width:100%}
  #control-dock{bottom:9px;font-size:13px;gap:4px;max-width:calc(100% - 10px)}
  #control-label{padding:0 6px;gap:6px}
  #viewer #control-action{padding:9px 10px;font-size:13px}
  #monitor[data-interactive]{padding-bottom:68px}
  #viewer #typing{padding:8px}
}
@media(max-width:360px){
  #control-dock[data-phase=human] #control-label{display:none}
  #control-dock #control-label{white-space:normal}
}
`;

export const viewer=`
<section class="panel" id="viewer" aria-label="实时只读画面" hidden>
  <div class="viewer-bar">
    <h2><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="2" y="3.5" width="20" height="14" rx="2"/><path d="M12 18v3M8 21h8"/></svg><span>实时只读画面</span></h2>
    <div id="views" role="group" aria-label="测试账号视角" hidden></div>
    <button id="viewer-toggle" type="button" aria-controls="monitor" aria-expanded="false">
      <svg aria-hidden="true" fill="currentColor" viewBox="0 0 16 16"><path class="play" d="M3 1L15 8 3 15Z"/><rect class="stop" x="2" y="2" width="12" height="12" rx="2"/></svg>
      <span>开启实时画面</span>
    </button>
  </div>
  <div id="handoffs" aria-live="polite"></div>
  <div id="watching" hidden><b></b><span></span></div>
  <div id="monitor" hidden>
    <img hidden alt="实时只读画面" draggable="false">
    <p role="status"></p>
    <textarea id="type-target" aria-label="向测试页输入文字" disabled tabindex="-1" spellcheck="false"
      autocomplete="off" autocapitalize="off" autocorrect="off"></textarea>
    <div id="control-dock" hidden>
      <span id="control-label"></span>
      <button type="button" id="typing" hidden aria-label="在测试页输入文字" title="中文输入或粘贴文字">
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.8">
          <rect x="1.5" y="4.5" width="21" height="15" rx="3"/><path stroke-width="2.3" stroke-dasharray="2 1.9" d="M5 9h15M5 12.5h15"/><path d="M8 16h8"/>
        </svg>
      </button>
      <button type="button" id="control-action"><i aria-hidden="true" class="halt"></i><span></span></button>
    </div>
  </div>
</section>`;

export const viewerScript=String.raw`
const updateViewer=(()=>{
  const byId=id=>document.getElementById(id);
  const panel=byId('viewer'),toggle=byId('viewer-toggle'),views=byId('views'),monitor=byId('monitor');
  const photo=monitor.querySelector('img'),note=monitor.querySelector('p'),watching=byId('watching');
  const handoffs=byId('handoffs'),dock=byId('control-dock'),dockLabel=byId('control-label');
  const status=document.createElement('span');
  status.id='control-note';status.setAttribute('role','status');
  const action=byId('control-action'),keyboard=byId('type-target'),typing=byId('typing');
  let stream,selected,data,viewKey,handoffKey;
  let control,frameReady=false,pending,posting=false,pointer,tap,composing=false;
  const queue=[];
  const active=()=>frameReady&&!monitor.hidden&&!document.hidden&&!!stream;
  const mine=()=>control?.phase==='human'&&control.mine;
  const editable=()=>active()&&mine()&&!pending;
  const address=()=>location.pathname+'/live/'+encodeURIComponent(selected);

  // The SSE grant, not a successful POST, determines who owns the page.
  function resetInput(){
    queue.length=0;
    clearTimeout(tap?.timer);tap=pointer=undefined;
    // Blurring can synchronously end an IME session. Never commit it on revocation.
    composing=false;keyboard.value='';keyboard.blur();
  }
  function paint(){
    const phase=active()&&control?(pending||(control.phase==='human'&&!mine()?'other':control.phase)):'';
    const text={
      ai:['','Stop · 停止 AI',''],
      stopping:['正在停止 AI','','已请求中断，等待当前步骤安全结束。'],
      waiting:[control?.reason==='requested'?'需要你操作':'AI 已暂停','接管操作',''],
      claiming:['正在接管','',''],
      human:['由你操作','完成，交还 AI',control?.reason==='user'?'你已中断 AI':'AI 已暂停'],
      other:['另一看板正在操作','','当前为只读'],
      returning:['正在交还 AI','','']
    }[phase]||['','',''];
    const title=data?.canControl||control||data?.handoffs?.length?'实时画面':'实时只读画面';
    panel.querySelector('h2 span').textContent=title;
    panel.setAttribute('aria-label',title);
    photo.alt=editable()?'由你操作的测试页面':'实时只读画面';
    monitor.toggleAttribute('data-interactive',!!phase);
    monitor.toggleAttribute('data-human',editable());
    keyboard.disabled=typing.hidden=!editable();
    dock.hidden=!phase;dock.dataset.phase=phase;
    dockLabel.textContent=text[0];dockLabel.hidden=!text[0];
    action.hidden=action.disabled=!text[1];
    action.querySelector('span').textContent=text[1];
    if(control&&!status.isConnected)watching.append(status);
    if(!control)status.remove();
    status.hidden=!text[2];status.textContent=text[2];
    status.toggleAttribute('data-warning',phase==='stopping');
  }

  // One in-flight input. Never replay an interrupted or rejected command.
  async function drain(){
    if(posting)return;
    posting=true;
    try{
      while(queue.length&&active()&&control){
        const grant=control;
        const command=queue.shift();
        let code;
        try{
          const reply=await fetch(address()+'/control',{
            method:'POST',redirect:'error',cache:'no-store',referrerPolicy:'origin',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({viewer:grant.viewer,revision:grant.revision,...command})
          });
          code=reply.status;
        }catch{}
        if(control!==grant||!active())continue;
        if(code===422){
          if(command.input?.type==='move')continue;
          resetInput();pending=undefined;paint();
          warn('当前控件不能操作，请核对页面后再试。');
        }else if(code!==204){
          stop('操作状态已变化，请重新打开画面核对。');
          return;
        }
      }
    }finally{posting=false}
  }
  function send(input){
    if(!editable())return;
    const last=queue.at(-1);
    if(input.type==='move'&&last?.input?.type==='move')last.input=input;
    else if(input.type==='wheel'&&last?.input?.type==='wheel'){
      last.input={...input,deltaX:clamp(last.input.deltaX+input.deltaX),deltaY:clamp(last.input.deltaY+input.deltaY)};
    }else queue.push({action:'input',input});
    void drain();
  }
  action.onclick=()=>{
    if(!active()||pending||!control)return;
    const verb=control.phase==='ai'?'stop':control.phase==='waiting'?'claim':mine()?'resume':'';
    if(!verb||composing)return;
    flushTap();
    pending=verb==='resume'?'returning':verb==='claim'?'claiming':'stopping';
    queue.push({action:verb});
    paint();void drain();
  };

  // Coordinates belong to the JPEG, not the monitor's letterbox or toolbar.
  const norm=n=>Math.min(.999999,Math.max(0,n));
  const clamp=n=>Math.max(-2000,Math.min(2000,n));
  function point(e){
    const r=photo.getBoundingClientRect();
    return {x:norm((e.clientX-r.left)/r.width),y:norm((e.clientY-r.top)/r.height)};
  }
  function near(p,e,limit){
    return Math.hypot(p.clientX-e.clientX,p.clientY-e.clientY)<=limit;
  }
  function flushTap(){
    if(!tap)return;
    clearTimeout(tap.timer);
    send({type:'click',...tap.point});
    tap=undefined;
  }
  photo.onpointerdown=e=>{
    if(!editable()||!e.isPrimary||e.button!==0)return;
    e.preventDefault();
    if(tap&&!near(tap,e,7))flushTap();
    pointer={id:e.pointerId,point:point(e),clientX:e.clientX,clientY:e.clientY};
    photo.setPointerCapture(e.pointerId);
    if(e.pointerType!=='touch'){
      const rect=monitor.getBoundingClientRect();
      keyboard.style.left=(e.clientX-rect.left)+'px';keyboard.style.top=(e.clientY-rect.top)+'px';
      keyboard.focus({preventScroll:true});
    }
  };
  photo.onpointermove=e=>{
    if(!editable()||pointer||e.buttons||e.pointerType==='touch')return;
    if(tap&&near(tap,e,7))return;
    flushTap();send({type:'move',...point(e)});
  };
  photo.onpointerup=e=>{
    if(!editable()||e.pointerId!==pointer?.id)return;
    const start=pointer;
    pointer=undefined;
    const end=point(e);
    if(!near(start,e,5)){
      flushTap();send({type:'drag',...start.point,toX:end.x,toY:end.y});
    }else if(tap&&near(tap,e,7)){
      clearTimeout(tap.timer);tap=undefined;send({type:'doubleClick',...end});
    }else{
      flushTap();
      tap={clientX:e.clientX,clientY:e.clientY,point:end,timer:setTimeout(flushTap,250)};
    }
  };
  photo.onpointercancel=photo.onlostpointercapture=()=>{pointer=undefined};
  photo.oncontextmenu=e=>{if(editable())e.preventDefault()};
  photo.addEventListener('wheel',e=>{
    if(!editable()||e.ctrlKey||e.metaKey)return;
    e.preventDefault();flushTap();
    const scale=e.deltaMode===1?16:e.deltaMode===2?photo.clientHeight:1;
    send({type:'wheel',...point(e),deltaX:clamp(e.deltaX*scale),deltaY:clamp(e.deltaY*scale)});
  },{passive:false});

  // Only the focused capture field accepts keys. Composition remains local
  // until the IME commits, and a paste is sent as plain text, never Ctrl+V.
  typing.onclick=()=>{if(editable())keyboard.focus({preventScroll:true})};
  keyboard.onfocus=()=>typing.setAttribute('aria-pressed','true');
  keyboard.onblur=()=>typing.setAttribute('aria-pressed','false');
  function warn(message){
    status.textContent=message;status.hidden=false;status.toggleAttribute('data-warning',true);
  }
  function insert(text){
    if(!editable()||!text)return;
    flushTap();
    if(text.length>2048)return warn('超过 2048 个字符，未发送。请分段粘贴。');
    if(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text))return warn('仅支持单行纯文本，未发送换行或控制字符。');
    send({type:'text',text});
  }
  function key(value){flushTap();send({type:'key',key:value})}
  keyboard.onpaste=e=>{
    e.preventDefault();
    if(!composing)insert(e.clipboardData?.getData('text/plain'));
  };
  keyboard.addEventListener('compositionstart',()=>{composing=true});
  keyboard.addEventListener('compositionend',e=>{
    if(!composing)return;
    composing=false;keyboard.value='';insert(e.data);
  });
  keyboard.oninput=e=>{
    if(!composing&&!e.isComposing){
      const text=keyboard.value;keyboard.value='';
      if(e.inputType!=='insertFromComposition')insert(text);
    }
  };
  keyboard.onbeforeinput=e=>{
    if(!editable()||composing||e.isComposing)return;
    const mapped={deleteContentBackward:'Backspace',deleteContentForward:'Delete',
      insertLineBreak:'Enter',insertParagraph:'Enter'}[e.inputType];
    if(mapped){e.preventDefault();key(mapped)}
  };
  keyboard.onkeydown=e=>{
    if(!editable()||composing||e.isComposing||e.keyCode===229||e.altKey)return;
    const k=e.key;
    const nav=['Tab','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(k);
    let mapped;
    if(e.ctrlKey||e.metaKey){
      const lower=k.toLowerCase();
      if(e.shiftKey?lower==='z':['a','y','z'].includes(lower))mapped='Control+'+(e.shiftKey?'Shift+':'')+lower;
    }else if(e.shiftKey&&nav)mapped='Shift+'+k;
    else if(!e.shiftKey&&(nav||['Enter','Escape','Backspace','Delete','PageUp','PageDown'].includes(k)))mapped=k;
    else if(k===' ')mapped='Space';
    if(mapped){e.preventDefault();key(mapped)}
  };
  function clear(message){
    frameReady=false;
    resetInput();paint();
    photo.hidden=true;photo.removeAttribute('src');
    note.textContent=message;note.hidden=false;
  }
  function stop(message=''){
    stream?.close();stream=control=pending=undefined;
    clear(message);
  }
  photo.onload=()=>{
    if(photo.hidden||frameReady||!stream)return;
    frameReady=true;paint();
  };
  photo.onerror=()=>clear('暂时无法显示画面');
  function connect(){
    stop('正在连接画面…');
    if(!selected||monitor.hidden||document.hidden)return;
    const source=stream=new EventSource(address());
    source.addEventListener('control',event=>{
      if(source!==stream)return;
      const message=JSON.parse(event.data);
      if(message.viewer===control?.viewer&&message.revision<=control.revision)return;
      resetInput();
      control=message;pending=undefined;
      paint();requests();
    });
    source.onmessage=event=>{
      if(source!==stream)return;
      const message=JSON.parse(event.data);
      if(message.state==='switched'){
        expand(false);
        watching.querySelector('b').textContent='';
        watching.querySelector('span').textContent='另一看板已切换视角，可重新开启。';
        watching.hidden=false;
      }else if(message.state==='frame'){
        photo.src='data:image/jpeg;base64,'+message.jpeg;
        note.hidden=true;photo.hidden=false;
      }else clear(message.state==='hidden'?'登录认证中（画面已隐藏）':'等待当前账号进入业务页面');
    };
    source.onerror=()=>{
      if(source!==stream)return;
      control=pending=undefined;
      clear(source.readyState===EventSource.CLOSED?'画面已断开':'正在重新连接画面…');
    };
  }
  function describe(){
    watching.hidden=monitor.hidden;
    if(watching.hidden){
      watching.querySelector('b').textContent=watching.querySelector('span').textContent='';
      return;
    }
    const laneId=data.views?.find(v=>v.account===selected)?.lane;
    const lane=data.lanes?.find(l=>l.id===laneId);
    watching.querySelector('b').textContent=lane?.branchId||data.current||'';
    watching.querySelector('span').textContent=lane?.step||data.phase;
  }
  function expand(open){
    monitor.hidden=!open;
    views.hidden=!open&&!data.lanes?.some(l=>l.id);
    describe();
    toggle.setAttribute('aria-expanded',String(open));
    toggle.querySelector('span').textContent=open?'关闭实时画面':'开启实时画面';
    if(open)connect();else stop();
    requests();
  }
  toggle.onclick=()=>expand(monitor.hidden);
  function select(account){
    selected=account;
    for(const button of views.children)button.setAttribute('aria-pressed',String(button.dataset.account===selected));
    describe();connect();requests();
  }
  function requests(){
    const changes=data.handoffs||[];
    const locked=changes.find(item=>item.phase!=='waiting');
    const disabled=account=>!!locked&&locked.account!==account;
    toggle.disabled=monitor.hidden&&(!selected||disabled(selected));
    for(const button of views.children)button.disabled=disabled(button.dataset.account);
    const key=JSON.stringify([changes,selected,monitor.hidden,viewKey]);
    if(key===handoffKey)return;
    handoffKey=key;
    paint();
    handoffs.replaceChildren();
    for(const entry of changes){
      const {account,phase,reason}=entry;
      if(!monitor.hidden&&selected===account)continue;
      const card=document.createElement('div'),title=document.createElement('strong'),name=document.createElement('span');
      title.textContent=phase==='waiting'?(reason==='requested'?'需要你操作':'AI 已暂停'):phase==='human'?'另一看板正在操作':
        phase==='returning'?'正在交还 AI':'正在停止 AI';
      const view=data.views?.find(v=>v.account===account);
      name.textContent=[view?.lane,account].filter(Boolean).join(' · ');
      card.append(title,name);
      if(view&&phase==='waiting'){
        const button=document.createElement('button');
        button.type='button';button.disabled=disabled(account);button.textContent='查看画面';
        button.onclick=()=>{
          if(selected!==account)select(account);
          if(monitor.hidden)expand(true);
          monitor.scrollIntoView({block:'nearest'});
        };
        card.append(button);
      }
      handoffs.append(card);
    }
  }
  document.addEventListener('visibilitychange',connect);
  window.addEventListener('pagehide',()=>stop());
  return progress=>{
    data=progress;
    const choices=data.views||[];
    panel.hidden=!choices.length&&!data.handoffs?.length;
    const key=JSON.stringify(choices);
    if(key!==viewKey){
      viewKey=key;
      views.replaceChildren(...choices.map(({account,lane})=>{
        const button=document.createElement('button');
        button.type='button';button.dataset.account=account;
        button.textContent=lane?lane+' · '+account:account;
        button.setAttribute('aria-pressed',String(account===selected));
        button.onclick=()=>{if(selected!==account)select(account)};
        return button;
      }));
      if(!choices.some(v=>v.account===selected)){
        if(!monitor.hidden)expand(false);
        select(choices[0]?.account);
      }
      views.hidden=monitor.hidden&&!choices.some(v=>v.lane);
    }
    if(!monitor.hidden)describe();
    requests();
  };
})();
`;
