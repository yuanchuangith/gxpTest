import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium,type Page } from 'playwright';
import { expect,it,vi } from 'vitest';
import type { FleetSnapshot } from '../src/daemon/fleet.js';
import type { Progress } from '../src/daemon/progress.js';
import { Store } from '../src/storage/index.js';

function task(id:string,title:string,account:string,branch:string,mode='dedicated'):Progress{
  const now=new Date().toISOString();
  const routeReason=mode==='native'?'明确指定原生浏览器':'专用浏览器执行已标定步骤';
  return {id,title,host:'codex',mode:'task',phase:'核对原单',status:mode==='native'?'NEEDS_NATIVE':'RUNNING',
    started:now,updated:now,current:branch,seq:1,cases:[
      {id:branch+'.setup',title:'准备测试对象',mode:'dedicated',step:2,total:2,status:'PASSED'},
      {id:branch,title,mode,routeReason,step:2,total:4,status:'PENDING'}
    ],lines:[],counts:{PENDING:1,PASSED:1},object:'隔离测试',issues:[],metrics:{},evidence:[],
    lanes:[{id:'W'+account.at(-1),accounts:[account],branchId:branch,runId:id+'-run',mode,routeReason,step:'核对文件版本'}]};
}
async function isolate(){
  const dir=await mkdtemp(join(tmpdir(),'gxp-dashboard-fleet-'));
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(dir,'credentials.local.json'));
  return dir;
}

it('从本机记录重建控制台时，不截断活动任务、待核回执和排队快测，不重复计清单子批次',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'gxp-dashboard-store-'));
  const store=new Store(dir);
  try{
    store.put('task','unconfirmed',{status:'STOPPED',current:{pending:{op:'save'}}});
    store.put('task','seed',{status:'BLOCKED',rows:[{attempts:[{}, {seedPending:{op:'submit'}}]}]});
    store.put('task','running',{status:'STOPPED',running:[{pending:{op:'approve'}}]});
    store.put('run','child',{status:'RUNNING',task:'t0'});
    store.put('run','manual',{status:'AWAITING_CONFIRMATION'});
    store.put('smoke-dispatch','waiting',{state:'NEEDS_BATCH'});
    store.put('smoke-dispatch','promoted',{state:'NEEDS_BATCH'});
    store.put('progress-target','promoted',{kind:'run',id:'manual'});
    const active=Array.from({length:13},(_,i)=>'t'+i);
    for(const id of active)store.put('task',id,{status:'PAUSED'});
    for(let i=0;i<15;i++)store.put('run','ended'+i,{status:'FINISHED'});
    expect(store.dashboardRecords().map(r=>r.id)).toEqual([
      'unconfirmed','seed','running','manual','waiting',...active,
      ...Array.from({length:10},(_,i)=>'ended'+(i+5))
    ]);
  }finally{
    store.close();await rm(dir,{recursive:true,force:true,maxRetries:3});
  }
});

it('控制台只给本机应用：保留所有当前任务和最近十个结束项，旧回包不能跨实例或跨分支',async()=>{
  const home=await isolate();
  const {ProgressHub}=await import('../src/daemon/progress.js');
  const state:FleetSnapshot={capacity:1,instances:[{account:'yuan1',open:true,headless:true,stage:'ready',
    progressId:'t0',runId:'t0-run',branch:'B1'}],leases:{held:[],waiting:[]},queue:[]};
  let start!:()=>void,finish!:()=>void;
  const pending=new Promise<void>(resolve=>start=resolve);
  const gate=new Promise<void>(resolve=>finish=resolve);
  const live=Object.assign(()=>()=>{},{
    thumbnail:async()=>{start();await gate;return {state:'frame' as const,jpeg:'old'};}
  });
  const hub=new ProgressHub(undefined,live,undefined,undefined,0,home);
  hub.setFleetSource(()=>state);
  try{
    const {dashboardUrl:url}=await hub.dashboard();
    const t=task('t0','文件变更','yuan1','B1');
    const legacy=await hub.url(t);
    for(let i=1;i<26;i++){
      const entry=task('t'+i,'文件变更 '+i,'yuan1','B1');
      if(i>12)entry.status='FINISHED';
      entry.evidence=[{at:entry.updated,passed:true,check:'evidence-never-in-console',values:{private:1}}];
      hub.register(entry);
    }
    const old={...task('receipt','待核回执原单','yuan2','E7'),status:'STOPPED',hasPending:true,
      updated:new Date(Date.now()-3600000).toISOString()};
    expect(hub.register(old)).toBeDefined();
    const endpoint=url+'/thumb/yuan1?task=t0';
    for(const path of [legacy+'/fleet',legacy+'/thumb/yuan1?task=t0',url+'/fleet?task=t0',url+'/thumb/yuan1',
      url+'/thumb/yuan1?task=t1',url+'/thumb/yuan2?task=t0',url+'/thumb/yuan1/control?task=t0']){
      expect((await fetch(path)).status).toBe(404);
    }
    for(const path of [endpoint,url+'/fleet']){
      expect((await fetch(path,{headers:{Origin:'https://other.invalid'}})).status).toBe(404);
      expect((await fetch(path,{method:'POST'})).status).toBe(404);
    }
    const response=await fetch(url+'/fleet');
    const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let body='';
    while(!body.includes('\n\n'))body+=(await reader.read()).value;
    await reader.cancel();
    expect(body).not.toContain('evidence-never-in-console');
    const fleet=JSON.parse(body.split('data: ')[1]);
    expect(fleet.tasks).toHaveLength(24);
    expect(fleet.tasks.slice(0,13).every((t:Progress)=>t.status==='RUNNING')).toBe(true);
    expect(fleet.tasks[13]).toMatchObject({id:'receipt',hasPending:true});
    const request=fetch(endpoint);
    await pending;
    state.instances[0].runId='next-run';
    hub.refreshFleet();finish();
    expect((await request).status).toBe(404);
    expect((await fetch(endpoint)).status).toBe(404);
  }finally{
    finish();hub.close();vi.unstubAllEnvs();
    await rm(home,{recursive:true,force:true,maxRetries:3});
  }
});

it('多实例控制台：真实 Chrome 缩略图、敏感清屏、切换单个高清视角、只读窗口、排队与接管',async()=>{
  const home=await isolate();
  const {ProgressHub}=await import('../src/daemon/progress.js');
  const {liveFeed}=await import('../src/browser/live.js');
  const {TabControl}=await import('../src/browser/control.js');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const context=await browser.newContext({viewport:{width:920,height:490}});
  const pages=new Map<string,Page>();
  const a=task('change','文件变更与修订','yuan1','B2.switch');
  const b=task('record','记录类型及限制编辑','yuan3','E4.edit');
  const c=task('review','部门审核与办结','yuan4','C3.review');
  const n=task('native','预览排版复核','yuan5','E1.preview','native');
  const w=task('wait','文件补发申请','yuan2','A4');
  a.lanes![0].accounts.push('yuan2');
  const state:FleetSnapshot={capacity:3,instances:[
    {account:'yuan1',stage:'ready',headless:true,open:true,progressId:a.id,runId:'change-run',role:'drafter'},
    {account:'yuan2',stage:'closed',headless:true,open:false},
    {account:'yuan3',stage:'ready',headless:true,open:true,progressId:b.id,runId:'record-run',role:'drafter'},
    {account:'yuan4',stage:'visible',headless:false,open:true,progressId:c.id,runId:'review-run',role:'departmentReviewer'}
  ],leases:{held:[{account:'yuan1',owner:'change:B2.switch'},{account:'yuan2',owner:'change:B2.switch'},
    {account:'yuan3',owner:'record:E4.edit'},{account:'yuan4',owner:'review:C3.review'}],
    waiting:[{owner:'wait:A4',accounts:['yuan2']}]},
    queue:[{id:'wait:A4',reason:'等待账号租约',blockedBy:'change:B2.switch'}]};
  const resolve=(id:string,user:string)=>state.instances.some(i=>i.account===user&&i.progressId===id)?pages.get(user):undefined;
  const control=new TabControl((id,user)=>{
    const page=resolve(id,user);return page?{page,runId:id}:undefined;
  },id=>id,'#user');
  const feed=liveFeed(resolve,'#user');
  const hub=new ProgressHub(undefined,feed,control,undefined,0,home);
  hub.setFleetSource(()=>state);
  const captures:string[]=[];
  const thumb=feed.thumbnail!;
  feed.thumbnail=(id,user)=>{captures.push(user);return thumb(id,user)};
  const casts:string[]=[];
  try{
    for(const [account,subject,color] of [['yuan1',a.title,'#147966'],['yuan3',b.title,'#3c568e'],['yuan4',c.title,'#98500f']]){
      const page=await context.newPage();pages.set(account,page);
      await page.setContent('<body style="font:19px system-ui;color:#193f3c;background:#f3f6f5;margin:0">'+
        '<div style="padding:15px 30px;color:white;background:'+color+'"><strong id="user" style="float:right">'+account+
        '</strong>测试环境　/　文件管理</div><section style="background:white;margin:22px;padding:16px 34px">'+
        '<h2>'+subject+'</h2><hr><p>记录类型　　　受控文件</p><p>文件版本　　　V1.0</p><p>所属部门　　　质量管理部</p></section>');
    }
    const connect=context.newCDPSession.bind(context);
    vi.spyOn(context,'newCDPSession').mockImplementation(async target=>{
      const session=await connect(target),send=session.send.bind(session);
      vi.spyOn(session,'send').mockImplementation((async(method:string,args:never)=>{
        if(method==='Page.startScreencast'||method==='Page.stopScreencast')casts.push(method);
        return send(method as never,args);
      }) as typeof send);
      return session;
    });
    for(const t of [a,b,c,n,w])hub.register(t);
    const {dashboardUrl:url}=await hub.dashboard();
    const view=await browser.newPage({viewport:{width:1320,height:1020}});
    view.setDefaultTimeout(5500);
    const errors:string[]=[];
    view.on('pageerror',e=>errors.push(e.message));
    const shot=async(name:string)=>{
      if(process.env.TASK_DASHBOARD_PREVIEW)await view.screenshot({path:join(process.env.TASK_DASHBOARD_PREVIEW,'fleet-'+name+'.png')});
    };
    const tile=(id:string)=>view.locator('#fleet-cards [data-account="'+id+'"]');
    const thumb1=tile('yuan1').locator('img'),pic=view.locator('#monitor img');
    const nav=(name:string)=>view.locator('#fleet-nav').getByRole('button',{name});
    const hide=(value:boolean)=>view.evaluate(value=>{
      Object.defineProperty(document,'hidden',{configurable:true,value});
      document.dispatchEvent(new Event('visibilitychange'));
    },value);
    await view.goto(url);
    await thumb1.waitFor();
    await tile('yuan3').locator('img').waitFor();
    await tile('yuan4').locator('img').waitFor();
    expect(await thumb1.evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBeLessThanOrEqual(560);
    expect(await tile('yuan2').innerText()).toContain('账号已预留');
    expect(await view.locator('#fleet-filter [data-group="live"] b').textContent()).toBe('3');
    expect(await view.locator('#fleet-filter [data-group="reserved"] b').textContent()).toBe('1');
    expect(casts).toEqual([]);
    await shot('desktop');
    await hide(true);
    expect(await thumb1.getAttribute('src')).toBeNull();
    const count=captures.length;
    await new Promise(resolve=>setTimeout(resolve,2150));
    expect(captures).toHaveLength(count);
    await hide(false);await thumb1.waitFor();
    await pages.get('yuan1')!.evaluate(()=>{
      const section=document.createElement('div');
      section.style.cssText='height:120vh;background:#2449ef';section.id='scrolled';
      document.body.append(section);section.scrollIntoView();
    });
    await expect.poll(()=>thumb1.evaluate(async image=>{
      const img=image as HTMLImageElement;
      if(!img.hasAttribute('src'))return false;
      await img.decode();
      const ctx=document.createElement('canvas').getContext('2d')!;
      ctx.drawImage(img,0,0,100,100);
      const [r,,b]=ctx.getImageData(50,50,1,1).data;
      return b>195&&r<80;
    }),{timeout:5500}).toBe(true);
    await pages.get('yuan1')!.evaluate(()=>document.getElementById('scrolled')!.remove());
    await pages.get('yuan1')!.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<input type="password">'));
    await tile('yuan1').getByText('画面已隐藏',{exact:true}).waitFor();
    expect(await thumb1.getAttribute('src')).toBeNull();
    await pages.get('yuan1')!.evaluate(()=>document.querySelector('input')!.remove());
    await thumb1.waitFor();
    const protectedAccount=state.instances[2];
    protectedAccount.stage='challenge';hub.refreshFleet();
    await tile('yuan3').getByText('等待本人验证').first().waitFor();
    expect(await tile('yuan3').locator('img').count()).toBe(0);
    expect((await fetch(url+'/thumb/yuan3?task=record')).status).toBe(404);
    await shot('challenge');
    protectedAccount.stage='ready';hub.refreshFleet();
    await tile('yuan3').locator('img').waitFor();

    await nav('任务队列').click();
    expect(await view.locator('.queue-job').count()).toBe(5);
    await view.getByText(/等待 yuan2.*文件变更与修订/).waitFor();
    await view.getByText(/明确指定原生浏览器/).waitFor();
    hub.register({...task('receipt','记录使用申请','yuan2','E7'),status:'STOPPED',hasPending:true});
    await view.getByRole('heading',{name:'待核回执'}).waitFor();
    await shot('queue');
    await view.locator('[data-task="native"]').click();
    await view.locator('#browser-states').getByText('原生浏览器',{exact:true}).waitFor();
    expect(await view.locator('#monitor').isVisible()).toBe(false);
    await nav('实例监控').click();await thumb1.waitFor();
    await tile('yuan1').click();
    const stop=view.getByRole('button',{name:/Stop.*停止 AI/});
    await stop.waitFor();
    await view.locator('#fleet-others [data-account="yuan3"] img').waitFor();
    expect(casts).toEqual(['Page.startScreencast']);
    await shot('focus');
    await stop.click();
    await view.getByRole('button',{name:'完成，交还 AI'}).waitFor();
    expect((await fetch(url+'/live/yuan3?task=record')).status).toBe(409);
    await nav('实例监控').click();
    await tile('yuan1').getByText('待接管',{exact:true}).waitFor();
    expect(await pic.getAttribute('src')).toBeNull();
    await view.locator('#fleet-alert button').click();
    await view.getByRole('button',{name:'接管操作'}).click();
    await view.getByRole('button',{name:'完成，交还 AI'}).click();
    await stop.waitFor();
    expect(control.has(a.id)).toBe(false);
    await view.locator('#fleet-others [data-account="yuan4"]').click();
    await view.locator('#title').filter({hasText:c.title}).waitFor();
    await pic.waitFor();
    expect(await stop.isVisible()).toBe(false);
    state.instances[3].stage='challenge';hub.refreshFleet();
    await view.locator('#browser-states [data-stage="challenge"]').waitFor();
    expect(await pic.getAttribute('src')).toBeNull();
    state.instances[3].stage='visible';hub.refreshFleet();
    await nav('实例监控').click();
    await view.getByRole('button',{name:'列表视图'}).click();
    expect(await cardsWithImages(view)).toBe(0);
    await view.locator('#fleet-search').fill('E4.edit');
    expect(await view.locator('#fleet-cards .device').count()).toBe(1);
    await view.locator('#fleet-search').clear();
    await view.getByRole('button',{name:'网格视图'}).click();
    await view.setViewportSize({width:390,height:844});
    await thumb1.waitFor();
    await shot('mobile');
    expect(await view.evaluate(()=>document.body.scrollWidth)).toBe(390);
    await view.setViewportSize({width:320,height:680});
    expect(await view.evaluate(()=>document.body.scrollWidth)).toBe(320);
    for(let k=5;k<=24;k++)state.instances.push({account:'yuan'+k,stage:'closed',headless:true,open:false});
    hub.refreshFleet();
    await view.locator('#fleet-pages').getByText('1 / 4').waitFor();
    await view.getByRole('button',{name:'下一页'}).click();
    await tile('yuan7').waitFor();
    expect(await cardsWithImages(view)).toBe(0);
    expect(errors).toEqual([]);
    expect(await view.evaluate(()=>Object.keys(localStorage))).toEqual([]);
  }finally{
    control.cancel(a.id);control.cancel(b.id);control.cancel(c.id);
    hub.close();await browser.close();vi.unstubAllEnvs();
    await rm(home,{recursive:true,force:true,maxRetries:3});
  }
},35000);

function cardsWithImages(page:Page){
  return page.locator('#fleet-cards img[src]').count();
}
