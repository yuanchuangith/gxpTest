export const fleetScript=String.raw`
(()=>{
  const home=$('fleet'),nav=$('fleet-nav'),search=$('fleet-search'),filter=$('fleet-filter');
  const cards=$('fleet-cards'),rail=$('fleet-rail'),others=$('fleet-others'),queue=$('fleet-queue');
  const empty=$('fleet-empty'),pages=$('fleet-pages'),notice=$('fleet-alert');
  const icons={
    desktop:'M8 21h8m-4-3v3M2 4h20v14H2zM2 14h20',
    expand:'M9 4H4v5M15 4h5v5M4 15v5h5m11-5v5h-5',
    lock:'M5 11h14v10H5zM8 11V7a4 4 0 1 1 8 0v4m-4 4v2',
    next:'m9 5 7 7-7 7'
  };
  function icon(name){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('aria-hidden','true');svg.setAttribute('viewBox','0 0 24 24');
    const path=document.createElementNS(svg.namespaceURI,'path');
    path.setAttribute('d',icons[name]);svg.append(path);return svg;
  }
  const groupNames={all:'全部',live:'运行中',wait:'需处理',reserved:'预留',idle:'空闲'};
  const terminal=t=>['FINISHED','STOPPED'].includes(t.status);
  const ownerId=owner=>owner?.split(':')[0];
  const branchId=owner=>owner?.split(':').slice(1).join(':');
  const unique=items=>[...new Set(items.filter(Boolean))];
  const label=parts=>parts.filter(Boolean).join(' · ');
  const badge=(value,tone)=>{
    const state=element('span',value,'device-state');state.dataset.tone=tone;return state;
  };
  const active=t=>['RUNNING','NEEDS_BATCH','OBSERVING','NEEDS_NATIVE','PAUSING','STOPPING'].includes(t.status);
  const handoffName={waiting:'待接管',human:'本人操作中',stopping:'正在停止 AI',returning:'正在交还 AI'};
  let current='monitor',group='all',layout='grid',page=0,source,retryFleet,state,devices=[],jobs=[];
  let selectedAccount,lookup=new Map();
  function describeInstance(i,lease){
    const {account,progressId,stage,headless,open}=i;
    const t=lookup.get(progressId||ownerId(lease?.owner));
    const lane=t?.lanes?.find(l=>l.accounts.includes(account));
    const handoff=t?.handoffs?.find(h=>h.account===account);
    const role=i.role||lane?.role;
    const branch=i.branch||lane?.branchId||branchId(lease?.owner)||t?.current;
    const step=lane?.step||t?.phase;
    const auth=['manual','challenge','conflict','missing','blocked','unrecognized','unverified'].includes(stage);
    const idle=!t&&!lease&&!auth&&(!open||stage==='ready'||stage==='visible');
    const reserved=lease&&!progressId&&(!stage||['closed','ready','visible'].includes(stage));
    const kind=handoff||auth?'wait':reserved?'reserved':lane?.pending?'wait':idle?'idle':'live';
    const title=handoff?handoffName[handoff.phase]:auth?i.label:reserved?'已预留':lane?.pending?'待核回执':
      idle?'空闲':i.canView?lane?.ready?'待操作组':'运行中':i.label||'等待绑定';
    const execution=!open?'':headless?'无头':'可见 · 只读';
    return {...i,t,branch,step,title,kind,auth,handoff,reserved,execution,
      tone:reserved?'other':kind,role:roleName[role]||role,lane:i.lane||lane?.id};
  }
  function project(){
    lookup=new Map(state.tasks.map(t=>[t.id,t]));
    const leases=new Map(state.leases.held.map(h=>[h.account,h]));
    const instances=new Map(state.instances.map(i=>[i.account,i]));
    // A dual-sign lease can reserve a second account before Chrome exists.
    // Show the reservation, never count it as an open browser.
    for(const account of leases.keys())if(!instances.has(account))instances.set(account,{account,open:false});
    devices=[...instances.values()].map(i=>describeInstance(i,leases.get(i.account)));
    const all=new Map(lookup);
    for(const id of [...state.queue.map(q=>ownerId(q.id)),...state.leases.waiting.map(w=>ownerId(w.owner))])
      if(!all.has(id))all.set(id,{id,title:id.slice(0,8),status:'QUEUED',unbound:true});
    jobs=[...all.values()].map(t=>{
      const owned=devices.filter(d=>d.t?.id===t.id);
      const occupied=state.leases.held.filter(h=>ownerId(h.owner)===t.id).map(h=>h.account);
      const held=state.leases.waiting.filter(w=>ownerId(w.owner)===t.id);
      const waiting=unique(held.flatMap(w=>w.accounts));
      const entries=state.queue.filter(q=>ownerId(q.id)===t.id);
      const blockers=unique([...entries.map(q=>q.blockedBy),...waiting.map(a=>leases.get(a)?.owner)])
        .map(owner=>label([lookup.get(ownerId(owner))?.title||ownerId(owner).slice(0,8),branchId(owner)]));
      const reasons=unique([...entries.map(q=>q.reason==='等待账号租约'&&waiting.length?'':q.reason),
        waiting.length?'等待 '+waiting.join('、'):'',blockers.length?'占用方：'+blockers.join('、'):'']);
      const accounts=unique([...occupied,...owned.map(d=>d.account),...waiting,...(t.lanes||[]).flatMap(l=>l.accounts)]);
      const need=owned.find(d=>d.handoff||d.auth);
      const urgent=!!need||t.handoffs?.length||t.status==='AWAITING_CONFIRMATION';
      const receipt=t.hasPending&&(!active(t)||t.status==='NEEDS_BATCH');
      const section=urgent?'need':receipt?'receipt':terminal(t)?'ended':reasons.length?'waiting':active(t)?'running':'other';
      return {...t,accounts,owned,need,section,reasons};
    });
  }

  // Only mount a capture while its tile intersects the viewport. The request,
  // pixels and expiry timer belong to this exact account and attempt.
  const previews=new Map();
  function clearImage(slot,title='等待画面',hint=''){
    slot.image.hidden=true;slot.image.removeAttribute('src');
    slot.caption.hidden=true;slot.mask.hidden=false;
    slot.mask.querySelector('strong').textContent=clean(title);
    slot.mask.querySelector('small').textContent=clean(hint);
  }
  function stop(slot){
    clearTimeout(slot.timer);clearTimeout(slot.expire);
    slot.request?.abort();slot.request=undefined;
    clearImage(slot);
  }
  function unmount(card){
    const slot=previews.get(card);
    if(!slot)return;
    stop(slot);intersection.unobserve(slot.shot);previews.delete(card);
  }
  const visible=slot=>slot.onScreen&&!document.hidden&&!document.fullscreenElement&&slot.shot.isConnected;
  async function capture(slot){
    if(slot.request||!visible(slot))return;
    const abort=slot.request=new AbortController();
    const timeout=setTimeout(()=>abort.abort(),4500);
    try{
      const response=await fetch(slot.url,{cache:'no-store',signal:abort.signal});
      const frame=response.ok?await response.json():{state:'idle'};
      if(slot.request!==abort||!visible(slot))return;
      clearTimeout(slot.expire);
      if(frame.state==='frame'){
        slot.image.src='data:image/jpeg;base64,'+frame.jpeg;
        slot.image.hidden=false;slot.mask.hidden=true;slot.caption.hidden=false;
        slot.expire=setTimeout(()=>clearImage(slot),2600);
      }else if(frame.state==='hidden')clearImage(slot,'画面已隐藏','登录、签名或敏感页面不传图');
      else clearImage(slot,'等待绑定业务页');
    }catch{
      if(slot.request===abort)clearImage(slot,'画面暂不可用');
    }finally{
      clearTimeout(timeout);
      if(slot.request===abort){
        slot.request=undefined;
        if(visible(slot))slot.timer=setTimeout(()=>capture(slot),2000);
      }
    }
  }
  function sync(slot){
    clearTimeout(slot.timer);
    if(visible(slot))capture(slot);else stop(slot);
  }
  const intersection=new IntersectionObserver(entries=>{
    for(const entry of entries){
      const slot=previews.get(entry.target.parentElement);
      if(slot?.shot!==entry.target)continue;
      slot.onScreen=entry.isIntersecting;sync(slot);
    }
  });
  for(const name of ['visibilitychange','fullscreenchange'])document.addEventListener(name,()=>{
    for(const slot of previews.values())sync(slot);
  });
  function fillShot(card,d){
    const shot=card.querySelector('.device-shot');
    if(shot.hidden||!d.canView){
      unmount(card);
      const mask=element('span','','device-mask');
      let title=d.label||'等待绑定业务页',hint=d.action||d.detail;
      if(d.reserved){title='账号已预留';hint=d.open?'等待本次任务绑定':'尚未打开专用浏览器'}
      else if(d.kind==='idle'){title=d.open?'会话可复用':'未打开浏览器';hint='等待下一个任务'}
      else if(d.auth){title=d.label;hint=d.action||'画面已隐藏'}
      mask.append(icon(d.auth?'lock':'desktop'),element('strong',title),element('small',hint));
      shot.replaceChildren(mask);return;
    }
    const key=JSON.stringify([d.progressId,d.account,d.runId,d.branch,d.lane,d.headless,d.stage]);
    let slot=previews.get(card);
    if(slot?.key!==key){
      unmount(card);
      const image=element('img'),caption=element('span','','device-caption'),mask=element('span','','device-mask');
      image.alt=d.account+' 只读预览';image.draggable=false;
      mask.append(icon('lock'),element('strong'),element('small'));
      shot.replaceChildren(image,mask,caption);
      const url=location.pathname+'/thumb/'+encodeURIComponent(d.account)+'?task='+encodeURIComponent(d.progressId);
      slot={image,caption,mask,shot,key,url};
      clearImage(slot,'正在读取画面…');
      previews.set(card,slot);intersection.observe(shot);
    }
    slot.caption.replaceChildren(element('b',d.execution));
  }
  function elapsed(t){
    const time=(active(t)?Date.now():Date.parse(t.updated))-Date.parse(t.started);
    const seconds=Math.max(0,Math.floor(time/1000))||0;
    return [Math.floor(seconds/3600),Math.floor(seconds/60%60),seconds%60].map(x=>String(x).padStart(2,'0')).join(':');
  }
  function device(card,d,small){
    const {t,role,account,branch,step}=d;
    const head=card.firstChild,meta=card.lastChild;
    card.disabled=!t;
    card.dataset.account=account;
    card.setAttribute('aria-label',label([account,d.title,t?.title,d.canFocus?'查看实时画面':t?'查看任务详情':'']));
    card.onclick=()=>openJob(t,d);
    head.replaceChildren(icon('desktop'),element('strong',account),element('small',label([role,d.lane])),badge(d.title,d.tone));
    if(t)head.append(icon('expand'));
    card.children[1].hidden=!small&&layout==='list';
    fillShot(card,d);
    const footer=element('span','','device-foot');
    const text=branch==='SMOKE'&&t?label([t.title,t.id.slice(0,8)]):label([branch,t?.title])||d.execution||'暂无任务';
    const heading=element('span',text,'device-title');
    heading.title=clean(text);
    footer.append(element('span',label([layout==='list'&&d.execution,step||d.detail])||'等待分配'));
    if(t?.total){
      const track=element('span','','device-track'),bar=element('i');
      bar.style.width=Math.min(100,100*t.done/t.total)+'%';
      track.append(bar);
      footer.append(track,element('span',t.done+' / '+t.total));
    }
    if(t){
      const time=element('time',elapsed(t),'device-time');
      time.dataset.task=t.id;footer.append(time);
    }
    meta.replaceChildren(heading,footer);
  }
  // Keep mounted pictures when only progress text changes. Never reuse the
  // same slot across account or attempt boundaries.
  function display(target,rows){
    const existing=new Map(Array.from(target.children,c=>[c.dataset.account,c]));
    for(const [index,row] of rows.entries()){
      let card=existing.get(row.account);
      if(!card){
        card=element('button','','device');
        card.append(element('span','','device-head'),element('span','','device-shot'),element('span','','device-meta'));
      }
      existing.delete(row.account);
      if(target.children[index]!==card)target.insertBefore(card,target.children[index]||null);
      device(card,row,target===others);
    }
    for(const card of existing.values()){unmount(card);card.remove()}
  }

  function jobRow(t){
    const row=button('','queue-job',()=>openJob(t,t.need));
    row.disabled=!!t.unbound;
    row.dataset.task=t.id;
    const identity=element('span'),info=element('span'),summary=element('span');
    const title=element('strong',t.title,'queue-title');title.title=clean(t.title);
    const id=element('small',label([t.id.slice(0,8),t.current,t.updated&&at(t.updated)]));id.title=t.id;
    identity.append(title,id);
    const modes=unique((t.lanes||[]).map(l=>mode[l.mode]));
    const route=modes.join('、')||mode[t.mode]||(t.mode==='task'?'清单验收':'');
    const reason=unique([...(t.lanes||[]).map(l=>l.routeReason),t.routeReason]).join('；');
    info.append(element('strong',t.accounts.join(' + ')||route||'等待分配','device-login'));
    if(t.reasons.length)info.append(element('span',label(t.reasons),'queue-blocked'));
    if(t.need?.action)info.append(element('small',t.need.action,'queue-blocked'));
    if(!t.reasons.length||reason)info.append(element('small',reason||label([t.accounts.length&&route,t.phase])));
    const name=t.need?.title||(t.section==='waiting'?'排队中':status[t.status]||t.status);
    summary.append(badge(name,({waiting:'other',receipt:'wait',need:'wait',running:'live'})[t.section]||''));
    if(t.total)summary.append(element('small',t.done+' / '+t.total+' 已完成'));
    row.append(identity,info,summary);
    if(!row.disabled)row.append(icon('next'));
    return row;
  }
  function showEmpty(title,text,action,click){
    empty.hidden=false;empty.querySelector('h2').textContent=title;empty.querySelector('p').textContent=text;
    const button=empty.querySelector('button');button.hidden=!action;
    button.textContent=action||'';button.onclick=click||null;
  }
  const matches=values=>values.some(v=>String(v??'').toLowerCase().includes(search.value.trim().toLowerCase()));
  function drawQueue(){
    const selected=jobs.filter(t=>matches([t.id,t.title,t.current,t.phase,t.routeReason,...t.accounts,...t.reasons,
      ...(t.lanes||[]).flatMap(l=>[l.id,l.branchId,l.routeReason])]));
    const focused=queue.contains(document.activeElement)&&document.activeElement.dataset.task;
    const groups={need:'需要本人处理',receipt:'待核回执',waiting:'排队中',running:'执行中',other:'计划与断点',ended:'最近结束'};
    queue.replaceChildren();
    for(const [kind,name] of Object.entries(groups)){
      const list=selected.filter(t=>t.section===kind);
      if(!list.length)continue;
      const box=element('section','','panel'),head=element('div','','queue-heading');
      head.append(element('h2',name),element('span',list.length+' 个任务'));
      box.append(head,...list.map(jobRow));queue.append(box);
    }
    if(focused)queue.querySelector('[data-task="'+CSS.escape(focused)+'"]')?.focus({preventScroll:true});
    if(!jobs.length)showEmpty('暂无任务','新计划和正在执行的任务会在这里显示。');
    else if(!selected.length)noMatches();
  }
  function noMatches(){
    showEmpty('没有匹配的结果','换个关键词，或查看所有状态。','清除筛选',()=>{
      group='all';page=0;search.value='';draw();
    });
  }
  function drawMonitor(){
    const list=devices.filter(d=>matches([d.account,d.role,d.title,d.branch,d.lane,d.step,d.t?.id,d.t?.title]));
    for(const b of filter.children){
      b.setAttribute('aria-pressed',String(b.dataset.group===group));
      const count=list.filter(d=>b.dataset.group==='all'||d.kind===b.dataset.group).length;
      b.lastChild.textContent=count;
      b.hidden=!count&&b.dataset.group==='reserved'&&group!=='reserved';
    }
    const rows=list.filter(d=>group==='all'||d.kind===group);
    const pageCount=Math.ceil(rows.length/6);
    page=Math.max(0,Math.min(pageCount-1,page));
    pages.hidden=pageCount<2;
    pages.firstElementChild.disabled=page===0;pages.lastElementChild.disabled=page>=pageCount-1;
    pages.querySelector('span').textContent=(page+1)+' / '+pageCount;
    cards.classList.toggle('dense',rows.length>4);
    cards.dataset.layout=layout;
    display(cards,rows.slice(page*6,page*6+6));
    if(!devices.length)showEmpty('等待专用浏览器','任务绑定账号后，实例状态会自动出现在这里。',
      jobs.length?'查看任务队列 →':'',()=>navigate('queue'));
    else if(!rows.length)noMatches();
  }
  function drawRail(){
    if(current!=='detail')return;
    const account=$('views').querySelector('[aria-pressed=true]')?.dataset.account||selectedAccount;
    const rows=data&&!$('viewer').hidden?devices.filter(d=>d.account!==account&&d.open):[];
    rail.hidden=!rows.length;
    display(others,rows);
  }
  const selectedObserver=new MutationObserver(drawRail);
  selectedObserver.observe($('views'),{childList:true,subtree:true,attributes:true,attributeFilter:['aria-pressed']});
  selectedObserver.observe($('viewer'),{attributes:true,attributeFilter:['hidden']});
  function draw(){
    empty.hidden=pages.hidden=notice.hidden=true;
    const monitor=current==='monitor';
    cards.hidden=!monitor;queue.hidden=current!=='queue';
    $('fleet-tools').hidden=!monitor||!devices.length;
    const waiting=jobs.filter(t=>t.section==='waiting').length;
    const needs=jobs.filter(t=>t.section==='need');
    $('fleet-wait').hidden=!waiting;put('fleet-wait',waiting);
    if(current==='health'){if(state)link('已连接','live');return}
    if(current==='detail'){drawRail();return}
    put('fleet-title',monitor?'浏览器实例':'任务队列');
    document.title=$('fleet-title').textContent+' · GXP 测试控制台';
    if(!state){
      put('fleet-meta','连接中断，正在重连…');
      showEmpty('等待服务恢复','恢复连接后会自动更新，不会重放业务操作。');
      return;
    }
    link('已连接','live');
    const running=jobs.filter(t=>t.section==='running').length;
    const receipts=jobs.filter(t=>t.section==='receipt').length;
    put('fleet-meta',monitor?label([devices.filter(d=>d.open).length+' 个已打开',
      state.leases.held.length+' 个账号占用中','并发上限 '+state.capacity]):
      label([running+' 个执行中',waiting+' 个排队中',receipts&&receipts+' 个待核回执',needs.length+' 个需本人处理']));
    if(!monitor){drawQueue();return}
    if(needs.length){
      const t=needs[0];
      notice.hidden=false;
      notice.replaceChildren(element('b',needs.length+' 个任务需要本人处理'),
        element('p',label([t.need?.account,t.need?.title||status[t.status],t.title])),
        button(needs.length>1?'查看全部 →':t.need?.canFocus?'查看画面 →':'查看详情 →','link',
          ()=>needs.length>1?navigate('queue'):openJob(t,t.need)));
    }
    drawMonitor();
  }
  function navigate(view,id='',device){
    current=view;selectedAccount=device?.account;
    for(const b of nav.children)b.setAttribute('aria-pressed',String(b.dataset.show===view));
    disconnect();waitForTask('正在读取任务…');
    home.hidden=view==='detail'||view==='health';standby.hidden=view!=='detail';
    skillHealth?.(view==='health');
    $('picker').hidden=true;
    display(cards,[]);display(others,[]);queue.replaceChildren();
    requestedViewer=undefined;
    if(view==='detail'){
      task=id;
      if(device)requestedViewer={id,account:device.account,open:device.canFocus};
      follow();
    }else{
      task='';
      if(!state)link('重新连接','warn');
    }
    draw();window.scrollTo(0,0);
  }
  function openJob(t,device){
    if(!t||t.unbound)return;
    if(device?.canView&&!device.canFocus){
      message('另一个标签正由本人操作，交还 AI 后可切换实时画面。');return;
    }
    navigate('detail',t.id,device);
  }
  onEvicted=()=>{
    navigate('queue');message('原任务已退出看板，请重新选择。');
  };
  for(const b of nav.children)b.onclick=()=>{
    if(b.dataset.show===current)return;
    search.value='';page=0;group='all';navigate(b.dataset.show);
  };
  rail.querySelector('button').onclick=()=>navigate('monitor');
  for(const [key,name] of Object.entries(groupNames)){
    const b=button(name,'',()=>{group=key;page=0;draw()});
    b.dataset.group=key;b.append(element('b'));filter.append(b);
  }
  for(const b of $('fleet-layout').children)b.onclick=()=>{
    layout=b.dataset.layout;
    for(const other of $('fleet-layout').children)other.setAttribute('aria-pressed',String(other===b));
    draw();
  };
  pages.firstElementChild.onclick=()=>{page--;draw();home.scrollIntoView()};
  pages.lastElementChild.onclick=()=>{page++;draw();home.scrollIntoView()};
  search.oninput=()=>{page=0;draw()};
  setInterval(()=>{
    if(document.hidden||current!=='monitor')return;
    for(const time of cards.querySelectorAll('time')){
      const t=lookup.get(time.dataset.task);if(t&&active(t))time.textContent=elapsed(t);
    }
  },1000);
  function release(){
    clearTimeout(retryFleet);source?.close();source=undefined;
    display(cards,[]);display(others,[]);rail.hidden=true;
  }
  function connect(){
    const live=source=new EventSource(location.pathname+'/fleet');
    live.addEventListener('fleet',e=>{
      if(source!==live)return;
      state=JSON.parse(e.data);
      project();draw();
    });
    live.onerror=()=>{
      if(source!==live)return;
      release();state=undefined;jobs=[];devices=[];queue.replaceChildren();
      if(current!=='detail')link('重新连接','warn');
      draw();retryFleet=setTimeout(connect,1500);
    };
  }
  window.addEventListener('pagehide',release);
  window.addEventListener('pageshow',event=>{if(event.persisted)connect()});
  connect();
})();
`;
