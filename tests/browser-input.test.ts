import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright';
import { expect,it,vi } from 'vitest';
import { TabControl, type ControlState } from '../src/browser/control.js';
import { BrowserDriver } from '../src/browser/index.js';
import { controlInput, dispatchInput } from '../src/browser/input.js';
import { loadConfig, root } from '../src/config.js';

it('人工输入只接受归一化坐标、约定快捷键和有界可见文本',()=>{
  for(const payload of [
    {type:'click',x:1,y:0},{type:'move',x:0,y:-0.01},{type:'drag',x:0,y:0,toX:0,toY:Infinity},
    {type:'wheel',x:0,y:0,deltaX:NaN,deltaY:0},{type:'doubleClick',x:0,y:0,selector:'body'},
    {type:'cdp'},{type:'file'},{type:'url'},{type:'evaluate'},
    ...['Control+c','Control+x','Control+v','Control+l','Alt+F4','F12','a'].map(key=>({type:'key',key})),
    ...['','A\nB','\x00','\u202e','\u007f','a'.repeat(2049)].map(text=>({type:'text',text}))
  ])expect(controlInput.safeParse(payload).success).toBe(false);
  expect(controlInput.safeParse({type:'text',text:'字'.repeat(2048)}).success).toBe(true);
  for(const key of ['Control+a','Control+Shift+z','Shift+ArrowLeft','Tab','PageDown'])
    expect(controlInput.safeParse({type:'key',key}).success).toBe(true);
});

async function center(field:Locator){
  const box=await field.boundingBox(),size=field.page().viewportSize();
  if(!box||!size)throw Error('测试控件不可见');
  return {x:(box.x+box.width/2)/size.width,y:(box.y+box.height/2)/size.height};
}

async function inChrome(work:(page:Page)=>Promise<void>){
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{await work(await browser.newPage({viewport:{width:800,height:500}}))}
  finally{await browser.close()}
}

it('真实 Chrome 按画面比例点击、输入、编辑、滚动和拖动，支持同源 iframe',async()=>inChrome(async page=>{
  await page.setContent('<input id="plain"><button ondblclick="this.textContent=2">0</button>'+
    '<p id="area" style="height:100px;background:gray"></p><iframe srcdoc="<textarea></textarea>"></iframe>'+
    '<script>onwheel=e=>document.body.dataset.wheel=e.deltaY;'+
    'onmousemove=e=>{if(e.buttons===1)document.body.dataset.dragged=e.clientX}</script>');
  const send=(value:unknown)=>dispatchInput(page,controlInput.parse(value),()=>true);
  const field=page.locator('#plain'),button=page.locator('button');
  await send({type:'click',...await center(field)});
  await send({type:'text',text:'原内容'});
  await send({type:'key',key:'Control+a'});
  await send({type:'text',text:'新内容'});
  await send({type:'key',key:'Backspace'});
  expect(await field.inputValue()).toBe('新内');
  await send({type:'doubleClick',...await center(button)});
  expect(await button.textContent()).toBe('2');
  const notes=page.frameLocator('iframe').locator('textarea');
  await send({type:'click',...await center(notes)});
  await send({type:'text',text:'iframe 填写'});
  expect(await notes.inputValue()).toBe('iframe 填写');
  const area=await center(page.locator('#area'));
  await send({type:'move',...area});
  await send({type:'wheel',...area,deltaX:0,deltaY:120});
  await send({type:'drag',...area,toX:0.75,toY:area.y});
  const body=page.locator('body');
  await expect.poll(()=>body.getAttribute('data-wheel')).toBe('120');
  expect(await body.getAttribute('data-dragged')).toBe('600');
}),30000);

it('登录、敏感字段、文件入口、外部链接及只读字段拒绝输入；撤销接管释放鼠标与组合键',async()=>inChrome(async page=>{
  await page.setContent('<input type=password><input autocomplete=one-time-code><input name=token>'+
    '<input data-sensitive><label for="upload">选择</label><input id="upload" type=file hidden>'+
    '<a href="https://example.invalid/">跳转</a><button>登录</button><textarea readonly></textarea>'+
    '<div style="height:200px"></div><input id="plain">'+
    '<script>onmousemove=e=>document.body.dataset.buttons=e.buttons;'+
    'onkeydown=e=>{document.body.dataset.control=e.ctrlKey}</script>');
  const send=(value:unknown)=>dispatchInput(page,controlInput.parse(value),()=>true);
  for(const selector of ['[type=password]','[autocomplete]','[name=token]','[data-sensitive]','label','a','button']){
    const field=page.locator(selector);
    await expect(send({type:'click',...await center(field)})).rejects.toThrow('普通控件');
  }
  for(const selector of ['input[type=password]','textarea','[data-sensitive]','button']){
    await page.locator(selector).focus();
    await expect(send({type:'text',text:'不可输入'})).rejects.toThrow('可编辑字段');
  }
  const area=await center(page.locator('div'));
  let valid=true;
  const down=page.mouse.down.bind(page.mouse);
  const drag=vi.spyOn(page.mouse,'down').mockImplementation(async opts=>{await down(opts);valid=false});
  await expect(dispatchInput(page,{type:'drag',...area,toX:.8,toY:area.y},()=>valid)).rejects.toThrow('失效');
  drag.mockRestore();
  await page.mouse.move(35,130);
  expect(await page.locator('body').getAttribute('data-buttons')).toBe('0');
  valid=true;
  await page.locator('#plain').focus();
  const press=page.keyboard.down.bind(page.keyboard);
  const key=vi.spyOn(page.keyboard,'down').mockImplementation(async key=>{await press(key);valid=false});
  await expect(dispatchInput(page,{type:'key',key:'Control+a'},()=>valid)).rejects.toThrow('失效');
  key.mockRestore();
  await page.keyboard.press('a');
  expect(await page.locator('body').getAttribute('data-control')).toBe('false');
  expect(await page.locator('#plain').inputValue()).toBe('a');
}),30000);

it('暂停同一真实标签的角色别名、任务、批次和延迟关窗；另一账号继续，归还后仅执行一次',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'gxp-input-'));
  let user='yuan1';
  const server=createServer((_,res)=>{
    res.setHeader('Content-Type','text/html;charset=utf-8');
    res.end('<span id="user">'+user+'</span><span id="org">测试</span>'+
      '<button id="tally" onclick="this.textContent=Number(this.textContent)+1">0</button>'+
      '<button id="new" onclick="document.querySelector(\'.ant-modal\').hidden=false">新增</button>'+
      '<div class="ant-modal" hidden><button onclick="this.parentNode.hidden=true">取消</button></div>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const cfg=loadConfig(join(root,'config/environments.example.json'));
  const components={tally:{selector:'#tally'},new:{selector:'#new'},late:{selector:'#late'}};
  Object.assign(cfg.browser,{baseUrl,allowedOrigins:[baseUrl],orgName:'测试',identitySelector:'#user',orgSelector:'#org',
    roles:{drafter:{identity:'yuan1',account:'draft'},alias:{identity:' YUAN1 ',account:'review'},
      other:{identity:'yuan2',account:'other'}},components,pages:{},orgHoverSelector:undefined,
    pageSelector:undefined,orgIdSelector:undefined,headless:true});
  const run='first';
  const control=new TabControl((id,account)=>{
    const page=rootDriver.livePage(account);
    if(id==='task'&&account==='yuan1'&&page&&page!=='hidden')return {runId:run,page};
  },id=>id===run?'task':undefined,'#user');
  const rootDriver=new BrowserDriver({...cfg.browser,profileDir:dir},{autoLogin:false,control});
  const lane=rootDriver.forLane(cfg,undefined,run),other=rootDriver.forLane(cfg,undefined,'second');
  const batch=lane.forBatch(components,{identity:{accountId:'yuan1'},value:'1'});
  const task=lane.forTask(components,new Map());
  let state!:ControlState;
  const view=control.subscribe('task','yuan1',s=>state=s);
  const cmd=(action:'stop'|'claim'|'resume')=>control.command('task','yuan1',{
    action,viewer:state.viewer,revision:state.revision
  });
  try{
    await lane.openTestBrowser('drafter',{autoLogin:false});
    await lane.session('drafter');
    user='yuan2';
    await other.login('other',true,true);
    await other.session('other');
    const page=rootDriver.livePage('yuan1'),second=rootDriver.livePage('yuan2');
    if(!page||page==='hidden'||!second||second==='hidden')throw Error('隔离标签未就绪');
    view.frame(true);
    const counter=page.locator('#tally');
    const finish=await lane.openBlank('drafter','new');
    await cmd('stop');
    expect(state.phase).toBe('human');
    const closing=finish();
    await other.clickDynamic('other',{selector:'#tally'});
    expect(await second.locator('#tally').textContent()).toBe('1');
    expect(await page.locator('.ant-modal').isVisible()).toBe(true);
    await cmd('resume');
    await closing;
    expect(await page.locator('.ant-modal').isVisible()).toBe(false);

    const handoff=task.requestHuman('drafter');
    await expect.poll(()=>state.phase).toBe('waiting');
    await cmd('claim');
    const queued=batch.clickDynamic('alias',{selector:'#tally'});
    await control.command('task','yuan1',{action:'input',revision:state.revision,viewer:state.viewer,
      input:{type:'click',...await center(counter)}});
    expect(await counter.textContent()).toBe('1');
    await cmd('resume');
    await Promise.all([handoff,queued]);
    expect(await counter.textContent()).toBe('2');

    await cmd('stop');
    const auto=task.execute('drafter',{action:'click',component:'tally'});
    await other.session('other',true);
    expect(await counter.textContent()).toBe('2');
    await cmd('resume');
    await auto;
    expect(await counter.textContent()).toBe('3');

    // Stop while an action is waiting for its target: nested checks must finish
    // before handoff, and the caller must not advance until the tab is returned.
    let returned=false;
    const inflight=task.clickDynamic('drafter',{component:'late'}).then(()=>{returned=true});
    await cmd('stop');
    expect(state.phase).toBe('stopping');
    await expect(control.command('task','yuan1',{action:'input',revision:state.revision,viewer:state.viewer,
      input:{type:'click',...await center(counter)}})).rejects.toThrow('接管');
    await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend',
      '<button id="late" onclick="document.getElementById(\'tally\').click()">稍后出现</button>'));
    await expect.poll(()=>state.phase,{timeout:5000}).toBe('human');
    expect(await counter.textContent()).toBe('4');
    expect(returned).toBe(false);
    await cmd('resume');
    await inflight;
    expect(returned).toBe(true);
    await expect(rootDriver.requestHuman('drafter')).rejects.toThrow('未启用');
    await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<input autocomplete="one-time-code">'));
    await expect(task.requestHuman('drafter')).rejects.toThrow('接管');
    expect(control.has(run)).toBe(false);
  }finally{
    control.cancel(run);view.close();
    await rootDriver.close();
    server.closeAllConnections();server.close();
    await rm(dir,{recursive:true,force:true,maxRetries:5});
  }
},30000);
