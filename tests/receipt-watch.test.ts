import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { handleAudit, waitForAudit } from '../src/adapters/business.js';
import { watchReceipt } from '../src/browser/receipt.js';
import { PageTelemetry } from '../src/browser/telemetry.js';

let browser:Browser;
beforeAll(async()=>{browser=await chromium.launch({channel:'chrome',headless:true})},20000);
afterAll(async()=>{await browser?.close()});
const site='http://127.0.0.1:41736';
const origin=(url:string)=>{if(new URL(url).origin!==site)throw Error('untrusted')};
const setup=async()=>{
  const page=await browser.newPage();
  await page.route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><main></main>'});
    if(path==='/save/abort')return route.abort('connectionreset');
    if(path==='/save/error')return route.fulfill({status:500,json:{message:'password: PROBE_SECRET'}});
    if(path==='/save/reject')return route.fulfill({json:{success:false,message:'业务校验未通过'}});
    if(path==='/save/partial')return route.fulfill({json:{success:true,receiptId:'first',requiresSecondSignature:true}});
    if(path==='/save/accepted')return route.fulfill({json:{success:true}});
    return route.fulfill({json:{success:true,committed:true,receiptId:'final'}});
  });
  await page.goto(site);
  return page;
};
const step={action:'click' as const,write:'save' as const,component:'save'};
const fire=(page:Page,path:string)=>page.evaluate(url=>{void fetch(url,{method:'POST'}).catch(()=>{})},path);
const writeWatch=(page:Page)=>watchReceipt(page,origin,step);

it('HTTP 500、业务失败和新增红字立即打断等待，旧红字、无关请求和网络断开不当作已拒绝',async()=>{
  const page=await setup();
  try{
    await page.setContent('<div class="ant-message-error">旧错误</div>');
    const existing=await writeWatch(page);
    await page.evaluate(async()=>{
      await fetch('/query/state',{method:'POST'});
      await fetch('/save/abort',{method:'POST'}).catch(()=>{});
      console.error('network failed');
    });
    await existing.wait(page.locator('.ant-message-error').waitFor());
    await existing.close();
    const elapsed:Record<string,number>={};
    for(const [path,reason] of [['/save/error','HTTP 500'],['/save/reject','业务校验未通过'],
      ['.ant-message-error','新增错误'],['.ant-notification-notice-error','新增错误']]){
      const watch=await writeWatch(page);
      try{
        const started=Date.now();
        if(path.startsWith('/'))await fire(page,path);
        else await page.evaluate(selector=>{
          const el=document.createElement('div');el.className=selector.slice(1);
          el.innerText='新增错误';document.body.append(el);
        },path);
        await expect(watch.wait(page.locator('#not-ready').waitFor({timeout:4000}))).rejects.toThrow(reason);
        elapsed[path]=Date.now()-started;
        expect(elapsed[path]).toBeLessThan(700);
      }finally{await watch.close()}
    }
    console.info('Fail-Fast ms',JSON.stringify(elapsed));
  }finally{await page.close()}
},20000);

it('发起后只用本单新出现的行内校验打断回执等待，不把旧错误或别页提示当成本次结果',async()=>{
  const page=await setup();
  try{
    await page.setContent(`<div class="pageContainer_another"></div>
      <section class="pageContainer_wenjianbiangengliucheng--01">
        <div class="ant-form-item-explain-error">旧错误</div>
        <div aria-hidden="true" class="ant-form-item-explain-error">隐藏错误</div>
        <div id="qa"><div class="ant-form-item-explain">请设置QA</div></div>
      </section>`);
    const watch=await watchReceipt(page,origin,{...step,write:'submit',component:'submitChange',receipt:'changeLaunch'});
    try{
      watch.beginWrite();
      await page.locator('.pageContainer_another').evaluate(node=>{
        node.innerHTML='<div class="ant-form-item-explain-error">别页错误</div>';
      });
      await watch.wait(page.getByText('别页错误').waitFor());
      await page.locator('#qa').evaluate(node=>node.className='ant-form-item-has-error');
      await expect(watch.wait(page.locator('#no-receipt').waitFor({timeout:2000}))).rejects.toThrow('请设置QA');
    }finally{await watch.close()}
  }finally{await page.close()}
});

function signature(id:string,first:boolean,api:string,again=false,toast=false){
  return `<div class="ant-modal"><div class="ant-modal-title">电子签名</div>
    <div class="ant-form-item"><label>账户：</label><input ${first?'readonly value="'+id+'"':''}></div>
    <div class="password"><label>密码：</label><input type="password" class="gxpPassword"></div>
    <button onclick="send(this,'${api}',${again},${toast})">确 定</button></div>`;
}

async function audit(page:Page,accounts:string[],api:string,again=false,toast=false){
  await page.setContent(`<output></output><main>${signature(accounts[0],true,api,again,toast)}</main>
  <script>
    function send(button,api,again,toast){
      const panel=button.parentElement;
      document.querySelector('output').textContent+=Array.from(panel.querySelectorAll('input')).map(i=>i.value).join(':')+';';
      panel.remove();
      fetch('/heartbeat',{method:'POST'});
      fetch(api,{method:'POST'}).then(()=>{
        if(toast)document.body.insertAdjacentHTML('beforeend','<div class="ant-message-success">保存成功</div>');
      });
      if(again)setTimeout(()=>document.querySelector('main').innerHTML=${JSON.stringify(signature('',false,'/save/final'))},1050);
    }
  </script>`);
  const watch=await writeWatch(page);
  const early:boolean[]=[];
  const next=watch.nextDialog.bind(watch);
  watch.nextDialog=async probe=>{
    let settled=false;
    const value=await next(probe.finally(()=>{settled=true}));
    early.push(!settled);
    return value;
  };
  try{
    await handleAudit(page,undefined,{identity:{accountId:accounts[0]},dualSignAccounts:accounts,value:'1'},
      3500,async()=>{},origin,undefined,watch);
    return {early,text:await page.locator('output').innerText()};
  }finally{await watch.close()}
}

it('两泳道：明确写回执与本轮保存成功提示可早退；双签中间回执和普通 200 不跳过第二签',async()=>{
  const [a,b]=await Promise.all([setup(),setup()]);
  try{
    const left=['yuan1','yuan2'],right=['yuan3','yuan4'];
    expect(await Promise.all([audit(a,left,'/save/final'),audit(b,right,'/save/accepted',false,true)]))
      .toEqual([{early:[true],text:'yuan1:1;'},{early:[true],text:'yuan3:1;'}]);
    expect(await Promise.all([audit(a,left,'/save/partial',true),audit(b,right,'/save/accepted',true)]))
      .toEqual([{early:[false,true],text:'yuan1:1;yuan2:1;'},{early:[false,true],text:'yuan3:1;yuan4:1;'}]);
  }finally{await a.close();await b.close()}
},30000);

it('已有就绪行和无关的保存成功不能跳过签名；旧行更新或被替换才是新信号',async()=>{
  const page=await setup();
  const watch=await writeWatch(page);
  const actor={identity:{accountId:'yuan1'},value:'1'};
  try{
    await page.locator('main').evaluate(el=>el.innerHTML='<div id="row">第一份</div>');
    const changed=await watch.watchExisting(page.locator('#row'));
    watch.beginWrite();
    await fire(page,'/save/final');
    await expect(waitForAudit(page,actor,watch,450,changed)).rejects.toThrow('未等到电子签名或本单回执');
    await page.locator('#row').evaluate(el=>el.textContent='第二份');
    expect(await changed()).toBe(true);
    await page.locator('main').evaluate(el=>el.innerHTML='<div id="row">第一份</div>');
    expect(await changed()).toBe(true);
  }finally{await watch.close();await page.close()}
},10000);

it('独立回读还未完成时，仍能发现后挂载的 iframe，等确认按钮就绪后只签一次',async()=>{
  const page=await setup();
  const watch=await writeWatch(page);
  const actor={identity:{accountId:'yuan1'},value:'1'};
  const started=Promise.withResolvers<void>(),slow=Promise.withResolvers<boolean>();
  try{
    await page.route('**/panel',route=>route.fulfill({contentType:'text/html; charset=utf-8',
      body:signature('yuan1',true,'/save/final').replace('<button','<button hidden')+`
        <script>
          setTimeout(()=>document.querySelector('button').hidden=false,550);
          function send(button){
            button.parentElement.remove();
            parent.document.querySelector('main').insertAdjacentHTML('beforeend','<output>已收到本单回执</output>');
          }
        </script>`}));
    watch.beginWrite();
    const observed=waitForAudit(page,actor,watch,3000,{lookup:()=>{started.resolve();return slow.promise}});
    await started.promise;
    await page.locator('main').evaluate(el=>el.innerHTML='<iframe src="/panel"></iframe>');
    expect(await observed).toBe(true);
    slow.resolve(true);
    await handleAudit(page,undefined,actor,3000,async()=>{},origin,page.locator('output'),watch);
    expect(await page.locator('output').allTextContents()).toEqual(['已收到本单回执']);
  }finally{slow.resolve(false);await watch.close();await page.close()}
},12000);

it('已指定本单回执时不采信其他保存成功；签名窗关闭后无回执必须停在原单',async()=>{
  const page=await setup();
  const watch=await writeWatch(page);
  const actor={identity:{accountId:'yuan1'},value:'1'};
  try{
    await page.locator('main').evaluate(el=>el.innerHTML='<div id="list">旧批次</div>');
    const receipt=page.locator('#list').filter({hasText:'本批明细'});
    watch.beginWrite();
    await fire(page,'/save/final');
    await expect(waitForAudit(page,actor,watch,450,receipt)).rejects.toThrow('写入后未等到电子签名或本单回执');
    await page.locator('main').evaluate((el,html)=>{
      el.insertAdjacentHTML('beforeend',html);
      Object.assign(window,{send:(button:HTMLButtonElement)=>{
        button.parentElement!.remove();
        el.dataset.confirmed=String(Number(el.dataset.confirmed||0)+1);
        void fetch('/save/accepted',{method:'POST'});
      }});
    },signature('yuan1',true,'/save/accepted'));
    await expect(handleAudit(page,undefined,actor,1250,async()=>{},origin,receipt,watch))
      .rejects.toThrow('电子签名确认后未等到后续签名或本单回执');
    expect(await page.locator('main').getAttribute('data-confirmed')).toBe('1');
  }finally{await watch.close();await page.close()}
},15000);

it('首签后暂停：即使第二窗已经出现也不输入或确认',async()=>{
  const page=await setup();
  try{
    await page.setContent(`<main>${signature('yuan1',true,'/save/partial')}</main>
      <script>
        function send(button){
          const root=button.closest('main');
          root.dataset.clicks=String(Number(root.dataset.clicks||0)+1);
          root.innerHTML=${JSON.stringify(signature('',false,'/save/final'))};
        }
      </script>`);
    let active=true;
    await expect(handleAudit(page,undefined,{identity:{accountId:'yuan1'},value:'1',
      running:()=>active,onConfirmed:()=>{active=false}},2000,async()=>{},origin)).rejects.toThrow('任务已暂停');
    expect(await page.locator('main').getAttribute('data-clicks')).toBe('1');
    expect(await page.locator('input').evaluateAll(inputs=>inputs.every(i=>!i.value))).toBe(true);
  }finally{await page.close()}
},10000);

it('上轮请求的延迟成功回执不能结束当前签名探测；签名错误保留现场',async()=>{
  const page=await setup();
  try{
    const previous=await writeWatch(page);
    let release!:()=>void;
    const permit=new Promise<void>(done=>{release=done});
    await page.route('**/save/delayed',async route=>{
      await permit;
      await route.fulfill({json:{success:true,committed:true}});
    });
    previous.beginSignature();
    const started=page.waitForRequest('**/save/delayed');
    await fire(page,'/save/delayed');
    await started;
    previous.beginSignature();
    const done=page.waitForResponse('**/save/delayed');
    release();
    await (await done).finished();
    expect(await previous.nextDialog(page.locator('main').count().then(count=>count===1))).toBe(true);
    await previous.close();
    await expect(audit(page,['yuan1','yuan2'],'/save/error')).rejects.toThrow('HTTP 500');
    expect(await page.locator('output').innerText()).toBe('yuan1:1;');
  }finally{await page.close()}
},20000);

it('卡死快照保留 pending XHR、真实失败与 console，不记录请求体、认证、查询参数或敏感字段',async()=>{
  const page=await setup();
  try{
    let auth=true;
    const telemetry=new PageTelemetry();
    telemetry.attach(page,()=>auth);
    await page.evaluate(async()=>{await fetch('/auth/login');console.error('PROBE_AUTH')});
    auth=false;
    await page.evaluate(async()=>{
      console.error('authorization: Bearer PROBE_CREDENTIAL');
      console.error('加载失败 /list?secret=PROBE_QUERY');
      await fetch('/save/error?token=PROBE_URL',{method:'POST',body:'secret=PROBE_BODY'});
      await fetch('/save/abort',{method:'POST'}).catch(()=>{});
    });
    let release!:()=>void;
    const gate=new Promise<void>(done=>{release=done});
    await page.route('**/api/action/WRIT1234*',async route=>{await gate;await route.fulfill({json:{ok:true}})});
    const started=page.waitForRequest('**/api/action/WRIT1234*');
    await fire(page,'/api/action/WRIT1234?query=PROBE_RAW');
    await started;
    try{
      const data=telemetry.diagnostics();
      expect(data.requests).toMatchObject([
        {pathname:'/save/error',status:500},{pathname:'/save/abort',status:'failed'},
        {pathname:'/api/action/WRIT1234',status:'pending',method:'POST',actionCode:'WRIT1234'}
      ]);
      expect(data.consoleErrors.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify([data,telemetry.snapshot()])).not.toMatch(/PROBE_|Bearer|\?query|authorization|password/i);
    }finally{release()}
  }finally{await page.close()}
},20000);
