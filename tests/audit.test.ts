import { createServer } from 'node:http';
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium,errors,type Page } from 'playwright';
import { expect,it,vi } from 'vitest';
import { auditRoles,handleAudit } from '../src/adapters/business.js';
import { confirmAudit,pickCoSigner,readAudit } from '../src/adapters/native-ui.js';
import { createBatch } from '../src/engine/batch.js';
import { changeWrite } from '../src/acceptance/change-proof.js';
import { changeControls } from '../src/browser/change.js';
import { BrowserDriver } from '../src/browser/index.js';
import { Sessions } from '../src/browser/session.js';
import type { Batch,Plan } from '../src/engine/model.js';
import { calibrated,dms } from './pilot-fixtures.js';

const slot=(account?:string,old=false)=>`<div class="${old?'gui-signature':'ant-form'}">
  <div class="ant-form-item"><label>账户：</label><input ${account===undefined?'':'readonly value="'+account+'"'}></div>
  <div class="password"><label>密码：</label><input type="password" ${old?'':'class="gxpPassword"'}></div></div>`;
function modal(ids:(string|undefined)[],old=false){
  const kind=old?'layui-layer':'ant-modal';
  return `<div class="${kind}"><div class="${kind}-title">电子签名</div>
    ${ids.map(id=>slot(id,old)).join('')}<div role="alert"></div>
    <button onclick="send(this)">确 定</button></div>`;
}
// Each window is a fresh DOM node, even when the next one opens synchronously.
function fixture(panels:string[],refusal='',delay=0,open=true){
  return `<main></main><output></output><script>
    var queue=${JSON.stringify(panels)},keys=0,attempts=[],error=${JSON.stringify(refusal)};
    function show(){document.querySelector('main').innerHTML=queue.shift()||''}
    document.addEventListener('keydown',e=>{if(e.target.type==='password'&&e.key==='1')keys++});
    function send(button){
      const panel=button.parentElement;
      const ids=[...panel.querySelectorAll('input:not([type=password])')].map(e=>e.value);
      attempts.push(ids.join('+')+':'+keys);
      document.querySelector('output').textContent=attempts.join(',');
      if(error){panel.querySelector('[role=alert]').textContent=error;error='';
        panel.querySelectorAll('input[type=password]').forEach(e=>e.value='');return}
      panel.remove();if(${delay})setTimeout(show,${delay});else show();
    }
    ${open?'show();':''}
  </script>`;
}

it('按会话而非角色名绑定，排除完整登录号并遵循配置顺序',()=>{
  expect(['yuan1','yuan2',' YUAN1 '].map(id=>pickCoSigner(id))).toEqual(['yuan2','yuan1','yuan2']);
  expect(pickCoSigner('signer',['signer','yuan2','yuan1'])).toBe('yuan2');
  expect(pickCoSigner('signer',['signer'])).toBeUndefined();
  expect(pickCoSigner(' YuAn ',['yuan1','yuan2'])).toBeUndefined();
  expect(pickCoSigner('yuan1',[' YUAn ','YUAN1','yuan2'])).toBe('yuan2');
  expect(pickCoSigner('yuan1',['Yuan','yuan1'])).toBeUndefined();
  expect(()=>auditRoles({drafter:{identity:' Yuan '}})).toThrow('排除');
  const roles=auditRoles({drafter:{identity:'signer'},reviewer:{identity:'yuan2'}},undefined,'test-override');
  expect(roles.get('reviewer')).toEqual({identity:{accountId:'yuan2'},value:'test-override',
    dualSignAccounts:['yuan1','yuan2']});
});

async function inBrowser(test:(page:Page)=>Promise<void>){
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{await test(await browser.newPage())}finally{await browser.close()}
}
const auditTimeout=2500;
const run=(page:Page,current='signer')=>handleAudit(page,undefined,{identity:{accountId:current},value:'1'},
  auditTimeout,async()=>{},()=>{});

it('原生独立调用不信任旧账号池和预读结果，首签及同窗、连窗二签均拒绝禁用号',async()=>inBrowser(async page=>{
  const panel=page.locator('main > div');
  const pool=['YuAn','yuan1','yuan2'];
  for(const [ids,accountId,second] of [
    [['YuAn'],'YuAn',false], [['yuan1','YuAn'],'yuan1',false], [['YuAn'],'yuan1',true]
  ] as const){
    await page.setContent(fixture([modal([...ids],second)]));
    expect(await panel.evaluate(readAudit,{accountId,pool,second})).toMatchObject({state:'unmatched'});
    await expect(confirmAudit(panel,accountId,{pool,second})).rejects.toThrow();
    expect(await panel.locator('input[type=password]').evaluateAll(els=>els.every(e=>!(e as HTMLInputElement).value))).toBe(true);
    expect(await page.locator('output').innerText()).toBe('');
  }
  await page.setContent(fixture([modal(['yuan1',undefined])]));
  const preflight=await panel.evaluate(readAudit,{accountId:'yuan1',pool});
  if(preflight.state!=='matched')throw Error('测试双签窗未匹配');
  preflight.slots[1].account=' YuAn ';
  await expect(confirmAudit(panel,'yuan1',{pool,preflight})).rejects.toThrow('排除');
  await confirmAudit(panel,'yuan1',{pool,timeout:auditTimeout});
  expect(await page.locator('output').innerText()).toBe('yuan1+yuan2:2');
}),30000);

it('受限账号池只允许 yuan1 和 yuan2 互签，排除旧配置和锁定的禁用账号',async()=>inBrowser(async page=>{
  const policy={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan'],
    dualSignAccounts:['yuan','Yuan','yuan2','yuan1']};
  expect(()=>auditRoles({drafter:{identity:' Yuan '}},policy)).toThrow('排除');
  const audits=auditRoles({drafter:{identity:'yuan1'},reviewer:{identity:'yuan2'}},policy);
  for(const [role,current,second] of [['drafter','yuan1','yuan2'],['reviewer','yuan2','yuan1']]){
    const audit=audits.get(role)!;
    expect(audit.dualSignAccounts).toEqual(['yuan2','yuan1']);
    await page.setContent(fixture([modal([current,undefined])]));
    await handleAudit(page,undefined,audit,auditTimeout,async()=>{},()=>{});
    expect(await page.locator('output').innerText()).toBe(current+'+'+second+':2');
    await page.setContent(fixture([modal([current,'yuan'])]));
    await expect(confirmAudit(page.locator('main > div'),current,{pool:audit.dualSignAccounts})).rejects.toThrow();
    expect(await page.locator('input[type=password]').evaluateAll(els=>els.every(e=>!(e as HTMLInputElement).value))).toBe(true);
  }
}),30000);

it('单窗按槽位签一次：新版空账号、旧版锁定、按序替换已明确拒绝的第二签',async()=>inBrowser(async page=>{
  for(const [html,expected] of [
    [fixture([modal([undefined])]),'signer:1'],
    [fixture([modal(['signer',undefined])]),'signer+yuan1:2'],
    [fixture([modal([undefined,'yuan2'],true)]),'signer+yuan2:2'],
    [fixture([modal(['signer',undefined]).replace('<input readonly value="signer">','<span>signer</span>')],
      '账号 yuan1 无权限'),'yuan1:2,yuan2:4'],
    [fixture([modal(['signer',undefined])],'第二签账号不可用'),'signer+yuan1:2,signer+yuan2:4']
  ]){
    await page.setContent(html);
    const panel=page.locator('main > div');
    const count=await confirmAudit(panel,'signer',{timeout:auditTimeout});
    expect(count).toBe(expected==='signer:1'?1:2);
    expect(await page.locator('output').innerText()).toBe(expected);
  }
}),30000);

it('连签识别同选择器替换、延迟旧弹窗及锁定账号；第三窗不输入',async()=>inBrowser(async page=>{
  await page.setContent(fixture([modal(['yuan1']),modal([undefined])]));
  await run(page,'yuan1');
  expect(await page.locator('output').innerText()).toBe('yuan1:1,yuan2:2');
  await page.setContent(fixture([modal(['signer']),modal(['yuan2'],true)],'',410));
  await run(page);
  expect(await page.locator('output').innerText()).toBe('signer:1,yuan2:2');
  for(const panels of [[modal(['signer']),modal([undefined]),modal([undefined])],
    [modal(['signer','yuan1']),modal([undefined])]]){
    await page.setContent(fixture(panels));
    await expect(run(page)).rejects.toThrow('超出双签轮次');
    expect(await page.locator('output').innerText()).toMatch(/yuan1:2$/);
    expect(await page.locator('main > div').evaluate(readAudit,'signer')).toMatchObject({empty:true});
  }
}),30000);

it('同号、池外、身份错误、账号池用尽和结果不明均不能换号重提',async()=>inBrowser(async page=>{
  const panel=page.locator('main > div');
  for(const html of [modal(['signer','signer']),modal(['signer','outside']),modal(['yuan1',undefined]),
    modal(['signer',undefined,undefined]),modal([undefined,undefined]).replace('密码：','验证码：')]){
    await page.setContent(fixture([html]));
    await expect(confirmAudit(panel,'signer')).rejects.toThrow();
    expect(await page.locator('output').innerText()).toBe('');
    expect(await panel.locator('input[type=password]').evaluateAll(els=>els.every(el=>!(el as HTMLInputElement).value))).toBe(true);
  }
  await page.setContent(fixture([modal(['signer',undefined])]));
  await expect(confirmAudit(panel,'signer',{pool:['signer']})).rejects.toThrow('不同的测试账号');
  await page.setContent(fixture([modal(['signer',undefined])],'网络异常，结果不明'));
  await expect(confirmAudit(panel,'signer',{timeout:auditTimeout})).rejects.toThrow(errors.TimeoutError);
  expect(await page.locator('output').innerText()).toBe('signer+yuan1:2');
}),30000);

it('变更明细：异步校验后才弹首签，延迟二签后才更新本批列表，保存只能点一次',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-change-audit-'));
  const role='drafter',batch='W1-OFFLINE',component='saveChangeDetail';
  const server=createServer((_req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<div id="user">yuan1</div><div id="org">测试机构</div>
      <div id="title">${batch}</div>
      <section class="pageContainer_wenjianbiangengliucheng">
        <div data-component-key="DcoumentInfoList" id="list">之前的明细</div>
      </section>
      <section class="pageContainer_xinzengwenjianbiangeng">
        <button id="save" onclick="this.dataset.clicks=Number(this.dataset.clicks||0)+1;setTimeout(show,1200)">保存</button>
      </section>`+fixture([modal(['yuan1']),modal([undefined],true)],'',950,false)+`
      <script>
        const confirmPanel=send;
        send=button=>{
          confirmPanel(button);
          if(attempts.length===2)setTimeout(()=>list.textContent=title.textContent+'-主记录',220);
        };
      </script>`);
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const config={baseUrl,allowedOrigins:[baseUrl],roles:{drafter:{identity:'yuan1',account:'test'}},fixtureDir:dir,
    orgName:'测试机构',identitySelector:'#user',orgSelector:'#org',timeoutMs:3500,headless:true,channel:'chrome',
    components:changeControls({changeTitle:{selector:'#title'}}),pages:{},profileDir:join(dir,'profile')};
  const sessions=new Sessions(config,false);
  const driver=new BrowserDriver(config,{sessions,audit:{identity:{accountId:'yuan1'},value:'1'}});
  const pending={role,control:component,label:'click:'+component,objectId:batch};
  const b={status:'RUNNING',batch,pending} as Batch;
  const look={verifyScope:vi.fn(),verifyPublication:vi.fn(),check:vi.fn()};
  const write=()=>changeWrite(driver,look,b,role,{action:'click',component,write:'save',
    guards:[{component:'changeTitle',value:batch}]});
  try{
    await driver.login(role,true,true);
    const {page}=sessions.get(role);
    await write();
    expect(await page.locator('output').innerText()).toBe('yuan1:1,yuan2:2');
    expect(b.receipts?.map(r=>r.detail)).toEqual(['changeDetailList · '+batch+'-主记录']);
    await expect(write()).rejects.toThrow('禁止重复保存');
    expect(await page.locator('#save').getAttribute('data-clicks')).toBe('1');
  }finally{
    await driver.close();server.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
},20000);

it('固定套件从服务按已登录角色运行：无自审配置、延迟弹窗、定制账号池',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gxp-fixed-audit-'));
  let batch='';
  const server=createServer((_req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<div id="user">yuan1</div><div id="org">测试机构</div><div id="key">${batch}</div>
      <button id="create" onclick="setTimeout(show,1250)">新增明细</button>`+
      fixture([modal(['yuan1',undefined])],'',0,false));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  vi.stubEnv('CPMTEST_HOME',dir);vi.resetModules();
  try{
    const cfg=calibrated(dms());
    cfg.automation={dualSignAccounts:['yuan1','yuan2','yuan']};
    Object.assign(cfg.browser,{baseUrl:origin,allowedOrigins:[origin],pages:{},identitySelector:'#user',orgSelector:'#org',
      orgName:'测试机构',orgIdSelector:undefined,orgHoverSelector:undefined,channel:'chrome',headless:true,timeoutMs:4000,
      roles:{reviewer:{identity:'yuan1',account:'reviewer'}},
      components:{key:{selector:'#key'},create:{selector:'#create'},result:{selector:'output'}}});
    writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
    const {Service}=await import('../src/daemon/service.js');
    const service=new Service();
    try{
      const plan:Plan={id:randomUUID(),suite:'dms-full',host:'codex',executionMode:'dedicated',createdAt:new Date().toISOString(),
        roles:['reviewer'],actions:[],needed:[],targets:[],gaps:[],writes:['create'],
        cases:[{id:'detail',role:'reviewer',title:'新增明细',actions:[],steps:[
          {action:'click',component:'create',write:'create',guards:[{component:'key',value:'{{batch}}'}]},
          {action:'assertText',component:'result',value:'yuan1+yuan2:2'}
        ]}]};
      const b=createBatch(plan,service.config,{},[]);
      batch=b.batch;
      await service.driver.login('reviewer',true,true);
      b.sessions.reviewer=await service.driver.session('reviewer',true);
      b.status='PAUSED';
      service.store.put('run',b.id,b);
      vi.spyOn(service as any,'getLook').mockResolvedValue({fork:()=>({setOrgId:vi.fn(),verifyScope:vi.fn(),verifyPublication:async()=>[]})});
      await service.handle({op:'resume',runId:b.id});
      await service.handle({op:'status',runId:b.id,waitFor:'settled'});
      const done=service.store.get<Batch>('run',b.id);
      expect(done.status,done.message).toBe('FINISHED');
      expect(done.results[0].status).toBe('PASSED');
    }finally{await service.handle({op:'stop'})}
  }finally{
    server.close();vi.unstubAllEnvs();vi.resetModules();rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
},30000);

it('兜底普通密码框、扩展账号标签，并支持 preflight 复用',async()=>inBrowser(async page=>{
  const antPlain=`<div class="ant-modal"><div class="ant-modal-title">电子签名</div>
    <div class="ant-form-item"><label>签名人：</label><input></div>
    <div class="ant-form-item"><label>密码：</label><input type="password"></div>
    <button onclick="send(this)">确 定</button></div>`;
  const antPwdWrap=`<div class="ant-modal"><div class="ant-modal-title">电子签名</div>
    <div class="ant-form-item"><label>工号：</label><input></div>
    <div class="ant-form-item"><span class="ant-input-password"><input type="password"></span></div>
    <button onclick="send(this)">确 定</button></div>`;
  const layuiPlain=`<div class="layui-layer"><div class="layui-layer-title">电子签名</div>
    <div>复核人：signer</div>
    <div><input type="password"></div>
    <button onclick="send(this)">确 定</button></div>`;
  const bothLabels=`<div class="ant-modal"><div class="ant-modal-title">电子签名</div>
    <div>账户：signer</div><div>签名人：袁川</div>
    <div><input type="password"></div>
    <button onclick="send(this)">确 定</button></div>`;
  for(const [html,expected] of [
    [fixture([antPlain]),'signer:1'],
    [fixture([antPwdWrap]),'signer:1'],
    [fixture([layuiPlain]),':1'],
    [fixture([bothLabels]),':1']
  ]){
    await page.setContent(html);
    const panel=page.locator('main > div');
    expect(await confirmAudit(panel,'signer',{timeout:auditTimeout})).toBe(1);
    expect(await page.locator('output').innerText()).toBe(expected);
  }
  await page.setContent(fixture([antPlain]));
  const panel=page.locator('main > div');
  const preflight=await panel.evaluate(readAudit,{accountId:'signer',pool:['signer','yuan1','yuan2'],second:false});
  expect(preflight).toMatchObject({state:'matched',empty:true,buttons:1});
  const spy=vi.spyOn(panel,'evaluate');
  expect(await confirmAudit(panel,'signer',{timeout:auditTimeout,preflight})).toBe(1);
  // Skip initial inspect(); only final post-input inspect() runs (+1 for editable account fill -> 2 instead of 3).
  expect(spy).toHaveBeenCalledTimes(2);
  spy.mockRestore();
  await expect(confirmAudit(panel,'signer',{preflight:{state:'authentication'}})).rejects.toThrow('登录、验证码或 MFA');
}),30000);
