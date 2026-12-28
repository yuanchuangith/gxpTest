import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { TabControl } from '../src/browser/control.js';
import { liveFeed } from '../src/browser/live.js';
import { dashboard } from '../src/daemon/dashboard.js';
import { ProgressHub, type Progress } from '../src/daemon/progress.js';
import { taskDashboard } from '../src/daemon/task-dashboard.js';

const preview=process.env.TASK_DASHBOARD_PREVIEW;
const capture=(page:Page,name:string)=>preview?page.screenshot({path:join(preview,name+'.png')}):undefined;
let browser:Awaited<ReturnType<typeof chromium.launch>>;
beforeAll(async()=>{browser=await chromium.launch({channel:'chrome',headless:true})},20000);
afterAll(async()=>{await browser?.close()});

async function setup(task=false){
  const source=await browser.newPage({viewport:{width:984,height:345}});
  await source.setContent(`<meta charset="utf-8"><style>
    body{margin:0;font:16px/1.6 system-ui;color:#193e42;background:#f5f8fa}
    header{background:white;padding:14px 28px;border-bottom:1px solid #d9e5e7}
    main{padding:8px 30px}h2{font-size:21px}#user{float:right}b{color:#007568}
    input{font:inherit;display:block;padding:8px 15px;width:560px;border:1px solid #9dbdbf;border-radius:7px;margin:5px 0 18px}
    button{padding:10px 20px;background:#007568;color:white;font:inherit;border:none;border-radius:8px}
    </style>
    <header><span id="user">yuan1</span><b>本地测试页</b>　 /　 文件管理　 /　 变更申请</header>
    <main><h2>文件变更明细</h2><label>变更原因<input id="field" placeholder="输入变更原因"></label>
    <button id="confirm">核对明细</button></main>
    <script>document.querySelector('button').ondblclick=()=>document.body.dataset.doubled='yes'</script>`);
  const control=new TabControl((id,user)=>id==='trace'&&user==='yuan1'?{page:source,runId:'batch'}:undefined,
    id=>id==='batch'?'trace':undefined,'#user');
  const hub=new ProgressHub(undefined,liveFeed((_id,user)=>user==='yuan1'?source:undefined,'#user'),control);
  const now=new Date().toISOString();
  const progress:Progress={
    id:'trace',title:'文件变更验收',host:'codex',mode:task?'task':'dedicated',phase:'填写变更明细',status:'RUNNING',
    current:'TC-012',seq:1,started:now,updated:now,object:'测试页',metrics:{},lines:[],issues:[],evidence:[],
    counts:{PENDING:1},cases:[{id:'TC-012',title:'填写变更原因',mode:'dedicated',status:'PENDING',step:2,total:5}],
    lanes:[{id:'W1',accounts:['yuan1','yuan2'],branchId:'TC-012',step:'填写变更原因'}],
    ...(task?{checklist:{items:[{id:'TC-012',title:'变更明细',status:'未测'}],totals:{未测:1},
      summary:{requirements:1,scenarios:1,rules:1,actions:[]}}}:{})
  };
  const url=(await hub.url(progress))!;
  const context=await browser.newContext({viewport:{width:1300,height:1060}});
  context.setDefaultTimeout(6000);
  const errors:string[]=[];
  const view=async()=>{
    const page=await context.newPage();
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(url);
    await page.getByRole('button',{name:'开启实时画面'}).waitFor();
    return page;
  };
  return {source,control,progress,view,close:async()=>{
    control.cancel('batch');hub.close();await context.close();await source.close();
    expect(errors).toEqual([]);
  }};
}

it('Stop 只在安全边界交接；画面直接点击、连击、拖动、滚动、组合键、输入法和粘贴；认证隐藏',async()=>{
  const {source,control,view,close}=await setup();
  const gate=Promise.withResolvers<void>();
  const paused=control.run('batch','yuan1',()=>gate.promise).then(()=>true,()=>false);
  const commands=vi.spyOn(control,'command');
  const inputs=()=>commands.mock.calls.flatMap(([, ,cmd])=>cmd.action==='input'?[cmd.input]:[]);
  const types=()=>inputs().map(i=>i.type);
  try{
    const page=await view();
    const photo=page.locator('#monitor img');
    const resume=page.getByRole('button',{name:'完成，交还 AI'});
    const full=page.getByRole('button',{name:'全屏',exact:true});
    const expanded=page.locator('#viewer:fullscreen');
    const subscriptions:string[]=[];
    page.on('request',req=>{if(req.method()==='GET'&&req.url().endsWith('/live/yuan1'))subscriptions.push(req.url())});
    expect(await full.isVisible()).toBe(false);
    await page.getByRole('button',{name:'开启实时画面'}).click();
    const stop=page.getByRole('button',{name:/Stop.*停止 AI/});
    await stop.waitFor();
    await capture(page,'control-ai');
    await full.click();
    await expanded.waitFor();
    await page.setViewportSize({width:1300,height:550});
    await capture(page,'control-fullscreen');
    const reply=page.waitForResponse(r=>r.url().endsWith('/control'));
    await stop.click();
    expect((await reply).status()).toBe(204);
    await page.getByText('正在停止 AI',{exact:true}).waitFor();
    expect(await resume.isVisible()).toBe(false);
    expect(await photo.evaluate(n=>getComputedStyle(n).pointerEvents)).toBe('none');
    gate.resolve();
    await resume.waitFor();
    await page.getByText('由你操作',{exact:true}).waitFor();
    await capture(page,'control-fullscreen-human');
    const bounds=(await photo.boundingBox())!;
    expect(bounds.width).toBeGreaterThan(984);
    expect(bounds.width).toBeLessThan(1300);
    expect(bounds.width/bounds.height).toBeCloseTo(984/345,2);
    const at=async(id:string)=>{
      const target=(await source.locator(id).boundingBox())!,image=(await photo.boundingBox())!;
      return [image.x+(target.x+target.width/2)/984*image.width,
        image.y+(target.y+target.height/2)/345*image.height] as const;
    };
    await page.mouse.click(...await at('#field'));
    await page.keyboard.press('Control+a');
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition',{text:'bian',selectionStart:4,selectionEnd:4});
    await cdp.send('Input.insertText',{text:'变更'});
    await cdp.detach();
    await page.evaluate(()=>{
      const clipboardData=new DataTransfer();
      clipboardData.setData('text/plain','说明');
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste',{clipboardData}));
    });
    await expect.poll(()=>source.locator('#field').inputValue(),{timeout:5000}).toBe('变更说明');
    expect(inputs().filter(i=>i.type==='text')).toEqual([{type:'text',text:'变更'},{type:'text',text:'说明'}]);
    expect(inputs()).toContainEqual({type:'key',key:'Control+a'});
    await page.keyboard.press('Escape');
    await expanded.waitFor({state:'detached'});
    expect(inputs()).not.toContainEqual({type:'key',key:'Escape'});
    await resume.waitFor();
    await page.setViewportSize({width:1300,height:1060});
    await capture(page,'control-human');
    await full.click();
    await expanded.waitFor();
    expect(subscriptions).toHaveLength(1);
    const button=await at('#confirm');
    await page.mouse.dblclick(...button);
    await expect.poll(()=>source.locator('body').getAttribute('data-doubled'),{timeout:5000}).toBe('yes');
    expect(types().filter(t=>t==='click'||t==='doubleClick')).toEqual(['click','doubleClick']);
    const [x,y]=await at('#field');
    await page.mouse.move(x-60,y);await page.mouse.down();await page.mouse.move(x+70,y);await page.mouse.up();
    await page.mouse.wheel(0,100);
    await expect.poll(types,{timeout:5000}).toContain('wheel');
    expect(types()).toContain('move');
    expect(types()).toContain('drag');
    const ime=await page.context().newCDPSession(page);
    await ime.send('Input.imeSetComposition',{text:'unfinished',selectionStart:10,selectionEnd:10});
    await source.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<input type="password">'));
    await page.getByText('登录认证中（画面已隐藏）').waitFor();
    await expanded.waitFor({state:'detached'});
    expect(await resume.isVisible()).toBe(false);
    expect(await photo.getAttribute('src')).toBeNull();
    expect(await page.locator('#type-target').isDisabled()).toBe(true);
    expect(await page.locator('#type-target').inputValue()).toBe('');
    await ime.detach();
    expect(inputs().filter(i=>i.type==='text')).toHaveLength(2);
    await source.evaluate(()=>document.querySelector('[type=password]')!.remove());
    await resume.waitFor();
    await page.setViewportSize({width:390,height:844});
    expect(await page.evaluate(()=>document.body.scrollWidth)).toBe(390);
    await capture(page,'control-mobile');
    await resume.click();
    await stop.waitFor();
    expect(await paused).toBe(true);
    expect(control.has('batch')).toBe(false);
  }finally{gate.resolve();await close();await paused}
},30000);

it('人工请求只提醒不自动开画面；其他看板无权抢占，断开后须显式接管，移动与滚轮按序合并',async()=>{
  const {control,progress,view,close}=await setup(true);
  const gate=Promise.withResolvers<void>();
  const commands=vi.spyOn(control,'command');
  try{
    const page=await view();
    await control.offer('batch','yuan1');
    const request=page.locator('#handoffs');
    await request.getByText('需要你操作').waitFor();
    expect(await page.locator('#monitor').isVisible()).toBe(false);
    await capture(page,'control-offer');
    await request.getByRole('button',{name:'查看画面'}).click();
    const claim=page.getByRole('button',{name:'接管操作'});
    await claim.waitFor();
    await page.getByRole('button',{name:'全屏',exact:true}).click();
    await page.getByRole('button',{name:'退出全屏'}).click();
    await page.locator('#viewer:fullscreen').waitFor({state:'detached'});
    expect(commands).not.toHaveBeenCalled();
    await claim.click();
    await page.getByRole('button',{name:'完成，交还 AI'}).waitFor();
    const second=await view();
    await second.getByRole('button',{name:'开启实时画面'}).click();
    await second.locator('#control-label').getByText('另一看板正在操作').waitFor();
    expect(await second.locator('#control-action').isVisible()).toBe(false);
    expect(await second.getByRole('button',{name:'W1 · yuan2'}).isDisabled()).toBe(true);
    await page.close();
    const take=second.getByRole('button',{name:'接管操作'});
    await take.waitFor();
    expect(control.has('batch')).toBe(true);
    await take.click();
    const resume=second.getByRole('button',{name:'完成，交还 AI'});
    await resume.waitFor();
    const first=Promise.withResolvers<void>();
    let sent=0;
    await second.route('**/control',async route=>{
      if(++sent===1){first.resolve();await gate.promise}
      await route.continue();
    });
    const img=second.locator('#monitor img');
    await img.hover({position:{x:30,y:25}});
    await first.promise;
    await img.evaluate(node=>{
      const {x,y}=node.getBoundingClientRect();
      for(const n of [50,70,90])node.dispatchEvent(new PointerEvent('pointermove',{clientX:x+n,clientY:y+80}));
      for(const n of [1,2,3])node.dispatchEvent(new WheelEvent('wheel',{clientX:x+70,clientY:y+80,deltaY:n}));
    });
    expect(sent).toBe(1);
    gate.resolve();
    await expect.poll(()=>commands.mock.calls.flatMap(([, ,c])=>c.action==='input'?[c.input.type]:[]),{timeout:3500})
      .toEqual(['move','move','wheel']);
    expect(commands.mock.calls.at(-1)?.[2]).toMatchObject({action:'input',input:{type:'wheel',deltaY:6}});
    await second.getByRole('button',{name:'关闭实时画面'}).click();
    await second.locator('#handoffs').getByText('需要你操作').waitFor();
    expect(commands.mock.calls.some(([, ,c])=>c.action==='resume')).toBe(false);
    await second.locator('#handoffs').getByRole('button',{name:'查看画面'}).click();
    await take.click();
    await resume.click();
    await second.getByRole('button',{name:/Stop.*停止 AI/}).waitFor();
    expect(commands.mock.calls.map(([, ,c])=>c.action)).toEqual(['claim','claim','input','input','input','claim','resume']);
    const state={...progress,viewer:commands.mock.calls[0][2].viewer,handoffs:[{account:'yuan1',reason:'requested'}]};
    for(const report of [taskDashboard(state),dashboard(state)]){
      expect(report).not.toContain(state.viewer);
      expect(report).not.toMatch(/control-dock|\/control|handoffs|停止 AI|接管操作/);
    }
  }finally{gate.resolve();await close()}
},25000);
