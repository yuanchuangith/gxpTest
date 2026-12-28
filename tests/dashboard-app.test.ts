import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { expect,it,vi } from 'vitest';
import type { Progress } from '../src/daemon/progress.js';

function task(id:string,title:string,checklist=false): Progress {
  const now=new Date().toISOString();
  return {id,title,host:'codex',mode:checklist?'task':'dedicated',phase:'核对变更申请',status:'RUNNING',
    started:now,updated:now,current:'B1.1',seq:1,cases:[
      {id:'B1.1',title:'核对申请入口和文件版本',mode:'dedicated',step:2,total:4,status:'PENDING'}
    ],lines:[{caseId:'B1.1',at:now,name:'确认当前机构',ok:true}],counts:{PENDING:1},
    object:'核对当前机构的文件变更申请。',issues:[],metrics:{},evidence:[],
    lanes:[{id:'W1',accounts:['yuan1','yuan2'],branchId:'B1.1',step:'核对文件版本'}],
    ...(checklist?{checklist:{items:[{id:'B1.1',title:'发起变更',status:'未测'}],totals:{未测:1},
      summary:{requirements:1,scenarios:1,rules:1,actions:[]}}}:{})};
}

it('固定入口：待机、自动与手动切换、前台续看、认证停流、重启重连和显式关闭',async()=>{
  const home=await mkdtemp(join(tmpdir(),'gxp-dashboard-app-'));
  vi.stubEnv('CPMTEST_HOME',home);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(home,'credentials.local.json'));
  const {ProgressHub}=await import('../src/daemon/progress.js');
  const {liveFeed}=await import('../src/browser/live.js');
  const {TabControl}=await import('../src/browser/control.js');
  // Chrome does not check PWA installability in incognito windows.
  const context=await chromium.launchPersistentContext(join(home,'profile'),{channel:'chrome',headless:true});
  const a=task('checklist','文件与修订验收',true),b=task('smoke','记录申请入口');
  const source=await context.newPage();
  await source.setViewportSize({width:880,height:245});
  await source.setContent('<body style="font:18px system-ui;color:#183a38;padding:1em">'+
    '<span style="float:right" id="user">yuan1</span>文件管理　/　申请列表<h2>文件变更申请</h2>文件版本：V1.0</body>');
  const resolve=(id:string,user:string)=>[a.id,b.id].includes(id)&&user==='yuan1'?source:undefined;
  const control=new TabControl((id,user)=>resolve(id,user)?{page:source,runId:id}:undefined,id=>id,'#user');
  const feed=liveFeed(resolve,'#user');
  const create=(port=0)=>new ProgressHub(undefined,feed,control,undefined,port,home);
  let hub=create();
  const connect=context.newCDPSession.bind(context);
  const casts:string[]=[];
  vi.spyOn(context,'newCDPSession').mockImplementation(async target=>{
    const session=await connect(target),send=session.send.bind(session);
    vi.spyOn(session,'send').mockImplementation((async(method:string,args:never)=>{
      if(method==='Page.startScreencast'||method==='Page.stopScreencast')casts.push(method);
      return send(method as never,args);
    }) as typeof send);
    return session;
  });
  const stopped=()=>expect.poll(()=>casts.at(-1),{timeout:5000}).toBe('Page.stopScreencast');
  try{
    const {dashboardUrl}=await hub.dashboard();
    const view=await context.newPage();
    await view.setViewportSize({width:1340,height:960});
    const errors:string[]=[];
    view.on('pageerror',e=>errors.push(e.message));
    view.setDefaultTimeout(7000);
    const capture=async(name:string)=>{
      if(process.env.TASK_DASHBOARD_PREVIEW)
        await view.screenshot({path:join(process.env.TASK_DASHBOARD_PREVIEW,'app-'+name+'.png')});
    };
    const storage=()=>view.evaluate(()=>Object.values(localStorage));
    // Headless Chrome forces all tabs visible. Drive the page visibility
    // boundary and verify that CDP itself stops, not just the <img>.
    const hidden=(value:boolean)=>view.evaluate(value=>{
      Object.defineProperty(document,'hidden',{configurable:true,value});
      document.dispatchEvent(new Event('visibilitychange'));
    },value);
    const title=view.locator('#title'),picture=view.locator('#monitor img');
    const open=view.getByRole('button',{name:'开启实时画面'}),close=view.getByRole('button',{name:'关闭实时画面'});
    const stop=view.getByRole('button',{name:/Stop.*停止 AI/});
    const full=view.getByRole('button',{name:'全屏',exact:true});
    const expanded=view.locator('#viewer:fullscreen');
    await view.goto(dashboardUrl);
    await view.getByText(/已连接 GXP Test v.*等待新任务/).waitFor();
    expect(await view.locator('link[rel=manifest]').getAttribute('href')).toBe(new URL(dashboardUrl).pathname+'/manifest.webmanifest');
    const diagnostics=await view.context().newCDPSession(view);
    const manifest=await diagnostics.send('Page.getAppManifest');
    expect(manifest.errors).toEqual([]);
    expect((await diagnostics.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
    await diagnostics.detach();
    await capture('idle');
    await hub.url(a);
    await title.filter({hasText:a.title}).waitFor();
    await open.waitFor();
    expect(casts).toEqual([]);
    expect(await storage()).toEqual([]);
    await open.click();await stop.waitFor();
    expect(await storage()).toEqual(['true']);
    await capture('task');
    const reply=view.waitForResponse(r=>r.url()===dashboardUrl+'/live/yuan1/control?task='+a.id);
    await stop.click();
    expect((await reply).status()).toBe(204);
    await view.getByRole('button',{name:'完成，交还 AI'}).click();
    await stop.waitFor();
    expect(control.has(a.id)).toBe(false);
    await full.click();await expanded.waitFor();
    await hidden(true);await stopped();
    await expanded.waitFor({state:'detached'});
    expect(await picture.getAttribute('src')).toBeNull();
    await hub.url(b);
    await title.filter({hasText:b.title}).waitFor();
    expect(casts).toEqual(['Page.startScreencast','Page.stopScreencast']);
    await hidden(false);await stop.waitFor();
    expect(await expanded.count()).toBe(0);
    hub.publish({...b,seq:b.seq+1,phase:'核对记录申请入口'});
    await view.locator('#meta').filter({hasText:'核对记录申请入口'}).waitFor();
    await view.locator('#tab-log').click();
    await view.locator('#results').getByText('确认当前机构').waitFor();
    await capture('batch');
    await view.locator('#recent').selectOption(a.id);
    await title.filter({hasText:a.title}).waitFor();await stop.waitFor();
    await view.locator('#tab-items').click();
    await view.locator('#results').getByText('发起变更').waitFor();
    await view.locator('#recent').selectOption('');
    await title.filter({hasText:b.title}).waitFor();await stop.waitFor();
    const signal={role:'drafter',account:'yuan1',headless:true};
    await full.click();await expanded.waitFor();
    await view.getByRole('button',{name:/yuan2/}).click();
    await expanded.getByText('等待当前账号进入业务页面').waitFor();
    await view.getByRole('button',{name:/yuan1/}).click();await stop.waitFor();
    expect(await expanded.count()).toBe(1);
    hub.session(b.id,{...signal,stage:'challenge'},'B1.1','W1');
    await view.locator('[data-stage=challenge]').waitFor();
    await stopped();
    await expanded.waitFor({state:'detached'});
    expect(await view.locator('#monitor').isVisible()).toBe(false);
    expect(await picture.getAttribute('src')).toBeNull();
    hub.session(b.id,{...signal,stage:'ready'},'B1.1','W1');
    await stop.waitFor();
    await view.setViewportSize({width:390,height:844});
    expect(await view.evaluate(()=>document.body.scrollWidth)).toBe(390);
    await capture('mobile');
    hub.close();
    await view.getByText('服务重启中，自动重连…').waitFor();
    await stopped();
    await capture('offline');
    hub=create(Number(new URL(dashboardUrl).port));
    expect((await hub.dashboard()).dashboardUrl).toBe(dashboardUrl);
    await hub.url(a);
    await title.filter({hasText:a.title}).waitFor();await stop.waitFor();
    await full.click();await expanded.waitFor();
    await close.click();await stopped();
    await expanded.waitFor({state:'detached'});
    expect(await storage()).toEqual([]);
    await hub.url({...b,id:'plan',planId:'plan',title:'记录申请计划',status:'PLANNED'});
    await view.locator('#recent').selectOption('plan');
    await title.filter({hasText:'记录申请计划'}).waitFor();
    hub.attach('plan',{...b,status:'AWAITING_CONFIRMATION'});
    await title.filter({hasText:b.title}).waitFor();
    await expect.poll(()=>view.locator('#recent').inputValue()).toBe(b.id);
    await view.reload();await open.waitFor();
    await open.click();await stop.waitFor();
    await view.reload();await stop.waitFor();
    await full.click();await expanded.waitFor();
    hub.publish({...b,seq:b.seq+1});
    await title.filter({hasText:b.title}).waitFor();
    await expanded.waitFor({state:'detached'});
    await stop.waitFor();
    await view.close();await stopped();
    expect(casts.filter(c=>c==='Page.startScreencast')).toHaveLength(casts.filter(c=>c==='Page.stopScreencast').length);
    expect(errors).toEqual([]);
  }finally{
    control.cancel(a.id);control.cancel(b.id);
    hub.close();await context.close();
    vi.unstubAllEnvs();
    await rm(home,{recursive:true,force:true,maxRetries:3});
  }
},35000);
