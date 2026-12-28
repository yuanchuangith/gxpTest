export const healthScript=String.raw`
const skillHealth=(()=>{
  const pane=$('health'),list=$('health-list'),dialog=$('health-dialog'),content=$('health-content');
  const states={OPEN:'待排查',REPAIR:'待修复',FIXED:'已修待实测',VERIFIED:'已验证',RECURRED:'复发'};
  const categories={skill:'技能故障',business:'业务问题',prerequisite:'前置不足',environment:'环境问题',unknown:'未分类'};
  const sources={operation:'操作记录',quick:'定向快测',historical:'历史记录',service:'本机服务'};
  const fields={versions:'版本',accounts:'账号',lanes:'泳道',pages:'页面',action:'动作'};
  const field=key=>$('health-'+key),keys=Object.keys(fields);
  const endpoint=location.pathname+'/health';
  const join=values=>values.filter(Boolean).join(' · ');
  const operation=i=>join([i.action,i.control&&!i.action.includes(i.control)&&i.control]);
  const identity=i=>join([i.lanes.join('、'),i.accounts.join('、'),i.roles.map(r=>roleName[r]||r).join('、')]);
  const items=(item,key)=>key==='action'?[item.action]:item[key];
  const last=item=>item.history.at(-1)?.at??item.lastAt;
  const date=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const stamp=value=>Number.isFinite(Date.parse(value))?date.format(new Date(value)):'未记录';
  function compactTime(name,value){
    const full=stamp(value);
    const current=new Date(value).getFullYear()===new Date().getFullYear();
    const el=element('time',name+' '+full.slice(current?5:0,16));
    el.title=name+' '+full;el.dateTime=value;return el;
  }
  const badge=state=>{
    const label=element('span',states[state],'pill');
    label.dataset.state=state;return label;
  };
  function facts(entries){
    const box=element('dl','','health-facts');
    for(const [name,value] of entries){
      const text=Array.isArray(value)?value.join('、'):value;
      if(text||text===0)box.append(element('dt',name),element('dd',text));
    }
    return box;
  }
  let snapshot,state='',selected='',scroll=0,request,modalRequest;
  const category=field('category'),search=field('search'),time=field('time'),more=field('more');
  const available=field('states'),alert=field('alert');
  const narrow=matchMedia('(max-width:800px)');
  const back=()=>{
    pane.classList.remove('inspect');
    list.querySelector('[aria-current=true]')?.focus({preventScroll:true});
    window.scrollTo(0,scroll);
  };
  field('back').onclick=back;
  function filters(){
    for(const key of keys){
      const el=field(key),previous=el.value;
      const values=new Set(snapshot.items.flatMap(item=>items(item,key)).filter(Boolean));
      if(previous)values.add(previous);
      el.replaceChildren(new Option('全部'+fields[key],''),
        ...[...values].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true})).map(v=>new Option(clean(v),v)));
      el.value=previous;
    }
  }
  function select(){
    const text=search.value.trim().toLowerCase();
    const since=time.value?Date.now()-Number(time.value)*86400000:0;
    return snapshot.items.filter(item=>
      (!category.value||item.category===category.value)&&(!since||Date.parse(item.lastAt)>=since)&&
      keys.every(key=>!field(key).value||items(item,key).includes(field(key).value))&&
      (!text||[item.summary,item.id,item.issueId,item.control,item.target,...item.caseIds,...item.roles,...(item.downstream||[]),
        ...keys.flatMap(key=>items(item,key))].some(v=>v?.toLowerCase().includes(text))));
  }
  function row(item){
    const b=button('','health-item',()=>{
      selected=item.id;
      list.querySelector('[aria-current=true]')?.removeAttribute('aria-current');
      b.setAttribute('aria-current','true');
      detail(item);
      if(narrow.matches){
        scroll=window.scrollY;pane.classList.add('inspect');
        window.scrollTo(0,0);field('back').focus({preventScroll:true});
      }
    });
    if(item.id===selected)b.setAttribute('aria-current','true');
    const top=element('span','','split'),meta=element('span','','health-meta');
    top.append(element('span',operation(item)||categories[item.category],'tag'),badge(item.state));
    meta.append(element('span',join(['发生 '+item.count+' 次',item.tasks&&item.tasks+' 个任务',item.pending?'待核回执':''])));
    const times=element('span','','health-meta');
    times.append(compactTime('首次',item.firstAt),compactTime('最近',item.lastAt));
    b.append(top,element('strong',item.summary),meta,times);
    const verified=item.history.findLast(event=>event.state==='VERIFIED');
    if(verified){
      const result=element('span','','health-meta');
      result.append(compactTime(item.state==='VERIFIED'?'验证通过':'上次验证通过',verified.at));
      if(verified.version)result.append(element('span','版本 '+verified.version));
      b.append(result);
    }
    return b;
  }
  function detail(item){
    const info=field('info'),head=element('div','','health-meta');
    head.append(badge(item.state),element('span',join([categories[item.category],sources[item.source],item.issueId])));
    info.replaceChildren(head,element('h2',item.summary));
    if(item.state==='RECURRED')info.append(element('p','实测验证后再次发生，请对照时间线中的验证证据。','alert bad'));
    if(item.pending)info.append(element('p','有待核写入。只能核对原单回执，不得重放操作。','alert'));
    info.append(facts([
      ['影响范围',join(['发生 '+item.count+' 次',item.tasks?'涉及 '+item.tasks+' 个任务':'未关联任务',item.runs&&item.runs+' 个批次'])],
      ['首次发生',stamp(item.firstAt)],['最近发生',stamp(item.lastAt)],['技能版本',item.versions.length?item.versions:'未记录'],
      ['页面',item.pages],['动作与控件',operation(item)],['核验目标',item.target],
      ['执行身份',identity(item)],['涉及用例',item.caseIds],['下游分支',item.downstream]
    ]));
    const actions=element('div','','health-buttons');
    actions.append(button('查看证据','',()=>evidence(item.evidenceId)),
      button(item.pending?'查看回执核对范围':'查看复测范围','',()=>scope(item)));
    if(item.category==='skill'&&item.state!=='VERIFIED')actions.append(button('登记进度','',()=>note(item)));
    const timeline=element('div','','timeline');
    for(const event of [...item.history].reverse().sort((a,b)=>b.at.localeCompare(a.at))){
      const block=element('div','','event'),body=element('div'),caption=element('div','','caption');
      caption.append(badge(event.state),element('time',stamp(event.at)));
      if(event.evidenceId)caption.append(button('查看证据','link',()=>evidence(event.evidenceId)));
      body.append(caption,element('p',event.note));
      if(event.verification)body.append(element('p','验证步骤：'+event.verification,'health-verification'));
      const meta=event.operator==='执行器'?[event.operator,event.version,event.target]:
        ['修复人 '+event.operator,'适用版本 '+(event.appliesTo||event.version)];
      body.append(element('small',join(meta)));
      block.append(dot(event.state==='RECURRED'?'var(--bad)':event.state==='VERIFIED'?'var(--teal)':'#95aba8'),body);
      timeline.append(block);
    }
    info.append(actions,element('h3','处理时间线'),timeline);
  }
  function draw(reset=false){
    if(!snapshot)return;
    const visible=select();
    for(const b of available.children){
      const n=b.dataset.state?visible.filter(i=>i.state===b.dataset.state).length:visible.length;
      b.setAttribute('aria-pressed',String(state===b.dataset.state));b.lastChild.textContent=n;
      b.disabled=!n&&!!b.dataset.state&&state!==b.dataset.state;
    }
    const active=[...keys,'time'].filter(k=>field(k).value).length;
    more.textContent=more.getAttribute('aria-expanded')==='true'?'收起筛选':'更多筛选'+(active?' ('+active+')':'');
    const rows=visible.filter(i=>!state||i.state===state).sort((a,b)=>Date.parse(b.lastAt)-Date.parse(a.lastAt));
    const old=rows.find(i=>i.id===selected),item=old||rows[0];
    if(!old||reset)pane.classList.remove('inspect');
    selected=item?.id||'';
    field('body').hidden=!item;field('empty').hidden=!!item;
    const focused=list.contains(document.activeElement);
    list.replaceChildren(...rows.map(row));
    if(reset)list.scrollTop=0;
    if(focused)list.querySelector('[aria-current=true]')?.focus({preventScroll:true});
    if(!item){
      const other=category.value==='skill'&&snapshot.items.length&&!snapshot.items.some(i=>i.category==='skill');
      field('empty').replaceChildren(element('b',!snapshot.items.length?'暂无故障记录':other?'暂无技能故障':'没有匹配的故障'),
        !snapshot.items.length?element('p','执行器遇到异常或阻塞时会自动记录。','meta'):
        button(other?'查看其他分类':'清除筛选','link',()=>resetFilters(other?'':'skill')));
      return;
    }
    put('health-count',rows.length+' 组问题');
    put('health-hits','发生 '+rows.reduce((count,i)=>count+i.count,0)+' 次 · 最近优先');
    detail(item);
  }
  function resetFilters(group='skill'){
    state='';category.value=group;
    for(const el of [time,search,...keys.map(field)])el.value='';
    draw(true);
  }
  category.add(new Option('全部分类',''));
  for(const [key,name] of Object.entries(categories))category.add(new Option(name,key));
  category.value='skill';
  for(const [key,name] of Object.entries({'':'全部',...states})){
    const b=button(name,'',()=>{state=key;draw(true)});
    b.dataset.state=key;b.append(element('b'));available.append(b);
  }
  more.onclick=()=>{more.setAttribute('aria-expanded',String(more.getAttribute('aria-expanded')!=='true'));draw()};
  search.oninput=()=>draw(true);
  for(const el of [category,time,...keys.map(field)])el.onchange=()=>draw(true);
  field('reset').onclick=()=>resetFilters();

  function modal(title){
    put('health-title',title);content.replaceChildren();
    dialog.showModal();
    return modalRequest=new AbortController();
  }
  dialog.querySelector('button').onclick=()=>dialog.close();
  dialog.onclose=()=>{if(!dialog.open){modalRequest?.abort();content.replaceChildren()}};
  async function evidence(id){
    const guard=modal('脱敏证据');
    const hint=element('p','正在读取证据…','meta');content.append(hint);
    try{
      const response=await fetch(endpoint+'/evidence/'+encodeURIComponent(id),{cache:'no-store',signal:guard.signal});
      if(!response.ok){
        hint.textContent=response.status===404?'该证据已清理或未登记，故障时间线仍可查看。':'证据读取失败，请稍后重试。';
        return;
      }
      const e=await response.json();
      if(guard.signal.aborted)return;
      const type={error:'操作异常',hang:'等待超时',verified:'实测验证',warning:'预警'};
      content.replaceChildren(element('strong',e.summary),facts([
        ['记录类型',join([type[e.kind],stamp(e.at)])],['技能版本',e.version],['任务',e.taskId],['批次',e.runId],
        ['分支',e.branchId],['用例',join([e.caseId,e.step!=null?'步骤 '+e.step:''])],['页面',e.page],['动作与控件',operation(e)],
        ['执行身份',join([e.lane,e.account,roleName[e.role]||e.role])],['核验目标',e.target]
      ]));
      if(e.pending)content.append(element('p','记录时存在待核写入。','alert'));
      if(e.details.length){
        const ul=element('ul');
        ul.append(...e.details.map(line=>element('li',line)));content.append(ul);
      }
      if(e.screenshot?.startsWith('data:image/png;base64,')){
        const img=element('img');img.alt='脱敏现场截图';
        img.onerror=()=>img.replaceWith(element('p','截图无法解码，仍可查看上方的文本证据。','meta'));
        img.src=e.screenshot;content.append(img);
      }else if(!e.details.some(line=>/截图|未采集画面/.test(line)))content.append(element('p','此记录没有可预览的脱敏截图。','meta'));
    }catch{hint.textContent='本机服务连接中断，请重试。'}
  }
  function scope(item){
    const guard=modal(item.pending?'回执核对范围':'复测范围');
    // Never turn a log message, page text or free-form repair note into instructions.
    const text=element('textarea');
    text.readOnly=true;text.rows=8;text.setAttribute('aria-label','请求内容');
    const lines=['请查看本机技能健康记录 '+item.id+'。',item.pending?
      '仅只读核对原单回执，保留断点。不得重试、另建、签名或提交。':
      '请核实原故障的目标、账号、版本和前置条件，只规划对应范围的复测。若有待核写入，仅核对原单回执。未经明确授权不执行。'];
    for(const [name,values] of [['用例',item.caseIds],['版本',item.versions],['泳道',item.lanes],['脱敏账号',item.accounts]]){
      const ids=values.filter(id=>/^[\w.*:-]{1,100}$/.test(id));
      if(ids.length)lines.push(name+'：'+ids.join('、'));
    }
    text.value=lines.join('\n');
    const feedback=element('p','','health-feedback');feedback.setAttribute('role','status');
    const buttons=element('div','','health-buttons');
    const copy=button(item.pending?'复制回执核对请求':'复制复测请求','',async()=>{
      copy.disabled=true;
      try{
        const response=await fetch(endpoint,{cache:'no-store',signal:guard.signal});
        if(!response.ok)throw Error();
        const current=(await response.json()).items.find(i=>i.id===item.id);
        if(!current||current.pending!==item.pending||current.state!==item.state||last(current)!==last(item)){
          feedback.textContent='记录有变化，请关闭并刷新后重新查看范围。';return;
        }
        try{await navigator.clipboard.writeText(text.value);feedback.textContent='已复制请求，尚未执行。'}
        catch{text.select();feedback.textContent='请复制已选中的请求内容。'}
      }catch{feedback.textContent='无法核实最新回执状态，请恢复连接后重试。'}
      finally{copy.disabled=false}
    });
    buttons.append(copy);
    content.append(element('p',item.pending?'存在待核写入，只能核对原单。':'先核对原有授权和前置条件，复制请求不会启动任务。',item.pending?'alert':'meta'),
      facts([['环境',snapshot.environment],['用例',item.caseIds],['下游分支',item.downstream],['页面',item.pages],['动作与控件',operation(item)],
        ['核验目标',item.target],['涉及版本',item.versions],['执行身份',identity(item)]]),
      text,buttons,feedback);
  }
  function note(item){
    modal('登记修复进度');
    const next=element('select'),fields=element('div','','health-note-fields'),buttons=element('div','','health-buttons');
    const input=(name,limit,placeholder,rows)=>{
      const el=element(rows?'textarea':'input');
      if(rows)el.rows=rows;
      el.id='health-'+name;el.placeholder=placeholder;el.maxLength=limit;el.autocomplete='off';
      return el;
    };
    const label=(title,control)=>{
      const el=element('label',title);el.htmlFor=control.id;el.append(control);return el;
    };
    next.id='health-next';
    for(const s of item.pending?['OPEN','REPAIR']:['OPEN','REPAIR','FIXED'])next.add(new Option(states[s],s));
    next.value=item.state==='FIXED'&&!item.pending?'FIXED':'REPAIR';
    const operator=input('operator',40,'维护代号，非业务账号'),version=input('version',64,'留空使用服务版');
    const memo=input('memo',400,'记录原因和改动，限 400 字。请勿填写凭据、网址或文件路径。',3);
    const verification=input('verification',240,'写明如何复现、检查哪个目标以及预期结果，限 240 字。',3);
    fields.append(label('处理状态',next),label('适用版本',version),label('修复人',operator));
    const feedback=element('p','','health-feedback');feedback.setAttribute('role','status');
    const disable=value=>{for(const el of [save,next,memo,operator,version,verification])el.disabled=value};
    const save=button('登记进度','',async()=>{
      if(!memo.value.trim()){feedback.textContent='请填写修复说明。';memo.focus();return}
      if(!/^[A-Za-z0-9_.+-]*$/.test(version.value.trim())){
        feedback.textContent='适用版本仅可使用字母、数字、点号、下划线、加号或连字符。';version.focus();return;
      }
      disable(true);
      try{
        const response=await fetch(endpoint+'/note',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({id:item.id,previous:item.state,seen:last(item),state:next.value,note:memo.value.trim(),
            operator:operator.value.trim()||undefined,version:version.value.trim()||undefined,
            verification:verification.value.trim()||undefined})});
        if(response.status===204){
          if(memo.isConnected)dialog.close();
          message('已登记：'+states[next.value]);load();return;
        }
        if(response.status===422){
          feedback.textContent='请检查登记内容，移除业务账号、凭据、网址或路径。';
          disable(false);
        }else feedback.textContent='记录已变化或暂时不可用，请关闭并刷新后核对。';
      }catch{feedback.textContent='登记结果不明，请关闭并刷新核对时间线，勿重复登记。'}
    });
    buttons.append(save);
    content.append(fields,label('修复说明',memo),label('验证步骤',verification),
      element('p',item.pending?'存在待核写入，核清回执后才能登记已修。':'“已验证”仅由匹配的实测证据更新。','meta'),buttons,feedback);
  }
  function reminder(stats){
    const b=field('recurring');
    b.hidden=!stats.recurring;
    b.textContent=stats.recurring;b.title=stats.recurring+' 组技能故障复发';
    b.setAttribute('aria-label',b.title);
  }
  function warningRow(w){
    const row=element('article','','health-warning'),action=element('div'),source=element('div'),timing=element('div');
    action.append(element('strong',w.action),element('small',join([w.caseId,w.step!=null?'步骤 '+w.step:''])));
    if(w.taskId)source.append(element('small','任务 '+w.taskId));
    if(w.runId)source.append(element('small','批次 '+w.runId));
    if(!w.taskId&&!w.runId)source.append(element('small','未关联任务或批次'));
    const state=element('span','','health-meta');
    state.dataset.recovered=String(!!w.recoveredAt);
    state.append(element('b',w.recoveredAt?'已恢复':'仅预警'));
    const ms=w.elapsedMs;
    state.append(element('span',ms==null?'耗时未记录':'耗时 '+(ms<1000?ms+' ms':ms/1000+' 秒')));
    timing.append(state,element('time','预警 '+stamp(w.at)));
    if(w.recoveredAt)timing.append(element('time','恢复 '+stamp(w.recoveredAt)));
    row.append(action,source,timing,button('查看证据','link',()=>evidence(w.evidenceId)));
    return row;
  }
  const warnings=field('warnings'),toggle=field('warning-toggle');
  function showWarnings(open){
    const count=snapshot.stats.warnings;
    toggle.hidden=!count;toggle.textContent='慢操作预警 '+count;
    warnings.hidden=!count||!open;
    toggle.setAttribute('aria-expanded',String(!warnings.hidden));
    if(warnings.hidden)return;
    const rows=snapshot.warnings||[];
    field('warning-list').replaceChildren(...(rows.length?rows.map(warningRow):[element('p','暂无可追溯的预警明细。','empty')]));
  }
  toggle.onclick=()=>showWarnings(warnings.hidden);
  async function load(background=false){
    request?.abort();
    if(document.hidden)return;
    const guard=request=new AbortController(),summary=pane.hidden;
    try{
      const response=await fetch(endpoint+(summary?'/stats':''),{cache:'no-store',signal:guard.signal});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(guard.signal.aborted)return;
      if(summary){reminder(data);return}
      if(background===true&&data.updated===snapshot?.updated&&alert.hidden)return;
      snapshot=data;reminder(data.stats);alert.hidden=true;
      const {open,offline}=data.stats;
      put('health-summary',join([data.environment,open+' 组技能故障未验证',offline&&offline+' 条离线记录已排除','更新于 '+at(data.updated)]));
      showWarnings(!warnings.hidden);
      filters();draw();
    }catch{
      if(summary||guard.signal.aborted)return;
      alert.hidden=false;
      alert.textContent='本机故障记录读取失败。'+(snapshot?'当前为上次读取的内容。':'')+'请刷新重试。';
      if(!snapshot)put('health-summary','未能连接本机故障记录');
    }
  }
  field('refresh').onclick=load;
  document.addEventListener('visibilitychange',load);
  window.addEventListener('pagehide',()=>{request?.abort();dialog.close()});
  window.addEventListener('pageshow',event=>{if(event.persisted)load()});
  setInterval(()=>{if(!document.hidden&&!dialog.open&&!field('query').contains(document.activeElement))load(true)},30000);
  load();
  return active=>{
    if(active===!pane.hidden)return;
    pane.hidden=!active;
    if(active){document.title='技能健康 · GXP 测试控制台';load()}
    else{request?.abort();dialog.close();pane.classList.remove('inspect')}
  };
})();
`;
