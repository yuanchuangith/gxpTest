import { expect,it,vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium,type Page } from 'playwright';
import type { Progress } from '../src/daemon/progress.js';

it('真实无头 Chrome → CDP → 本机看板：按需更新，只看本批账号，验证页清屏，关闭最后一页停止',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-cast-'));
  const server=createServer((_,res)=>{
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
    res.end('<body style="background:#039575"><span id="user">yuan1</span><span id="org">机构甲</span></body>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const cfg=JSON.parse(readFileSync('config/environments.example.json','utf8'));
  Object.assign(cfg.browser,{baseUrl,allowedOrigins:[baseUrl],orgName:'机构甲',identitySelector:'#user',
    orgSelector:'#org',roles:{drafter:{account:'draft',identity:'yuan1'}}});
  delete cfg.browser.orgHoverSelector;
  cfg.automation={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan']};
  writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(dir,'credentials.local.json'));
  vi.resetModules();
  const {Service}=await import('../src/daemon/service.js');
  const svc=new Service();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const runId='run';
  const driver=svc.driver.forLane(svc.config,undefined,runId);
  const driving=new Set<string>();
  try{
    const opened=await driver.openTestBrowser('drafter');
    expect(opened).toMatchObject({loggedIn:true,headless:true});
    const identity=await driver.session('drafter');
    const source=svc.driver.livePage('yuan1',false,runId);
    if(!source||source==='hidden')throw new Error('测试专用页未就绪');
    expect(svc.driver.livePage('yuan1',true,'other-run')).toBeUndefined();
    const now=new Date().toISOString();
    const progress:Progress={id:runId,title:'隔离测试',host:'codex',mode:'dedicated',phase:'核对',status:'RUNNING',
      seq:1,started:now,updated:now,cases:[],counts:{},lines:[],metrics:{},evidence:[],object:'离线'};
    const active={id:runId,status:'RUNNING',sessions:{drafter:identity}};
    Object.assign(svc,{active,driving});
    const commands:string[]=[];
    const ctx=source.context(),connect=ctx.newCDPSession.bind(ctx);
    vi.spyOn(ctx,'newCDPSession').mockImplementation(async target=>{
      const cdp=await connect(target),send=cdp.send.bind(cdp);
      vi.spyOn(cdp,'send').mockImplementation((async(method:string,args:never)=>{
        commands.push(method);
        return send(method as never,args);
      }) as typeof send);
      return cdp;
    });
    const url=(await svc.progress.url(progress))!;
    const viewer=await browser.newPage();
    await viewer.goto(url,{waitUntil:'domcontentloaded'});
    const open=viewer.getByRole('button',{name:'开启实时画面'});
    await open.waitFor();
    expect(commands).toEqual([]);
    await open.click();
    const image=viewer.getByAltText('实时只读画面');
    const color=()=>image.evaluate(async node=>{
      const img=node as HTMLImageElement;
      if(!img.src.startsWith('data:image/jpeg;base64,'))return '';
      await img.decode();
      const c=document.createElement('canvas').getContext('2d')!;
      c.drawImage(img,0,0,100,100);
      const [r,g,b]=c.getImageData(80,80,1,1).data;
      return r>200?'red':g>b?'green':'blue';
    });
    const wait={timeout:8000,interval:120};
    // A waiting run knows its session, but does not own execution yet.
    await viewer.getByText('等待当前账号进入业务页面').waitFor({timeout:8000});
    expect(await image.getAttribute('src')).toBeNull();
    expect(commands).toEqual([]);
    driving.add(runId);
    await expect.poll(color,wait).toBe('green');
    expect(commands.filter(m=>m==='Page.startScreencast')).toHaveLength(1);
    await source.evaluate(()=>document.body.style.background='#144aca');
    await expect.poll(color,wait).toBe('blue');
    await source.evaluate(()=>{
      document.body.style.background='red';
      document.body.insertAdjacentHTML('beforeend','<div id="login"><input type="password"><input autocomplete="one-time-code"></div>');
    });
    await viewer.getByText('登录认证中（画面已隐藏）').waitFor({timeout:8000});
    expect(await image.getAttribute('src')).toBeNull();
    await expect.poll(()=>commands,wait).toContain('Page.stopScreencast');
    const second=await browser.newPage();
    await second.goto(url,{waitUntil:'domcontentloaded'});
    await second.getByRole('button',{name:'开启实时画面'}).click();
    await second.getByText('登录认证中（画面已隐藏）').waitFor({timeout:8000});
    await source.evaluate(()=>{document.getElementById('login')!.remove();document.body.style.background='#039575'});
    await expect.poll(color,wait).toBe('green');
    await second.getByAltText('实时只读画面').waitFor({timeout:8000});
    await second.close();
    await viewer.getByRole('button',{name:'yuan2'}).click();
    await viewer.getByText('等待当前账号进入业务页面').waitFor({timeout:8000});
    await viewer.getByRole('button',{name:'yuan1'}).click();
    await expect.poll(color,wait).toBe('green');
    active.id='another';
    await viewer.getByText('等待当前账号进入业务页面').waitFor({timeout:8000});
    expect(await image.getAttribute('src')).toBeNull();
    active.id=runId;
    await expect.poll(color,wait).toBe('green');
    active.status='PAUSED';
    await viewer.getByText('等待当前账号进入业务页面').waitFor({timeout:8000});
    expect(await image.getAttribute('src')).toBeNull();
    active.status='RUNNING';
    await expect.poll(color,wait).toBe('green');
    await viewer.close();
    await expect.poll(()=>commands.filter(m=>m==='Page.stopScreencast').length,wait)
      .toBe(commands.filter(m=>m==='Page.startScreencast').length);
  }finally{
    driving.clear();
    Object.assign(svc,{active:undefined});
    await browser.close();await svc.handle({op:'stop'});
    server.closeAllConnections();server.close();
    vi.unstubAllEnvs();vi.resetModules();
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
},45000);

it('多个看板跨泳道共享一条 CDP：等待旧页停流，撤销过期视角，末位订阅离开即释放',async()=>{
  const {liveFeed}=await import('../src/browser/live.js');
  const {ProgressHub}=await import('../src/daemon/progress.js');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const ctx=await browser.newContext({viewport:{width:920,height:275}});
  const sources=new Map<string,Page>();
  const hub=new ProgressHub(undefined,liveFeed((_id,user)=>sources.get(user),'#user'));
  const now=new Date().toISOString();
  const p:Progress={id:'isolation',title:'文件变更与记录申请',host:'codex',mode:'dedicated',phase:'并行验收',status:'RUNNING',
    seq:1,started:now,updated:now,current:'TC-012',cases:[
      {id:'TC-012',title:'变更明细',lane:'W1',step:1,total:4,status:'PENDING'},
      {id:'TC-035',title:'记录申请',lane:'W2',step:2,total:5,status:'PENDING'}
    ],counts:{PENDING:2},lines:[],metrics:{activeLanes:2,parallelMs:14122,sumBranchMs:24105},evidence:[],object:'离线',
    lanes:[
      {id:'W1',accounts:['yuan1','yuan2'],branchId:'TC-012',step:'核实文件编号'},
      {id:'W2',accounts:['yuan3','yuan4'],branchId:'TC-035',step:'核实申请页数'}
    ],issues:[]};
  const commands:string[]=[];
  const wait={timeout:6000};
  let release!:()=>void;
  const barrier=new Promise<void>(resolve=>release=resolve);
  try{
    for(const id of ['yuan1','yuan3']){
      const page=await ctx.newPage();
      await page.setContent('<body style="background:#f3f6f6;font:18px/2 Arial;color:#163f3d;padding:32px">'+
        '<div style="float:right" id="user">'+id+'</div>本地隔离测试页'+
        '<h2>'+(id==='yuan1'?'文件变更明细':'记录使用申请')+'</h2></body>');
      sources.set(id,page);
    }
    const connect=ctx.newCDPSession.bind(ctx);
    vi.spyOn(ctx,'newCDPSession').mockImplementation(async target=>{
      const cdp=await connect(target),send=cdp.send.bind(cdp);
      const account=[...sources].find(([,page])=>page===target)![0];
      vi.spyOn(cdp,'send').mockImplementation((async(method:string,args:never)=>{
        if(method==='Page.startScreencast')commands.push('start '+account);
        if(method==='Page.stopScreencast'){
          commands.push('stopping '+account);
          await barrier;
          const result=await send(method as never,args);
          commands.push('stop '+account);
          return result;
        }
        return send(method as never,args);
      }) as typeof send);
      return cdp;
    });
    const url=(await hub.url(p))!;
    for(const user of ['yuan','yuan5','Yuan3'])expect((await fetch(url+'/live/'+user)).status).toBe(404);
    const view=async()=>{
      const page=await browser.newPage({viewport:{width:1320,height:1000}});
      page.setDefaultTimeout(wait.timeout);
      await page.goto(url);
      await page.getByRole('button',{name:'开启实时画面'}).click();
      await page.getByAltText('实时只读画面').waitFor();
      return page;
    };
    const first=await view(),second=await view();
    expect(commands).toEqual(['start yuan1']);
    expect(await second.locator('#views button').allInnerTexts()).toEqual(['W1 · yuan1','W1 · yuan2','W2 · yuan3','W2 · yuan4']);
    await second.getByRole('button',{name:'W2 · yuan3'}).click();
    await first.getByText('另一看板已切换视角',{exact:false}).waitFor();
    expect(await first.getByAltText('实时只读画面').getAttribute('src')).toBeNull();
    await expect.poll(()=>commands,wait).toEqual(['start yuan1','stopping yuan1']);
    release();
    await second.getByAltText('实时只读画面').waitFor();
    expect(commands).toEqual(['start yuan1','stopping yuan1','stop yuan1','start yuan3']);
    expect(await second.locator('#watching > *').allInnerTexts()).toEqual(['TC-035','核实申请页数']);
    p.seq++;p.lanes![1].step='核实打印份数';hub.publish(p);
    await second.getByText('核实打印份数').waitFor();
    expect(commands).toHaveLength(4);
    const preview=process.env.TASK_DASHBOARD_PREVIEW;
    if(preview)await second.screenshot({path:join(preview,'lanes.png')});
    await second.setViewportSize({width:390,height:844});
    expect(await second.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    if(preview)await second.screenshot({path:join(preview,'lanes-mobile.png')});
    p.seq++;p.lanes!.pop();p.metrics.activeLanes=1;hub.publish(p);
    await expect.poll(()=>commands.at(-1),wait).toBe('stop yuan3');
    expect((await fetch(url+'/live/yuan3')).status).toBe(404);
    await second.getByRole('button',{name:'开启实时画面'}).click();
    await second.getByAltText('实时只读画面').waitFor();
    await second.close();
    await expect.poll(()=>commands.at(-1),wait).toBe('stop yuan1');
    expect(commands.filter(c=>c.startsWith('start '))).toHaveLength(3);
  }finally{
    release();hub.close();await browser.close();
  }
},24000);
