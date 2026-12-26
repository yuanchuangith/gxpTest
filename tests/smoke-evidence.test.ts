import { it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Plan } from '../src/engine/model.js';

it('快测保留本次错误、XHR 状态和发布依据，不传后台原文；Look 断线或身份挑战不泄漏页面内容',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-smoke-evidence-'));
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.resetModules();
  const {BrowserDriver}=await import('../src/browser/index.js');
  const {Sessions}=await import('../src/browser/session.js');
  const {LookClient}=await import('../src/integrations/index.js');
  const {createBatch}=await import('../src/engine/batch.js');
  const {loadConfig,root,home}=await import('../src/config.js');
  const {smokeFailure,smokePageErrors}=await import('../src/defect/smoke.js');
  const {folder}=await import('../src/reports/index.js');
  expect(home).toBe(dir);
  const server=createServer((req,res)=>{
    if(req.url?.startsWith('/api/')){
      res.writeHead(422,{'content-type':'application/json'});
      res.end(JSON.stringify({message:'PROBE_RESPONSE',trace:'SELECT PROBE_SQL FROM t'}));return;
    }
    res.writeHead(200,{'content-type':'text/html;charset=utf-8'});
    res.end('<span id="user">test</span><span id="org">组织</span>'+
      '<style>section{position:absolute;left:0;width:400px;height:32px;background:#fff}</style>'+
      '<section style="top:40px" class="ant-message-error">明细校验失败</section>'+
      '<section style="top:90px" role="alert">错误：token=PROBE_ALERT</section>'+
      '<section style="top:140px" class="ant-modal">PROBE_DIALOG<input type="password"></section>'+
      '<section style="top:190px" id="challenge" role="dialog" hidden>PROBE_OTP<input autocomplete="one-time-code"></section>'+
      '<div hidden class="error">PROBE_GONE</div><div role="alert">操作成功</div>');
  });
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const config=loadConfig(join(root,'config/environments.example.json'));
  const role='drafter',code='ABC12345';
  config.browser={baseUrl,allowedOrigins:[baseUrl],roles:{drafter:{identity:'test',account:'test'}},fixtureDir:dir,
    orgName:'组织',identitySelector:'#user',orgSelector:'#org',timeoutMs:5000,components:{},pages:{},headless:true};
  const opts={...config.browser,profileDir:join(dir,'profiles')};
  const sessions=new Sessions(opts,false);
  const driver=new BrowserDriver(opts,{sessions});
  try{
    await driver.login(role);
    const identity=await driver.session(role);
    const {page}=sessions.get(role);
    await page.evaluate(async()=>{await fetch('/api/old')});
    const old=await driver.waitForApi(role,'/api/old');
    const plan:Plan={id:'P',suite:'smoke',createdAt:old.at,actions:[code],roles:[role],writes:[],targets:[],
      gaps:[],needed:[],cases:[],smoke:{page:'new',module:'dms',nodeId:'new',marker:'field',role,title:'新增',
        tables:['gxp_table'],path:[],checkNode:'new'}};
    const batch=createBatch(plan,config,{drafter:identity},[{code,refId:'REF',designId:'PUB'}]);
    batch.startedAt=new Date(old.ts+1).toISOString();
    await page.evaluate(async()=>{await fetch('/api/action/ABC12345?irrelevant=PROBE_QUERY')});
    await driver.waitForApi(role,code);
    const look=new LookClient(config.look);
    const read=vi.spyOn(look,'readRaw').mockResolvedValue({sync_status:'draft_changed',current_draft:{design_id:'DRAFT'},
      current_published:{design_id:'PUB'},other:'PROBE_LOOK'});
    mkdirSync(folder(batch),{recursive:true});
    const file=join(folder(batch),'issue.png');
    await driver.screenshot(role,file);
    batch.message='页面核验失败';
    batch.results.push({id:'SMOKE',title:'新增',step:1,status:'FAILED',durationMs:1,screenshot:'issue.png'});
    const summary=await smokeFailure(driver,look,batch);
    expect(summary).toMatchObject({reason:'页面核验失败',screenshot:file,tables:['gxp_table'],
      actions:[{actionCode:code,syncStatus:'draft_changed',publishedDesignId:'PUB',draftDesignId:'DRAFT'}],
      xhr:[{method:'GET',status:422,actionCode:code}]});
    expect(summary.pageErrors).toEqual(['明细校验失败','页面报错（敏感内容已隐藏）']);
    expect(JSON.stringify(summary)).not.toMatch(/PROBE_|SELECT|操作成功/);
    expect(read).toHaveBeenCalledWith('get_design_versions',{ref_id:'REF'});
    read.mockRejectedValue(new Error('PROBE_OFFLINE'));
    expect(await smokeFailure(driver,look,batch)).toEqual({...summary,
      actions:[{actionCode:code,syncStatus:'unavailable',publishedDesignId:'PUB'}]});
    const beforeStart=await smokeFailure(driver,undefined,{...batch,startedAt:undefined,results:[]});
    expect(beforeStart).toMatchObject({pageErrors:[],xhr:[],screenshot:undefined});
    await page.locator('#challenge').evaluate(n=>n.hidden=false);
    await expect(smokePageErrors(driver,role)).rejects.toThrow('本人');
    const png=await driver.screenshot(role,join(dir,'challenge.png'));
    // Sample the background at the far side of each box, not just the input.
    const colors=await page.evaluate(async(data)=>{
      const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();
      const ctx=document.createElement('canvas').getContext('2d')!;
      ctx.canvas.width=image.width;ctx.canvas.height=image.height;ctx.drawImage(image,0,0);
      return [50,100,150,200].map(y=>[...ctx.getImageData(395,y,1,1).data].slice(0,3));
    },png.toString('base64'));
    const mask=[71,85,105];
    expect(colors).toEqual([[255,255,255],mask,mask,mask]);
  }finally{
    await driver.close();server.closeAllConnections();server.close();
    vi.unstubAllEnvs();vi.resetModules();
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
},30000);
